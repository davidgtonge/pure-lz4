// The lz4 command-line tool, the reference implementation the tests check
// pure-lz4 against, in both directions.
//
// Which version matters for the byte-for-byte checks. lz4 1.9.4 (what CI
// installs, from Ubuntu 24.04) and 1.10.0 (which wrote test/vectors/reference)
// write the same level-1 blocks, and pure-lz4 writes them too. lz4 1.11.0
// changed its fast match finder, fixing a case where periodic data compressed
// far worse than it should, so its level-1 output differs (by under 1% on
// text and JSON). Those checks skip with 1.11 or later; everything else runs.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fail } from 'node:assert';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The tool's version as [major, minor, patch], or undefined when it is not installed. */
export const toolVersion = (() => {
  const result = spawnSync('lz4', ['--version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return undefined;
  const match = /v(\d+)\.(\d+)\.(\d+)/.exec(`${result.stdout}${result.stderr}`);
  return match ? match.slice(1).map(Number) : undefined;
})();

const versionText = toolVersion?.join('.');
const changedLevelOne = toolVersion !== undefined && (toolVersion[0] > 1 || (toolVersion[0] === 1 && toolVersion[1] >= 11));

/** The `skip` option for tests that need the tool. */
export const skipWithoutTool = toolVersion ? false : 'the lz4 command-line tool is not installed';

/** The `skip` option for tests that check pure-lz4 writes exactly what `lz4 -1` writes. */
export const skipUnlessSameLevelOne = skipWithoutTool || (changedLevelOne
  ? `lz4 ${versionText} writes different level-1 blocks (1.11.0 changed its match finder); pure-lz4 matches 1.9.4 to 1.10.0, which CI installs`
  : false);

// Data goes to the tool through files, not stdin: under Deno, a child process
// fed megabytes on stdin while writing to stdout deadlocked.
/** Run the lz4 tool with `flags` on `bytes`, and return what it writes. */
export function runTool(flags, bytes) {
  const directory = mkdtempSync(join(tmpdir(), 'pure-lz4-tool-'));
  try {
    const path = join(directory, 'input');
    writeFileSync(path, bytes);
    return new Uint8Array(execFileSync('lz4', [...flags, '-c', '-q', path], { maxBuffer: 1 << 28 }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * deepStrictEqual for byte arrays of any size. On a difference it reports the
 * lengths and the first byte that differs; deepStrictEqual would build a diff
 * of the whole array, which for a few megabytes takes gigabytes of memory and
 * gets the process killed before it says anything.
 */
export function assertSameBytes(actual, expected, label) {
  const prefix = label ? `${label}: ` : '';
  if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) fail(`${prefix}a ${actual?.constructor?.name}, expected a ${expected?.constructor?.name}`);
  const sharedLength = Math.min(actual.length, expected.length);
  let index = 0;
  while (index < sharedLength && actual[index] === expected[index]) index++;
  if (index === sharedLength && actual.length === expected.length) return;
  fail(`${prefix}${actual.length} bytes, expected ${expected.length}; first difference at byte ${index}`);
}
