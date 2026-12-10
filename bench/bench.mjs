// Times pure-lz4 and every installed library (see test/libraries.mjs) on the
// workloads in corpus.mjs. Run one workload per process with isolated.mjs:
// workloads sharing a process skew each other's V8 type feedback.
//   BENCH_FILTER='^JSON logs 1 MiB$' node bench/bench.mjs
import { performance } from 'node:perf_hooks';
import {
  compressBlock, compressBlockInto, compressBound, decompressBlock, decompressBlockInto,
  compressWithSize, decompressWithSize, compressFrame, decompressFrame,
} from '../dist/index.js';
import { workloads } from './corpus.mjs';
import { loadLibraries } from '../test/libraries.mjs';

const durationMs = Number(process.env.BENCH_MS || 200);
const rounds = Number(process.env.BENCH_ROUNDS || 5);
const filter = process.env.BENCH_FILTER ? new RegExp(process.env.BENCH_FILTER) : undefined;
const only = process.env.BENCH_LIBRARIES ? new Set(process.env.BENCH_LIBRARIES.split(',')) : undefined;
const libraries = loadLibraries().filter(library => only === undefined || only.has(library.name));
let sink = 0;

/** Median ns per call over `rounds` timed runs, after a warm-up run. */
function measure(run) {
  const timeRun = duration => {
    let calls = 0;
    const start = performance.now();
    let now = start;
    do {
      sink = (sink + run()) | 0;
      calls++;
      now = performance.now();
    } while (now - start < duration);
    return (now - start) * 1e6 / calls;
  };
  timeRun(Math.min(200, durationMs));
  const results = Array.from({ length: rounds }, () => timeRun(durationMs)).sort((a, b) => a - b);
  return results[Math.floor(results.length / 2)];
}

const same = (left, right) => left.length === right.length && left.every((byte, index) => byte === right[index]);

if (process.env.BENCH_LIST) {
  console.log(JSON.stringify({
    workloads: workloads.map(([name]) => name),
    libraries: libraries.map(({ name, version, kind, sized }) => ({ name, version, kind, sized })),
  }));
  process.exit(0);
}

const rows = [];
const record = (workload, library, operation, inputLength, outputLength, ns) =>
  rows.push({ workload, library, operation, ns: Number(ns.toFixed(1)), inputLength, compressedLength: outputLength });

for (const [name, make] of workloads) {
  if (filter && !filter.test(name)) continue;
  const input = make();
  const block = compressBlock(input);
  const sized = compressWithSize(input);
  if (!same(decompressBlock(block), input)) throw new Error(`${name}: pure-lz4 round trip failed`);
  const destination = new Uint8Array(compressBound(input.length));
  const output = new Uint8Array(input.length);

  if (process.env.BENCH_OURS !== '0') {
    record(name, 'pure-lz4', 'compress', input.length, block.length, measure(() => compressBlock(input).length));
    record(name, 'pure-lz4', 'compress into', input.length, block.length, measure(() => compressBlockInto(input, destination, 0)));
    record(name, 'pure-lz4', 'decompress', input.length, block.length, measure(() => decompressBlock(block, { size: input.length }).length));
    record(name, 'pure-lz4', 'decompress unknown size', input.length, block.length, measure(() => decompressBlock(block).length));
    record(name, 'pure-lz4', 'decompress into', input.length, block.length, measure(() => decompressBlockInto(block, output, 0)));
    record(name, 'pure-lz4', 'compress sized', input.length, sized.length, measure(() => compressWithSize(input).length));
    record(name, 'pure-lz4', 'decompress sized', input.length, sized.length, measure(() => decompressWithSize(sized).length));
    const frame = compressFrame(input);
    record(name, 'pure-lz4', 'compress frame', input.length, frame.length, measure(() => compressFrame(input).length));
    record(name, 'pure-lz4', 'decompress frame', input.length, frame.length, measure(() => decompressFrame(frame).length));
    // Without the content checksum, which lz4js and lz4-lite neither write by default nor verify.
    const unchecked = compressFrame(input, { contentChecksum: false });
    record(name, 'pure-lz4', 'compress frame unchecked', input.length, unchecked.length, measure(() => compressFrame(input, { contentChecksum: false }).length));
    record(name, 'pure-lz4', 'decompress frame unchecked', input.length, unchecked.length, measure(() => decompressFrame(unchecked).length));
  }

  for (const library of libraries) {
    if (library.compressFrame) {
      const theirs = library.compressFrame(input);
      if (!same(decompressFrame(theirs), input) || !same(new Uint8Array(library.decompressFrame(theirs)), input)) throw new Error(`${library.name}: frame round trip failed`);
      record(name, library.name, 'compress frame', input.length, theirs.length, measure(() => library.compressFrame(input).length));
      record(name, library.name, 'decompress frame', input.length, theirs.length, measure(() => library.decompressFrame(theirs).length));
    }
    if (library.sized) {
      const theirs = library.compressSized(input);
      if (!same(decompressWithSize(theirs), input) || !same(new Uint8Array(library.decompressSized(theirs)), input)) throw new Error(`${library.name}: round trip failed`);
      record(name, library.name, 'compress sized', input.length, theirs.length, measure(() => library.compressSized(input).length));
      record(name, library.name, 'decompress sized', input.length, theirs.length, measure(() => library.decompressSized(theirs).length));
    } else {
      const theirs = library.compressBlock(input) ?? block; // some write no block for incompressible input
      if (!same(library.decompressBlock(theirs, input.length), input)) throw new Error(`${library.name}: round trip failed`);
      record(name, library.name, 'compress', input.length, theirs.length, measure(() => (library.compressBlock(input) ?? block).length));
      record(name, library.name, 'decompress', input.length, theirs.length, measure(() => library.decompressBlock(theirs, input.length).length));
    }
  }
}

if (process.env.BENCH_JSON) {
  console.log(JSON.stringify(rows));
} else {
  console.log(`Node ${process.version}; ${rounds} rounds x >=${durationMs} ms (median)`);
  console.table(rows.map(row => ({ ...row, 'MB/s': Number((row.inputLength / row.ns * 1000).toFixed(0)) })));
  console.log('Checksum:', sink);
}
