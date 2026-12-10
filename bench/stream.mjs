// The streaming benchmark in Node: a file streamed through compression to
// another file, and back, read in chunks of 1 KiB to 1 MiB.
//   npm install --no-save --package-lock=false lz4
//   npm run build && node bench/stream.mjs
//
// Each library, direction and chunk size runs in its own process (the parent
// re-runs this script with STREAM_CASE set), with the files in the page cache:
// the median of STREAM_RUNS runs after a warm-up. Every library decompresses
// the same file, written by the lz4 tool (or, without it, by pure-lz4) with
// the tool's defaults: 4 MiB independent blocks and a content checksum.
// Two references: a plain copy through the same streams (the I/O floor), and
// the lz4 tool itself, file to file with no JavaScript at all, on one thread (-T1).
import { execFileSync, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const directory = join(tmpdir(), 'pure-lz4-stream-bench');
const inputPath = join(directory, 'input.bin');
const compressedPath = join(directory, 'input.bin.lz4');
const runs = Number(process.env.STREAM_RUNS || 5);
const chunkSizes = [1024, 16384, 65536, 1 << 20];

const lz4 = await import('../dist/index.js');

/** How each library streams, as `(chunkSize, from, to) => Promise`. */
const libraries = {
  'pure-lz4 (Web Streams)': {
    compress: (chunkSize, from, to) => Readable.toWeb(createReadStream(from, { highWaterMark: chunkSize }))
      .pipeThrough(lz4.compressStream()).pipeTo(Writable.toWeb(createWriteStream(to))),
    decompress: (chunkSize, from, to) => Readable.toWeb(createReadStream(from, { highWaterMark: chunkSize }))
      .pipeThrough(lz4.decompressStream()).pipeTo(Writable.toWeb(createWriteStream(to))),
  },
  'pure-lz4 (async iterables)': {
    compress: (chunkSize, from, to) => pipeline(createReadStream(from, { highWaterMark: chunkSize }), source => lz4.compressChunks(source), createWriteStream(to)),
    decompress: (chunkSize, from, to) => pipeline(createReadStream(from, { highWaterMark: chunkSize }), source => lz4.decompressChunks(source), createWriteStream(to)),
  },
  'lz4 (node-lz4, native)': {
    available: () => load('lz4') !== undefined,
    compress: (chunkSize, from, to) => pipeline(createReadStream(from, { highWaterMark: chunkSize }), load('lz4').createEncoderStream(), createWriteStream(to)),
    decompress: (chunkSize, from, to) => pipeline(createReadStream(from, { highWaterMark: chunkSize }), load('lz4').createDecoderStream(), createWriteStream(to)),
  },
  'pure-lz4 core, from memory (no streams, no I/O)': {
    compress: (chunkSize, from, to) => fromMemory(chunkSize, from, to, lz4.createFrameEncoder, lz4.encodeFrameChunk, lz4.finishFrame),
    decompress: (chunkSize, from, to) => fromMemory(chunkSize, from, to, lz4.createFrameDecoder, lz4.decodeFrameChunk, decoder => lz4.finishFrameDecoding(decoder)),
  },
  'copy, no compression (I/O floor)': {
    // The uncompressed file both ways: the cost of streaming 64 MiB through Node's file streams.
    compress: (chunkSize, from, to) => pipeline(createReadStream(inputPath, { highWaterMark: chunkSize }), createWriteStream(to)),
    decompress: (chunkSize, from, to) => pipeline(createReadStream(inputPath, { highWaterMark: chunkSize }), createWriteStream(to)),
  },
};

/** The incremental core fed `chunkSize` views of the file, already in memory:
 * what pure-lz4 itself costs per chunk, without streams or I/O. The file is
 * read on the first (warm-up) call, which also writes the output to check. */
const loaded = new Map();
async function fromMemory(chunkSize, from, to, create, push, finish) {
  const firstCall = !loaded.has(from);
  if (firstCall) loaded.set(from, readFileSync(from));
  const bytes = loaded.get(from);
  const state = create();
  const pieces = [];
  const onData = firstCall ? piece => pieces.push(piece) : () => {};
  for (let position = 0; position < bytes.length; position += chunkSize) push(state, bytes.subarray(position, position + chunkSize), onData);
  finish(state, onData);
  if (firstCall) writeFileSync(to, Buffer.concat(pieces));
}

function load(name) {
  try {
    return require(name);
  } catch {
    return undefined;
  }
}

const hasTool = spawnSync('lz4', ['--version']).status === 0;

/** 64 MiB of mixed content: JSON logs, source code, text and floats, in 1 MiB pieces. */
async function prepareFiles() {
  mkdirSync(directory, { recursive: true });
  if (existsSync(inputPath) && existsSync(compressedPath)) return;
  const { workloads } = await import('./corpus.mjs');
  const pieces = workloads.filter(([name]) => /^(JSON logs|source code|English-like text|float64 array) 1 MiB$/.test(name)).map(([, make]) => make());
  const input = new Uint8Array(64 << 20);
  for (let index = 0; index < 64; index++) input.set(pieces[index % pieces.length], index << 20);
  writeFileSync(inputPath, input);
  if (hasTool) execFileSync('lz4', ['-1', '-T1', '-f', '-q', inputPath, compressedPath]);
  else writeFileSync(compressedPath, lz4.compressFrame(input));
}

const median = values => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];

async function timeCase(libraryName, direction, chunkSize) {
  const run = libraries[libraryName][direction];
  const [from, to] = direction === 'compress' ? [inputPath, join(directory, 'out.lz4')] : [compressedPath, join(directory, 'out.bin')];
  await run(chunkSize, from, to); // warm-up
  const times = [];
  for (let index = 0; index < runs; index++) {
    const started = performance.now();
    await run(chunkSize, from, to);
    times.push(performance.now() - started);
  }
  // The output must be right: the input itself, or a frame that decodes to it.
  const output = readFileSync(to);
  const expected = readFileSync(inputPath);
  const content = direction === 'decompress' || libraryName.startsWith('copy') ? output : lz4.decompressFrame(output, { maxSize: 1 << 30 });
  if (Buffer.compare(Buffer.from(content.buffer, content.byteOffset, content.length), expected) !== 0) {
    throw new Error(`${libraryName} ${direction}: wrong output`);
  }
  return median(times);
}

if (process.env.STREAM_CASE) {
  await prepareFiles();
  const { library, direction, chunkSize } = JSON.parse(process.env.STREAM_CASE);
  console.log(JSON.stringify({ milliseconds: await timeCase(library, direction, chunkSize) }));
} else {
  await prepareFiles();
  const inputBytes = statSync(inputPath).size;
  const results = [];
  for (const [library, entry] of Object.entries(libraries)) {
    if (entry.available && !entry.available()) continue;
    for (const direction of ['compress', 'decompress']) {
      for (const chunkSize of chunkSizes) {
        process.stderr.write(`${library} ${direction} ${chunkSize}\n`);
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
          env: { ...process.env, STREAM_CASE: JSON.stringify({ library, direction, chunkSize }) }, encoding: 'utf8',
        });
        const line = child.stdout.trim().split('\n').pop();
        if (child.status === 0 && line) {
          results.push({ library, direction, chunkSize, milliseconds: JSON.parse(line).milliseconds });
        } else {
          // A library that fails is reported as failing, with its error, not left out.
          const error = (child.stderr.match(/^\w*Error.*$/m) ?? ['failed'])[0];
          results.push({ library, direction, chunkSize, error });
        }
      }
    }
  }
  const toolTimes = {};
  if (hasTool) {
    for (const [direction, args] of [['compress', ['-1', '-T1', '-f', '-q', inputPath, join(directory, 'tool.lz4')]], ['decompress', ['-d', '-f', '-q', compressedPath, join(directory, 'tool.bin')]]]) {
      execFileSync('lz4', args);
      const times = [];
      for (let index = 0; index < runs; index++) {
        const started = performance.now();
        execFileSync('lz4', args);
        times.push(performance.now() - started);
      }
      toolTimes[direction] = median(times);
    }
  }

  const label = size => (size >= 1 << 20 ? `${size >> 20} MiB` : `${size >> 10} KiB`);
  const rate = milliseconds => `${(inputBytes / 1e6 / (milliseconds / 1000)).toFixed(0)} MB/s`;
  console.log(`Node ${process.version}, ${process.platform}/${process.arch}. ${inputBytes >> 20} MiB file to file, median of ${runs} runs, each case in its own process.`);
  console.log('MB/s of uncompressed data; the column is the read chunk size.');
  for (const direction of ['compress', 'decompress']) {
    console.log(`\n### ${direction === 'compress' ? 'Compress' : 'Decompress'}, file to file\n`);
    console.log(`| Library | ${chunkSizes.map(label).join(' | ')} |`);
    console.log(`| --- |${' ---: |'.repeat(chunkSizes.length)}`);
    for (const library of [...new Set(results.map(row => row.library))]) {
      const cells = chunkSizes.map(chunkSize => {
        const row = results.find(item => item.library === library && item.direction === direction && item.chunkSize === chunkSize);
        return row.error ? `fails: ${row.error}` : rate(row.milliseconds);
      });
      console.log(`| ${library} | ${cells.join(' | ')} |`);
    }
    if (toolTimes[direction]) console.log(`| lz4 tool (C, no JavaScript) | ${rate(toolTimes[direction])} | | | |`);
  }
}
