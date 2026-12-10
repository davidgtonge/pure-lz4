// Regenerates the reference vectors with the lz4 command-line tool:
//   node test/vectors/generate.mjs
// Each input from inputs.mjs is compressed at several levels in the legacy
// frame format, whose blocks are plain LZ4 blocks each preceded by a 4-byte
// size: <name>.<level>.lz4. The tests rebuild the inputs (so they are not
// stored) and read the blocks back out of those frames.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vectorInputs } from './inputs.mjs';

const directory = fileURLToPath(new URL('./reference/', import.meta.url));
export const levels = { 'fast1': ['-1'], 'fast12': ['--fast=12'], 'hc9': ['-9'], 'hc12': ['-12'] };

const version = execFileSync('lz4', ['--version'], { encoding: 'utf8' }).trim();
const scratch = mkdtempSync(join(tmpdir(), 'pure-lz4-vectors-'));
for (const [name, bytes] of Object.entries(vectorInputs())) {
  const inputPath = join(scratch, `${name}.bin`);
  writeFileSync(inputPath, bytes);
  for (const [level, flags] of Object.entries(levels)) {
    const compressed = execFileSync('lz4', ['-l', ...flags, '-c', '-q', inputPath]);
    writeFileSync(`${directory}${name}.${level}.lz4`, compressed);
  }
}
rmSync(scratch, { recursive: true });
writeFileSync(`${directory}VERSION`, `${version}\n`);
console.log(`wrote vectors with ${version}`);
