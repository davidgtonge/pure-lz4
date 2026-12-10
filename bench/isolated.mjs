// Runs every workload of bench.mjs in its own Node process and prints
// markdown tables comparing pure-lz4 with every installed library (see
// test/libraries.mjs). Workloads sharing a process skew each other's V8 type
// feedback.
//   npm install --no-save --package-lock=false lz4js lz4-lite lz4 lz4-napi lz4-wasm-nodejs
//   BENCH_MS=200 BENCH_ROUNDS=5 npm run bench:isolated
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const benchPath = fileURLToPath(new URL('./bench.mjs', import.meta.url));
const run = env => execFileSync(process.execPath, [benchPath], { env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 26 });
const escape = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const { workloads, libraries } = JSON.parse(run({ BENCH_LIST: '1' }));
const only = process.env.ISOLATED_FILTER ? new RegExp(process.env.ISOLATED_FILTER) : undefined;
const rows = [];
for (const workload of workloads) {
  if (only && !only.test(workload)) continue;
  process.stderr.write(`${workload}\n`);
  rows.push(...JSON.parse(run({ BENCH_JSON: '1', BENCH_FILTER: `^${escape(workload)}$` })));
}

const find = (workload, library, operation) => rows.find(row => row.workload === workload && row.library === library && row.operation === operation);
const isSmall = workload => /\b(KiB|B)$/.test(workload) && !/MiB$/.test(workload);
const format = (row, workload) => {
  if (row === undefined) return '–';
  if (isSmall(workload)) return row.ns >= 10000 ? `${(row.ns / 1000).toFixed(1)} µs` : `${row.ns.toFixed(0)} ns`;
  return `${(row.inputLength / row.ns * 1000).toFixed(0)} MB/s`;
};
const ratioText = row => row === undefined ? '' : ` (${(row.compressedLength / row.inputLength * 100).toFixed(1)}%)`;
const blockLibraries = libraries.filter(library => !library.sized).map(library => library.name);
const sizedLibraries = libraries.filter(library => library.sized).map(library => library.name);
const names = [...new Set(rows.map(row => row.workload))];

console.log(`Node ${process.version}, ${process.platform}/${process.arch}. Each workload in its own process; median of ${process.env.BENCH_ROUNDS || 5} rounds.`);
console.log(`Libraries: ${libraries.map(library => `${library.name} ${library.version} (${library.kind})`).join(', ')}.`);
console.log('MiB workloads in MB/s of uncompressed data (higher is better); small ones in time per call (lower is better). Compressed size as % of input in brackets.');
console.log('"vs best" is the fastest other library divided by pure-lz4: above 1 means pure-lz4 is faster.');

const table = (title, operation, theirOperation, others, showRatio) => {
  console.log(`\n### ${title}\n`);
  console.log(`| Workload | pure-lz4 | ${others.join(' | ')} | vs best |`);
  console.log(`| --- | ---: |${' ---: |'.repeat(others.length + 1)}`);
  for (const workload of names) {
    const ours = find(workload, 'pure-lz4', operation);
    const theirs = others.map(name => find(workload, name, theirOperation));
    const times = theirs.filter(row => row !== undefined).map(row => row.ns);
    const best = times.length ? Math.min(...times) : undefined;
    const cell = (row) => format(row, workload) + (showRatio ? ratioText(row) : '');
    console.log(`| ${workload} | ${cell(ours)} | ${theirs.map(cell).join(' | ')} | ${best === undefined ? '–' : `${(best / ours.ns).toFixed(2)}×`} |`);
  }
};

table('Compress a block', 'compress', 'compress', blockLibraries, true);
table('Decompress a block (size known, new output)', 'decompress', 'decompress', blockLibraries, false);
const framedLibraries = libraries.filter(library => library.name !== 'lz4-wasm-nodejs').map(library => library.name);
table('Compress a frame (each library\'s defaults)', 'compress frame', 'compress frame', framedLibraries, true);
table('Decompress a frame', 'decompress frame', 'decompress frame', framedLibraries, false);
table('Compress, size-prefixed', 'compress sized', 'compress sized', sizedLibraries, true);
table('Decompress, size-prefixed', 'decompress sized', 'decompress sized', sizedLibraries, false);

console.log('\n### pure-lz4 interfaces\n');
const operations = ['compress', 'compress into', 'decompress', 'decompress unknown size', 'decompress into', 'compress frame', 'compress frame unchecked', 'decompress frame', 'decompress frame unchecked'];
console.log(`| Workload | ${operations.join(' | ')} |`);
console.log(`| --- |${' ---: |'.repeat(operations.length)}`);
for (const workload of names) console.log(`| ${workload} | ${operations.map(operation => format(find(workload, 'pure-lz4', operation), workload)).join(' | ')} |`);
