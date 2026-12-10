// The browser streaming benchmark: 32 MiB pushed through each library's
// TransformStream in chunks of 1 KiB to 1 MiB, from memory into a sink that
// counts bytes, so the time is the streams and the codec, with no I/O. Each
// chunk is a new view of the input, as a network body delivers new chunks.
//
// As in run.mjs, each library, direction and chunk size gets a fresh page; the
// median of 3 runs after a warm-up, every output checked first. gzip through
// the browser's own CompressionStream is there for scale only: a different
// algorithm, implemented natively.
import { jsonLogs, text, floats } from '../../test/vectors/inputs.mjs';

const MiB = 1 << 20;
const runs = 3;
const chunkSizes = [1024, 16384, 65536, MiB];

async function makeInput() {
  const response = await fetch('/node_modules/typescript/lib/typescript.js');
  const source = new Uint8Array(await response.arrayBuffer()).slice(0, MiB);
  const pieces = [jsonLogs(MiB), source, text(MiB, 7), floats(MiB / 8)];
  const input = new Uint8Array(32 * MiB);
  for (let index = 0; index < 32; index++) input.set(pieces[index % pieces.length], index * MiB);
  return input;
}

const libraries = {
  'pure-lz4': async () => {
    const lz4 = await import('/dist/index.js');
    return { compress: () => lz4.compressStream(), decompress: () => lz4.decompressStream(), compressWhole: input => lz4.compressFrame(input) };
  },
  'gzip, built in (reference)': async () => ({
    compress: () => new CompressionStream('gzip'),
    decompress: () => new DecompressionStream('gzip'),
    compressWhole: async input => new Uint8Array(await new Response(new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()),
  }),
};

/** A stream of `chunkSize` views of `bytes`, made as they are read. */
function chunked(bytes, chunkSize) {
  let position = 0;
  return new ReadableStream({
    pull(controller) {
      if (position >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(position, position + chunkSize));
      position += chunkSize;
    },
  }, { highWaterMark: 4 });
}

/** Stream `bytes` through `transform`; returns the output length, or every piece with `keep`. */
async function streamThrough(bytes, chunkSize, transform, keep) {
  let length = 0;
  const pieces = [];
  await chunked(bytes, chunkSize).pipeThrough(transform).pipeTo(new WritableStream({
    write(piece) {
      length += piece.length;
      if (keep) pieces.push(piece);
    },
  }));
  return keep ? pieces : length;
}

const joined = pieces => {
  const output = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let position = 0;
  for (const piece of pieces) { output.set(piece, position); position += piece.length; }
  return output;
};
const same = (left, right) => left.length === right.length && left.every((byte, index) => byte === right[index]);

async function measureOne(libraryName, direction, chunkSize) {
  const input = await makeInput();
  const library = await libraries[libraryName]();
  const source = direction === 'compress' ? input : await library.compressWhole(input);
  const transform = direction === 'compress' ? library.compress : library.decompress;
  // Check the output once: decompressed content, or a stream that decompresses to the input.
  const output = joined(await streamThrough(source, chunkSize, transform(), true));
  const content = direction === 'decompress' ? output : joined(await streamThrough(output, MiB, library.decompress(), true));
  if (!same(content, input)) throw new Error('wrong output');
  await streamThrough(source, chunkSize, transform(), false); // warm-up
  const times = [];
  for (let run = 0; run < runs; run++) {
    const started = performance.now();
    await streamThrough(source, chunkSize, transform(), false);
    times.push(performance.now() - started);
  }
  times.sort((left, right) => left - right);
  return { library: libraryName, direction, chunkSize, inputLength: input.length, milliseconds: times[Math.floor(runs / 2)] };
}

const plan = Object.keys(libraries).flatMap(library => ['compress', 'decompress'].flatMap(direction => chunkSizes.map(chunkSize => [library, direction, chunkSize])));
const storeKey = 'pure-lz4-browser-stream-benchmark';
const step = Number(new URLSearchParams(location.search).get('step') ?? 0);
const stored = step === 0 ? { rows: [], errors: [] } : JSON.parse(localStorage.getItem(storeKey) ?? '{"rows":[],"errors":[]}');
const status = document.getElementById('status');

if (step < plan.length) {
  const [library, direction, chunkSize] = plan[step];
  status.textContent = `${step + 1}/${plan.length}: ${library} ${direction}, ${chunkSize}-byte chunks…`;
  try {
    stored.rows.push(await measureOne(library, direction, chunkSize));
  } catch (error) {
    stored.rows.push({ library, direction, chunkSize, error: String(error?.message ?? error) });
  }
  localStorage.setItem(storeKey, JSON.stringify(stored));
  location.href = `?step=${step + 1}`;
} else {
  status.textContent = `${navigator.userAgent}. 32 MiB from memory, median of ${runs} runs, a fresh page for each case.`;
  window.benchmarkResults = stored;
  const label = size => (size >= MiB ? `${size / MiB} MiB` : `${size / 1024} KiB`);
  let html = '';
  for (const direction of ['compress', 'decompress']) {
    html += `<h2>${direction}</h2><table><tr><th>library</th>${chunkSizes.map(size => `<th>${label(size)} chunks</th>`).join('')}</tr>`;
    for (const library of Object.keys(libraries)) {
      const cells = chunkSizes.map(chunkSize => {
        const row = stored.rows.find(item => item.library === library && item.direction === direction && item.chunkSize === chunkSize);
        return `<td>${row.error ? `fails: ${row.error}` : `${(row.inputLength / 1e6 / (row.milliseconds / 1000)).toFixed(0)} MB/s`}</td>`;
      });
      html += `<tr><td>${library}</td>${cells.join('')}</tr>`;
    }
    html += '</table>';
  }
  document.getElementById('results').innerHTML = html;
}
