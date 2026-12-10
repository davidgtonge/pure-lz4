// The simple implementation (src/simple.ts) is a second, independent LZ4
// codec: it and the fast one must read each other's blocks, the lz4 tool must
// read its blocks, and it must read the tool's.
import { test } from 'node:test';
import { deepStrictEqual, strictEqual, throws, ok } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import * as simple from '../dist/simple.js';
import * as fast from '../dist/index.js';
import { vectorInputs, randomBytes, text, periodic, jsonLogs, seededRandom } from './vectors/inputs.mjs';
import { legacyBlocks } from './legacy.mjs';

const inputs = (() => {
  const random = seededRandom(91);
  const list = Object.entries(vectorInputs());
  const makers = [randomBytes, text, periodic, jsonLogs];
  for (let index = 0; index < 150; index++) {
    const length = index < 120 ? random() % 500 : random() % 200000;
    const make = makers[random() % makers.length];
    list.push([`${make.name} ${length}`, make(length, index + 500)]);
  }
  return list;
})();

test('simple and fast read each other\'s blocks', () => {
  for (const [label, input] of inputs) {
    deepStrictEqual(fast.decompressBlock(simple.compressBlock(input)), input, `fast reads simple: ${label}`);
    deepStrictEqual(simple.decompressBlock(fast.compressBlock(input)), input, `simple reads fast: ${label}`);
    deepStrictEqual(simple.decompressBlock(simple.compressBlock(input)), input, `simple round trip: ${label}`);
  }
});

test('simple reads every reference vector from the lz4 tool', () => {
  const directory = new URL('./vectors/reference/', import.meta.url);
  const expected = vectorInputs();
  for (const file of readdirSync(directory).filter(name => name.endsWith('.lz4'))) {
    const input = expected[file.split('.')[0]];
    for (const block of legacyBlocks(new Uint8Array(readFileSync(new URL(file, directory))))) deepStrictEqual(simple.decompressBlock(block), input, file);
  }
});

test('simple writes valid blocks, never larger than the bound', () => {
  for (const [label, input] of inputs) ok(simple.compressBlock(input).length <= fast.compressBound(input.length), label);
});

test('simple fails as the fast decoder does on malformed blocks', () => {
  const bytes = (...values) => new Uint8Array(values);
  const fails = code => error => error instanceof fast.Lz4Error && error.code === code;
  throws(() => simple.decompressBlock(bytes()), fails('truncated'));
  throws(() => simple.decompressBlock(bytes(0x30, 0x61)), fails('truncated'));
  throws(() => simple.decompressBlock(bytes(0x10, 0x61, 0x00, 0x00, 0x00)), fails('invalid-offset'));
  throws(() => simple.decompressBlock(bytes(0x10, 0x61, 0x02, 0x00, 0x00)), fails('invalid-offset'));
  throws(() => simple.decompressBlock(bytes(0x10, 0x61, 0x01, 0x00)), fails('truncated'));
  strictEqual(simple.decompressBlock(bytes(0x00)).length, 0);
});
