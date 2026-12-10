/** The LZ4 block format's fixed numbers, from the specification
 * (https://github.com/lz4/lz4/blob/dev/doc/lz4_Block_format.md) and the
 * reference implementation's defaults. A const enum, so each use compiles to
 * the literal number and costs nothing in a hot loop. */
export const enum Block {
  /** A match copies at least this many bytes; the stored match length is the excess. */
  MinimumMatch = 4,
  /** The last five bytes of a block are always literals. */
  LastLiterals = 5,
  /** The last match must start at least twelve bytes before the end of the input. */
  MatchFindLimit = 12,
  /** Inputs shorter than this are written as one run of literals. */
  MinimumInputForMatches = 13,
  /** Offsets are two bytes, so a match reaches back at most this far. */
  MaximumOffset = 65535,
  /** The four-bit length fields saturate here; the rest follows in extension bytes. */
  LengthFieldMaximum = 15,
  /** Each extension byte adds up to this much; a smaller byte ends the length. */
  ExtensionByteMaximum = 255,
  /** The largest input the reference implementation accepts (LZ4_MAX_INPUT_SIZE). */
  MaximumInput = 0x7e000000,
}

/** The compressor's match finder: the reference "fast" strategy at acceleration 1. */
export const enum MatchFinder {
  /** Hash table entries, as a power of two, for inputs under 64 KiB (the reference's 16-bit table). */
  SmallHashLog = 13,
  /** Hash table entries, as a power of two, for inputs of 64 KiB and more (LZ4_MEMORY_USAGE 14 with 32-bit entries). */
  LargeHashLog = 12,
  /** The skip heuristic: after 2^SkipTrigger misses the search step grows by one. */
  SkipTrigger = 6,
  /** Knuth's multiplicative hash constant, as used by the reference for 4-byte sequences. */
  HashMultiplier = -1640531535, // 2654435761 as a signed 32-bit integer, for Math.imul
  /** The reference's five-byte hash multiplier, 889523592379 = 0xCF_1BBCDCBB, in two 32-bit halves. */
  FiveByteMultiplierLow = 0x1bbcdcbb,
  FiveByteMultiplierHigh = 0xcf,
}
