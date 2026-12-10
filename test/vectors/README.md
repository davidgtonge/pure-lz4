# Reference vectors

`reference/*.lz4` were written by the reference implementation's command-line
tool, `lz4` (version in `reference/VERSION`), with `node test/vectors/generate.mjs`.

Each is one input from [inputs.mjs](inputs.mjs) compressed in the tool's legacy
frame format (`lz4 -l`), which holds plain LZ4 blocks, each after a 4-byte
little-endian size, with no checksums. Four levels per input:

| Suffix | Flags | Match finder |
|---|---|---|
| `fast1` | `-1` | fast, the default |
| `fast12` | `--fast=12` | fast, skipping ahead faster (acceleration 12) |
| `hc9` | `-9` | high compression |
| `hc12` | `-12` | high compression, optimal parsing |

The inputs are not stored: `inputs.mjs` rebuilds them byte for byte in any
runtime. [vectors.test.mjs](../vectors.test.mjs) checks that every block
decodes to its input, and that pure-lz4 compresses each input to exactly the
`fast1` block.
