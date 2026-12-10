import { Block } from './constants.js';
import { compressBound, compressIndependent } from './compress.js';
import { decodeIntoDestination, decodeOwned, measure } from './decompress.js';
import { fail, Lz4Error } from './error.js';
import type { Result } from './error.js';

export interface DecompressOptions {
  /** The exact decompressed size, when the caller knows it (from a header,
   * say). The output is allocated once at this size, and a block that decodes
   * to any other size is a `size-mismatch` error. */
  readonly size?: number;
  /** The most bytes the block may decode to (default 256 MiB). A block that
   * would decode to more is refused with `output-limit` before anything is
   * allocated. Also caps `size`. */
  readonly maxSize?: number;
}

/** 256 MiB: a raw block carries no size, so without a limit a 1 MiB block
 * could ask for 255 MiB of output. Raise it for larger blocks. */
export const DEFAULT_MAX_SIZE = 256 * 1024 * 1024;

export function checkBytes(value: unknown, name: string): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array)) fail('invalid-argument', 0, `${name} must be a Uint8Array`);
}

function checkOffset(destination: Uint8Array, offset: number): void {
  if (!Number.isInteger(offset) || offset < 0 || offset > destination.length) {
    fail('invalid-argument', 0, `destination offset ${offset} is outside the destination (${destination.length} bytes)`);
  }
}

function checkInputLength(input: Uint8Array): void {
  if (input.length > Block.MaximumInput) {
    fail('invalid-argument', 0, `the input (${input.length} bytes) is larger than an LZ4 block can be (${Block.MaximumInput} bytes)`);
  }
}

export function limitOf(options: DecompressOptions | undefined): number {
  const maxSize = options?.maxSize ?? DEFAULT_MAX_SIZE;
  if (!Number.isInteger(maxSize) || maxSize < 0) fail('invalid-argument', 0, `maxSize must be a non-negative integer, not ${maxSize}`);
  return maxSize;
}

/*
 * Owned output goes through staging memory: compress into a buffer of the
 * worst-case size, then copy out exactly the bytes used. One output
 * allocation per call. (In V8 a typed array over 64 bytes is a separate
 * off-heap allocation costing about half a microsecond, so the number of
 * allocations, not their size, dominates small messages.) Staging holds no
 * data between calls, and is kept up to STAGING_LIMIT.
 */
const STAGING_LIMIT = compressBound(1 << 20) + 4; // a 1 MiB input, with room for a size prefix
let staging = new Uint8Array(0);

/** Run `write` on a buffer of at least `bound` bytes and return a copy of
 * what it wrote, `buffer[0, end)`: exactly sized new memory. */
export function staged(bound: number, write: (buffer: Uint8Array) => number): Uint8Array {
  if (bound > STAGING_LIMIT) {
    const buffer = new Uint8Array(bound);
    return buffer.slice(0, write(buffer));
  }
  if (staging.length < bound) staging = new Uint8Array(Math.max(bound, 2 * staging.length, 1024));
  return staging.slice(0, write(staging));
}

/** Compress `input` to exactly sized new memory, after `headerLength` bytes
 * the caller fills in (zero for a plain block). */
export function compressOwned(input: Uint8Array, headerLength: number): Uint8Array {
  checkBytes(input, 'input');
  checkInputLength(input);
  const bound = headerLength + compressBound(input.length);
  return staged(bound, buffer => compressIndependent(input, buffer, headerLength, bound));
}

/** Compress `input` to a new LZ4 block of exactly the compressed size. */
export function compressBlock(input: Uint8Array): Uint8Array {
  return compressOwned(input, 0);
}

/**
 * Compress `input` as one LZ4 block into `destination` from `destinationOffset`,
 * and return the offset after it. With `compressBound(input.length)` bytes of
 * room this never fails. With less it may: a `capacity` error, after which
 * the bytes from `destinationOffset` on are unspecified.
 */
export function compressBlockInto(input: Uint8Array, destination: Uint8Array, destinationOffset = 0): number {
  checkBytes(input, 'input');
  checkBytes(destination, 'destination');
  checkOffset(destination, destinationOffset);
  checkInputLength(input);
  return compressIndependent(input, destination, destinationOffset, destination.length);
}

/**
 * Decompress an LZ4 block to new memory of exactly the decompressed size.
 *
 * A raw block does not record its decompressed size. Given `size`, the output
 * is allocated at that size directly. Otherwise the block is first walked
 * without copying to find the size (and validate it), so the output is still
 * allocated once and exactly.
 */
export function decompressBlock(block: Uint8Array, options?: DecompressOptions): Uint8Array {
  checkBytes(block, 'block');
  const maxSize = limitOf(options);
  const size = options?.size;
  if (size !== undefined) {
    if (!Number.isInteger(size) || size < 0) fail('invalid-argument', 0, `size must be a non-negative integer, not ${size}`);
    if (size > maxSize) fail('output-limit', 0, `the declared size (${size} bytes) is larger than maxSize (${maxSize} bytes)`);
    return decodeOwned(block, 0, block.length, size);
  }
  return decodeOwned(block, 0, block.length, measure(block, 0, block.length, maxSize));
}

/**
 * Decompress an LZ4 block into `destination` from `destinationOffset`, and
 * return the offset after the decompressed bytes. Matches may not reach
 * before `destinationOffset`. A block that does not fit is a `capacity` error,
 * after which the bytes from `destinationOffset` on are unspecified.
 */
export function decompressBlockInto(block: Uint8Array, destination: Uint8Array, destinationOffset = 0): number {
  checkBytes(block, 'block');
  checkBytes(destination, 'destination');
  checkOffset(destination, destinationOffset);
  return decodeIntoDestination(block, destination, destinationOffset);
}

/** The number of bytes a block decompresses to, found without decompressing
 * it, after checking that it is well formed (`output-limit` past `maxSize`). */
export function decompressedSize(block: Uint8Array, maxSize = DEFAULT_MAX_SIZE): number {
  checkBytes(block, 'block');
  return measure(block, 0, block.length, limitOf({ maxSize }));
}

/** `decompressBlock` returning a result instead of throwing. Errors other
 * than an `Lz4Error` (a bug, or running out of memory) still throw. */
export function tryDecompressBlock(block: Uint8Array, options?: DecompressOptions): Result<Uint8Array> {
  try {
    return { ok: true, value: decompressBlock(block, options) };
  } catch (error) {
    if (error instanceof Lz4Error) return { ok: false, error };
    throw error;
  }
}

export { compressBound };
