// Runs the browser benchmark headless through Playwright, which is not a
// dependency of the package:
//   npm install --no-save playwright && npx playwright install chromium firefox webkit
//   node bench/browser/playwright.mjs [--stream] [chromium firefox webkit]
// --stream runs the streaming benchmark (stream.html) instead of index.html.
// A page in a hidden or background tab is scheduled at low priority, which
// left pure-lz4's hot loops waiting on V8's optimizing compiler and measured
// them at a third of their speed; a headless browser has no such tab.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import playwright from 'playwright';

const port = 4174;
const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url)), String(port)], { stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 500));

const arguments_ = process.argv.slice(2);
const streaming = arguments_.includes('--stream');
const browserNames = arguments_.filter(argument => !argument.startsWith('--'));
const format = row => row.inputLength >= 1 << 20 ? `${(row.inputLength / row.ns * 1000).toFixed(0)} MB/s` : row.ns >= 10000 ? `${(row.ns / 1000).toFixed(1)} µs` : `${row.ns.toFixed(0)} ns`;
try {
  for (const name of browserNames.length ? browserNames : ['chromium']) {
    const browser = await playwright[name].launch();
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/bench/browser/${streaming ? 'stream' : 'index'}.html`);
      await page.waitForFunction(() => window.benchmarkResults, null, { timeout: 30 * 60_000, polling: 1000 });
      const { rows, errors } = await page.evaluate(() => window.benchmarkResults);
      console.log(`\n## ${name} ${browser.version()}\n`);
      if (streaming) {
        printStreaming(rows);
        continue;
      }
      const libraries = [...new Set(rows.map(row => row.library))];
      const workloads = [...new Set(rows.map(row => row.workload))];
      for (const operation of ['compress block', 'decompress block', 'compress frame', 'decompress frame']) {
        console.log(`\n### ${operation}\n\n| Workload | ${libraries.join(' | ')} |\n| --- |${' ---: |'.repeat(libraries.length)}`);
        for (const workload of workloads) {
          const cells = libraries.map(library => {
            const row = rows.find(item => item.workload === workload && item.library === library && item.operation === operation);
            return row ? `${format(row)} (${(row.compressedLength / row.inputLength * 100).toFixed(1)}%)` : '–';
          });
          console.log(`| ${workload} | ${cells.join(' | ')} |`);
        }
      }
      if (errors.length) console.log(`\nErrors:\n${errors.join('\n')}`);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.kill();
}

function printStreaming(rows) {
  const chunkSizes = [...new Set(rows.map(row => row.chunkSize))];
  const label = size => (size >= 1 << 20 ? `${size >> 20} MiB` : `${size >> 10} KiB`);
  for (const direction of ['compress', 'decompress']) {
    console.log(`\n### ${direction === 'compress' ? 'Compress' : 'Decompress'}, 32 MiB from memory\n\n| Library | ${chunkSizes.map(size => `${label(size)} chunks`).join(' | ')} |\n| --- |${' ---: |'.repeat(chunkSizes.length)}`);
    for (const library of [...new Set(rows.map(row => row.library))]) {
      const cells = chunkSizes.map(chunkSize => {
        const row = rows.find(item => item.library === library && item.direction === direction && item.chunkSize === chunkSize);
        return row.error ? `fails: ${row.error}` : `${(row.inputLength / 1e6 / (row.milliseconds / 1000)).toFixed(0)} MB/s`;
      });
      console.log(`| ${library} | ${cells.join(' | ')} |`);
    }
  }
}
