# pure-lz4

LZ4 for JavaScript and TypeScript, with three promises:

1. **Clean code in a functional style.** Plain functions over explicit state records, in the spirit of OCaml: no classes (apart from the error type), and readable names even in the hot loops. They are not pure: for speed, the block compressor and decompressor reuse module-level tables and buffers between calls, and the frame encoder and decoder update the state you pass them.
2. **Minimal.** About 1,200 lines of strict TypeScript: 500 for blocks, 600 for frames, 70 for streams. One runtime dependency, [pure-xxhash](https://github.com/davidgtonge/pure-xxhash), for the frame checksums, by the same author and itself dependency-free. No Node APIs, no native addon, no WebAssembly and no generated code, so it runs unchanged wherever JavaScript does, including pages with a strict CSP, web workers and edge runtimes.
3. **A nice stream interface.** The LZ4 frame format over Web Streams: `response.body.pipeThrough(decompressStream())` reads what the `lz4` tool writes, and `compressStream()` writes what it reads.

**Speed: good for pure JavaScript, not native speed.** Against lz4-lite, the fastest other pure-JS library, pure-lz4 is roughly level on large inputs: on text, JSON and source code it compresses 1.0–1.3× slower but writes 5–14% less, decompresses raw blocks 1.2–1.4× faster, and decompresses frames at about the same speed. Floats are its weak spot: lz4-lite is 1.15–1.6× faster on them and writes 14% less. On inputs of 4 KiB and under, pure-lz4 compresses 1.3–3.3× faster. Native and WASM libraries compress compressible data 1.2–4× faster and decompress it 2–5.6× faster; pure-lz4 is ahead of them only on incompressible data and messages of a few hundred bytes. If the fastest possible LZ4 is what you need and native code or WASM is allowed, use lz4-napi or lz4-wasm. Details below and in [BENCHMARK.md](BENCHMARK.md).

**Status: 0.2.** The frame format (independent and linked blocks, block and content checksums, content size, skippable and legacy frames), streams, raw blocks and the size-prefixed form. Not yet: high-compression levels and dictionaries.

## Why pure-lz4

- **The reference's output, exactly.** The compressor is the reference "fast" match finder at acceleration 1, including the five-byte hash the reference uses on 64-bit machines for inputs over 64 KiB. Its blocks, and its frames with independent blocks at every block size, are byte for byte what `lz4 -1` writes in lz4 1.9.4 to 1.10.0, which CI checks against the `lz4` tool. lz4 1.11.0 (November 2026) changed its fast match finder, fixing a case where periodic data compressed far worse than it should; pure-lz4 has not followed yet, and writes 0.4–1.7% more than 1.11 on text, JSON and source code, and 10% more on floats. (Linked-block frames decode both ways but differ from the tool's by under 0.1%.) Other pure-JS compressors use simpler match finders and write 5–14% larger blocks on text, source code and JSON.
- **Small frames are cheap.** A decoder's memory grows with what the blocks need, not with the 4 MiB a frame may declare, so a 4 KiB frame decompresses in under 5 µs. lz4js and node-lz4 allocate the declared block size on every call and take 0.3–0.6 ms.
- **Built for input you didn't write.**
  - Every read and write is checked: a block claiming lengths beyond its end or the destination, or offsets before the start of the output, is a typed `Lz4Error` with a code and a byte offset, never an out-of-bounds access.
  - Decompression bombs are refused before anything is allocated: output is capped by `maxSize` (default 256 MiB for whole buffers), and the size of a block is found by a pass that copies nothing. A stream holds at most one block in memory, whatever its total size.
  - Checksums are verified when present: header, block and content.
  - Nothing is written outside the destination you pass, which a fuzz test checks with guard bytes.
- **Runs anywhere JavaScript does.** The same suite passes on Node, Deno, Bun, workerd, and Chromium, Firefox and WebKit, on the page and in web workers.
- **Tested against the reference and five other implementations.** Blocks and frames the `lz4` tool writes, at every level and frame option, decode exactly, and the tool decodes pure-lz4's. lz4js, lz4-lite, node-lz4 (native), lz4-napi (Rust) and lz4-wasm (Rust, WASM) each decode pure-lz4's output, and pure-lz4 decodes theirs.
- **Little else to trust.** One runtime dependency, itself dependency-free. Releases are built in GitHub Actions and published with npm provenance; CI actions are pinned to commit SHAs.

## Install

```sh
npm install pure-lz4
```

Plain ESM with TypeScript declarations, needing only ES2022 (and Web Streams for the stream functions).

## Streams

```ts
import { compressStream, decompressStream } from 'pure-lz4';

// Decompress a download as it arrives: one chunk of content per block.
const content = response.body!.pipeThrough(decompressStream());

// Compress a stream: what the lz4 tool, and every LZ4 frame decoder, reads.
await source.pipeThrough(compressStream({ blockSize: 65536 })).pipeTo(destination);
```

`compressStream(options?)` and `decompressStream({ maxSize? })` are `TransformStream`s, built into browsers, Node 18+, Deno, Bun and workerd. Chunks can be any size: a block split across chunks is gathered, and one whole inside a chunk is read where it is. A corrupt or truncated frame errors the stream with an `Lz4Error`.

For anything that yields bytes (a Node stream, an async generator, an array of chunks), `compressChunks(source, options?)` and `decompressChunks(source, options?)` are async generators:

```ts
import { createReadStream } from 'node:fs';
import { decompressChunks } from 'pure-lz4';

for await (const chunk of decompressChunks(createReadStream('data.lz4'))) process.stdout.write(chunk);
```

Underneath is a functional core: an explicit state and the functions that advance it, with no streams involved, for when you drive the bytes yourself.

```ts
import { createFrameDecoder, decodeFrameChunk, finishFrameDecoding } from 'pure-lz4';

const decoder = createFrameDecoder({ maxSize: 1 << 30 });
socket.on('data', chunk => decodeFrameChunk(decoder, chunk, content => handle(content)));
socket.on('end', () => finishFrameDecoding(decoder)); // throws if the input ended inside a frame
```

`createFrameEncoder(options)`, `encodeFrameChunk(encoder, chunk, onData)` and `finishFrame(encoder, onData)` are the same for compression. Each piece handed to `onData` is new memory you own.

## Frames

```ts
import { compressFrame, decompressFrame } from 'pure-lz4';

const frame = compressFrame(input);        // what `lz4 -1` writes for the same input
const content = decompressFrame(frame);    // exactly sized
```

| Option | Default | Meaning |
|---|---|---|
| `blockSize` | 4 MiB | 64 KiB, 256 KiB, 1 MiB or 4 MiB of input per block. A decoder needs up to this much memory. `compressFrame` uses the smallest size that holds its input, when smaller, as the tool does. |
| `linkedBlocks` | false | Matches reach into the previous 64 KiB, as `lz4 -BD`. Better compression with small blocks; blocks then decode only in order. |
| `blockChecksum` | false | An XXH32 checksum after each block, as `lz4 -BX`. |
| `contentChecksum` | true | An XXH32 checksum of all the content after the last block. |
| `contentSize` | false | `compressFrame`: record the input's size in the header. Streams: the size of the content to come, checked when the frame is finished. |

The defaults are the `lz4` tool's. `decompressFrame` and the decoders also read several frames back to back, skippable frames (skipped) and the legacy format (`lz4 -l`). Frames that need a dictionary are refused as `unsupported`.

## Blocks

A raw block is LZ4 without a frame: no magic number, no checksums, and no record of how long it decompresses to. Use it inside your own format.

```ts
import { compressBlock, decompressBlock } from 'pure-lz4';

const input = new TextEncoder().encode('hello hello hello hello world');
const block = compressBlock(input);                            // 15 bytes
const output = decompressBlock(block, { size: input.length }); // equal to input
```

Pass `size` when you know it (from your own header, say): the output is allocated once at that size, and a block that decodes to anything else is an error. Without it, the block is first walked without copying to find its size, then decoded into exactly that much memory.

| Function | Does |
|---|---|
| `compressBlock(input)` | Compress to a new block of exactly the compressed size. |
| `compressBlockInto(input, destination, offset?)` | Compress into your buffer; returns the end offset. Never fails with `compressBound(input.length)` bytes of room. |
| `compressBound(length)` | The most a block of `length` input bytes can take. |
| `decompressBlock(block, { size?, maxSize? })` | Decompress to new memory of exactly the decompressed size. |
| `decompressBlockInto(block, destination, offset?)` | Decompress into your buffer; returns the end offset. Matches may not reach before `offset`. |
| `decompressedSize(block, maxSize?)` | The decompressed size, after checking the block is well formed, without decompressing it. |
| `tryDecompressBlock(block, options?)` | `decompressBlock` returning `{ ok, value }` or `{ ok: false, error }`. |
| `compressWithSize(input)` / `decompressWithSize(bytes, { maxSize? })` | The size-prefixed form: the decompressed size as 4 little-endian bytes, then the block. lz4_flex's `compress_prepend_size`, lz4-napi's and lz4-wasm's `compress`, and python-lz4's `lz4.block.compress` all write this. |

### The simple version

`pure-lz4/simple` is the block format in about a hundred lines ([src/simple.ts](src/simple.ts)), with the same `compressBlock(input)` and `decompressBlock(block)`. A `Map` from four bytes to where they were last seen is the whole match search, and matches are copied a byte at a time. Read it first: the main implementation is the same algorithm made fast. Its blocks are valid LZ4, which the tests check against the main implementation and the `lz4` tool, but they are 10–14% larger on text and JSON, and it is several times slower. Its decoder has no `maxSize`, so use the main one for input you didn't write.

## Allocation policies

Choose by the lifetime of your data:

- **Owned output (default).** `compressBlock` and `decompressBlock` return memory of exactly the right size that nothing else shares, so you can keep it or transfer it to a worker. Each call makes one allocation: compression goes through a staging buffer (kept up to about 1 MiB) and copies out the used bytes once.
- **Your buffer.** `compressBlockInto` and `decompressBlockInto` write into memory you own and allocate nothing. Use them to reuse one buffer across calls, or to write a block straight after your own header. A `capacity` error leaves the bytes from `offset` on unspecified.
- **The hash table is reused.** The compressor's 32 KiB hash table is allocated once and never cleared: its entries are stamped with a base that every call moves past, so stale entries read exactly as an empty table would, and the output does not depend on earlier calls. A linked-block frame encoder has a table of its own, which keeps its history's positions from block to block.
- **Streams and frames** hand out each block's content, or each block's compressed bytes, as new memory you own. An encoder or decoder keeps at most one block (and for linked blocks the 64 KiB before it), grown only as far as the data needs.

The module keeps no other state between calls, apart from the staging buffer and two 64-byte scratch buffers described next.

### V8 notes

- In V8 a typed array of more than 64 bytes is a separate off-heap allocation costing about half a microsecond, so the number of allocations, not their size, dominates small messages.
- A `DataView` copies four bytes per bounds-checked access, which made match copies about three times faster than byte loops, decompression of real data 1.5–2× faster, and compression 1.4–1.8× faster. But a typed array of 64 bytes or less lives on V8's heap until a view of its buffer moves it off, at about 900 ns. So inputs and outputs of 64 bytes or less go through a shared 64-byte buffer instead of getting a view.

## Errors and limits

Every failure is an `Lz4Error` with `code` and `offset` (the byte in the block, or in the input, where it was found):

| Code | Meaning |
|---|---|
| `truncated` | The block ends inside a sequence. |
| `invalid-offset` | A match offset is zero, or reaches before the start of the output. |
| `capacity` | The output does not fit in the destination given. |
| `output-limit` | The output would exceed `maxSize` (a decompression bomb, or a limit set too low). |
| `size-mismatch` | The block decodes to a different size than `size`, or a size prefix, declared. |
| `invalid-argument` | An argument has the wrong type or an out-of-range value. |
| `invalid-header` | Not an LZ4 frame: an unknown magic number, or a descriptor with a wrong version, reserved bits or block size. |
| `invalid-block-size` | A frame block's stored size, or what it decodes to, is beyond the frame's block size. |
| `checksum-mismatch` | A header, block or content checksum does not match. |
| `unsupported` | A valid frame needing a feature not supported yet: a dictionary, or a content size beyond 2^53. |

## Speed

On generated data ([bench/corpus.mjs](bench/corpus.mjs)): throughput of uncompressed data (higher is better), or time per call for small messages (lower is better). "vs fastest pure JS" is the faster of lz4js and lz4-lite divided by pure-lz4: above 1 means pure-lz4 is faster. lz4-napi, native Rust, is there for scale.

**Frames**, each library with its defaults. pure-lz4 writes and verifies a content checksum, as the lz4 tool does; lz4js and lz4-lite write none by default and verify none. With checksums off pure-lz4 is 3–8% faster on the large text, JSON and float frames (see [BENCHMARK.md](BENCHMARK.md)).

| Workload | Compress: pure-lz4 | lz4-lite | lz4js | vs fastest pure JS | lz4-napi | Decompress: pure-lz4 | lz4-lite | lz4js | vs fastest pure JS | lz4-napi |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| JSON logs, 1 MiB | 855 MB/s | 973 MB/s | 523 MB/s | 0.88× | 2165 MB/s | 910 MB/s | 986 MB/s | 699 MB/s | 0.92× | 3566 MB/s |
| Source code, 1 MiB | 466 MB/s | 521 MB/s | 320 MB/s | 0.89× | 962 MB/s | 630 MB/s | 610 MB/s | 505 MB/s | 1.03× | 3372 MB/s |
| English-like text, 1 MiB | 474 MB/s | 564 MB/s | 289 MB/s | 0.84× | 849 MB/s | 509 MB/s | 513 MB/s | 429 MB/s | 0.99× | 2533 MB/s |
| float64 array, 1 MiB | 557 MB/s | 798 MB/s | 408 MB/s | 0.70× | 991 MB/s | 655 MB/s | 1036 MB/s | 626 MB/s | 0.63× | 2753 MB/s |
| JSON logs, 64 KiB | 57 µs | 55 µs | 119 µs | 0.97× | 30 µs | 65 µs | 184 µs | 390 µs | **2.83×** | 19 µs |
| JSON logs, 4 KiB | 4.6 µs | 6.2 µs | 23.8 µs | **1.34×** | 3.5 µs | 4.6 µs | 12.8 µs | 307 µs | **2.81×** | 3.1 µs |
| JSON record, 256 B | 0.95 µs | 2.51 µs | 17.9 µs | **2.65×** | 1.60 µs | 1.13 µs | 1.16 µs | 315 µs | 1.03× | 1.56 µs |

**Blocks**, compressing to and decompressing from raw LZ4 blocks:

| Workload | Compress: pure-lz4 | lz4-lite | lz4js | vs fastest pure JS | Decompress: pure-lz4 | lz4-lite | lz4js | vs fastest pure JS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| JSON logs, 1 MiB | 966 MB/s | 976 MB/s | 585 MB/s | 0.99× | 1367 MB/s | 1118 MB/s | 883 MB/s | **1.22×** |
| Source code, 1 MiB | 506 MB/s | 517 MB/s | 366 MB/s | 0.98× | 910 MB/s | 707 MB/s | 626 MB/s | **1.29×** |
| English-like text, 1 MiB | 490 MB/s | 570 MB/s | 347 MB/s | 0.86× | 748 MB/s | 548 MB/s | 495 MB/s | **1.36×** |
| float64 array, 1 MiB | 615 MB/s | 802 MB/s | 542 MB/s | 0.77× | 1021 MB/s | 1177 MB/s | 783 MB/s | 0.87× |
| Short-period runs, 1 MiB | 1650 MB/s | 2138 MB/s | 811 MB/s | 0.77× | 2528 MB/s | 2106 MB/s | 1118 MB/s | **1.20×** |
| Random bytes, 1 MiB | 10868 MB/s | 6867 MB/s | 11788 MB/s | 0.92× | 20750 MB/s | 2369 MB/s | 1265 MB/s | **8.8×** |
| JSON logs, 4 KiB | 4.0 µs | 6.2 µs | 8.7 µs | **1.53×** | 3.0 µs | 3.3 µs | 4.0 µs | **1.11×** |
| JSON record, 256 B | 0.75 µs | 2.48 µs | 2.76 µs | **3.33×** | 0.51 µs | 0.57 µs | 0.53 µs | 1.04× |

Compressed size, as a share of the input:

| Workload | pure-lz4 (same as `lz4 -1` 1.9.4–1.10.0) | lz4-lite | lz4js | lz4-wasm |
|---|---:|---:|---:|---:|
| JSON logs | 19.5% | 21.5% | 21.7% | 22.2% |
| Source code | 30.9% | 32.3% | 32.3% | 32.0% |
| English-like text | 43.1% | 49.1% | 49.1% | 48.7% |
| float64 array | 37.0% | 31.8% | 38.2% | 37.1% |

**In short:** on large inputs pure-lz4 is roughly level with lz4-lite. On text, JSON and source code it compresses 1.0–1.3× slower but writes 5–14% less, decompresses raw blocks 1.2–1.4× faster, and decompresses frames at about the same speed. On floats lz4-lite is 1.15–1.6× faster and writes 14% less. On inputs of 4 KiB and under, pure-lz4 compresses 1.3–3.3× faster and decompresses blocks at the same speed. Its 2.8× lead decompressing small frames comes from what the frames declare, not from faster decoding: lz4-lite's frames declare 4 MiB blocks, and it takes 12.8 µs to decode a 4 KiB one, where pure-lz4 takes about 4.5 µs whatever the frame declares. Given frames that declare 64 KiB blocks, as pure-lz4 writes for small inputs, the two are level. lz4js and node-lz4 take 0.3–0.9 ms for any small frame, because they allocate the 4 MiB the frame declares.

**Against native and WebAssembly:** node-lz4 (the reference C library), lz4-napi and lz4-wasm (both Rust) compress compressible data 1.2–4× faster and decompress it 2–5.6× faster. They copy 8–16 bytes per instruction with no bounds checks, where JavaScript copies four bytes per checked DataView access. pure-lz4 is ahead of them on incompressible data, on long runs of short periods, and on messages of a few hundred bytes, where they pay to cross into native or WASM code. In a browser the picture is the same: in headless Chromium, two WASM builds (lz4-wasm and @paddor/lz4rip) compress large blocks 1.3–2.8× faster and decompress them 3.3–4.9× faster (frames: up to 3.0× and 5.8×), and at 256 bytes pure-lz4 is within 1.1–1.4×. pure-lz4 compresses 1.4–1.8× slower in Chromium than in Node, which is not yet explained ([BENCHMARK.md](BENCHMARK.md#in-the-browser-against-webassembly)). Use them where they are allowed and throughput matters most; pure-lz4 is for everywhere else.

**Streaming** (details in [BENCHMARK.md](BENCHMARK.md#streaming)): pure-lz4's codec runs at the same speed whatever the chunk size, down to 1 KiB. Streaming a 64 MiB file to file in Node with 16 KiB chunks or larger, it compresses at 400–480 MB/s and decompresses at 570–710 MB/s; native node-lz4 is 1.3–1.4× faster compressing and up to 2.6× faster decompressing, but at 1 KiB chunks its decoder falls to 71 MB/s, where pure-lz4 does 265. In Chromium, from memory, it streams at 470–500 MB/s compressing and 670–690 MB/s decompressing, 5× faster than the browser's own gzip `CompressionStream` at compressing.

**How this was measured:**

- pure-lz4 0.2.0 on Node 22.19, macOS arm64 (Apple silicon), 26 November 2026, with the machine otherwise idle. Each workload runs in its own process; the result is the median of 5 rounds of at least 200 ms. Each library compresses to new, exactly sized output and decompresses its own output.
- Absolute numbers depend on the machine's state: a run earlier the same day measured every library, native ones included, at about half these speeds, with the same ratios. Runs also differ by up to 25% on single rows, so look at the pattern across workloads.
- Generated data, not a standard corpus such as Silesia, apart from the source code (the start of TypeScript's compiler). All numbers, and where pure-lz4 is behind, are in [BENCHMARK.md](BENCHMARK.md).

## Compared with other LZ4 libraries

| Library | Version | Kind | Formats | Runtime dependencies |
|---|---|---|---|---|
| **pure-lz4** | 0.2.0 | pure TypeScript | frame (all options; skippable and legacy frames), Web Streams, block, size-prefixed block | pure-xxhash |
| lz4js | 0.2.0 (2016) | pure JavaScript | block, frame (checksums neither written nor verified; misreads frames with block checksums) | none |
| lz4-lite | 1.1.2 (2026) | pure TypeScript | block, frame (writes independent blocks; reads linked blocks; verifies only the header checksum) | none |
| lz4 (node-lz4) | 0.6.5 (2021) | reference C library as a nan addon, compiled at install; JS fallback in browsers | block, frame (cannot decode linked blocks), HC, Node streams | buffer, cuint, nan, xxhashjs |
| lz4-napi | 2.10.0 | Rust (lz4_flex), prebuilt napi binaries | size-prefixed block, frame | 17 optional platform packages |
| lz4-wasm | 0.9.2 (2022) | Rust (lz4_flex) as WebAssembly | size-prefixed block | none |

**When another library fits better, today:**

- **High compression or dictionaries:** node-lz4 (HC) or lz4-napi (dictionaries) on Node. pure-lz4 has neither yet.
- **Throughput on large data, where native code or WASM is allowed:** lz4-napi or node-lz4 on Node, lz4-wasm in browsers.
- **The fastest pure-JS compression of large inputs, and size matters less:** lz4-lite, at 5–14% larger output on text.

## Testing

- `test/vectors.test.mjs`: blocks the reference `lz4` tool wrote at four levels (fast, `--fast=12`, `-9`, `-12`) decode to their inputs, and pure-lz4 compresses each input to exactly the reference's level-1 block. See [test/vectors](test/vectors/README.md).
- `test/cli.test.mjs`: the `lz4` tool decodes what pure-lz4 writes, for every input length from 1 to 300 bytes and up to 20 MiB, and pure-lz4 writes the same blocks as the tool for multi-megabyte inputs (with lz4 1.9.4 to 1.10.0: the check skips with 1.11 or later, whose level 1 differs). The tool also decodes what the simple version writes.
- `test/frame.test.mjs`: frames with every option round trip; the tool decodes pure-lz4's frames and pure-lz4 decodes the tool's (`-BD`, `-BX`, `--content-size`, `--no-frame-crc`, `-9`, `-12`, `--fast`, `-l`); independent frames match `lz4 -1` byte for byte at all four block sizes (with lz4 1.9.4 to 1.10.0); decoding gives the same content however the input is split, down to one byte at a time; streaming encoding writes exactly the frame `compressFrame` writes; Web Streams and Node streams; and malformed frames (every truncation point, bad checksums, oversized blocks, limits, fuzzing).
- `test/differential.test.mjs`: five other implementations decode pure-lz4's blocks and four its frames, and pure-lz4 decodes theirs, for 211 inputs. Two libraries misread some valid frames, so they are tested only on the others: lz4js 0.2.0 returns wrong bytes for frames with block checksums, and node-lz4 0.6.5 cannot decode linked blocks.
- `test/simple.test.mjs`: the simple version and the main one read each other's blocks for every vector input and 150 generated ones, the simple version reads every block the `lz4` tool wrote in test/vectors, and it fails as the main decoder does on malformed blocks.
- `test/security.test.mjs`: malformed and hostile blocks, limits, and a fuzz test of 3,000 corrupted blocks.
- `test/portable/suite.mjs`: the conformance suite every runtime runs.

```sh
npm test                      # Node; the lz4 tool and other libraries are used if installed
npm install --no-save --package-lock=false lz4js lz4-lite lz4 lz4-napi lz4-wasm-nodejs
npm run bench:isolated        # one process per workload
node bench/browser/playwright.mjs chromium   # the browser benchmark, against WASM (see BENCHMARK.md)
npm run bench:stream                         # streaming, file to file in Node
node bench/browser/playwright.mjs --stream chromium   # streaming in the browser
```

## Licence

MIT © Dave Tonge
