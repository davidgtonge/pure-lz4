import { xxh32, xxh32Create, xxh32Digest, xxh32Update } from 'pure-xxhash';
import type { Xxh32State } from 'pure-xxhash';
import { checkBytes, staged } from './block.js';
import { compressBound, compressIndependent, compressInto, createMatchTable } from './compress.js';
import type { MatchTable } from './compress.js';
import { fail } from './error.js';
import { checkBlockSize, Frame, writeHeader, writeUint32 } from './frame-format.js';
import type { BlockSize, FrameHeader } from './frame-format.js';

export interface FrameOptions {
  /** The most input each block holds: 65536, 262144, 1048576 or 4194304
   * (the default, as the lz4 tool). Larger blocks compress a little better;
   * a decoder needs up to this much memory per frame. `compressFrame`, which
   * knows the input's size, uses the smallest of these that holds it when
   * that is smaller, as the lz4 tool does. */
  readonly blockSize?: BlockSize;
  /** Let matches reach into the previous 64 KiB of earlier blocks (lz4 -BD).
   * Compresses small blocks better; the blocks can then only be decoded in
   * order. Default false, as the lz4 tool. */
  readonly linkedBlocks?: boolean;
  /** An XXH32 checksum after each block. Default false, as the lz4 tool. */
  readonly blockChecksum?: boolean;
  /** An XXH32 checksum of all the content, after the last block. Default true, as the lz4 tool. */
  readonly contentChecksum?: boolean;
}

export interface CompressFrameOptions extends FrameOptions {
  /** Record the input's size in the header. Default false, as the lz4 tool. */
  readonly contentSize?: boolean;
}

export interface FrameEncoderOptions extends FrameOptions {
  /** The size of the content to come, recorded in the header; finishing with
   * any other amount is a `size-mismatch` error. */
  readonly contentSize?: number;
}

/** What writing a frame's blocks needs to carry from one block to the next. */
interface BlockWriter {
  readonly header: FrameHeader;
  /** A linked frame's own match table, which keeps its history's positions. */
  readonly table: MatchTable | undefined;
  /** For a linked frame, where `table`'s stamps start: moved by as much as the window slides. */
  stampBase: number;
  contentHash: Xxh32State | undefined;
  contentLength: number;
}

const STAMP_LIMIT = 0x7fffffff;
/** The block size field, the block's worst case and its checksum. */
const blockBound = (blockSize: number): number => 4 + compressBound(blockSize) + 4;
/** The header, at most 19 bytes, or the end mark and content checksum, 8. */
const FRAME_OVERHEAD = 19 + 8;

function headerOf(options: FrameOptions, contentSize: number | undefined): FrameHeader {
  if (contentSize !== undefined && (!Number.isSafeInteger(contentSize) || contentSize < 0)) {
    fail('invalid-argument', 0, `contentSize must be a non-negative integer, not ${contentSize}`);
  }
  return {
    blockSize: checkBlockSize(options.blockSize ?? 4194304),
    independentBlocks: !(options.linkedBlocks ?? false),
    blockChecksum: options.blockChecksum ?? false,
    contentChecksum: options.contentChecksum ?? true,
    contentSize,
  };
}

function createBlockWriter(header: FrameHeader): BlockWriter {
  return {
    header,
    table: header.independentBlocks ? undefined : createMatchTable(),
    stampBase: 0,
    contentHash: header.contentChecksum ? xxh32Create() : undefined,
    contentLength: 0,
  };
}

/**
 * Write one block: `source[historyLength, end)` is its content, and for a
 * linked frame `source[0, historyLength)` the end of the content before it.
 * Writes the size field, the block (stored as is when compressing does not
 * make it smaller, as the reference does) and its checksum at `position`;
 * returns the position after them.
 */
function writeBlock(writer: BlockWriter, source: Uint8Array, historyLength: number, output: Uint8Array, position: number): number {
  const content = source.subarray(historyLength);
  const dataStart = position + 4;
  const dataBound = dataStart + compressBound(content.length);
  let dataEnd: number;
  if (writer.table === undefined) {
    dataEnd = compressIndependent(content, output, dataStart, dataBound);
  } else {
    if (writer.stampBase + source.length > STAMP_LIMIT) {
      writer.table.entries.fill(0); // forgets the history's positions for one block
      writer.stampBase = 0;
    }
    dataEnd = compressInto(writer.table, writer.stampBase, source, historyLength, output, dataStart, dataBound);
  }
  if (dataEnd - dataStart >= content.length) {
    output.set(content, dataStart);
    dataEnd = dataStart + content.length;
    writeUint32(output, position, (content.length | Frame.UncompressedBit) >>> 0);
  } else {
    writeUint32(output, position, dataEnd - dataStart);
  }
  if (writer.header.blockChecksum) {
    writeUint32(output, dataEnd, xxh32(output.subarray(dataStart, dataEnd)) >>> 0);
    dataEnd += 4;
  }
  if (writer.contentHash !== undefined) writer.contentHash = xxh32Update(writer.contentHash, content);
  writer.contentLength += content.length;
  return dataEnd;
}

/** The end mark and, if the frame has one, the content checksum `digest`. */
function writeEnd(writer: BlockWriter, output: Uint8Array, position: number, digest: number | undefined): number {
  const declared = writer.header.contentSize;
  if (declared !== undefined && declared !== writer.contentLength) {
    fail('size-mismatch', writer.contentLength, `the frame declared ${declared} bytes of content but was given ${writer.contentLength}`);
  }
  writeUint32(output, position, 0);
  if (digest === undefined) return position + 4;
  writeUint32(output, position + 4, digest >>> 0);
  return position + 8;
}

/** Compress `input` to one LZ4 frame, which the lz4 tool and every other
 * frame decoder reads. */
export function compressFrame(input: Uint8Array, options: CompressFrameOptions = {}): Uint8Array {
  checkBytes(input, 'input');
  // As the reference does for an input of known size: the smallest block size
  // that holds it, up to the one asked for. A decoder then needs no more memory
  // than the input takes.
  const requested = checkBlockSize(options.blockSize ?? 4194304);
  const fitting = ([65536, 262144, 1048576, 4194304] as const).find(size => size >= input.length || size === requested)!;
  const header = headerOf({ ...options, blockSize: Math.min(fitting, requested) as BlockSize }, options.contentSize ? input.length : undefined);
  const writer = createBlockWriter(header);
  // The whole input is here, so its checksum is one call, not one per block.
  writer.contentHash = undefined;
  const blockSize = header.blockSize;
  const lastBlockLength = input.length % blockSize || blockSize;
  const bound = FRAME_OVERHEAD + Math.floor(input.length / blockSize) * blockBound(blockSize) + blockBound(lastBlockLength);
  return staged(bound, output => {
    let position = writeHeader(output, 0, header);
    let sourceStart = 0;
    for (let blockStart = 0; blockStart < input.length; blockStart += blockSize) {
      const blockEnd = Math.min(blockStart + blockSize, input.length);
      if (header.independentBlocks) {
        position = writeBlock(writer, input.subarray(blockStart, blockEnd), 0, output, position);
      } else {
        // The source starts up to 64 KiB before the block, and the table's
        // stamps move with it.
        const nextSourceStart = Math.max(0, blockStart - Frame.HistorySize);
        writer.stampBase += nextSourceStart - sourceStart;
        sourceStart = nextSourceStart;
        position = writeBlock(writer, input.subarray(sourceStart, blockEnd), blockStart - sourceStart, output, position);
      }
    }
    return writeEnd(writer, output, position, header.contentChecksum ? xxh32(input) : undefined);
  });
}

/*
 * The incremental encoder: content in pieces of any size, frame bytes out.
 * Its state is explicit, and changed only by the functions below. Content is
 * gathered into blocks of the frame's block size; for a linked frame the last
 * 64 KiB of earlier content stays in front of the block being gathered.
 */
declare const opaque: unique symbol;
/** An incremental encoder's state, changed only by the functions here. Its fields are private. */
export interface FrameEncoder { readonly [opaque]: 'FrameEncoder' }

interface EncoderState {
  readonly writer: BlockWriter;
  /** The history (linked frames), then the content gathered for the next block. */
  pending: Uint8Array;
  historyLength: number;
  pendingEnd: number;
  /** Where each finished block is written before being handed out. */
  output: Uint8Array;
  headerWritten: boolean;
  finished: boolean;
}

export function createFrameEncoder(options: FrameEncoderOptions = {}): FrameEncoder {
  const state: EncoderState = {
    writer: createBlockWriter(headerOf(options, options.contentSize)),
    pending: new Uint8Array(0),
    historyLength: 0,
    pendingEnd: 0,
    output: new Uint8Array(0),
    headerWritten: false,
    finished: false,
  };
  return state as unknown as FrameEncoder;
}

/** Room for `length` more bytes of output; returns where to write them. */
function outputFor(encoder: EncoderState, length: number): number {
  const headerLength = encoder.headerWritten ? 0 : 19;
  if (encoder.output.length < headerLength + length) encoder.output = new Uint8Array(headerLength + length);
  if (encoder.headerWritten) return 0;
  encoder.headerWritten = true;
  return writeHeader(encoder.output, 0, encoder.writer.header);
}

/** Compress the gathered block and hand out its bytes (preceded by the header,
 * the first time). Each piece handed out is new memory the caller owns. */
function flushBlock(encoder: EncoderState, onData: (bytes: Uint8Array) => void): void {
  const { writer, historyLength, pendingEnd } = encoder;
  const position = outputFor(encoder, blockBound(pendingEnd - historyLength));
  const end = writeBlock(writer, encoder.pending.subarray(0, pendingEnd), historyLength, encoder.output, position);
  onData(encoder.output.slice(0, end));
  if (writer.header.independentBlocks) {
    encoder.pendingEnd = 0;
    return;
  }
  // Keep the last 64 KiB as the next block's history.
  const kept = Math.min(pendingEnd, Frame.HistorySize);
  const shift = pendingEnd - kept;
  encoder.pending.copyWithin(0, shift, pendingEnd);
  writer.stampBase += shift;
  encoder.historyLength = kept;
  encoder.pendingEnd = kept;
}

/** Room in `pending` for `length` more bytes, growing it (up to the history
 * and one block) only as far as the content so far needs. */
function reservePending(encoder: EncoderState, length: number): void {
  const needed = encoder.pendingEnd + length;
  if (encoder.pending.length >= needed) return;
  const limit = encoder.writer.header.blockSize + (encoder.writer.header.independentBlocks ? 0 : Frame.HistorySize);
  const grown = new Uint8Array(Math.min(limit, Math.max(needed, 2 * encoder.pending.length, 65536)));
  grown.set(encoder.pending.subarray(0, encoder.pendingEnd));
  encoder.pending = grown;
}

/** Add `chunk` to the frame, handing out the bytes of every block it completes. */
export function encodeFrameChunk(handle: FrameEncoder, chunk: Uint8Array, onData: (bytes: Uint8Array) => void): void {
  const encoder = handle as unknown as EncoderState;
  checkBytes(chunk, 'chunk');
  if (encoder.finished) fail('invalid-argument', 0, 'the frame is already finished');
  const blockSize = encoder.writer.header.blockSize;
  let offset = 0;
  while (offset < chunk.length) {
    const gathered = encoder.pendingEnd - encoder.historyLength;
    if (gathered === 0 && encoder.writer.header.independentBlocks && chunk.length - offset >= blockSize) {
      // A whole block in the chunk: compress it from there, without copying.
      const position = outputFor(encoder, blockBound(blockSize));
      const end = writeBlock(encoder.writer, chunk.subarray(offset, offset + blockSize), 0, encoder.output, position);
      onData(encoder.output.slice(0, end));
      offset += blockSize;
      continue;
    }
    const taken = Math.min(blockSize - gathered, chunk.length - offset);
    reservePending(encoder, taken);
    encoder.pending.set(chunk.subarray(offset, offset + taken), encoder.pendingEnd);
    encoder.pendingEnd += taken;
    offset += taken;
    if (encoder.pendingEnd - encoder.historyLength === blockSize) flushBlock(encoder, onData);
  }
}

/** End the frame: hand out the last block, the end mark and the content checksum. */
export function finishFrame(handle: FrameEncoder, onData: (bytes: Uint8Array) => void): void {
  const encoder = handle as unknown as EncoderState;
  if (encoder.finished) fail('invalid-argument', 0, 'the frame is already finished');
  encoder.finished = true;
  const gathered = encoder.pendingEnd - encoder.historyLength;
  const position = outputFor(encoder, (gathered > 0 ? blockBound(gathered) : 0) + 8);
  let end = gathered > 0
    ? writeBlock(encoder.writer, encoder.pending.subarray(0, encoder.pendingEnd), encoder.historyLength, encoder.output, position)
    : position;
  const contentHash = encoder.writer.contentHash;
  end = writeEnd(encoder.writer, encoder.output, end, contentHash === undefined ? undefined : xxh32Digest(contentHash));
  onData(encoder.output.slice(0, end));
  encoder.pending = new Uint8Array(0);
  encoder.output = new Uint8Array(0);
}
