// Deterministic inputs for the reference vectors and the round-trip tests.
// Portable: plain JavaScript, no Node APIs, so every runtime can rebuild them.

/** A small linear congruential generator: the same bytes in every runtime. */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

const words = ('the of and to in is was that for on as with by at from his her an which or are be this had not but it '
  + 'compression block literal match offset sequence token length buffer stream window history dictionary '
  + 'hash table input output frame checksum header decoder encoder byte bytes runtime browser worker edge')
  .split(' ');

/** Word salad: text with the repetition of prose but no meaning. */
export function text(length, seed = 1) {
  const random = seededRandom(seed);
  let result = '';
  while (result.length < length) {
    result += words[random() % words.length];
    result += random() % 11 === 0 ? '.\n' : ' ';
  }
  return new TextEncoder().encode(result.slice(0, length));
}

/** Newline-delimited JSON log records. */
export function jsonLogs(length, seed = 2) {
  const random = seededRandom(seed);
  const levels = ['info', 'warn', 'debug', 'error'];
  let result = '';
  for (let index = 0; result.length < length; index++) {
    result += JSON.stringify({
      time: 1764000000000 + index * 37, level: levels[random() & 3], service: `api-${random() % 12}`,
      latencyMs: random() % 900, path: `/v1/items/${random() % 5000}`, status: [200, 200, 200, 404, 500][random() % 5],
    }) + '\n';
  }
  return new TextEncoder().encode(result.slice(0, length));
}

export function randomBytes(length, seed = 3) {
  const random = seededRandom(seed);
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = random() >>> 24;
  return bytes;
}

/** Runs repeating with short periods (1 to 9 bytes): overlapping matches. */
export function periodic(length, seed = 4) {
  const random = seededRandom(seed);
  const bytes = new Uint8Array(length);
  let position = 0;
  while (position < length) {
    const period = 1 + (random() % 9);
    const run = 8 + (random() % 300);
    for (let index = 0; index < period && position < length; index++) bytes[position++] = random() >>> 24;
    for (let index = 0; index < run && position < length; index++, position++) bytes[position] = bytes[position - period];
  }
  return bytes;
}

/** A sampled sine as float64: binary data with some structure. */
export function floats(count) {
  const values = new Float64Array(count);
  for (let index = 0; index < count; index++) values[index] = Math.round(Math.sin(index / 50) * 1000) / 8;
  return new Uint8Array(values.buffer);
}

/** The named inputs the reference vectors were made from. */
export function vectorInputs() {
  return {
    'empty': new Uint8Array(0),
    'one-byte': new Uint8Array([0x61]),
    'twelve-bytes': new TextEncoder().encode('abcabcabcabc'),
    'thirteen-bytes': new TextEncoder().encode('aaaaaaaaaaaaa'),
    'text-64k': text(65536),
    'json-logs-64k': jsonLogs(65536),
    'zeros-70000': new Uint8Array(70000),
    'random-20k': randomBytes(20000),
    'periodic-50k': periodic(50000),
    'floats-64k': floats(8192),
    'text-300k': text(300000, 5),
  };
}
