export {
  compressBlock, compressBlockInto, compressBound,
  decompressBlock, decompressBlockInto, decompressedSize, tryDecompressBlock,
  DEFAULT_MAX_SIZE,
} from './block.js';
export type { DecompressOptions } from './block.js';
export { compressWithSize, decompressWithSize } from './sized.js';
export { Lz4Error } from './error.js';
export type { ErrorCode, Result } from './error.js';
export { compressFrame, createFrameEncoder, encodeFrameChunk, finishFrame } from './frame-encoder.js';
export type { CompressFrameOptions, FrameEncoder, FrameEncoderOptions, FrameOptions } from './frame-encoder.js';
export { decompressFrame, createFrameDecoder, decodeFrameChunk, finishFrameDecoding } from './frame-decoder.js';
export type { FrameDecoder, FrameDecoderOptions } from './frame-decoder.js';
export type { BlockSize } from './frame-format.js';
export { compressStream, decompressStream, compressChunks, decompressChunks } from './stream.js';
export type { ByteSource } from './stream.js';
