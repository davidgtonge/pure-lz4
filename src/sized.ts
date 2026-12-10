import { compressOwned, limitOf, checkBytes, type DecompressOptions } from './block.js';
import { decodeOwned } from './decompress.js';
import { fail } from './error.js';

/*
 * The size-prefixed block: the decompressed size as four little-endian bytes,
 * then one LZ4 block. Not part of the LZ4 specification, but the common way to
 * store a block on its own: lz4_flex's `compress_prepend_size`, lz4-napi's and
 * lz4-wasm's `compress`, and python-lz4's `lz4.block.compress` (store_size,
 * its default) all write exactly this.
 */
const PREFIX = 4;

/** Compress `input` to a size-prefixed block. */
export function compressWithSize(input: Uint8Array): Uint8Array {
  const output = compressOwned(input, PREFIX);
  const length = input.length;
  output[0] = length & 0xff;
  output[1] = (length >>> 8) & 0xff;
  output[2] = (length >>> 16) & 0xff;
  output[3] = length >>> 24;
  return output;
}

/** Decompress a size-prefixed block. The prefix is untrusted: a size above
 * `maxSize` (default 256 MiB) is refused before allocating, and a block that
 * decodes to any other size than its prefix says is a `size-mismatch`. */
export function decompressWithSize(bytes: Uint8Array, options?: Pick<DecompressOptions, 'maxSize'>): Uint8Array {
  checkBytes(bytes, 'bytes');
  if (bytes.length < PREFIX) fail('truncated', bytes.length, 'a size-prefixed block needs at least four bytes of size');
  const maxSize = limitOf(options);
  const size = (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0;
  if (size > maxSize) fail('output-limit', 0, `the size prefix (${size} bytes) is larger than maxSize (${maxSize} bytes)`);
  return decodeOwned(bytes, PREFIX, bytes.length, size);
}
