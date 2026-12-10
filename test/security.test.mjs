// Hostile and malformed input: every failure is an Lz4Error with a code and
// the offset of the byte at fault, limits are enforced before allocating, and
// nothing is written outside the destination supplied.
import { test } from 'node:test';
import { deepStrictEqual, strictEqual, throws, ok } from 'node:assert';
import {
  compressBlock, compressBlockInto, compressBound, decompressBlock, decompressBlockInto, decompressedSize,
  compressWithSize, decompressWithSize, tryDecompressBlock, Lz4Error,
} from '../dist/index.js';
import { text, periodic, randomBytes, seededRandom } from './vectors/inputs.mjs';

const bytes = (...values) => new Uint8Array(values);
const fails = (code, offset) => error => {
  ok(error instanceof Lz4Error, `expected an Lz4Error, got ${error}`);
  strictEqual(error.code, code, error.message);
  if (offset !== undefined) strictEqual(error.offset, offset, error.message);
  return true;
};

test('an empty block is truncated: a block always has at least one token', () => {
  throws(() => decompressBlock(bytes()), fails('truncated', 0));
});

test('literals claimed past the end of the block are truncated, at the token', () => {
  throws(() => decompressBlock(bytes(0x30, 0x61, 0x62)), fails('truncated', 0));
  // 'a', a match of offset 1 and length 4, then a token claiming two literals with one left.
  throws(() => decompressBlock(bytes(0x10, 0x61, 0x01, 0x00, 0x20, 0x61)), fails('truncated', 4));
});

test('a length extension that runs off the end is truncated', () => {
  throws(() => decompressBlock(bytes(0xf0, 0xff, 0xff)), fails('truncated', 3));
  throws(() => decompressBlock(bytes(0x1f, 0x61, 0x01, 0x00, 0xff)), fails('truncated', 5));
});

test('a match with its offset cut short is truncated', () => {
  throws(() => decompressBlock(bytes(0x14, 0x61, 0x01)), fails('truncated', 2));
});

test('a block that ends after a match, with no final literals sequence, is truncated', () => {
  throws(() => decompressBlock(bytes(0x10, 0x61, 0x01, 0x00)), fails('truncated', 4));
});

test('offset zero is invalid', () => {
  throws(() => decompressBlock(bytes(0x10, 0x61, 0x00, 0x00, 0x00)), fails('invalid-offset', 2));
});

test('an offset reaching before the start of the output is invalid', () => {
  throws(() => decompressBlock(bytes(0x10, 0x61, 0x02, 0x00, 0x00)), fails('invalid-offset', 2));
  throws(() => decompressedSize(bytes(0x10, 0x61, 0x02, 0x00, 0x00)), fails('invalid-offset', 2));
});

test('into a destination, matches cannot reach the bytes before the destination offset', () => {
  // The destination holds data before offset 4, but a block is independent:
  // its matches may only refer to its own output.
  const destination = new Uint8Array(32).fill(0x61);
  throws(() => decompressBlockInto(bytes(0x10, 0x61, 0x02, 0x00, 0x00), destination, 4), fails('invalid-offset', 2));
});

/** One literal, then a match of offset 1 repeated to `length` bytes, then an empty final sequence. */
function bomb(matchLength) {
  const extra = matchLength - 4 - 15;
  const extension = new Array(Math.floor(extra / 255)).fill(0xff);
  return Uint8Array.from([0x1f, 0x61, 0x01, 0x00, ...extension, extra % 255, 0x00]);
}

test('a decompression bomb is refused by maxSize before any output is allocated', () => {
  const block = bomb(1 << 22); // 16 KB that decodes to 4 MiB
  strictEqual(decompressedSize(block), (1 << 22) + 1);
  throws(() => decompressBlock(block, { maxSize: 1 << 20 }), fails('output-limit', 0));
  deepStrictEqual(decompressBlock(block, { maxSize: 1 << 23 }), new Uint8Array((1 << 22) + 1).fill(0x61));
});

test('a block claiming gigabytes is refused at the default limit, and quickly', () => {
  // 10 MB of 0xff extension bytes: a match of about 2.5 GB.
  const block = new Uint8Array(10_000_010).fill(0xff);
  block.set([0x1f, 0x61, 0x01, 0x00], 0);
  block.set([0x00, 0x00], block.length - 2); // end the length, then an empty final sequence
  const started = performance.now();
  throws(() => decompressBlock(block), fails('output-limit', 0));
  ok(performance.now() - started < 1000);
});

test('a declared size the block does not match is a size mismatch', () => {
  const input = text(1000);
  const block = compressBlock(input);
  throws(() => decompressBlock(block, { size: 999 }), fails('size-mismatch'));
  throws(() => decompressBlock(block, { size: 1001 }), fails('size-mismatch'));
  throws(() => decompressBlock(block, { size: 1001, maxSize: 1000 }), fails('output-limit'));
  deepStrictEqual(decompressBlock(block, { size: 1000 }), input);
});

test('decompressing into a destination that is too small is a capacity error, and writes nothing outside it', () => {
  const input = periodic(5000);
  const block = compressBlock(input);
  const backing = new Uint8Array(4200).fill(0xee);
  const destination = backing.subarray(100, 4100); // 4000 bytes, guarded either side
  throws(() => decompressBlockInto(block, destination), fails('capacity'));
  ok(backing.subarray(0, 100).every(byte => byte === 0xee));
  ok(backing.subarray(4100).every(byte => byte === 0xee));
});

test('compressing into a destination smaller than the bound may fail with capacity, and writes nothing outside it', () => {
  const input = randomBytes(5000);
  const backing = new Uint8Array(5200).fill(0xee);
  const destination = backing.subarray(100, 5100);
  throws(() => compressBlockInto(input, destination), fails('capacity'));
  ok(backing.subarray(0, 100).every(byte => byte === 0xee));
  ok(backing.subarray(5100).every(byte => byte === 0xee));
  // With the bound it always fits, at any offset.
  const roomy = new Uint8Array(10 + compressBound(input.length));
  const end = compressBlockInto(input, roomy, 10);
  deepStrictEqual(decompressBlock(roomy.subarray(10, end)), input);
});

test('arguments of the wrong type or range are invalid-argument errors', () => {
  throws(() => decompressBlock([0]), fails('invalid-argument'));
  throws(() => compressBlock('text'), fails('invalid-argument'));
  throws(() => decompressBlock(bytes(0), { maxSize: -1 }), fails('invalid-argument'));
  throws(() => decompressBlock(bytes(0), { size: 1.5 }), fails('invalid-argument'));
  throws(() => compressBlockInto(bytes(1), new Uint8Array(20), 21), fails('invalid-argument'));
  throws(() => decompressBlockInto(bytes(0), new Uint8Array(20), -1), fails('invalid-argument'));
});

test('a size prefix is untrusted: limited by maxSize and checked against the block', () => {
  throws(() => decompressWithSize(bytes(0xff, 0xff, 0xff, 0x7f, 0x00)), fails('output-limit', 0));
  throws(() => decompressWithSize(bytes(1, 0, 0)), fails('truncated'));
  const sized = compressWithSize(text(100));
  sized[0] = 99;
  throws(() => decompressWithSize(sized), fails('size-mismatch'));
  sized[0] = 101;
  throws(() => decompressWithSize(sized), fails('size-mismatch'));
});

test('tryDecompressBlock returns errors instead of throwing them', () => {
  const result = tryDecompressBlock(bytes(0x10, 0x61, 0x00, 0x00, 0x00));
  strictEqual(result.ok, false);
  strictEqual(result.error.code, 'invalid-offset');
  deepStrictEqual(tryDecompressBlock(bytes(0x10, 0x61)), { ok: true, value: bytes(0x61) });
});

test('fuzz: corrupted blocks decode or fail with an Lz4Error, never anything else, and stay in bounds', () => {
  const random = seededRandom(1234);
  const sources = [text(3000), periodic(3000), randomBytes(500), text(70000)].map(compressBlock);
  for (let round = 0; round < 3000; round++) {
    const block = Uint8Array.from(sources[round % sources.length]);
    const edits = 1 + (random() % 4);
    for (let edit = 0; edit < edits; edit++) block[random() % block.length] = random() >>> 24;
    const cut = random() % 3 === 0 ? block.subarray(0, random() % block.length) : block;
    const backing = new Uint8Array(80000).fill(0xee);
    const destination = backing.subarray(8, 79992);
    for (const attempt of [
      () => decompressBlock(cut, { maxSize: 1 << 20 }),
      () => decompressBlock(cut, { size: 3000 }),
      () => decompressBlockInto(cut, destination),
    ]) {
      try {
        attempt();
      } catch (error) {
        if (!(error instanceof Lz4Error)) throw error;
      }
    }
    ok(backing.subarray(0, 8).every(byte => byte === 0xee) && backing.subarray(79992).every(byte => byte === 0xee), 'wrote outside the destination');
  }
});
