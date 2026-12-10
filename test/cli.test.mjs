// The other direction: the reference implementation decodes what pure-lz4
// writes. Blocks go to the lz4 command-line tool in its legacy frame format.
// Skipped when the tool is not installed; CI installs it. Big outputs are
// compared with assertSameBytes, which names the first differing byte.
import { test } from 'node:test';
import { compressBlock, compressWithSize } from '../dist/index.js';
import * as simple from '../dist/simple.js';
import { vectorInputs, randomBytes, text, periodic, seededRandom } from './vectors/inputs.mjs';
import { legacyBlocks, legacyFrame, LEGACY_BLOCK_SIZE } from './legacy.mjs';
import { runTool, assertSameBytes, skipWithoutTool as skip, skipUnlessSameLevelOne } from './lz4-tool.mjs';

/** Decompress a legacy frame with the lz4 tool. */
const decodeWithTool = frame => runTool(['-d'], frame);

/** Split into legacy-sized pieces, compress each, decode with the tool. */
function checkThroughTool(input) {
  const blocks = [];
  for (let start = 0; start < input.length; start += LEGACY_BLOCK_SIZE) blocks.push(compressBlock(input.subarray(start, start + LEGACY_BLOCK_SIZE)));
  assertSameBytes(decodeWithTool(legacyFrame(blocks)), input);
}

test('the lz4 tool decodes every vector input as pure-lz4 compresses it', { skip }, () => {
  for (const [name, input] of Object.entries(vectorInputs())) {
    if (input.length === 0) continue; // the tool writes no block for an empty input
    try { checkThroughTool(input); } catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
});

test('the lz4 tool decodes inputs of every small length and many shapes', { skip }, () => {
  const random = seededRandom(9);
  const blocks = [];
  const expected = [];
  // One frame of many blocks keeps it to one process. Every length from 1 to
  // 300, so the end-of-block rules are exercised at each boundary.
  for (let length = 1; length <= 300; length++) {
    const shape = random() % 3;
    const input = shape === 0 ? randomBytes(length, length) : shape === 1 ? text(length, length) : periodic(length, length);
    expected.push(input);
    blocks.push(compressBlock(input));
  }
  // The legacy format expects 8 MiB per block, but the tool accepts smaller ones and just concatenates them.
  assertSameBytes(decodeWithTool(legacyFrame(blocks)), Uint8Array.from(expected.flatMap(input => Array.from(input))));
});

test('the lz4 tool decodes a 20 MiB input split into legacy blocks', { skip }, () => {
  const input = new Uint8Array(20 << 20);
  const pieces = [text(1 << 20, 11), randomBytes(1 << 20, 12), periodic(1 << 20, 13)];
  for (let position = 0, index = 0; position < input.length; position += 1 << 20, index++) input.set(pieces[index % 3], position);
  checkThroughTool(input);
});

test('pure-lz4 writes the same blocks as the lz4 tool at level 1, also for multi-megabyte inputs', { skip: skipUnlessSameLevelOne }, () => {
  const input = new Uint8Array(3 << 20);
  input.set(text(1 << 20, 31), 0);
  input.set(periodic(1 << 20, 32), 1 << 20);
  input.set(text(1 << 20, 33).map((byte, index) => byte ^ (index & 7)), 2 << 20);
  const [reference] = legacyBlocks(runTool(['-l', '-1'], input));
  assertSameBytes(compressBlock(input), reference);
});

test('the lz4 tool decodes what the simple implementation writes', { skip }, () => {
  const inputs = Object.values(vectorInputs()).filter(input => input.length > 0);
  for (let length = 1; length <= 300; length += 7) inputs.push(text(length, length + 40));
  assertSameBytes(decodeWithTool(legacyFrame(inputs.map(input => simple.compressBlock(input)))), Uint8Array.from(inputs.flatMap(input => Array.from(input))));
});

test('size-prefixed output is a legacy block once the prefix is replaced', { skip }, () => {
  const input = text(10000, 21);
  const sized = compressWithSize(input);
  assertSameBytes(decodeWithTool(legacyFrame([sized.subarray(4)])), input);
});
