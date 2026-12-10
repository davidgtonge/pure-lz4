// Browsers and workerd load the suite as plain ES modules, without a bundler,
// so nothing resolves the bare `pure-xxhash` import in dist/. For these tests
// only, it is rewritten to the installed package's entry point, as a bundler
// or an import map would do in an application.
import { relative, dirname, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const entryPoint = `${root}node_modules/pure-xxhash/dist/index.js`;

/** `source`, the module at absolute path `path`, with its bare imports made relative. */
export function rewriteBareImports(source, path) {
  let target = relative(dirname(path), entryPoint).split(sep).join(posix.sep);
  if (!target.startsWith('.')) target = `./${target}`;
  return source.replace(/(from\s*|import\s*)(['"])pure-xxhash\2/g, `$1$2${target}$2`);
}
