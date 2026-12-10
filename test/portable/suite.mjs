// The portable conformance suite: the same checks in every runtime pure-lz4
// claims to support (Node, Deno, Bun, browsers, web workers and workerd). It
// uses only the language, so it imports nothing from Node and needs no file
// system. The Node-only suites in test/*.test.mjs go further (the reference
// vectors, the lz4 tool, other libraries); this one is what every runtime
// must pass.

import {
  compressBlock, compressBlockInto, compressBound, decompressBlock, decompressBlockInto, decompressedSize,
  compressWithSize, decompressWithSize, tryDecompressBlock, Lz4Error, DEFAULT_MAX_SIZE,
  compressFrame, decompressFrame, createFrameDecoder, decodeFrameChunk, finishFrameDecoding,
  compressStream, decompressStream, compressChunks, decompressChunks,
} from '../../dist/index.js';
import { vectorInputs, randomBytes, text, periodic, jsonLogs, floats } from '../vectors/inputs.mjs';

// ---------------------------------------------------------------- helpers

const fromHex = hex => Uint8Array.from(hex.match(/../g) ?? [], pair => parseInt(pair, 16));
const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const ascii = string => new TextEncoder().encode(string);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function checkEqual(actual, expected, message) {
  if (!Object.is(actual, expected)) throw new Error(`${message}: got ${actual}, expected ${expected}`);
}

function checkBytes(actual, expected, message) {
  check(actual instanceof Uint8Array, `${message}: not a Uint8Array`);
  checkEqual(actual.length, expected.length, `${message} length`);
  for (let index = 0; index < expected.length; index++) {
    if (actual[index] !== expected[index]) throw new Error(`${message}: byte ${index} is ${actual[index]}, expected ${expected[index]}`);
  }
}

function checkFails(run, code, message) {
  try {
    run();
  } catch (error) {
    check(error instanceof Lz4Error, `${message}: threw ${error}, not an Lz4Error`);
    checkEqual(error.code, code, `${message}: error code`);
    return;
  }
  throw new Error(`${message}: did not throw`);
}

// ---------------------------------------------------------------- cases

/** Blocks written by the reference implementation (lz4 1.10.0, `lz4 -l`). */
const referenceBlocks = [
  { name: 'one byte', input: ascii('a'), level: 1, block: '1061' },
  { name: 'twelve bytes: too short for a match', input: ascii('abcabcabcabc'), level: 1, block: 'c0616263616263616263616263' },
  { name: 'thirteen bytes: one overlapping match', input: ascii('aaaaaaaaaaaaa'), level: 1, block: '13610100506161616161' },
  {
    name: 'a sentence repeated',
    input: ascii('The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog!'),
    level: 1,
    block: 'ff1e54686520717569636b2062726f776e20666f78206a756d7073206f76657220746865206c617a7920646f672e202d00145020646f6721',
  },
  { name: 'a period-two run, high compression', input: ascii('ab'.repeat(32)), level: 12, block: '2f6162020026506261626162' },
];

export const cases = [];
const testCase = (name, run) => cases.push({ name, run });

for (const { name, input, level, block } of referenceBlocks) {
  testCase(`reference block decodes: ${name}`, () => {
    checkBytes(decompressBlock(fromHex(block)), input, 'decompressBlock');
    checkEqual(decompressedSize(fromHex(block)), input.length, 'decompressedSize');
  });
  if (level === 1) {
    testCase(`compresses exactly as the reference: ${name}`, () => checkEqual(toHex(compressBlock(input)), block, 'block'));
  }
}

testCase('the empty input compresses to a single empty token', () => {
  checkEqual(toHex(compressBlock(new Uint8Array(0))), '00', 'block');
  checkBytes(decompressBlock(fromHex('00')), new Uint8Array(0), 'decoded');
});

testCase('round trips every vector input', () => {
  for (const [name, input] of Object.entries(vectorInputs())) {
    const block = compressBlock(input);
    check(block.length <= compressBound(input.length), `${name}: within the bound`);
    checkBytes(decompressBlock(block), input, name);
    checkBytes(decompressBlock(block, { size: input.length }), input, `${name} with size`);
  }
});

testCase('round trips every length from 0 to 300, in several shapes', () => {
  for (let length = 0; length <= 300; length++) {
    for (const make of [randomBytes, text, periodic]) {
      const input = make(length, length + 1);
      checkBytes(decompressBlock(compressBlock(input)), input, `${make.name} ${length}`);
    }
  }
});

testCase('round trips 4 MiB of mixed data', () => {
  const input = new Uint8Array(4 << 20);
  const pieces = [text(1 << 20, 41), jsonLogs(1 << 20, 42), periodic(1 << 20, 43), floats(1 << 17)];
  pieces.forEach((piece, index) => input.set(piece, index << 20));
  checkBytes(decompressBlock(compressBlock(input)), input, '4 MiB');
});

testCase('compression is deterministic across calls (the reused hash table leaves no trace)', () => {
  const first = text(5000, 51);
  const second = text(5000, 52);
  const alone = toHex(compressBlock(second));
  compressBlock(first);
  checkEqual(toHex(compressBlock(second)), alone, 'after another input');
});

testCase('compresses into a caller buffer at an offset, and decompresses into one', () => {
  const input = jsonLogs(20000);
  const destination = new Uint8Array(7 + compressBound(input.length));
  const end = compressBlockInto(input, destination, 7);
  const block = destination.subarray(7, end);
  checkBytes(block, compressBlock(input), 'same block as owned output');
  const output = new Uint8Array(input.length + 10).fill(0xee);
  checkEqual(decompressBlockInto(block, output, 5), 5 + input.length, 'end offset');
  checkBytes(output.subarray(5, 5 + input.length), input, 'decoded');
  checkEqual(output[4], 0xee, 'byte before untouched');
  checkEqual(output[5 + input.length], 0xee, 'byte after untouched');
});

testCase('works on subarray views with a nonzero byteOffset', () => {
  const input = text(3000, 61);
  const backing = new Uint8Array(4000);
  backing.set(input, 500);
  const view = backing.subarray(500, 3500);
  const block = compressBlock(view);
  const blockBacking = new Uint8Array(block.length + 9);
  blockBacking.set(block, 9);
  checkBytes(decompressBlock(blockBacking.subarray(9)), input, 'decoded');
});

testCase('the size-prefixed form', () => {
  const input = text(1000, 71);
  const sized = compressWithSize(input);
  checkEqual(toHex(sized.subarray(0, 4)), 'e8030000', 'prefix: 1000, little-endian');
  checkBytes(sized.subarray(4), compressBlock(input), 'then the block');
  checkBytes(decompressWithSize(sized), input, 'decoded');
  // lz4_flex (lz4-napi, lz4-wasm) writes this for a 29-byte sentence.
  checkBytes(decompressWithSize(fromHex('1d0000006d68656c6c6f2006006020776f726c64')), ascii('hello hello hello hello world'), 'lz4_flex');
});

testCase('errors carry a code and an offset', () => {
  checkFails(() => decompressBlock(new Uint8Array(0)), 'truncated', 'empty block');
  checkFails(() => decompressBlock(fromHex('1061000000')), 'invalid-offset', 'offset zero');
  checkFails(() => decompressBlock(fromHex('1061020000')), 'invalid-offset', 'offset before the start');
  checkFails(() => decompressBlock(fromHex('306162')), 'truncated', 'literals past the end');
  checkFails(() => decompressBlock(fromHex('1f6101000a00'), { maxSize: 20 }), 'output-limit', 'over maxSize');
  checkFails(() => decompressBlock(fromHex('1061'), { size: 2 }), 'size-mismatch', 'shorter than declared');
  checkFails(() => decompressBlockInto(compressBlock(text(100)), new Uint8Array(50)), 'capacity', 'destination too small');
  checkFails(() => compressBlock('not bytes'), 'invalid-argument', 'a string');
  try {
    decompressBlock(fromHex('0010610000'));
  } catch (error) {
    checkEqual(error.offset, 1, 'offset of the bad match');
    checkEqual(error.name, 'Lz4Error', 'name');
  }
  const result = tryDecompressBlock(fromHex('1061020000'));
  check(!result.ok && result.error.code === 'invalid-offset', 'tryDecompressBlock');
  checkEqual(DEFAULT_MAX_SIZE, 256 * 1024 * 1024, 'default limit');
});

// ---------------------------------------------------------------- frames and streams

const sentence = ascii('The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog!');
/** Frames the lz4 tool (1.10.0) wrote for `sentence`: `lz4 -1`, and `lz4 -1 -BX -B4` (block checksums).
 * For an input this small both pick 64 KiB blocks. */
const referenceFrames = [
  '04224d186440a738000000ff1e54686520717569636b2062726f776e20666f78206a756d7073206f76657220746865206c617a7920646f672e202d00145020646f672100000000318b35c1',
  '04224d187440bd38000000ff1e54686520717569636b2062726f776e20666f78206a756d7073206f76657220746865206c617a7920646f672e202d00145020646f67211625fc3200000000318b35c1',
];

const joinBytes = pieces => {
  const output = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let position = 0;
  for (const piece of pieces) { output.set(piece, position); position += piece.length; }
  return output;
};

testCase('reference frames decode, and the lz4 -1 frame is what compressFrame writes', () => {
  for (const frame of referenceFrames) checkBytes(decompressFrame(fromHex(frame)), sentence, 'decoded');
  checkEqual(toHex(compressFrame(sentence)), referenceFrames[0], 'frame: 64 KiB blocks for a small input, as the tool');
  checkEqual(toHex(compressFrame(sentence, { blockSize: 65536, blockChecksum: true })), referenceFrames[1], 'frame with block checksums');
});

const frameInput = (() => {
  const input = new Uint8Array(300000);
  input.set(text(100000, 81), 0);
  input.set(jsonLogs(100000, 82), 100000);
  input.set(periodic(100000, 83), 200000);
  return input;
})();

testCase('frames round trip with every option', () => {
  for (const options of [{}, { blockSize: 65536, linkedBlocks: true }, { blockSize: 262144, blockChecksum: true, contentSize: true, contentChecksum: false }]) {
    checkBytes(decompressFrame(compressFrame(frameInput, options)), frameInput, JSON.stringify(options));
  }
});

testCase('the frame decoder gives the same content however its input is split', () => {
  const frame = compressFrame(frameInput, { blockSize: 65536, linkedBlocks: true, blockChecksum: true });
  for (const size of [1, 3, 1000, 65536 + 7]) {
    const decoder = createFrameDecoder();
    const pieces = [];
    for (let position = 0; position < frame.length; position += size) {
      decodeFrameChunk(decoder, frame.subarray(position, position + size), piece => pieces.push(piece));
    }
    finishFrameDecoding(decoder);
    checkBytes(joinBytes(pieces), frameInput, `pieces of ${size}`);
  }
});

testCase('Web Streams round trip', async () => {
  const source = new ReadableStream({
    start(controller) {
      for (let position = 0; position < frameInput.length; position += 7000) controller.enqueue(frameInput.subarray(position, position + 7000));
      controller.close();
    },
  });
  const decompressed = source.pipeThrough(compressStream({ blockSize: 65536 })).pipeThrough(decompressStream());
  checkBytes(new Uint8Array(await new Response(decompressed).arrayBuffer()), frameInput, 'streamed');
});

testCase('async iterables round trip', async () => {
  const pieces = [];
  for await (const piece of decompressChunks(compressChunks([frameInput.subarray(0, 1), frameInput.subarray(1)], { linkedBlocks: true }))) pieces.push(piece);
  checkBytes(joinBytes(pieces), frameInput, 'iterated');
});

testCase('frame errors', () => {
  checkFails(() => decompressFrame(fromHex('0102030405060708')), 'invalid-header', 'not a frame');
  const truncated = fromHex(referenceFrames[0]).subarray(0, 40);
  checkFails(() => decompressFrame(truncated), 'truncated', 'cut short');
  const corrupt = fromHex(referenceFrames[1]);
  corrupt[20] ^= 1;
  checkFails(() => decompressFrame(corrupt), 'checksum-mismatch', 'block checksum');
  checkFails(() => decompressFrame(compressFrame(frameInput), { maxSize: 1000 }), 'output-limit', 'maxSize');
});

// ---------------------------------------------------------------- runner

/** Runs every case; resolves to { passed, failed, results }. */
export async function runSuite() {
  const results = [];
  for (const { name, run } of cases) {
    const started = Date.now();
    try {
      await run();
      results.push({ name, ok: true, milliseconds: Date.now() - started });
    } catch (error) {
      results.push({ name, ok: false, milliseconds: Date.now() - started, error: String(error?.stack ?? error) });
    }
  }
  const failed = results.filter(result => !result.ok).length;
  return { passed: results.length - failed, failed, results };
}
