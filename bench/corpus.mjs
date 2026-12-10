// The benchmark workloads. All generated deterministically, except source
// code, which is the first MiB of TypeScript's compiler (typescript is a
// devDependency, so its exact version is pinned by package-lock.json).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { jsonLogs, text, randomBytes, floats, periodic } from '../test/vectors/inputs.mjs';

const require = createRequire(import.meta.url);
const MiB = 1 << 20;

function typescriptSource(length) {
  const path = require.resolve('typescript/lib/typescript.js');
  return new Uint8Array(readFileSync(path).subarray(0, length));
}

/** [name, bytes] pairs, in report order. */
export const workloads = [
  ['JSON logs 1 MiB', () => jsonLogs(MiB)],
  ['source code 1 MiB', () => typescriptSource(MiB)],
  ['English-like text 1 MiB', () => text(MiB, 7)],
  ['float64 array 1 MiB', () => floats(MiB / 8)],
  ['short-period runs 1 MiB', () => periodic(MiB, 8)],
  ['random 1 MiB', () => randomBytes(MiB, 9)],
  ['JSON logs 64 KiB', () => jsonLogs(64 * 1024, 10)],
  ['JSON logs 4 KiB', () => jsonLogs(4096, 11)],
  ['JSON record 256 B', () => jsonLogs(256, 12)],
];
