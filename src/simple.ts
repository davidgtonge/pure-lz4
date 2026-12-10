/*
 * # LZ4 in about a hundred lines
 *
 * The whole LZ4 block format, as simply as it can be written: no buffers to
 * manage, no hash function, no copying four bytes at a time. Read this first;
 * the rest of pure-lz4 is the same algorithm made fast, and each speed-up is
 * explained, and measured, against this. It is a real implementation, exported
 * as `pure-lz4/simple`, and the tests check that it and the fast one read each
 * other's blocks.
 *
 * ## The format
 *
 * LZ4 replaces repeated bytes with a reference back to where they appeared
 * before. A block is a list of *sequences*. Each sequence is some *literals*,
 * bytes copied as they are, then a *match*: "copy `length` bytes from `offset`
 * bytes back in what has been decoded so far".
 *
 *     token | [literal length bytes] | literals | offset (2) | [match length bytes]
 *
 * The token's high four bits are the number of literals, and its low four bits
 * the match length less four, since a match shorter than four bytes would save
 * nothing. A field of 15 means "15 or more": the rest follows in extension
 * bytes, each adding up to 255, ending at the first byte below 255. The offset
 * is two bytes, little-endian, so a match reaches back at most 65,535 bytes.
 *
 * The last sequence has literals only, and ends the block. Two rules keep the
 * reference decoder fast, and every encoder keeps them: the last five bytes are
 * literals, and the last match starts at least twelve bytes before the end.
 *
 * Worked example: "hello hello hello hello world" → 6e 68 65 6c 6c 6f 20 06 00 50 77 6f 72 6c 64
 *
 * Fifteen bytes for twenty-nine. The token 0x6e says six literals and a match
 * of 14 + 4 = 18 bytes. The six literals are "hello ". The offset, 06 00, says
 * the match starts six bytes back, at the first "h", and since it is longer
 * than six bytes it overlaps itself: copying byte by byte repeats "hello " three
 * more times. The last token, 0x50, says five literals and no match: "world".
 * The reference lz4 at its default level writes exactly these bytes for this
 * input, and so does this simple encoder (for longer inputs they differ).
 */
import { fail } from './error.js';

// ---------------------------------------------------------------- decompressing

/** Decompress one LZ4 block. */
export function decompressBlock(block: Uint8Array): Uint8Array {
  const output: number[] = [];
  let position = 0;
  for (;;) {
    const token = byteAt(block, position++);
    // The literals: a count, then the bytes themselves.
    const [literalLength, afterLiteralLength] = readLength(block, position, token >>> 4);
    position = afterLiteralLength;
    for (let index = 0; index < literalLength; index++) output.push(byteAt(block, position++));
    if (position === block.length) return Uint8Array.from(output);
    // The match: an offset back into the output, then a length.
    const offset = byteAt(block, position) | (byteAt(block, position + 1) << 8);
    if (offset === 0 || offset > output.length) fail('invalid-offset', position, `match offset ${offset} reaches before the start of the output`);
    const [matchLength, afterMatchLength] = readLength(block, position + 2, token & 15);
    position = afterMatchLength;
    // Byte by byte, so a match that overlaps itself repeats: an offset of 1
    // and a length of 100 is a run of 100 copies of the last byte.
    for (let index = 0; index < matchLength + 4; index++) output.push(output[output.length - offset]!);
  }
}

/** A byte of the block, or a `truncated` error past its end. */
function byteAt(block: Uint8Array, position: number): number {
  if (position >= block.length) fail('truncated', position, 'the block ends inside a sequence');
  return block[position]!;
}

/** A four-bit length field and its extension bytes: the length, and the position after it. */
function readLength(block: Uint8Array, position: number, field: number): [number, number] {
  if (field < 15) return [field, position];
  let length = field;
  let extension: number;
  do {
    extension = byteAt(block, position++);
    length += extension;
  } while (extension === 255);
  return [length, position];
}

// ---------------------------------------------------------------- compressing

/**
 * Compress bytes to one LZ4 block. Greedy: at each position, look up where its
 * four bytes were last seen; if that is within reach, take the match as long
 * as it goes, and carry on after it. Otherwise move on one byte. A `Map` from
 * four bytes to their last position is the whole search.
 */
export function compressBlock(input: Uint8Array): Uint8Array {
  const output: number[] = [];
  const lastSeen = new Map<number, number>();
  const searchEnd = input.length - 12; // a match must start at least 12 bytes before the end
  const matchEnd = input.length - 5; // and end at least 5 bytes before it
  let anchor = 0; // where the pending literals start
  let position = 0;
  while (position < searchEnd) {
    const quad = input[position]! | (input[position + 1]! << 8) | (input[position + 2]! << 16) | (input[position + 3]! << 24);
    const candidate = lastSeen.get(quad);
    lastSeen.set(quad, position);
    if (candidate === undefined || position - candidate > 65535) {
      position++;
      continue;
    }
    let matchLength = 4;
    while (position + matchLength < matchEnd && input[candidate + matchLength] === input[position + matchLength]) matchLength++;
    writeSequence(output, input.subarray(anchor, position), position - candidate, matchLength);
    position += matchLength;
    anchor = position;
  }
  writeLastSequence(output, input.subarray(anchor));
  return Uint8Array.from(output);
}

function writeSequence(output: number[], literals: Uint8Array, offset: number, matchLength: number): void {
  output.push((Math.min(literals.length, 15) << 4) | Math.min(matchLength - 4, 15));
  writeLengthExtension(output, literals.length);
  for (const byte of literals) output.push(byte);
  output.push(offset & 0xff, offset >>> 8);
  writeLengthExtension(output, matchLength - 4);
}

function writeLastSequence(output: number[], literals: Uint8Array): void {
  output.push(Math.min(literals.length, 15) << 4);
  writeLengthExtension(output, literals.length);
  for (const byte of literals) output.push(byte);
}

/** The extension bytes of a length whose four-bit field is 15. */
function writeLengthExtension(output: number[], length: number): void {
  if (length < 15) return;
  let remaining = length - 15;
  for (; remaining >= 255; remaining -= 255) output.push(255);
  output.push(remaining);
}
