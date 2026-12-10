import { xxh32, xxh32Create, xxh32Digest, xxh32Update } from 'pure-xxhash';
import type { Xxh32State } from 'pure-xxhash';
import { checkBytes, DEFAULT_MAX_SIZE, limitOf } from './block.js';
import { compressBound } from './compress.js';
import { decodeInto, decodeOwned, measure } from './decompress.js';
import { fail, Lz4Error } from './error.js';
import { descriptorLength, Frame, readDescriptor, readUint32 } from './frame-format.js';
import type { FrameHeader } from './frame-format.js';

export interface FrameDecoderOptions {
  /** The most content the whole input may decode to. Unlimited for the
   * incremental decoder and streams, whose memory is bounded by the frames'
   * block size instead; 256 MiB for `decompressFrame`. */
  readonly maxSize?: number;
}

/*
 * The incremental decoder: frame bytes in pieces of any size, content out.
 *
 * It reads one item at a time: a magic number, a descriptor, a block size, a
 * block, a checksum, a skippable frame. An item that arrives whole within a
 * chunk is read where it is; one split across chunks is gathered in `pending`
 * first. Concatenated frames, skippable frames and the legacy format are all
 * read, as the lz4 tool does.
 *
 * Its state is explicit, and changed only by the functions below. Memory is
 * bounded by the frames' block size: the window holds one block's output (and
 * for linked blocks the 64 KiB before it), and `pending` at most one block.
 */
const enum Item {
  Magic,
  /** The flag and block-size bytes, which give the descriptor's length. */
  DescriptorStart,
  Descriptor,
  BlockSize,
  Block,
  ContentChecksum,
  SkippableSize,
  SkippableData,
  LegacyBlockSize,
  LegacyBlock,
}

declare const opaque: unique symbol;
/** An incremental decoder's state, changed only by the functions here. Its fields are private. */
export interface FrameDecoder { readonly [opaque]: 'FrameDecoder' }

interface DecoderState {
  readonly maxSize: number;
  item: Item;
  /** Bytes the current item needs. */
  itemLength: number;
  /** Where in the whole input the current item starts, for errors. */
  itemOffset: number;
  /** The current item's bytes gathered so far, when it spans chunks. */
  pending: Uint8Array;
  pendingLength: number;
  header: FrameHeader | undefined;
  /** The current block's stored size, and whether it is stored uncompressed. */
  blockLength: number;
  blockStored: boolean;
  /** Decoded output: the history (linked blocks), then the block just decoded. */
  window: Uint8Array;
  historyLength: number;
  contentHash: Xxh32State | undefined;
  /** Content decoded in this frame, and in the whole input. */
  frameLength: number;
  totalLength: number;
  skipRemaining: number;
  framesSeen: number;
}

const EMPTY = new Uint8Array(0);
const LEGACY_BLOCK_BOUND = compressBound(Frame.LegacyBlockSize);

export function createFrameDecoder(options: FrameDecoderOptions = {}): FrameDecoder {
  const state: DecoderState = {
    maxSize: options.maxSize === undefined ? Number.POSITIVE_INFINITY : limitOf(options),
    item: Item.Magic,
    itemLength: 4,
    itemOffset: 0,
    pending: EMPTY,
    pendingLength: 0,
    header: undefined,
    blockLength: 0,
    blockStored: false,
    window: EMPTY,
    historyLength: 0,
    contentHash: undefined,
    frameLength: 0,
    totalLength: 0,
    skipRemaining: 0,
    framesSeen: 0,
  };
  return state as unknown as FrameDecoder;
}

function expect(decoder: DecoderState, item: Item, length: number): void {
  decoder.item = item;
  decoder.itemLength = length;
}

/** Decode `chunk`, handing out the content of every block it completes. Each
 * piece handed out is new memory the caller owns. */
export function decodeFrameChunk(handle: FrameDecoder, chunk: Uint8Array, onData: (bytes: Uint8Array) => void): void {
  const decoder = handle as unknown as DecoderState;
  checkBytes(chunk, 'chunk');
  let offset = 0;
  while (offset < chunk.length) {
    if (decoder.item === Item.SkippableData) {
      const skipped = Math.min(decoder.skipRemaining, chunk.length - offset);
      offset += skipped;
      decoder.itemOffset += skipped;
      decoder.skipRemaining -= skipped;
      if (decoder.skipRemaining === 0) expect(decoder, Item.Magic, 4);
      continue;
    }
    const needed = decoder.itemLength - decoder.pendingLength;
    if (decoder.pendingLength === 0 && chunk.length - offset >= needed) {
      // The whole item is in this chunk: read it in place.
      readItem(decoder, chunk, offset, onData);
      offset += needed;
      continue;
    }
    const taken = Math.min(needed, chunk.length - offset);
    if (decoder.pending.length < decoder.itemLength) {
      const grown = new Uint8Array(Math.max(decoder.itemLength, 64));
      grown.set(decoder.pending.subarray(0, decoder.pendingLength));
      decoder.pending = grown;
    }
    decoder.pending.set(chunk.subarray(offset, offset + taken), decoder.pendingLength);
    decoder.pendingLength += taken;
    offset += taken;
    if (decoder.pendingLength === decoder.itemLength) {
      decoder.pendingLength = 0;
      readItem(decoder, decoder.pending, 0, onData);
    }
  }
}

/** Check that the input ended between frames. */
export function finishFrameDecoding(handle: FrameDecoder): void {
  const decoder = handle as unknown as DecoderState;
  const betweenFrames = decoder.pendingLength === 0
    && (decoder.item === Item.Magic || decoder.item === Item.LegacyBlockSize);
  if (!betweenFrames || decoder.framesSeen === 0) {
    fail('truncated', decoder.itemOffset + decoder.pendingLength, 'the input ends inside a frame');
  }
}

/** Read the current item, now whole in `bytes[position, position + itemLength)`. */
function readItem(decoder: DecoderState, bytes: Uint8Array, position: number, onData: (bytes: Uint8Array) => void): void {
  const itemOffset = decoder.itemOffset;
  decoder.itemOffset += decoder.itemLength;
  switch (decoder.item) {
    case Item.Magic: return readMagic(decoder, readUint32(bytes, position), itemOffset);
    case Item.DescriptorStart: {
      // Keep the two bytes: the descriptor is read once it is whole.
      const descriptor = new Uint8Array(Frame.MaximumDescriptor);
      descriptor[0] = bytes[position]!;
      descriptor[1] = bytes[position + 1]!;
      decoder.pending = descriptor;
      decoder.pendingLength = 2;
      decoder.itemOffset = itemOffset;
      return expect(decoder, Item.Descriptor, descriptorLength(bytes[position]!));
    }
    case Item.Descriptor: return startFrame(decoder, readDescriptor(bytes, position, itemOffset), itemOffset);
    case Item.BlockSize: return readBlockSize(decoder, readUint32(bytes, position), itemOffset);
    case Item.Block: return readBlock(decoder, bytes, position, itemOffset, onData);
    case Item.ContentChecksum: {
      if (readUint32(bytes, position) !== xxh32Digest(decoder.contentHash!) >>> 0) {
        fail('checksum-mismatch', itemOffset, 'the content checksum does not match');
      }
      return expect(decoder, Item.Magic, 4);
    }
    case Item.SkippableSize: {
      decoder.skipRemaining = readUint32(bytes, position);
      return decoder.skipRemaining === 0 ? expect(decoder, Item.Magic, 4) : expect(decoder, Item.SkippableData, 0);
    }
    case Item.LegacyBlockSize: {
      const size = readUint32(bytes, position);
      // A legacy frame has no end mark: a size no block can have is the next frame's magic number.
      if (size > LEGACY_BLOCK_BOUND) return readMagic(decoder, size, itemOffset);
      decoder.blockLength = size;
      return expect(decoder, Item.LegacyBlock, size);
    }
    case Item.LegacyBlock: return readLegacyBlock(decoder, bytes, position, itemOffset, onData);
    case Item.SkippableData: return; // handled in decodeFrameChunk
  }
}

function readMagic(decoder: DecoderState, magic: number, itemOffset: number): void {
  if (magic === Frame.Magic) return expect(decoder, Item.DescriptorStart, 2);
  if (((magic & Frame.SkippableMagicMask) >>> 0) === Frame.SkippableMagic) {
    decoder.framesSeen++;
    return expect(decoder, Item.SkippableSize, 4);
  }
  if (magic === Frame.LegacyMagic) {
    decoder.framesSeen++;
    decoder.header = undefined;
    return expect(decoder, Item.LegacyBlockSize, 4);
  }
  fail('invalid-header', itemOffset, `0x${magic.toString(16).padStart(8, '0')} is not the magic number of an LZ4 frame`);
}

function startFrame(decoder: DecoderState, header: FrameHeader, descriptorOffset: number): void {
  decoder.framesSeen++;
  decoder.header = header;
  decoder.contentHash = header.contentChecksum ? xxh32Create() : undefined;
  decoder.frameLength = 0;
  decoder.historyLength = 0;
  if (header.contentSize !== undefined && decoder.totalLength + header.contentSize > decoder.maxSize) {
    fail('output-limit', descriptorOffset, `the frame declares ${header.contentSize} bytes, beyond maxSize (${decoder.maxSize} bytes)`);
  }
  expect(decoder, Item.BlockSize, 4);
}

function readBlockSize(decoder: DecoderState, field: number, itemOffset: number): void {
  const header = decoder.header!;
  if (field === 0) {
    // The end mark.
    if (header.contentSize !== undefined && header.contentSize !== decoder.frameLength) {
      fail('size-mismatch', itemOffset, `the frame declared ${header.contentSize} bytes of content but holds ${decoder.frameLength}`);
    }
    return header.contentChecksum ? expect(decoder, Item.ContentChecksum, 4) : expect(decoder, Item.Magic, 4);
  }
  const length = (field & ~Frame.UncompressedBit) >>> 0;
  if (length > header.blockSize) {
    fail('invalid-block-size', itemOffset, `a ${length}-byte block in a frame of ${header.blockSize}-byte blocks`);
  }
  decoder.blockLength = length;
  decoder.blockStored = field !== length;
  expect(decoder, Item.Block, length + (header.blockChecksum ? 4 : 0));
}

/** Make the window hold the history and `room` more bytes. */
function reserveWindow(decoder: DecoderState, room: number, historyLength: number): void {
  if (decoder.window.length >= historyLength + room) return;
  const grown = new Uint8Array(historyLength + room);
  grown.set(decoder.window.subarray(0, historyLength));
  decoder.window = grown;
}

function readBlock(decoder: DecoderState, bytes: Uint8Array, position: number, itemOffset: number, onData: (bytes: Uint8Array) => void): void {
  const header = decoder.header!;
  const dataEnd = position + decoder.blockLength;
  if (header.blockChecksum && readUint32(bytes, dataEnd) !== xxh32(bytes.subarray(position, dataEnd)) >>> 0) {
    fail('checksum-mismatch', itemOffset + decoder.blockLength, 'a block checksum does not match');
  }
  const content = decoder.blockStored
    ? storedContent(decoder, bytes.subarray(position, dataEnd), header.independentBlocks)
    : blockContent(decoder, bytes, position, dataEnd, header.independentBlocks, header.blockSize, itemOffset);
  countContent(decoder, content.length, itemOffset);
  if (decoder.contentHash !== undefined) decoder.contentHash = xxh32Update(decoder.contentHash, content);
  onData(content);
  expect(decoder, Item.BlockSize, 4);
}

function readLegacyBlock(decoder: DecoderState, bytes: Uint8Array, position: number, itemOffset: number, onData: (bytes: Uint8Array) => void): void {
  const content = blockContent(decoder, bytes, position, position + decoder.blockLength, true, Frame.LegacyBlockSize, itemOffset);
  countContent(decoder, content.length, itemOffset);
  onData(content);
  expect(decoder, Item.LegacyBlockSize, 4);
}

/** A block stored uncompressed: a copy, also kept as history for a linked frame. */
function storedContent(decoder: DecoderState, data: Uint8Array, independent: boolean): Uint8Array {
  if (!independent) {
    reserveWindow(decoder, data.length, decoder.historyLength);
    decoder.window.set(data, decoder.historyLength);
    keepHistory(decoder, decoder.historyLength + data.length);
  }
  return data.slice();
}

/** Compressed blocks below this size are decoded without the window. */
const SMALL_BLOCK = 65536;

/**
 * Decode the compressed block in `bytes[start, end)`, which may decode to at
 * most `blockSize` bytes, to new memory of exactly its content's size.
 *
 * A small independent block is measured (a pass that copies nothing) and
 * decoded straight into its own memory. Larger blocks, and every linked block,
 * are decoded into the window after the history and copied out; the window
 * grows only as far as the blocks need, so a short frame that declares 4 MiB
 * blocks never costs 4 MiB. Errors are given at their offset in the input.
 */
function blockContent(
  decoder: DecoderState, bytes: Uint8Array, start: number, end: number,
  independent: boolean, blockSize: number, blockOffset: number,
): Uint8Array {
  try {
    if (independent && end - start < SMALL_BLOCK) return decodeOwned(bytes, start, end, measure(bytes, start, end, blockSize));
    const historyLength = independent ? 0 : decoder.historyLength;
    // The content may not pass the frame's block size, however large an
    // earlier frame with bigger blocks left the window.
    const contentLimit = historyLength + blockSize;
    if (decoder.window.length < contentLimit) {
      const size = measure(bytes, start, end, blockSize, historyLength);
      const room = decoder.window.length - historyLength;
      if (size > room) reserveWindow(decoder, Math.max(size, Math.min(blockSize, 2 * room)), historyLength);
    }
    const window = decoder.window;
    const contentEnd = decodeInto(bytes, start, end, window, viewOf(window), historyLength, Math.min(window.length, contentLimit), 0, 'capacity');
    const content = window.slice(historyLength, contentEnd);
    if (!independent) keepHistory(decoder, contentEnd);
    return content;
  } catch (error) {
    if (!(error instanceof Lz4Error)) throw error;
    const offset = blockOffset + Math.min(error.offset, end) - start;
    if (error.code === 'output-limit' || error.code === 'capacity') {
      fail('invalid-block-size', offset, `a block decodes to more than the frame's ${blockSize}-byte block size`);
    }
    throw new Lz4Error(error.code, offset, error.message);
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function countContent(decoder: DecoderState, length: number, itemOffset: number): void {
  decoder.frameLength += length;
  decoder.totalLength += length;
  if (decoder.totalLength > decoder.maxSize) {
    fail('output-limit', itemOffset, `the input decodes to more than maxSize (${decoder.maxSize} bytes)`);
  }
}

/** Keep the last 64 KiB of content at the front of the window, for the next linked block. */
function keepHistory(decoder: DecoderState, end: number): void {
  const kept = Math.min(end, Frame.HistorySize);
  decoder.window.copyWithin(0, end - kept, end);
  decoder.historyLength = kept;
}

/** Decompress a whole input of one or more LZ4 frames (and skippable or legacy
 * frames) to new memory of exactly its content's size. */
export function decompressFrame(input: Uint8Array, options: FrameDecoderOptions = {}): Uint8Array {
  checkBytes(input, 'input');
  const decoder = createFrameDecoder({ maxSize: options.maxSize ?? DEFAULT_MAX_SIZE });
  const pieces: Uint8Array[] = [];
  decodeFrameChunk(decoder, input, piece => pieces.push(piece));
  finishFrameDecoding(decoder);
  if (pieces.length === 1) return pieces[0]!;
  const output = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let position = 0;
  for (const piece of pieces) {
    output.set(piece, position);
    position += piece.length;
  }
  return output;
}
