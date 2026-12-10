// The browser benchmark: pure-lz4 against LZ4 compiled to WebAssembly, each
// measured through its public JavaScript API, so the cost of crossing into
// WASM and copying data in and out is included.
//
// Each page load measures one library on one workload and stores the result
// in localStorage, then loads the next: every measurement starts from a fresh
// page, as the Node benchmark runs each workload in its own process. The last
// page shows the table, and puts the rows in `window.benchmarkResults`.
import { jsonLogs, text, floats } from '../../test/vectors/inputs.mjs';

const MiB = 1 << 20;
const durationMs = 200;
const rounds = 5;

async function sourceCode(length) {
  const response = await fetch('/node_modules/typescript/lib/typescript.js');
  return new Uint8Array(await response.arrayBuffer()).slice(0, length);
}

const workloads = {
  'JSON logs 1 MiB': () => jsonLogs(MiB),
  'source code 1 MiB': () => sourceCode(MiB),
  'English-like text 1 MiB': () => text(MiB, 7),
  'float64 array 1 MiB': () => floats(MiB / 8),
  'JSON logs 4 KiB': () => jsonLogs(4096, 11),
  'JSON record 256 B': () => jsonLogs(256, 12),
};

/** Each library through its own API. `sized` libraries have only the 4-byte
 * size-prefixed block form; `async` ones return promises. */
const libraries = {
  'pure-lz4': async () => {
    const lz4 = await import('/dist/index.js');
    return {
      kind: 'pure JS',
      compressBlock: input => lz4.compressBlock(input),
      decompressBlock: (block, size) => lz4.decompressBlock(block, { size }),
      compressFrame: input => lz4.compressFrame(input),
      decompressFrame: frame => lz4.decompressFrame(frame),
    };
  },
  'lz4-wasm': async () => {
    const bindings = await import('/node_modules/lz4-wasm/lz4_wasm_bg.js');
    const { instance } = await WebAssembly.instantiateStreaming(fetch('/node_modules/lz4-wasm/lz4_wasm_bg.wasm'), { './lz4_wasm_bg.js': bindings });
    bindings.setWasmExports(instance.exports);
    return {
      kind: 'WASM (lz4_flex)',
      sized: true,
      compressSized: input => bindings.compress(input),
      decompressSized: bytes => bindings.decompress(bytes),
    };
  },
  '@paddor/lz4rip': async () => {
    const lz4rip = await import('/node_modules/@paddor/lz4rip/src/mod.js');
    await lz4rip.init();
    return {
      kind: 'WASM (Rust)',
      compressBlock: input => lz4rip.compress(input),
      decompressBlock: (block, size) => lz4rip.decompress(block, size),
      compressFrame: input => lz4rip.compressFrame(input),
      decompressFrame: frame => lz4rip.decompressFrame(frame),
    };
  },
};

let sink = 0;
/** Median ns per call over `rounds` timed runs of at least `durationMs`, after a warm-up run. */
async function measure(run, isAsync) {
  const timeRun = async duration => {
    let calls = 0;
    const start = performance.now();
    let now = start;
    do {
      const result = isAsync ? await run() : run();
      sink = (sink + result.length) | 0;
      calls++;
      now = performance.now();
    } while (now - start < duration);
    return (now - start) * 1e6 / calls;
  };
  await timeRun(durationMs);
  const results = [];
  for (let round = 0; round < rounds; round++) results.push(await timeRun(durationMs));
  results.sort((left, right) => left - right);
  return results[Math.floor(rounds / 2)];
}

const same = (left, right) => left.length === right.length && left.every((byte, index) => byte === right[index]);

async function measureOne(workloadName, libraryName) {
  const input = await workloads[workloadName]();
  const library = await libraries[libraryName]();
  const pure = await import('/dist/index.js');
  const isAsync = library.async === true;
  const call = async (run) => (isAsync ? await run() : run());
  const rows = [];
  const record = (operation, compressed, ns) => rows.push({ workload: workloadName, library: libraryName, kind: library.kind, operation, ns, inputLength: input.length, compressedLength: compressed.length });

  if (library.compressBlock) {
    const block = new Uint8Array(await call(() => library.compressBlock(input)));
    // Standard blocks: pure-lz4 must read every library's, and they must round trip.
    if (!same(pure.decompressBlock(block, { size: input.length }), input)) throw new Error(`${libraryName}: its block is not one pure-lz4 reads back to the input`);
    if (!same(new Uint8Array(await call(() => library.decompressBlock(block, input.length))), input)) throw new Error(`${libraryName}: block round trip failed`);
    record('compress block', block, await measure(() => library.compressBlock(input), isAsync));
    record('decompress block', block, await measure(() => library.decompressBlock(block, input.length), isAsync));
  }
  if (library.sized) {
    const sized = new Uint8Array(library.compressSized(input));
    if (!same(pure.decompressWithSize(sized), input)) throw new Error(`${libraryName}: size-prefixed round trip failed`);
    record('compress block', sized, await measure(() => library.compressSized(input), false));
    record('decompress block', sized, await measure(() => library.decompressSized(sized), false));
  }
  if (library.compressFrame) {
    const frame = new Uint8Array(await call(() => library.compressFrame(input)));
    if (!same(pure.decompressFrame(frame), input)) throw new Error(`${libraryName}: its frame is not one pure-lz4 reads back to the input`);
    record('compress frame', frame, await measure(() => library.compressFrame(input), isAsync));
    record('decompress frame', frame, await measure(() => library.decompressFrame(frame), isAsync));
  }
  return rows;
}

// ---------------------------------------------------------------- driving the page loads

const plan = Object.keys(workloads).flatMap(workload => Object.keys(libraries).map(library => [workload, library]));
const storeKey = 'pure-lz4-browser-benchmark';
const params = new URLSearchParams(location.search);
const step = Number(params.get('step') ?? 0);
const stored = step === 0 ? { rows: [], errors: [] } : JSON.parse(localStorage.getItem(storeKey) ?? '{"rows":[],"errors":[]}');
const status = document.getElementById('status');

if (step < plan.length) {
  const [workload, library] = plan[step];
  status.textContent = `${step + 1}/${plan.length}: ${library} on ${workload}…`;
  try {
    stored.rows.push(...await measureOne(workload, library));
  } catch (error) {
    stored.errors.push(`${library} on ${workload}: ${error.message}`);
  }
  localStorage.setItem(storeKey, JSON.stringify(stored));
  location.href = `?step=${step + 1}`;
} else {
  status.textContent = `${navigator.userAgent}. Median of ${rounds} rounds of ${durationMs} ms, a fresh page for each library and workload.`;
  window.benchmarkResults = stored;
  const format = row => row.inputLength >= MiB ? `${(row.inputLength / row.ns * 1000).toFixed(0)} MB/s` : row.ns >= 10000 ? `${(row.ns / 1000).toFixed(1)} µs` : `${row.ns.toFixed(0)} ns`;
  const names = Object.keys(libraries);
  let html = '';
  for (const operation of ['compress block', 'decompress block', 'compress frame', 'decompress frame']) {
    html += `<h2>${operation}</h2><table><tr><th>workload</th>${names.map(name => `<th>${name}</th>`).join('')}</tr>`;
    for (const workload of Object.keys(workloads)) {
      const cells = names.map(name => {
        const row = stored.rows.find(item => item.workload === workload && item.library === name && item.operation === operation);
        return `<td>${row ? `${format(row)} (${(row.compressedLength / row.inputLength * 100).toFixed(1)}%)` : '–'}</td>`;
      });
      html += `<tr><td>${workload}</td>${cells.join('')}</tr>`;
    }
    html += '</table>';
  }
  if (stored.errors.length) html += `<h2>Errors</h2><pre>${stored.errors.join('\n')}</pre>`;
  document.getElementById('results').innerHTML = html;
  console.log('checksum', sink);
}
