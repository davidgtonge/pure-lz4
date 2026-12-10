// A static server over the repository for the browser benchmark:
//   node bench/browser/serve.mjs [port]   then open /bench/browser/index.html
// Test-only rewrites, as a bundler would do: the bare pure-xxhash import in
// dist/ (see test/portable/bare-imports.mjs), and lz4-wasm's bundler-only
// `import * as wasm from './lz4_wasm_bg.wasm'`, which becomes a setter that the
// page fills after instantiating the module itself.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { rewriteBareImports, root } from '../../test/portable/bare-imports.mjs';

const port = Number(process.argv[2] || 4173);
const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };

createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname));
  try {
    const file = join(root, path);
    let body;
    if (/\.m?js$/.test(path)) {
      body = rewriteBareImports(await readFile(file, 'utf8'), file)
        .replace("import * as wasm from './lz4_wasm_bg.wasm';", 'let wasm; export function setWasmExports(exports) { wasm = exports; }');
    } else {
      body = await readFile(file);
    }
    response.writeHead(200, { 'content-type': contentTypes[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
}).listen(port, '127.0.0.1', () => console.log(`browser benchmark on http://127.0.0.1:${port}/bench/browser/index.html`));
