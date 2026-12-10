import { fail } from './error.js';
import { createFrameDecoder, decodeFrameChunk, finishFrameDecoding } from './frame-decoder.js';
import type { FrameDecoderOptions } from './frame-decoder.js';
import { createFrameEncoder, encodeFrameChunk, finishFrame } from './frame-encoder.js';
import type { FrameEncoderOptions } from './frame-encoder.js';

// Web Streams (browsers, Node >= 18, Deno, Bun, workerd) and async iterables
// over the incremental frame encoder and decoder. Stream globals are only
// touched when these functions are called.

/** Anything that yields bytes: a ReadableStream, a Node stream, an async or sync iterable. */
export type ByteSource = ReadableStream<BufferSource> | AsyncIterable<BufferSource> | Iterable<BufferSource>;

/** Accept Uint8Array (including Node Buffer), other views and ArrayBuffer. */
function asBytes(chunk: BufferSource): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  return fail('invalid-argument', 0, 'stream chunks must be a Uint8Array, an ArrayBuffer or an ArrayBuffer view');
}

/** Content in, one LZ4 frame out: a block's bytes as each block fills, and
 * the rest when the input ends. Any chunk sizes in. */
export function compressStream(options?: FrameEncoderOptions): TransformStream<BufferSource, Uint8Array> {
  const encoder = createFrameEncoder(options);
  return new TransformStream({
    transform(chunk, controller) {
      encodeFrameChunk(encoder, asBytes(chunk), bytes => controller.enqueue(bytes));
    },
    flush(controller) {
      finishFrame(encoder, bytes => controller.enqueue(bytes));
    },
  });
}

/** LZ4 frames in, content out: one chunk per block. Errors (a corrupt or
 * truncated frame) error the stream. */
export function decompressStream(options?: FrameDecoderOptions): TransformStream<BufferSource, Uint8Array> {
  const decoder = createFrameDecoder(options);
  return new TransformStream({
    transform(chunk, controller) {
      decodeFrameChunk(decoder, asBytes(chunk), bytes => controller.enqueue(bytes));
    },
    flush() {
      finishFrameDecoding(decoder);
    },
  });
}

async function* chunksOf(source: ByteSource): AsyncGenerator<Uint8Array> {
  if (typeof (source as ReadableStream).getReader === 'function' && !(Symbol.asyncIterator in source)) {
    // A ReadableStream without async iteration (older Safari).
    const reader = (source as ReadableStream<BufferSource>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield asBytes(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  for await (const chunk of source as AsyncIterable<BufferSource>) yield asBytes(chunk);
}

/** `compressStream` over any source of bytes. */
export async function* compressChunks(source: ByteSource, options?: FrameEncoderOptions): AsyncGenerator<Uint8Array> {
  const encoder = createFrameEncoder(options);
  const ready: Uint8Array[] = [];
  const collect = (bytes: Uint8Array): void => { ready.push(bytes); };
  for await (const chunk of chunksOf(source)) {
    encodeFrameChunk(encoder, chunk, collect);
    yield* ready.splice(0);
  }
  finishFrame(encoder, collect);
  yield* ready.splice(0);
}

/** `decompressStream` over any source of bytes. */
export async function* decompressChunks(source: ByteSource, options?: FrameDecoderOptions): AsyncGenerator<Uint8Array> {
  const decoder = createFrameDecoder(options);
  const ready: Uint8Array[] = [];
  const collect = (bytes: Uint8Array): void => { ready.push(bytes); };
  for await (const chunk of chunksOf(source)) {
    decodeFrameChunk(decoder, chunk, collect);
    yield* ready.splice(0);
  }
  finishFrameDecoding(decoder);
}
