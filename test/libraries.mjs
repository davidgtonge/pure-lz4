// The other LZ4 libraries, behind one block-level interface, for the
// differential tests and the benchmarks. None is a dependency: each loads only
// if installed (CI's interop job and the benchmark install them):
//   npm install --no-save --package-lock=false lz4js lz4-lite lz4 lz4-napi lz4-wasm-nodejs
// `compressBlock`/`decompressBlock` work on raw blocks; libraries that only
// expose the size-prefixed form have `sized: true` and work on that instead.
// `compressFrame`/`decompressFrame`, where present, work on LZ4 frames.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

function load(name) {
  try {
    return require(name);
  } catch {
    return undefined;
  }
}

/** The installed version, from the package.json above the entry point (some
 * packages do not export their package.json). */
function versionOf(name) {
  for (let directory = dirname(require.resolve(name)); directory !== dirname(directory); directory = dirname(directory)) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      if (manifest.name === name) return manifest.version;
    } catch {
      // keep looking further up
    }
  }
  return '?';
}

const adapters = {
  lz4js(module) {
    const hashTable = new Uint32Array(65536);
    return {
      kind: 'pure JS',
      compressBlock(input) {
        hashTable.fill(0);
        const output = new Uint8Array(module.compressBound(input.length));
        const length = module.compressBlock(input, output, 0, input.length, hashTable);
        return length === 0 ? undefined : output.slice(0, length); // it writes nothing below 13 bytes
      },
      decompressBlock(block, size) {
        const output = new Uint8Array(size);
        const end = module.decompressBlock(block, output, 0, block.length, 0);
        return end === size ? output : output.slice(0, end);
      },
      compressFrame: input => module.compress(input),
      decompressFrame: frame => module.decompress(frame),
      // lz4js 0.2.0 does not skip block checksums: it returns wrong bytes for such frames.
      readsFrame: options => !options.blockChecksum,
    };
  },
  'lz4-lite'(module) {
    return {
      kind: 'pure TS',
      compressBlock: input => module.compressBlock(input),
      decompressBlock: (block, size) => module.decompressBlock(block, size),
      compressFrame: input => module.compress(input),
      decompressFrame: frame => module.decompress(frame),
    };
  },
  lz4(module) {
    return {
      kind: 'native (C, nan addon)',
      compressBlock(input) {
        const output = Buffer.alloc(module.encodeBound(input.length));
        const length = module.encodeBlock(Buffer.from(input.buffer, input.byteOffset, input.length), output);
        return length === 0 ? undefined : new Uint8Array(output.subarray(0, length)); // 0: incompressible
      },
      decompressBlock(block, size) {
        const output = Buffer.alloc(size);
        const length = module.decodeBlock(Buffer.from(block.buffer, block.byteOffset, block.length), output);
        if (length < 0) throw new Error(`lz4 decodeBlock failed at ${-length}`);
        return new Uint8Array(output.subarray(0, length));
      },
      compressFrame: input => new Uint8Array(module.encode(Buffer.from(input.buffer, input.byteOffset, input.length))),
      decompressFrame: frame => new Uint8Array(module.decode(Buffer.from(frame.buffer, frame.byteOffset, frame.length))),
      // node-lz4 0.6.5 decodes each block on its own: linked blocks fail with "Invalid data block".
      readsFrame: options => !options.linkedBlocks,
    };
  },
  'lz4-napi'(module) {
    return {
      kind: 'native (Rust lz4_flex, napi)',
      sized: true,
      compressSized: input => new Uint8Array(module.compressSync(Buffer.from(input.buffer, input.byteOffset, input.length))),
      decompressSized: bytes => new Uint8Array(module.uncompressSync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length))),
      compressFrame: input => new Uint8Array(module.compressFrameSync(Buffer.from(input.buffer, input.byteOffset, input.length))),
      decompressFrame: frame => new Uint8Array(module.decompressFrameSync(Buffer.from(frame.buffer, frame.byteOffset, frame.length))),
    };
  },
  'lz4-wasm-nodejs'(module) {
    return {
      kind: 'WASM (Rust lz4_flex)',
      sized: true,
      compressSized: input => module.compress(input),
      decompressSized: bytes => module.decompress(bytes),
    };
  },
};

/** The installed libraries: { name, version, kind, sized, ... }. */
export function loadLibraries() {
  const libraries = [];
  for (const [name, adapt] of Object.entries(adapters)) {
    const module = load(name);
    if (module === undefined) continue;
    const version = versionOf(name);
    libraries.push({ name, version, sized: false, readsFrame: () => true, ...adapt(module) });
  }
  return libraries;
}

export const libraryNames = Object.keys(adapters);
