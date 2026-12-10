// Runs the portable suite in workerd, Cloudflare's Workers runtime, through
// Miniflare. Miniflare is not a dependency of the package; CI installs it for
// this job only:
//   npm install --no-save miniflare && node test/portable/miniflare.mjs
import { Miniflare } from 'miniflare';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { rewriteBareImports, root } from './bare-imports.mjs';

// The worker's modules, found by following its imports from workerd.mjs, with
// the bare pure-xxhash import made relative (see bare-imports.mjs).
function collectModules(entry) {
  const modules = new Map();
  const visit = path => {
    if (modules.has(path)) return;
    const contents = rewriteBareImports(readFileSync(path, 'utf8'), path);
    modules.set(path, contents);
    for (const [, specifier] of contents.matchAll(/(?:from|import)\s*['"](\.[^'"]+)['"]/g)) visit(resolve(dirname(path), specifier));
  };
  visit(entry);
  return [...modules].map(([path, contents]) => ({ type: 'ESModule', path, contents }));
}

const miniflare = new Miniflare({
  modules: collectModules(resolve(root, 'test/portable/workerd.mjs')),
  modulesRoot: root,
  compatibilityDate: '2026-01-01',
});

try {
  const response = await miniflare.dispatchFetch('http://localhost/');
  const summary = await response.json();
  for (const result of summary.results.filter((item) => !item.ok)) {
    console.log(`not ok  ${result.name}\n${result.error.replace(/^/gm, '    ')}`);
  }
  console.log(`workerd: ${summary.passed} passed, ${summary.failed} failed`);
  process.exitCode = summary.failed > 0 ? 1 : 0;
} finally {
  await miniflare.dispose();
}
