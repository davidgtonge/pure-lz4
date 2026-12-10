import { Block } from './constants.js';
import { fail } from './error.js';

/*
 * A block is a series of sequences. Each starts with a token byte: its high
 * four bits count the literals that follow, its low four bits the match
 * length less four. A field of 15 continues in extension bytes, each adding
 * up to 255. After the literals come a two-byte little-endian offset and the
 * match: copy that many bytes from that far back in the output, overlapping
 * itself when the offset is shorter than the match. The last sequence has
 * literals only and ends the block.
 *
 * Every read and every write is checked: a hostile block can claim lengths
 * beyond its end or the destination, or offsets before the start of the
 * output, and each of those is an Lz4Error with the offset of the byte that
 * claimed it, never an out-of-bounds read or write.
 */

function truncated(position: number): never {
  return fail('truncated', position, `the block ends inside a sequence at offset ${position}`);
}

/** Runs at least this long are copied with `set`/`copyWithin`; shorter ones
 * byte by byte, which costs less than the call and the subarray. */
const BULK_COPY = 32;

/**
 * Decode the block in `block[blockStart, blockEnd)` into `output` from
 * `outputStart`, writing no further than `outputEnd`. Matches may reach back
 * as far as `windowStart`, which is `outputStart` for an independent block.
 * Returns the position after the decoded bytes; running out of room is a
 * `limitCode` error.
 *
 * `outputView` is a DataView over exactly `output`'s bytes, for copying
 * matches four bytes at a time: about three times faster than byte by byte
 * for the 8–32-byte matches that dominate real data. The caller must not
 * make one over an output of 64 bytes or less, which V8 keeps on its heap
 * until a view of its buffer forces it off, at about 900 ns (see
 * `viewOf`).
 */
export function decodeInto(
  block: Uint8Array, blockStart: number, blockEnd: number,
  output: Uint8Array, outputView: DataView, outputStart: number, outputEnd: number, windowStart: number,
  limitCode: 'capacity' | 'size-mismatch',
): number {
  let position = blockStart;
  let outputPosition = outputStart;
  for (;;) {
    if (position >= blockEnd) truncated(position);
    const tokenPosition = position;
    const token = block[position++]!;

    // Literals.
    let literalLength = token >>> 4;
    if (literalLength === Block.LengthFieldMaximum) {
      let extension: number;
      do {
        if (position >= blockEnd) truncated(position);
        extension = block[position++]!;
        literalLength += extension;
      } while (extension === Block.ExtensionByteMaximum);
    }
    if (literalLength > blockEnd - position) truncated(tokenPosition);
    if (literalLength > outputEnd - outputPosition) outputFull(limitCode, tokenPosition, outputEnd);
    if (literalLength >= BULK_COPY) {
      output.set(block.subarray(position, position + literalLength), outputPosition);
    } else {
      for (let index = 0; index < literalLength; index++) output[outputPosition + index] = block[position + index]!;
    }
    position += literalLength;
    outputPosition += literalLength;
    if (position === blockEnd) return outputPosition;

    // The match.
    if (position + 2 > blockEnd) truncated(position);
    const offset = block[position]! | (block[position + 1]! << 8);
    if (offset === 0 || offset > outputPosition - windowStart) {
      fail('invalid-offset', position, `match offset ${offset} at offset ${position} reaches before the start of the output`);
    }
    position += 2;
    let matchLength = token & Block.LengthFieldMaximum;
    if (matchLength === Block.LengthFieldMaximum) {
      let extension: number;
      do {
        if (position >= blockEnd) truncated(position);
        extension = block[position++]!;
        matchLength += extension;
      } while (extension === Block.ExtensionByteMaximum);
    }
    matchLength += Block.MinimumMatch;
    if (matchLength > outputEnd - outputPosition) outputFull(limitCode, tokenPosition, outputEnd);
    let source = outputPosition - offset;
    const matchEnd = outputPosition + matchLength;
    if (offset >= matchLength && matchLength >= BULK_COPY) {
      output.copyWithin(outputPosition, source, source + matchLength);
      outputPosition = matchEnd;
      continue;
    }
    if (offset >= 4) {
      // Four bytes at a time, which is right even when the match overlaps
      // itself, as the source is at least four bytes behind. The last four
      // bytes are copied as one more four-byte step ending exactly at the end,
      // rewriting a few bytes with the values they already have.
      for (; outputPosition + 4 < matchEnd; outputPosition += 4, source += 4) {
        outputView.setInt32(outputPosition, outputView.getInt32(source, true), true);
      }
      outputView.setInt32(matchEnd - 4, outputView.getInt32(matchEnd - offset - 4, true), true);
      outputPosition = matchEnd;
    } else {
      // A period of one to three bytes: a forward copy repeats it, as it
      // should. Copy one period's worth singly, then copy four bytes at a time
      // from a multiple of the period (4 or 6) behind, which holds the same bytes.
      const stride = offset === 3 ? 6 : 4;
      const leadEnd = Math.min(outputPosition + stride - offset, matchEnd);
      while (outputPosition < leadEnd) output[outputPosition++] = output[source++]!;
      source = outputPosition - stride;
      for (; outputPosition + 4 <= matchEnd; outputPosition += 4, source += 4) {
        outputView.setInt32(outputPosition, outputView.getInt32(source, true), true);
      }
      while (outputPosition < matchEnd) output[outputPosition++] = output[source++]!;
    }
  }
}

/*
 * V8 keeps a typed array of 64 bytes or less on its heap, and the first access
 * to its `.buffer`, which a DataView needs, moves it off at about 900 ns: more
 * than decoding it takes. So small outputs are decoded into a shared 64-byte
 * buffer and copied out; larger ones are already off the heap, and get a view
 * of their own for the price of the DataView object.
 */
const SMALL_OUTPUT = 64;
const smallOutput = new Uint8Array(SMALL_OUTPUT);
let smallOutputView: DataView | undefined;

function viewOf(output: Uint8Array): DataView {
  return new DataView(output.buffer, output.byteOffset, output.byteLength);
}

/** Decode `block[blockStart, blockEnd)` to new memory of exactly `size`
 * bytes; a block that decodes to any other size is a `size-mismatch`. */
export function decodeOwned(block: Uint8Array, blockStart: number, blockEnd: number, size: number): Uint8Array {
  const small = size <= SMALL_OUTPUT;
  const output = small ? smallOutput : new Uint8Array(size);
  const view = small ? (smallOutputView ??= viewOf(smallOutput)) : viewOf(output);
  const end = decodeInto(block, blockStart, blockEnd, output, view, 0, size, 0, 'size-mismatch');
  if (end !== size) fail('size-mismatch', blockEnd, `the block decodes to ${end} bytes, not the declared ${size}`);
  return small ? smallOutput.slice(0, size) : output;
}

/** Decode a whole independent block into `destination` from
 * `destinationOffset`; returns the offset after the decoded bytes. */
export function decodeIntoDestination(block: Uint8Array, destination: Uint8Array, destinationOffset: number): number {
  if (destination.length <= SMALL_OUTPUT) {
    const view = (smallOutputView ??= viewOf(smallOutput));
    const length = decodeInto(block, 0, block.length, smallOutput, view, 0, destination.length - destinationOffset, 0, 'capacity');
    destination.set(smallOutput.subarray(0, length), destinationOffset);
    return destinationOffset + length;
  }
  return decodeInto(block, 0, block.length, destination, viewOf(destination), destinationOffset, destination.length, destinationOffset, 'capacity');
}

function outputFull(code: 'capacity' | 'size-mismatch', position: number, outputEnd: number): never {
  return code === 'capacity'
    ? fail('capacity', position, `the decompressed data does not fit in the destination (${outputEnd} bytes) at block offset ${position}`)
    : fail('size-mismatch', position, `the block decodes to more than the declared ${outputEnd} bytes (block offset ${position})`);
}

/**
 * The number of bytes `block[blockStart, blockEnd)` decodes to, found by
 * walking its sequences without copying anything: tokens and lengths are read,
 * literals skipped. Validates the block as `decodeInto` would, so a block that
 * passes decodes without error into exactly this many bytes. Throws
 * `output-limit` as soon as the running total passes `maxSize`, so a
 * decompression bomb is refused before anything is allocated. Matches may
 * reach `historyLength` bytes before the output (a linked frame block).
 */
export function measure(block: Uint8Array, blockStart: number, blockEnd: number, maxSize: number, historyLength = 0): number {
  let position = blockStart;
  let size = 0;
  for (;;) {
    if (position >= blockEnd) truncated(position);
    const tokenPosition = position;
    const token = block[position++]!;
    let literalLength = token >>> 4;
    if (literalLength === Block.LengthFieldMaximum) {
      let extension: number;
      do {
        if (position >= blockEnd) truncated(position);
        extension = block[position++]!;
        literalLength += extension;
      } while (extension === Block.ExtensionByteMaximum);
    }
    if (literalLength > blockEnd - position) truncated(tokenPosition);
    position += literalLength;
    size += literalLength;
    if (size > maxSize) outputLimit(tokenPosition, maxSize);
    if (position === blockEnd) return size;

    if (position + 2 > blockEnd) truncated(position);
    const offset = block[position]! | (block[position + 1]! << 8);
    if (offset === 0 || offset > size + historyLength) {
      fail('invalid-offset', position, `match offset ${offset} at offset ${position} reaches before the start of the output`);
    }
    position += 2;
    let matchLength = token & Block.LengthFieldMaximum;
    if (matchLength === Block.LengthFieldMaximum) {
      let extension: number;
      do {
        if (position >= blockEnd) truncated(position);
        extension = block[position++]!;
        matchLength += extension;
      } while (extension === Block.ExtensionByteMaximum);
    }
    size += matchLength + Block.MinimumMatch;
    if (size > maxSize) outputLimit(tokenPosition, maxSize);
  }
}

function outputLimit(position: number, maxSize: number): never {
  return fail('output-limit', position, `the block decodes to more than maxSize (${maxSize} bytes) at block offset ${position}`);
}
