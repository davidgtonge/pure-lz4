import { Block, MatchFinder } from './constants.js';
import { fail } from './error.js';

/** The worst case for an input of `inputLength` bytes: incompressible input
 * stored as literals, plus the length extension bytes and the token
 * (LZ4_COMPRESSBOUND). */
export function compressBound(inputLength: number): number {
  return inputLength + Math.floor(inputLength / 255) + 16;
}

/*
 * The match finder's hash table.
 *
 * It maps a hash of the next input bytes to the last position where they were
 * seen. Entries are stamps, `stampBase + position`. For an independent input
 * the table's base moves past the previous input, so an entry left by an
 * earlier call reads as a negative position, which counts as position 0,
 * exactly as an unused entry does in the reference's freshly zeroed table. So
 * the table is never cleared between calls, and the output is the same as if
 * it were. Linked frame blocks keep their history's entries instead: the frame
 * encoder moves the base by exactly as far as it slides its window.
 *
 * Independent compression never calls code outside this module, so one shared
 * table serves every call; a worker or another realm gets its own copy of the
 * module. A linked frame encoder owns its table.
 */
const TABLE_ENTRIES = 1 << MatchFinder.SmallHashLog;
const STAMP_LIMIT = 0x7fffffff;

export interface MatchTable {
  readonly entries: Int32Array;
  /** Every entry is at most this: the next independent input starts here. */
  base: number;
}

export function createMatchTable(): MatchTable {
  return { entries: new Int32Array(TABLE_ENTRIES), base: 0 };
}

let sharedTable: MatchTable | undefined;

/** The stamp base for `inputLength` more bytes in `table`, past every stamp it
 * holds. Clears the table only when stamps would pass 2^31. */
export function reserveStamps(table: MatchTable, inputLength: number): number {
  if (table.base + inputLength > STAMP_LIMIT) {
    table.entries.fill(0);
    table.base = 0;
  }
  const stampBase = table.base;
  table.base += inputLength;
  return stampBase;
}

/** Compress all of `input` as one independent block (see `compressInto`). */
export function compressIndependent(input: Uint8Array, output: Uint8Array, outputStart: number, outputEnd: number): number {
  const table = sharedTable ??= createMatchTable();
  return compressInto(table, reserveStamps(table, input.length), input, 0, output, outputStart, outputEnd);
}

/** The input position a table entry records. An entry from an earlier call
 * reads as position 0, as an unused entry does in the reference, whose table
 * starts zeroed: it is then found as a match when the input really does
 * repeat its first bytes within reach, as in the reference, so the output
 * stays identical to it. */
function positionOf(entry: number, stampBase: number): number {
  const position = entry - stampBase;
  return position < 0 ? 0 : position;
}

/*
 * The input is read through a DataView: one bounds-checked four-byte load
 * instead of four byte loads and three shifts, for every hash, every match
 * check and every four bytes of match extension. A typed array of 64 bytes or
 * less lives on V8's heap until a view of its buffer moves it off, at about
 * 900 ns, so such inputs are copied into a shared 64-byte buffer first.
 */
const SMALL_INPUT = 64;
const smallInput = new Uint8Array(SMALL_INPUT);
let smallInputView: DataView | undefined;

/** Four bytes at `position`, little-endian, as a signed 32-bit integer. */
function readQuad(view: DataView, position: number): number {
  return view.getInt32(position, true);
}

/** The hash of four bytes, `quad`, for inputs under 64 KiB: the reference's
 * 13-bit hash of a 32-bit read (LZ4_hash4, for its 16-bit table). */
function hashFour(quad: number): number {
  return Math.imul(quad, MatchFinder.HashMultiplier) >>> (32 - MatchFinder.SmallHashLog);
}

/*
 * For larger inputs the reference hashes five bytes on 64-bit machines
 * (LZ4_hash5): the top 12 bits of ((five bytes << 24) × 889523592379) mod 2^64.
 * Its high word, which holds those bits, is
 *   bytes 1–4 × 0x1BBCDCBB  +  a term in byte 0 alone,  mod 2^32,
 * where the byte-0 term is (byte 0 × 0xCF) << 24 + (byte 0 × 0x1BBCDCBB) >> 8.
 * That term is looked up from a table of all 256, worked out exactly here, so
 * the hash is one multiply and one add, and matches the reference bit for bit;
 * so does the compressed output. Hashing five bytes rather than four made large
 * text blocks 3–12% smaller.
 */
const FIRST_BYTE_TERMS = new Int32Array(256);
for (let byte = 0; byte < 256; byte++) {
  FIRST_BYTE_TERMS[byte] = (Math.imul(byte, MatchFinder.FiveByteMultiplierHigh) << 24)
    + byte * (MatchFinder.FiveByteMultiplierLow >>> 8) + ((byte * (MatchFinder.FiveByteMultiplierLow & 0xff)) >>> 8);
}

/** The five-byte hash of `quad` (bytes 0–3) and `fifth` (byte 4). */
function hashFive(quad: number, fifth: number): number {
  const rest = (quad >>> 8) | (fifth << 24);
  return ((Math.imul(rest, MatchFinder.FiveByteMultiplierLow) + FIRST_BYTE_TERMS[quad & 0xff]!) | 0) >>> (32 - MatchFinder.LargeHashLog);
}

/** The hash of the bytes at `position`, whose first four are `quad`. */
function hashAt(view: DataView, position: number, quad: number, large: boolean): number {
  return large ? hashFive(quad, view.getUint8(position + 4)) : hashFour(quad);
}

/** How far the bytes at `position` and `candidate` agree, up to `limit`
 * (exclusive) for `position`: four bytes at a time, then the count of equal
 * low bytes in the first differing quad, from its trailing zero bits. */
function matchingEnd(input: Uint8Array, view: DataView, position: number, candidate: number, limit: number): number {
  while (position + 4 <= limit) {
    const difference = readQuad(view, position) ^ readQuad(view, candidate);
    if (difference !== 0) return position + ((31 - Math.clz32(difference & -difference)) >>> 3);
    position += 4;
    candidate += 4;
  }
  while (position < limit && input[position] === input[candidate]) {
    position++;
    candidate++;
  }
  return position;
}

/** Literal runs at least this long are copied with `set`; shorter ones byte
 * by byte, which costs less than creating the subarray `set` needs. */
const BULK_COPY = 32;

function capacityError(outputPosition: number): never {
  return fail('capacity', outputPosition, `the compressed block does not fit in the destination at offset ${outputPosition}`);
}

/** Write a run of literals (and the token's literal-length field). Returns
 * the output position after the literals; the token is at `tokenPosition`. */
function writeLiterals(
  input: Uint8Array, anchor: number, literalLength: number,
  output: Uint8Array, outputPosition: number, outputEnd: number,
): number {
  // The token, the extension bytes and the literals, plus room for the
  // offset and the end of the block, as the reference checks.
  if (outputPosition + 1 + literalLength + Math.floor(literalLength / 255) + 2 + Block.LastLiterals > outputEnd) {
    capacityError(outputPosition);
  }
  let position = outputPosition + 1;
  if (literalLength >= Block.LengthFieldMaximum) {
    output[outputPosition] = Block.LengthFieldMaximum << 4;
    let remaining = literalLength - Block.LengthFieldMaximum;
    for (; remaining >= Block.ExtensionByteMaximum; remaining -= Block.ExtensionByteMaximum) {
      output[position++] = Block.ExtensionByteMaximum;
    }
    output[position++] = remaining;
  } else {
    output[outputPosition] = literalLength << 4;
  }
  if (literalLength >= BULK_COPY) {
    output.set(input.subarray(anchor, anchor + literalLength), position);
  } else {
    for (let index = 0; index < literalLength; index++) output[position + index] = input[anchor + index]!;
  }
  return position + literalLength;
}

/** The final sequence: the remaining input as literals, with no match. */
function writeLastLiterals(
  input: Uint8Array, anchor: number, inputEnd: number, output: Uint8Array, outputPosition: number, outputEnd: number,
): number {
  const literalLength = inputEnd - anchor;
  if (outputPosition + 1 + literalLength + Math.floor((literalLength + 255 - Block.LengthFieldMaximum) / 255) > outputEnd) {
    capacityError(outputPosition);
  }
  let position = outputPosition + 1;
  if (literalLength >= Block.LengthFieldMaximum) {
    output[outputPosition] = Block.LengthFieldMaximum << 4;
    let remaining = literalLength - Block.LengthFieldMaximum;
    for (; remaining >= Block.ExtensionByteMaximum; remaining -= Block.ExtensionByteMaximum) {
      output[position++] = Block.ExtensionByteMaximum;
    }
    output[position++] = remaining;
  } else {
    output[outputPosition] = literalLength << 4;
  }
  if (literalLength >= BULK_COPY) {
    output.set(input.subarray(anchor, inputEnd), position);
  } else {
    for (let index = 0; index < literalLength; index++) output[position + index] = input[anchor + index]!;
  }
  return position + literalLength;
}

/**
 * Compress `source[historyLength, end)` as one LZ4 block into `output` from
 * `outputStart`, writing no further than `outputEnd`. Returns the position
 * after the block. Matches may reach back into `source[0, historyLength)`, the
 * end of the previous block of a linked frame (none for an independent block),
 * whose positions `table` holds relative to `stampBase`.
 *
 * The reference "fast" match finder at acceleration 1: hash the next four
 * bytes, look up where they were last seen, and on a miss move on with a step
 * that grows after every 64 misses, so incompressible input is skipped
 * quickly. Matches are extended backwards over the pending literals and
 * forwards as far as they go. The output keeps the format's end-of-block
 * rules, so every LZ4 decoder accepts it.
 */
export function compressInto(
  table: MatchTable, stampBase: number, source: Uint8Array, historyLength: number,
  output: Uint8Array, outputStart: number, outputEnd: number,
): number {
  const inputLength = source.length;
  if (inputLength - historyLength < Block.MinimumInputForMatches) {
    return writeLastLiterals(source, historyLength, inputLength, output, outputStart, outputEnd);
  }
  let input = source;
  let view: DataView;
  if (inputLength <= SMALL_INPUT) {
    smallInput.set(source);
    input = smallInput;
    view = smallInputView ??= new DataView(smallInput.buffer, 0, SMALL_INPUT);
  } else {
    view = new DataView(source.buffer, source.byteOffset, inputLength);
  }

  const hashTable = table.entries;
  // Like the reference: a 13-bit hash of four bytes for inputs under 64 KiB, a
  // 12-bit hash of five bytes above.
  const large = inputLength >= 65536 + Block.MatchFindLimit - 1;
  /** A match may start no later than this, so the block can end with enough literals. */
  const searchEnd = inputLength - Block.MatchFindLimit + 1;
  /** A match may extend no further than this. */
  const matchEnd = inputLength - Block.LastLiterals;

  let outputPosition = outputStart;
  let anchor = historyLength;
  hashTable[hashAt(view, historyLength, readQuad(view, historyLength), large)] = stampBase + historyLength;
  let position = historyLength + 1;
  let nextQuad = readQuad(view, position);
  let nextHash = hashAt(view, position, nextQuad, large);

  for (;;) {
    // Find a match: the next position whose four bytes were seen within reach.
    let candidate = 0;
    let nextPosition = position;
    let step = 1;
    let attempts = 1 << MatchFinder.SkipTrigger;
    let quad: number;
    do {
      const hash = nextHash;
      quad = nextQuad;
      position = nextPosition;
      nextPosition += step;
      step = attempts++ >> MatchFinder.SkipTrigger;
      if (nextPosition > searchEnd) {
        return writeLastLiterals(input, anchor, inputLength, output, outputPosition, outputEnd);
      }
      candidate = positionOf(hashTable[hash]!, stampBase);
      nextQuad = readQuad(view, nextPosition);
      nextHash = hashAt(view, nextPosition, nextQuad, large);
      hashTable[hash] = stampBase + position;
    } while (position - candidate > Block.MaximumOffset || readQuad(view, candidate) !== quad);

    // Extend the match backwards over literals that also match.
    while (position > anchor && candidate > 0 && input[position - 1] === input[candidate - 1]) {
      position--;
      candidate--;
    }

    let tokenPosition = outputPosition;
    outputPosition = writeLiterals(input, anchor, position - anchor, output, outputPosition, outputEnd);

    // A match, and as long as the next position matches straight away, more
    // matches with no literals between them.
    for (;;) {
      const offset = position - candidate;
      output[outputPosition++] = offset & 0xff;
      output[outputPosition++] = offset >>> 8;

      // Extend the match forwards.
      const matchPosition = matchingEnd(input, view, position + Block.MinimumMatch, candidate + Block.MinimumMatch, matchEnd);
      const extraLength = matchPosition - position - Block.MinimumMatch;
      position = matchPosition;

      if (extraLength >= Block.LengthFieldMaximum) {
        if (outputPosition + 1 + Block.LastLiterals + Math.floor((extraLength + 240) / 255) > outputEnd) {
          capacityError(outputPosition);
        }
        output[tokenPosition] = output[tokenPosition]! | Block.LengthFieldMaximum;
        let remaining = extraLength - Block.LengthFieldMaximum;
        for (; remaining >= Block.ExtensionByteMaximum; remaining -= Block.ExtensionByteMaximum) {
          output[outputPosition++] = Block.ExtensionByteMaximum;
        }
        output[outputPosition++] = remaining;
      } else {
        output[tokenPosition] = output[tokenPosition]! | extraLength;
      }
      anchor = position;
      if (position >= searchEnd) return writeLastLiterals(input, anchor, inputLength, output, outputPosition, outputEnd);

      // Record a position inside the match, then try a match right here.
      hashTable[hashAt(view, position - 2, readQuad(view, position - 2), large)] = stampBase + position - 2;
      quad = readQuad(view, position);
      const hash = hashAt(view, position, quad, large);
      candidate = positionOf(hashTable[hash]!, stampBase);
      hashTable[hash] = stampBase + position;
      if (position - candidate > Block.MaximumOffset || readQuad(view, candidate) !== quad) break;
      // An immediate match: a token with no literals.
      if (outputPosition + 1 + 2 + Block.LastLiterals > outputEnd) capacityError(outputPosition);
      tokenPosition = outputPosition;
      output[outputPosition++] = 0;
    }
    position++;
    nextQuad = readQuad(view, position);
    nextHash = hashAt(view, position, nextQuad, large);
  }
}
