# Changelog

## 0.2.0 (2026-12-10)

The frame format and streams.

- `compressFrame` and `decompressFrame`: LZ4 frames as the `lz4` tool writes them, with independent or linked blocks, 64 KiB to 4 MiB block sizes, block and content checksums (XXH32, from pure-xxhash) and content size. Frames with independent blocks are byte for byte what `lz4 -1` writes in lz4 1.9.4 to 1.10.0 (1.11.0 changed its level-1 output). Decoding also reads frames back to back, skippable frames and the legacy format.
- `compressStream` and `decompressStream` (Web Streams), `compressChunks` and `decompressChunks` (any async or sync iterable of bytes, including Node streams), over a functional core: `createFrameEncoder`/`encodeFrameChunk`/`finishFrame` and `createFrameDecoder`/`decodeFrameChunk`/`finishFrameDecoding`.
- New error codes: `invalid-header`, `invalid-block-size`, `checksum-mismatch`, `unsupported`.
- A new runtime dependency: pure-xxhash.
- `pure-lz4/simple`: the block format in about a hundred lines, to read before the fast version. Its blocks are valid both ways, but larger, and its decoder has no output limit.

## 0.1.0 (never published; its changes are in 0.2.0)

First version: the LZ4 block format.

- `compressBlock`, `compressBlockInto` and `compressBound`: the reference "fast" match finder at acceleration 1. The output is byte for byte what the reference library writes on a 64-bit machine (`lz4 -1`, lz4 1.9.4 to 1.10.0), checked against the `lz4` tool in CI.
- `decompressBlock` (size known, or found by a validating pass that copies nothing), `decompressBlockInto`, `decompressedSize` and `tryDecompressBlock`.
- `compressWithSize` and `decompressWithSize`: the 4-byte size-prefixed form lz4_flex, lz4-napi, lz4-wasm and python-lz4 use.
- Every failure is an `Lz4Error` with a code and a byte offset; output is limited by `maxSize` (default 256 MiB) before anything is allocated.
