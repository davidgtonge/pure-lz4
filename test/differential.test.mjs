// Differential tests against the other LZ4 libraries: each decodes what
// pure-lz4 writes, and pure-lz4 decodes what each writes, for the vector
// inputs and a few hundred generated ones. Skipped for libraries that are not
// installed; CI's interop job installs them all and fails on any skip.
import { test } from 'node:test';
import { deepStrictEqual } from 'node:assert';
import { compressBlock, decompressBlock, compressWithSize, decompressWithSize, compressFrame, decompressFrame } from '../dist/index.js';
import { vectorInputs, randomBytes, text, periodic, jsonLogs, seededRandom } from './vectors/inputs.mjs';
import { loadLibraries, libraryNames } from './libraries.mjs';

const installed = new Map(loadLibraries().map(library => [library.name, library]));

function generatedInputs() {
  const random = seededRandom(77);
  const inputs = Object.entries(vectorInputs());
  const makers = [randomBytes, text, periodic, jsonLogs];
  for (let index = 0; index < 200; index++) {
    // Mostly small lengths, where the end-of-block rules matter, some large.
    const length = index < 150 ? random() % 400 : random() % 300000;
    const maker = makers[random() % makers.length];
    inputs.push([`${maker.name} ${length}`, maker(length, index + 100)]);
  }
  return inputs;
}
const inputs = generatedInputs();

for (const name of libraryNames) {
  const library = installed.get(name);
  const skip = library === undefined ? `${name} is not installed` : false;

  test(`${name} decodes what pure-lz4 writes`, { skip }, () => {
    for (const [label, input] of inputs) {
      const decoded = library.sized ? library.decompressSized(compressWithSize(input)) : library.decompressBlock(compressBlock(input), input.length);
      deepStrictEqual(new Uint8Array(decoded), input, label);
    }
  });

  test(`pure-lz4 decodes what ${name} writes`, { skip }, () => {
    for (const [label, input] of inputs) {
      if (library.sized) {
        deepStrictEqual(decompressWithSize(library.compressSized(input)), input, label);
      } else {
        const block = library.compressBlock(input);
        if (block === undefined) continue; // the library declined to write a block
        deepStrictEqual(decompressBlock(block), input, label);
        deepStrictEqual(decompressBlock(block, { size: input.length }), input, label);
      }
    }
  });
}

const framed = libraryNames.filter(name => name !== 'lz4-wasm-nodejs'); // lz4-wasm has no frame functions
const frameOptions = [{}, { blockSize: 65536 }, { blockSize: 65536, linkedBlocks: true }, { blockSize: 262144, blockChecksum: true }, { contentSize: true, contentChecksum: false }];

for (const name of framed) {
  const library = installed.get(name);
  const skip = library === undefined ? `${name} is not installed` : false;

  test(`${name} decodes pure-lz4 frames`, { skip }, () => {
    // Only the options each library reads: see readsFrame in libraries.mjs.
    for (const options of frameOptions.filter(options => library.readsFrame(options))) {
      for (const [label, input] of inputs.slice(0, 60)) {
        deepStrictEqual(new Uint8Array(library.decompressFrame(compressFrame(input, options))), input, `${label} ${JSON.stringify(options)}`);
      }
    }
  });

  test(`pure-lz4 decodes ${name} frames`, { skip }, () => {
    for (const [label, input] of inputs.slice(0, 60)) deepStrictEqual(decompressFrame(library.compressFrame(input)), input, label);
  });
}
