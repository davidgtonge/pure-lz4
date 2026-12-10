export type ErrorCode =
  /** The block ends in the middle of a sequence. */
  | 'truncated'
  /** A match offset is zero, or reaches back before the start of the output window. */
  | 'invalid-offset'
  /** The output does not fit in the destination supplied. */
  | 'capacity'
  /** The output would exceed the `maxSize` limit (a decompression bomb, or a wrong limit). */
  | 'output-limit'
  /** The block decodes to a different number of bytes than was declared. */
  | 'size-mismatch'
  /** An argument has the wrong type or an out-of-range value. */
  | 'invalid-argument'
  /** Not an LZ4 frame: an unknown magic number, or a descriptor with a wrong version, reserved bits or block size. */
  | 'invalid-header'
  /** A frame block's stored size, or the size it decodes to, is beyond the frame's block size. */
  | 'invalid-block-size'
  /** A header, block or content checksum does not match. */
  | 'checksum-mismatch'
  /** A valid frame that uses a feature not supported yet: dictionaries, or a content size beyond 2^53. */
  | 'unsupported';

/** Every failure is one of these, with the byte offset in the input where it
 * was found. Construction is cold-path only: the hot loops never allocate a
 * result object per sequence. */
export class Lz4Error extends Error {
  constructor(readonly code: ErrorCode, readonly offset: number, message: string) {
    super(message);
    this.name = 'Lz4Error';
  }
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Lz4Error };

export function fail(code: ErrorCode, offset: number, message: string): never {
  throw new Lz4Error(code, offset, message);
}
