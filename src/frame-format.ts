import { xxh32 } from 'pure-xxhash';
import { fail } from './error.js';

/*
 * The LZ4 frame format (https://github.com/lz4/lz4/blob/dev/doc/lz4_Frame_format.md),
 * what the lz4 tool reads and writes:
 *
 *   magic number (4)  frame descriptor (3–15)  blocks…  end mark (4)  [content checksum (4)]
 *
 * The descriptor is a flag byte, a block-size byte, an optional 8-byte content
 * size, an optional 4-byte dictionary ID, and a header checksum byte. Each block
 * is a 4-byte size (its high bit set when the block is stored uncompressed),
 * the block, and an optional 4-byte checksum of the stored bytes. Every number
 * is little-endian and every checksum is XXH32 with seed 0.
 */
export const enum Frame {
  Magic = 0x184d2204,
  /** Skippable frames use the sixteen magic numbers from here: 0x184D2A50–5F. */
  SkippableMagic = 0x184d2a50,
  SkippableMagicMask = 0xfffffff0,
  /** The legacy format (lz4 -l): blocks of 8 MiB with a 4-byte size, nothing else. */
  LegacyMagic = 0x184c2102,
  LegacyBlockSize = 8 << 20,
  /** A block size with this bit set is a block stored uncompressed. */
  UncompressedBit = 0x80000000,
  /** Matches in a linked block reach at most this far into earlier blocks. */
  HistorySize = 65536,
  /** The descriptor's minimum and maximum lengths, header checksum included. */
  MinimumDescriptor = 3,
  MaximumDescriptor = 15,
}

/** The bits of the descriptor's flag byte. */
export const enum Flag {
  Version = 0x40, // bits 7–6: always 01
  VersionMask = 0xc0,
  IndependentBlocks = 0x20,
  BlockChecksum = 0x10,
  ContentSize = 0x08,
  ContentChecksum = 0x04,
  Reserved = 0x02,
  DictionaryId = 0x01,
}

/** The block maximum sizes a frame can declare, by their code (4–7) in the block-size byte. */
export type BlockSize = 65536 | 262144 | 1048576 | 4194304;
const BLOCK_SIZES: readonly BlockSize[] = [65536, 262144, 1048576, 4194304];

export interface FrameHeader {
  readonly blockSize: BlockSize;
  readonly independentBlocks: boolean;
  readonly blockChecksum: boolean;
  readonly contentChecksum: boolean;
  /** The declared decompressed size of the frame, if it has one. */
  readonly contentSize: number | undefined;
}

export function readUint32(bytes: Uint8Array, position: number): number {
  return (bytes[position]! | (bytes[position + 1]! << 8) | (bytes[position + 2]! << 16) | (bytes[position + 3]! << 24)) >>> 0;
}

export function writeUint32(bytes: Uint8Array, position: number, value: number): void {
  bytes[position] = value & 0xff;
  bytes[position + 1] = (value >>> 8) & 0xff;
  bytes[position + 2] = (value >>> 16) & 0xff;
  bytes[position + 3] = value >>> 24;
}

/** The length of the descriptor whose flag byte is `flags`. */
export function descriptorLength(flags: number): number {
  return Frame.MinimumDescriptor + (flags & Flag.ContentSize ? 8 : 0) + (flags & Flag.DictionaryId ? 4 : 0);
}

/** The header checksum: the second byte of the XXH32 of the descriptor before it. */
function headerChecksum(descriptor: Uint8Array): number {
  return (xxh32(descriptor) >>> 8) & 0xff;
}

/**
 * Read the descriptor in `bytes[position, position + descriptorLength(flags))`.
 * `streamOffset` is where `position` is in the whole input, for errors.
 */
export function readDescriptor(bytes: Uint8Array, position: number, streamOffset: number): FrameHeader {
  const flags = bytes[position]!;
  const blockByte = bytes[position + 1]!;
  if ((flags & Flag.VersionMask) !== Flag.Version) {
    fail('invalid-header', streamOffset, `frame version ${flags >>> 6} is not 1`);
  }
  if (flags & Flag.Reserved || blockByte & 0x8f) fail('invalid-header', streamOffset, 'reserved bits of the frame descriptor are set');
  const sizeCode = blockByte >>> 4;
  if (sizeCode < 4) fail('invalid-header', streamOffset + 1, `block size code ${sizeCode} is not 4–7`);
  if (flags & Flag.DictionaryId) fail('unsupported', streamOffset, 'frames that need a dictionary are not supported yet');
  const length = descriptorLength(flags);
  const expected = headerChecksum(bytes.subarray(position, position + length - 1));
  if (bytes[position + length - 1] !== expected) {
    fail('checksum-mismatch', streamOffset + length - 1, 'the frame header checksum does not match');
  }
  let contentSize: number | undefined;
  if (flags & Flag.ContentSize) {
    const low = readUint32(bytes, position + 2);
    const high = readUint32(bytes, position + 6);
    if (high > 0x1fffff) fail('unsupported', streamOffset + 2, 'the declared content size is beyond 2^53 bytes');
    contentSize = high * 0x100000000 + low;
  }
  return {
    blockSize: BLOCK_SIZES[sizeCode - 4]!,
    independentBlocks: (flags & Flag.IndependentBlocks) !== 0,
    blockChecksum: (flags & Flag.BlockChecksum) !== 0,
    contentChecksum: (flags & Flag.ContentChecksum) !== 0,
    contentSize,
  };
}

/** The magic number and descriptor for `header`, at most 19 bytes, written at
 * `position`; returns the position after them. */
export function writeHeader(output: Uint8Array, position: number, header: FrameHeader): number {
  writeUint32(output, position, Frame.Magic);
  const descriptorStart = position + 4;
  output[descriptorStart] = Flag.Version
    | (header.independentBlocks ? Flag.IndependentBlocks : 0)
    | (header.blockChecksum ? Flag.BlockChecksum : 0)
    | (header.contentSize !== undefined ? Flag.ContentSize : 0)
    | (header.contentChecksum ? Flag.ContentChecksum : 0);
  output[descriptorStart + 1] = (BLOCK_SIZES.indexOf(header.blockSize) + 4) << 4;
  let end = descriptorStart + 2;
  if (header.contentSize !== undefined) {
    writeUint32(output, end, header.contentSize >>> 0);
    writeUint32(output, end + 4, Math.floor(header.contentSize / 0x100000000));
    end += 8;
  }
  output[end] = headerChecksum(output.subarray(descriptorStart, end));
  return end + 1;
}

/** A valid block size, or an `invalid-argument` error. */
export function checkBlockSize(value: number): BlockSize {
  if (!BLOCK_SIZES.includes(value as BlockSize)) {
    fail('invalid-argument', 0, `blockSize must be 65536, 262144, 1048576 or 4194304, not ${value}`);
  }
  return value as BlockSize;
}
