// Blocks written by the reference implementation (the lz4 command-line tool,
// at fast and high-compression levels) decode to the original input, whichever
// way they are decoded. See test/vectors/generate.mjs.
import { test } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { decompressBlock, decompressBlockInto, decompressedSize, compressBlock } from '../dist/index.js';
import { vectorInputs } from './vectors/inputs.mjs';
import { legacyBlocks } from './legacy.mjs';

const directory = new URL('./vectors/reference/', import.meta.url);
const inputs = vectorInputs();
const files = readdirSync(directory).filter(name => name.endsWith('.lz4'));

test('there is a vector for every input at every level', () => {
  strictEqual(files.length, Object.keys(inputs).length * 4);
});

for (const file of files) {
  const [name] = file.split('.');
  const expected = inputs[name];
  test(`reference vector ${file}`, () => {
    const blocks = legacyBlocks(new Uint8Array(readFileSync(new URL(file, directory))));
    if (expected.length === 0) {
      strictEqual(blocks.length, 0, 'the tool writes no block for an empty input');
      return;
    }
    strictEqual(blocks.length, 1);
    const [block] = blocks;
    strictEqual(decompressedSize(block), expected.length);
    deepStrictEqual(decompressBlock(block), expected);
    deepStrictEqual(decompressBlock(block, { size: expected.length }), expected);
    // Into a destination at an offset, with other bytes around it untouched.
    const destination = new Uint8Array(expected.length + 20).fill(0xee);
    strictEqual(decompressBlockInto(block, destination, 7), 7 + expected.length);
    deepStrictEqual(destination.subarray(7, 7 + expected.length), expected);
    strictEqual(destination[6], 0xee);
    strictEqual(destination[7 + expected.length], 0xee);
  });
}

test('compressed output is byte for byte what the reference writes at level 1', () => {
  // pure-lz4 follows the reference fast match finder exactly, including its
  // five-byte hash for inputs over 64 KiB (as on 64-bit machines), so the
  // blocks are identical, not merely compatible.
  for (const [name, input] of Object.entries(inputs)) {
    if (input.length === 0) continue;
    const [reference] = legacyBlocks(new Uint8Array(readFileSync(new URL(`${name}.fast1.lz4`, directory))));
    deepStrictEqual(compressBlock(input), reference, name);
  }
});
