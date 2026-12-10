// The frame format: round trips, the lz4 tool in both directions, every
// chunk split, streams, and malformed or hostile frames.
import { test } from 'node:test';
import { deepStrictEqual, strictEqual, throws, ok, rejects } from 'node:assert';
import { Readable } from 'node:stream';
import {
  compressFrame, decompressFrame, createFrameEncoder, encodeFrameChunk, finishFrame,
  createFrameDecoder, decodeFrameChunk, finishFrameDecoding,
  compressStream, decompressStream, compressChunks, decompressChunks, compressBlock, Lz4Error,
} from '../dist/index.js';
import { text, jsonLogs, periodic, randomBytes, seededRandom } from './vectors/inputs.mjs';
import { legacyFrame } from './legacy.mjs';
import { runTool, assertSameBytes, skipWithoutTool as skip, skipUnlessSameLevelOne } from './lz4-tool.mjs';
import { xxh32 } from 'pure-xxhash';

const fails = (code, offset) => error => {
  ok(error instanceof Lz4Error, `expected an Lz4Error, got ${error}`);
  strictEqual(error.code, code, error.message);
  if (offset !== undefined) strictEqual(error.offset, offset, error.message);
  return true;
};
const concat = pieces => {
  const output = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let position = 0;
  for (const piece of pieces) { output.set(piece, position); position += piece.length; }
  return output;
};

/** 300 KiB of mixed content: text, then logs, then runs, then random bytes. */
const mixed = concat([text(100000, 1), jsonLogs(100000, 2), periodic(80000, 3), randomBytes(27200, 4)]);

const optionSets = [
  {},
  { blockSize: 65536 },
  { blockSize: 65536, linkedBlocks: true },
  { blockSize: 262144, blockChecksum: true, contentSize: true },
  { blockSize: 1048576, contentChecksum: false },
  { linkedBlocks: true, blockChecksum: true, contentChecksum: false, contentSize: true },
];

test('round trips with every option, across block boundaries', () => {
  for (const options of optionSets) {
    for (const length of [0, 1, 12, 13, 65535, 65536, 65537, 3 * 65536 + 5, mixed.length]) {
      const input = mixed.subarray(0, length);
      deepStrictEqual(decompressFrame(compressFrame(input, options)), input, `${JSON.stringify(options)} ${length}`);
    }
  }
});

test('the frame header records the options', () => {
  const frame = compressFrame(text(10), { blockSize: 65536, linkedBlocks: true, blockChecksum: true, contentSize: true });
  deepStrictEqual(Array.from(frame.subarray(0, 4)), [0x04, 0x22, 0x4d, 0x18]);
  strictEqual(frame[4], 0x40 | 0x10 | 0x08 | 0x04); // version, block checksum, content size, content checksum
  strictEqual(frame[5], 4 << 4); // 64 KiB blocks
  // A small input gets the smallest block size that holds it, as with the lz4 tool.
  strictEqual(compressFrame(text(100))[5], 4 << 4);
  strictEqual(compressFrame(text(70000))[5], 5 << 4);
  strictEqual(compressFrame(text(70000), { blockSize: 65536 })[5], 4 << 4);
  deepStrictEqual(Array.from(frame.subarray(6, 14)), [10, 0, 0, 0, 0, 0, 0, 0]);
});

test('incompressible blocks are stored uncompressed', () => {
  const input = randomBytes(1000, 9);
  const frame = compressFrame(input, { contentChecksum: false });
  strictEqual(frame.length, 7 + 4 + 1000 + 4);
  strictEqual(frame[7 + 3] & 0x80, 0x80);
});

// ---------------------------------------------------------------- the lz4 tool

test('the lz4 tool decodes pure-lz4 frames with every option', { skip }, () => {
  for (const options of optionSets) assertSameBytes(runTool(['-d'], compressFrame(mixed, options)), mixed, JSON.stringify(options));
});

test('pure-lz4 decodes the lz4 tool frames with every option', { skip }, () => {
  for (const flags of [['-1'], ['-B4'], ['-B5', '-BX'], ['-B6', '--content-size'], ['-B4', '-BD'], ['-BD', '-BX', '--no-frame-crc'], ['-9'], ['-12', '-B4', '-BD'], ['--fast=8']]) {
    assertSameBytes(decompressFrame(runTool(flags, mixed)), mixed, flags.join(' '));
  }
});

test('independent frames are byte for byte what lz4 -1 writes, at every block size', { skip: skipUnlessSameLevelOne }, () => {
  const input = concat([mixed, mixed, mixed, mixed]); // 1.2 MB: several blocks at the smaller sizes
  for (const [flag, blockSize] of [['-B4', 65536], ['-B5', 262144], ['-B6', 1048576], ['-B7', 4194304]]) {
    assertSameBytes(compressFrame(input, { blockSize }), runTool(['-1', flag], input), flag);
  }
  assertSameBytes(compressFrame(input, { blockSize: 65536, blockChecksum: true }), runTool(['-1', '-B4', '-BX'], input), '-BX');
});

test('pure-lz4 reads legacy frames, and frames, skippable frames and legacy frames back to back', { skip }, () => {
  assertSameBytes(decompressFrame(runTool(['-l'], mixed)), mixed);
  const skippable = Uint8Array.of(0x5a, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3);
  const joined = concat([compressFrame(mixed.subarray(0, 1000)), skippable, legacyFrame([compressBlock(mixed.subarray(1000, 5000))]), compressFrame(mixed.subarray(5000))]);
  assertSameBytes(decompressFrame(joined), mixed);
  // The tool reads frames and skippable frames back to back too. (It refused
  // the stream above, with a legacy frame in the middle: ERROR_frameType_unknown.)
  const withoutLegacy = concat([compressFrame(mixed.subarray(0, 1000)), skippable, compressFrame(mixed.subarray(1000))]);
  assertSameBytes(runTool(['-d'], withoutLegacy), mixed);
  assertSameBytes(decompressFrame(withoutLegacy), mixed);
});

// ---------------------------------------------------------------- chunks and streams

/** Decode `frame` fed in pieces of the sizes `nextSize` gives. */
function decodeInPieces(frame, nextSize, options) {
  const decoder = createFrameDecoder(options);
  const pieces = [];
  for (let position = 0; position < frame.length;) {
    const size = Math.max(1, nextSize());
    decodeFrameChunk(decoder, frame.subarray(position, position + size), piece => pieces.push(piece));
    position += size;
  }
  finishFrameDecoding(decoder);
  return concat(pieces);
}

test('decoding gives the same content however the frame is split', () => {
  const random = seededRandom(5);
  for (const options of optionSets) {
    const frame = compressFrame(mixed, options);
    deepStrictEqual(decodeInPieces(frame, () => 4096), mixed, `${JSON.stringify(options)} 4096`);
    deepStrictEqual(decodeInPieces(frame, () => random() % 70000), mixed, `${JSON.stringify(options)} random`);
  }
  // Byte by byte through a small frame: every item split at every point.
  const small = compressFrame(mixed.subarray(0, 3000), { blockSize: 65536, blockChecksum: true, contentSize: true });
  deepStrictEqual(decodeInPieces(small, () => 1), mixed.subarray(0, 3000));
});

test('encoding in pieces writes exactly the frame compressFrame writes', () => {
  const random = seededRandom(6);
  for (const options of optionSets) {
    const { contentSize, ...rest } = options;
    const expected = compressFrame(mixed, options);
    // compressFrame picks the smallest block size that holds the input; give the encoder the same.
    rest.blockSize = [65536, 262144, 1048576, 4194304][(expected[5] >>> 4) - 4];
    const encoder = createFrameEncoder(contentSize ? { ...rest, contentSize: mixed.length } : rest);
    const pieces = [];
    for (let position = 0; position < mixed.length;) {
      const size = random() % 90000;
      encodeFrameChunk(encoder, mixed.subarray(position, position + size), piece => pieces.push(piece));
      position += size;
    }
    finishFrame(encoder, piece => pieces.push(piece));
    deepStrictEqual(concat(pieces), expected, JSON.stringify(options));
  }
});

test('Web Streams: compressStream and decompressStream round trip', async () => {
  const source = new ReadableStream({
    start(controller) {
      for (let position = 0; position < mixed.length; position += 10000) controller.enqueue(mixed.subarray(position, position + 10000));
      controller.close();
    },
  });
  const pieces = [];
  for await (const piece of source.pipeThrough(compressStream({ blockSize: 65536 })).pipeThrough(decompressStream())) pieces.push(piece);
  deepStrictEqual(concat(pieces), mixed);
  // Through a Response, as with fetch.
  const response = new Response(compressFrame(mixed));
  deepStrictEqual(new Uint8Array(await new Response(response.body.pipeThrough(decompressStream())).arrayBuffer()), mixed);
});

test('async iterables, including Node streams', async () => {
  const pieces = [];
  const compressed = compressChunks(Readable.from([mixed.subarray(0, 50000), Buffer.from(mixed.subarray(50000))]), { linkedBlocks: true });
  for await (const piece of decompressChunks(compressed)) pieces.push(piece);
  deepStrictEqual(concat(pieces), mixed);
});

test('a corrupt stream errors the stream', async () => {
  const frame = compressFrame(mixed, { blockChecksum: true });
  frame[2000] ^= 1;
  const readable = new Response(frame).body.pipeThrough(decompressStream());
  await rejects(new Response(readable).arrayBuffer(), fails('checksum-mismatch'));
});

// ---------------------------------------------------------------- malformed and hostile frames

test('not a frame: unknown magic number, empty input', () => {
  throws(() => decompressFrame(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)), fails('invalid-header', 0));
  throws(() => decompressFrame(new Uint8Array(0)), fails('truncated', 0));
});

test('a descriptor with a wrong version, reserved bits, block size code or checksum', () => {
  const good = compressFrame(new Uint8Array(0), { blockSize: 65536, contentChecksum: false });
  const withByte = (index, value) => { const frame = Uint8Array.from(good); frame[index] = value; return frame; };
  throws(() => decompressFrame(withByte(4, 0x80)), fails('invalid-header', 4));
  throws(() => decompressFrame(withByte(4, 0x42)), fails('invalid-header', 4));
  throws(() => decompressFrame(withByte(5, 0x30)), fails('invalid-header', 5));
  throws(() => decompressFrame(withByte(5, 0x41)), fails('invalid-header', 4));
  throws(() => decompressFrame(withByte(6, good[6] ^ 1)), fails('checksum-mismatch', 6));
});

test('a frame that needs a dictionary is unsupported', () => {
  // FLG 0x61 (version, independent, dictionary ID), BD 0x40, dictionary ID 0, checksum.
  const descriptor = Uint8Array.of(0x61, 0x40, 0, 0, 0, 0);
  const frame = concat([Uint8Array.of(0x04, 0x22, 0x4d, 0x18), descriptor, Uint8Array.of(0)]);
  throws(() => decompressFrame(frame), fails('unsupported'));
});

test('checksums: block, content', () => {
  const block = compressFrame(mixed.subarray(0, 5000), { blockChecksum: true, contentChecksum: false });
  block[block.length - 5] ^= 1; // the block checksum's last byte
  throws(() => decompressFrame(block), fails('checksum-mismatch'));
  const content = compressFrame(mixed.subarray(0, 5000));
  content[content.length - 1] ^= 1;
  throws(() => decompressFrame(content), fails('checksum-mismatch', content.length - 4));
});

test('a block larger than the frame block size is refused before it is read', () => {
  const frame = compressFrame(randomBytes(70000), { blockSize: 65536, contentChecksum: false });
  // Claim 1 MiB for the first block's size field.
  frame.set([0, 0, 0x10, 0], 7);
  throws(() => decompressFrame(frame), fails('invalid-block-size', 7));
});

test('a block that decodes to more than its frame block size is refused, even after a frame with bigger blocks', () => {
  // A 64 KiB-block frame with linked blocks, holding one small block that
  // decodes to 70,000 bytes: the literal "a", a match of 69,994 copies of it
  // (offset 1; length 4 + 15 + 274 × 255 + 105), then five literals.
  const block = concat([Uint8Array.of(0x1f, 0x61, 0x01, 0x00), new Uint8Array(274).fill(255), Uint8Array.of(105, 0x50), new TextEncoder().encode('bcdef')]);
  const descriptor = Uint8Array.of(0x40, 0x40); // version 1, linked blocks, no checksums; 64 KiB blocks
  const blockSizeField = Uint8Array.of(block.length & 0xff, block.length >>> 8, 0, 0);
  const oversized = concat([Uint8Array.of(0x04, 0x22, 0x4d, 0x18), descriptor, Uint8Array.of((xxh32(descriptor) >>> 8) & 0xff), blockSizeField, block, new Uint8Array(4)]);
  throws(() => decompressFrame(oversized), fails('invalid-block-size'));
  // A frame of 4 MiB blocks first grows the decoder's window to about 1 MiB;
  // the 64 KiB limit must still hold in the frame after it.
  const bigBlocks = compressFrame(text(1 << 20, 5), { blockSize: 4194304, linkedBlocks: true });
  throws(() => decompressFrame(concat([bigBlocks, oversized])), fails('invalid-block-size'));
});

test('content that does not match the declared size', () => {
  // Decoding: declare 1001 bytes for 1000, with a header checksum that matches.
  const frame = compressFrame(text(1000), { contentSize: true, contentChecksum: false });
  frame[6] = 0xe9;
  frame[7] = 0x03;
  frame[14] = (xxh32(frame.subarray(4, 14)) >>> 8) & 0xff;
  throws(() => decompressFrame(frame), fails('size-mismatch'));
  // Encoding: finishing with less than the declared size.
  const encoder = createFrameEncoder({ contentSize: 1001 });
  encodeFrameChunk(encoder, text(1000), () => {});
  throws(() => finishFrame(encoder, () => {}), fails('size-mismatch'));
});

test('maxSize limits the content of the whole input, declared or not', () => {
  const input = periodic(300000);
  throws(() => decompressFrame(compressFrame(input), { maxSize: 100000 }), fails('output-limit'));
  throws(() => decompressFrame(compressFrame(input, { contentSize: true }), { maxSize: 100000 }), fails('output-limit', 4));
  deepStrictEqual(decompressFrame(compressFrame(input), { maxSize: 300000 }), input);
});

test('a frame cut short anywhere is an error, never short content', () => {
  const frame = compressFrame(mixed.subarray(0, 2000), { blockSize: 65536, blockChecksum: true, contentSize: true });
  for (let length = 0; length < frame.length; length++) {
    throws(() => decompressFrame(frame.subarray(0, length)), fails('truncated'), `cut at ${length}`);
  }
});

test('fuzz: corrupted frames decode or fail with an Lz4Error', () => {
  const random = seededRandom(31);
  const sources = [
    compressFrame(mixed.subarray(0, 20000), { blockSize: 65536 }),
    compressFrame(mixed.subarray(0, 20000), { blockSize: 65536, linkedBlocks: true, blockChecksum: true }),
  ];
  for (let round = 0; round < 2000; round++) {
    const frame = Uint8Array.from(sources[round % 2]);
    for (let edit = 0; edit < 1 + (random() % 3); edit++) frame[random() % frame.length] = random() >>> 24;
    try {
      decompressFrame(frame, { maxSize: 1 << 20 });
    } catch (error) {
      if (!(error instanceof Lz4Error)) throw error;
    }
  }
});
