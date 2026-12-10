// The lz4 tool's legacy frame format (lz4 -l): a 4-byte magic number, then
// blocks, each a plain LZ4 block preceded by its compressed size as 4
// little-endian bytes, decompressing to 8 MiB except the last. It carries
// raw blocks with no checksums, which makes it the way to hand blocks to and
// from the lz4 command-line tool.
export const LEGACY_MAGIC = 0x184c2102;
export const LEGACY_BLOCK_SIZE = 8 << 20;

const readUint32 = (bytes, position) =>
  (bytes[position] | (bytes[position + 1] << 8) | (bytes[position + 2] << 16) | (bytes[position + 3] << 24)) >>> 0;

/** The blocks of a legacy frame, as views into it. */
export function legacyBlocks(frame) {
  if (readUint32(frame, 0) !== LEGACY_MAGIC) throw new Error('not a legacy LZ4 frame');
  const blocks = [];
  for (let position = 4; position < frame.length;) {
    const size = readUint32(frame, position);
    blocks.push(frame.subarray(position + 4, position + 4 + size));
    position += 4 + size;
  }
  return blocks;
}

/** A legacy frame holding the given blocks. */
export function legacyFrame(blocks) {
  const frame = new Uint8Array(4 + blocks.reduce((total, block) => total + 4 + block.length, 0));
  const view = new DataView(frame.buffer);
  view.setUint32(0, LEGACY_MAGIC, true);
  let position = 4;
  for (const block of blocks) {
    view.setUint32(position, block.length, true);
    frame.set(block, position + 4);
    position += 4 + block.length;
  }
  return frame;
}
