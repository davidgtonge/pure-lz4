# pure-lz4 against the other LZ4 libraries

Node v22.19.0, macOS arm64 (Apple silicon), pure-lz4 0.2.0, measured on 26 November 2026 with the machine otherwise idle.

**Libraries:**

- **lz4js** 0.2.0: pure JavaScript, the most downloaded LZ4 package (last released 2016). Its own block functions, with a reused 64K-entry hash table, and its frame functions, which write no checksums except the header's and verify none.
- **lz4-lite** 1.1.2: pure TypeScript, released 2026, a rewrite of lz4js. Its frames have independent 4 MiB blocks and only the header checksum, and its decoder verifies only that.
- **lz4** (node-lz4) 0.6.5: the reference C library through a nan native addon, compiled at install. Its block functions.
- **lz4-napi** 2.10.0: Rust's lz4_flex through napi, prebuilt binaries. It only exposes the size-prefixed form (and frames), so it is compared on that.
- **lz4-wasm-nodejs** 0.9.2: lz4_flex compiled to WebAssembly. Size-prefixed form only.

Only lz4js and lz4-lite are what pure-lz4 is: JavaScript that runs anywhere, including where native addons and WebAssembly are not allowed. The native and WASM libraries are here to show what the pure-JS libraries give up.

**Method:**

- Each workload runs in its own Node process. Every library's output is first checked to round-trip.
- Median of 5 rounds of at least 200 ms each, after a warm-up round.
- Compression writes owned output (a new, exactly sized array) for every library. Decompressing a block is given the decompressed size, as a raw block needs, and writes new output. For the size-prefixed form, the size comes from the prefix; for frames, each library decodes its own frame, written with its defaults.
- pure-lz4's frames carry a content checksum by default, as the lz4 tool's do, and it verifies it; "frame unchecked" in the last table is pure-lz4 with `contentChecksum: false`, comparable with lz4js and lz4-lite.
- Throughput is megabytes (10^6 bytes) of uncompressed data per second. Treat differences under about 10% as level: runs vary by about that much, and some workloads were bimodal across processes (a 64 KiB compression took 100 µs in one process and 260 µs in another), which looks like V8 compiling the hot loop differently.

**Workloads** ([bench/corpus.mjs](bench/corpus.mjs)):

- **JSON logs:** newline-delimited JSON log records, generated.
- **Source code:** the first MiB of TypeScript's compiler, `typescript/lib/typescript.js`.
- **English-like text:** word salad from a 70-word vocabulary.
- **float64 array:** a sampled sine wave, rounded to eighths.
- **Short-period runs:** runs repeating with periods of 1 to 9 bytes, which makes overlapping matches.
- **Random:** incompressible bytes.
- **Small messages:** JSON log text of 64 KiB, 4 KiB and 256 bytes.

The data is generated, not a standard corpus such as Silesia: it is reproducible without a download, but the numbers should be read as indicative.

Reproduce:

```sh
npm install --no-save --package-lock=false lz4js lz4-lite lz4 lz4-napi lz4-wasm-nodejs
BENCH_MS=200 BENCH_ROUNDS=5 npm run bench:isolated
```

## Results

One full run on an idle machine. A run earlier the same day measured every library, native ones included, at about half these speeds, with the same ratios between them: the machine's state, not the code, sets the absolute numbers. Single rows also differ by up to 25% between runs, so look at the pattern across workloads.

### Compress a block

| Workload | pure-lz4 | lz4js | lz4-lite | lz4 | vs best |
| --- | ---: | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 966 MB/s (19.5%) | 585 MB/s (21.7%) | 976 MB/s (21.5%) | 2383 MB/s (19.5%) | 0.41× |
| source code 1 MiB | 506 MB/s (30.9%) | 366 MB/s (32.3%) | 517 MB/s (32.3%) | 967 MB/s (30.9%) | 0.52× |
| English-like text 1 MiB | 490 MB/s (43.1%) | 347 MB/s (49.1%) | 570 MB/s (49.1%) | 883 MB/s (43.1%) | 0.56× |
| float64 array 1 MiB | 615 MB/s (37.0%) | 542 MB/s (38.2%) | 802 MB/s (31.8%) | 1076 MB/s (37.0%) | 0.57× |
| short-period runs 1 MiB | 1650 MB/s (5.5%) | 811 MB/s (5.5%) | 2138 MB/s (5.5%) | 6166 MB/s (5.5%) | 0.27× |
| random 1 MiB | 10868 MB/s (100.4%) | 11788 MB/s (100.4%) | 6867 MB/s (100.4%) | 14587 MB/s (100.4%) | 0.75× |
| JSON logs 64 KiB | 51.0 µs (22.8%) | 95.7 µs (22.8%) | 54.5 µs (22.7%) | 33.1 µs (22.8%) | 0.65× |
| JSON logs 4 KiB | 4022 ns (28.5%) | 8688 ns (28.5%) | 6160 ns (28.6%) | 2974 ns (28.5%) | 0.74× |
| JSON record 256 B | 745 ns (61.3%) | 2763 ns (60.2%) | 2484 ns (61.7%) | 1000 ns (61.3%) | 1.34× |

### Decompress a block (size known, new output)

| Workload | pure-lz4 | lz4js | lz4-lite | lz4 | vs best |
| --- | ---: | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 1367 MB/s | 883 MB/s | 1118 MB/s | 7523 MB/s | 0.18× |
| source code 1 MiB | 910 MB/s | 626 MB/s | 707 MB/s | 5058 MB/s | 0.18× |
| English-like text 1 MiB | 748 MB/s | 495 MB/s | 548 MB/s | 3469 MB/s | 0.22× |
| float64 array 1 MiB | 1021 MB/s | 783 MB/s | 1177 MB/s | 3821 MB/s | 0.27× |
| short-period runs 1 MiB | 2528 MB/s | 1118 MB/s | 2106 MB/s | 6036 MB/s | 0.42× |
| random 1 MiB | 20750 MB/s | 1265 MB/s | 2369 MB/s | 17182 MB/s | 1.21× |
| JSON logs 64 KiB | 44.1 µs | 65.4 µs | 50.0 µs | 12.5 µs | 0.28× |
| JSON logs 4 KiB | 2970 ns | 4020 ns | 3298 ns | 1403 ns | 0.47× |
| JSON record 256 B | 505 ns | 525 ns | 567 ns | 665 ns | 1.04× |

### Compress a frame (each library's defaults)

| Workload | pure-lz4 | lz4js | lz4-lite | lz4 | lz4-napi | vs best |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 855 MB/s (19.5%) | 523 MB/s (21.7%) | 973 MB/s (21.5%) | 1481 MB/s (19.5%) | 2165 MB/s (19.5%) | 0.40× |
| source code 1 MiB | 466 MB/s (30.9%) | 320 MB/s (32.3%) | 521 MB/s (32.3%) | 781 MB/s (30.9%) | 962 MB/s (30.9%) | 0.48× |
| English-like text 1 MiB | 474 MB/s (43.1%) | 289 MB/s (49.1%) | 564 MB/s (49.1%) | 707 MB/s (43.1%) | 849 MB/s (43.1%) | 0.56× |
| float64 array 1 MiB | 557 MB/s (37.0%) | 408 MB/s (38.2%) | 798 MB/s (31.8%) | 837 MB/s (37.0%) | 991 MB/s (37.0%) | 0.56× |
| short-period runs 1 MiB | 1323 MB/s (5.5%) | 767 MB/s (5.5%) | 2060 MB/s (5.5%) | 2407 MB/s (5.5%) | 5804 MB/s (5.5%) | 0.23× |
| random 1 MiB | 3539 MB/s (100.0%) | 1089 MB/s (100.0%) | 6138 MB/s (100.0%) | 2775 MB/s (100.4%) | 5114 MB/s (100.0%) | 0.58× |
| JSON logs 64 KiB | 57.2 µs (22.8%) | 119.2 µs (22.8%) | 55.3 µs (22.8%) | 54.4 µs (22.8%) | 30.0 µs (19.9%) | 0.52× |
| JSON logs 4 KiB | 4605 ns (29.0%) | 23.8 µs (28.9%) | 6177 ns (29.0%) | 8308 ns (29.0%) | 3479 ns (26.5%) | 0.76× |
| JSON record 256 B | 948 ns (68.8%) | 17.9 µs (66.0%) | 2513 ns (67.6%) | 3361 ns (68.8%) | 1604 ns (66.4%) | 1.69× |

### Decompress a frame

| Workload | pure-lz4 | lz4js | lz4-lite | lz4 | lz4-napi | vs best |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 910 MB/s | 699 MB/s | 986 MB/s | 1797 MB/s | 3566 MB/s | 0.26× |
| source code 1 MiB | 630 MB/s | 505 MB/s | 610 MB/s | 1565 MB/s | 3372 MB/s | 0.19× |
| English-like text 1 MiB | 509 MB/s | 429 MB/s | 513 MB/s | 1406 MB/s | 2533 MB/s | 0.20× |
| float64 array 1 MiB | 655 MB/s | 626 MB/s | 1036 MB/s | 1473 MB/s | 2753 MB/s | 0.24× |
| short-period runs 1 MiB | 1989 MB/s | 840 MB/s | 1704 MB/s | 1713 MB/s | 1657 MB/s | 1.16× |
| random 1 MiB | 7286 MB/s | 1004 MB/s | 21456 MB/s | 2044 MB/s | 946 MB/s | 0.34× |
| JSON logs 64 KiB | 64.8 µs | 389.8 µs | 183.5 µs | 397.0 µs | 18.7 µs | 0.29× |
| JSON logs 4 KiB | 4563 ns | 306.8 µs | 12.8 µs | 604.4 µs | 3085 ns | 0.68× |
| JSON record 256 B | 1128 ns | 314.5 µs | 1160 ns | 842.8 µs | 1558 ns | 1.03× |

### Compress, size-prefixed

| Workload | pure-lz4 | lz4-napi | lz4-wasm-nodejs | vs best |
| --- | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 969 MB/s (19.5%) | 2219 MB/s (19.5%) | 1525 MB/s (22.2%) | 0.44× |
| source code 1 MiB | 511 MB/s (30.9%) | 974 MB/s (30.9%) | 725 MB/s (32.0%) | 0.52× |
| English-like text 1 MiB | 504 MB/s (43.1%) | 868 MB/s (43.1%) | 601 MB/s (48.7%) | 0.58× |
| float64 array 1 MiB | 618 MB/s (37.0%) | 1014 MB/s (37.0%) | 806 MB/s (37.1%) | 0.61× |
| short-period runs 1 MiB | 1667 MB/s (5.5%) | 6283 MB/s (5.5%) | 6209 MB/s (5.5%) | 0.27× |
| random 1 MiB | 10370 MB/s (100.4%) | 2364 MB/s (100.4%) | 6091 MB/s (100.4%) | 1.70× |
| JSON logs 64 KiB | 51.2 µs (22.8%) | 28.3 µs (19.9%) | 38.7 µs (23.2%) | 0.55× |
| JSON logs 4 KiB | 4032 ns (28.6%) | 3066 ns (29.0%) | 3118 ns (29.0%) | 0.76× |
| JSON record 256 B | 747 ns (62.9%) | 1292 ns (63.7%) | 701 ns (62.5%) | 0.94× |

### Decompress, size-prefixed

| Workload | pure-lz4 | lz4-napi | lz4-wasm-nodejs | vs best |
| --- | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 1372 MB/s | 5782 MB/s | 4275 MB/s | 0.24× |
| source code 1 MiB | 892 MB/s | 4877 MB/s | 3473 MB/s | 0.18× |
| English-like text 1 MiB | 749 MB/s | 3148 MB/s | 2502 MB/s | 0.24× |
| float64 array 1 MiB | 1012 MB/s | 3575 MB/s | 3247 MB/s | 0.28× |
| short-period runs 1 MiB | 2549 MB/s | 1886 MB/s | 1818 MB/s | 1.35× |
| random 1 MiB | 19793 MB/s | 10270 MB/s | 7256 MB/s | 1.93× |
| JSON logs 64 KiB | 44.1 µs | 13.4 µs | 14.2 µs | 0.30× |
| JSON logs 4 KiB | 2955 ns | 1716 ns | 1437 ns | 0.49× |
| JSON record 256 B | 509 ns | 845 ns | 550 ns | 1.08× |

### pure-lz4 interfaces

| Workload | compress | compress into | decompress | decompress unknown size | decompress into | compress frame | compress frame unchecked | decompress frame | decompress frame unchecked |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| JSON logs 1 MiB | 966 MB/s | 955 MB/s | 1367 MB/s | 1042 MB/s | 1427 MB/s | 855 MB/s | 917 MB/s | 910 MB/s | 986 MB/s |
| source code 1 MiB | 506 MB/s | 512 MB/s | 910 MB/s | 691 MB/s | 935 MB/s | 466 MB/s | 486 MB/s | 630 MB/s | 663 MB/s |
| English-like text 1 MiB | 490 MB/s | 517 MB/s | 748 MB/s | 541 MB/s | 766 MB/s | 474 MB/s | 489 MB/s | 509 MB/s | 528 MB/s |
| float64 array 1 MiB | 615 MB/s | 623 MB/s | 1021 MB/s | 703 MB/s | 1061 MB/s | 557 MB/s | 577 MB/s | 655 MB/s | 701 MB/s |
| short-period runs 1 MiB | 1650 MB/s | 1691 MB/s | 2528 MB/s | 2355 MB/s | 2859 MB/s | 1323 MB/s | 1526 MB/s | 1989 MB/s | 2391 MB/s |
| random 1 MiB | 10868 MB/s | 26602 MB/s | 20750 MB/s | 19566 MB/s | 60033 MB/s | 3539 MB/s | 5307 MB/s | 7286 MB/s | 21758 MB/s |
| JSON logs 64 KiB | 51.0 µs | 49.6 µs | 44.1 µs | 58.3 µs | 41.1 µs | 57.2 µs | 51.4 µs | 64.8 µs | 58.7 µs |
| JSON logs 4 KiB | 4022 ns | 3822 ns | 2970 ns | 3897 ns | 2613 ns | 4605 ns | 4168 ns | 4563 ns | 4030 ns |
| JSON record 256 B | 745 ns | 518 ns | 505 ns | 539 ns | 228 ns | 948 ns | 878 ns | 1128 ns | 1022 ns |

## In the browser, against WebAssembly

[bench/browser](bench/browser/run.mjs) runs pure-lz4 and two LZ4 builds compiled to WebAssembly in a browser, each through its public JavaScript API, so copying data into and out of WASM memory is counted:

- **lz4-wasm** 0.9.2: Rust's lz4_flex, size-prefixed blocks only. Its package targets bundlers, so the benchmark's server rewrites its `.wasm` import and the page instantiates the module itself.
- **@paddor/lz4rip** 0.2.25: Rust, blocks and frames (no content checksum by default).

Every library's output is first checked to be one pure-lz4 reads back to the input. Each library and workload gets a fresh page, median of 5 rounds of 200 ms.

```sh
npm install --no-save --package-lock=false playwright lz4-wasm @paddor/lz4rip
npx playwright install chromium
node bench/browser/playwright.mjs chromium    # or open /bench/browser/index.html from node bench/browser/serve.mjs
```

Headless Chromium 159.0.8154.6 (Playwright 1.65.1), macOS arm64, 26 November 2026. Firefox and WebKit are not measured yet.

#### Compress a block

| Workload | pure-lz4 | lz4-wasm | @paddor/lz4rip |
| --- | ---: | ---: | ---: |
| JSON logs 1 MiB | 1091 MB/s (19.5%) | 1384 MB/s (22.2%) | 1618 MB/s (19.9%) |
| source code 1 MiB | 313 MB/s (30.9%) | 703 MB/s (32.0%) | 889 MB/s (32.4%) |
| English-like text 1 MiB | 346 MB/s (43.1%) | 573 MB/s (48.7%) | 661 MB/s (43.9%) |
| float64 array 1 MiB | 415 MB/s (37.0%) | 784 MB/s (37.1%) | 817 MB/s (41.9%) |
| JSON logs 4 KiB | 7108 ns (28.5%) | 2948 ns (29.0%) | 2305 ns (26.2%) |
| JSON record 256 B | 809 ns (61.3%) | 563 ns (62.5%) | 561 ns (60.9%) |

#### Decompress a block

| Workload | pure-lz4 | lz4-wasm | @paddor/lz4rip |
| --- | ---: | ---: | ---: |
| JSON logs 1 MiB | 1224 MB/s (19.5%) | 4435 MB/s (22.2%) | 4813 MB/s (19.9%) |
| source code 1 MiB | 819 MB/s (30.9%) | 3303 MB/s (32.0%) | 4011 MB/s (32.4%) |
| English-like text 1 MiB | 674 MB/s (43.1%) | 2365 MB/s (48.7%) | 2487 MB/s (43.9%) |
| float64 array 1 MiB | 852 MB/s (37.0%) | 3045 MB/s (37.1%) | 2804 MB/s (41.9%) |
| JSON logs 4 KiB | 3319 ns (28.5%) | 1239 ns (29.0%) | 1188 ns (26.2%) |
| JSON record 256 B | 489 ns (61.3%) | 474 ns (62.5%) | 444 ns (60.9%) |

#### Compress a frame

| Workload | pure-lz4 | lz4-wasm | @paddor/lz4rip |
| --- | ---: | ---: | ---: |
| JSON logs 1 MiB | 524 MB/s (19.5%) | – | 1592 MB/s (19.9%) |
| source code 1 MiB | 345 MB/s (30.9%) | – | 866 MB/s (32.4%) |
| English-like text 1 MiB | 336 MB/s (43.1%) | – | 640 MB/s (43.9%) |
| float64 array 1 MiB | 412 MB/s (37.0%) | – | 776 MB/s (41.9%) |
| JSON logs 4 KiB | 7648 ns (29.0%) | – | 2648 ns (26.7%) |
| JSON record 256 B | 1001 ns (68.8%) | – | 771 ns (66.8%) |

#### Decompress a frame

| Workload | pure-lz4 | lz4-wasm | @paddor/lz4rip |
| --- | ---: | ---: | ---: |
| JSON logs 1 MiB | 817 MB/s (19.5%) | – | 4072 MB/s (19.9%) |
| source code 1 MiB | 578 MB/s (30.9%) | – | 3364 MB/s (32.4%) |
| English-like text 1 MiB | 462 MB/s (43.1%) | – | 2228 MB/s (43.9%) |
| float64 array 1 MiB | 559 MB/s (37.0%) | – | 2468 MB/s (41.9%) |
| JSON logs 4 KiB | 5148 ns (29.0%) | – | 1701 ns (26.7%) |
| JSON record 256 B | 1045 ns (68.8%) | – | 901 ns (66.8%) |

**Reading these:**

- WASM compresses large blocks 1.3–2.8× faster and decompresses them 3.3–4.9× faster; for large frames, @paddor/lz4rip compresses 1.9–3.0× and decompresses 4.4–5.8× faster. At 256 bytes pure-lz4 decompresses within 1.1× of the fastest WASM build and compresses within 1.4×.
- **pure-lz4 compresses 1.4–1.8× slower in Chromium than in Node** on source code, text, floats and 4 KiB messages (313 against 506 MB/s on source code), while decompression is 10–20% slower than in Node and the WASM libraries run at their Node speeds. Node 26, whose V8 is close to this Chromium's, is within 16% of Node 22, so a newer V8 alone does not explain it. Not yet investigated.
- A page in a hidden tab gives wrong numbers: in a hidden browser pane, pure-lz4's compression measured a third of its headless speed while the WASM builds were unaffected, consistent with the optimizing compiler, which runs on a background thread, being starved. Measure in a visible tab or headless.

## Streaming

How the stream interface copes with chunks from 1 KiB, a typical network read, to 1 MiB. pure-lz4's streams hand out one chunk of output per block and gather a block that arrives in pieces, so the codec does the same work whatever the chunk size; what changes is how many times the stream machinery runs.

### Node: file to file

[bench/stream.mjs](bench/stream.mjs) streams a 64 MiB file (JSON logs, source code, text and floats, 16 MiB of each) through compression into another file, and decompresses a frame the lz4 tool wrote (`lz4 -1`: 4 MiB independent blocks and a content checksum). The column is the read chunk size (`highWaterMark`). Each case runs in its own process with the files in the page cache; the median of 5 runs after a warm-up; every output is checked. Node 22.19, macOS arm64, 26 November 2026.

```sh
npm install --no-save --package-lock=false lz4
npm run build && node bench/stream.mjs
```

#### Compress, file to file

| Library | 1 KiB | 16 KiB | 64 KiB | 1 MiB |
| --- | ---: | ---: | ---: | ---: |
| pure-lz4 (Web Streams) | 103 MB/s | 403 MB/s | 444 MB/s | 467 MB/s |
| pure-lz4 (async iterables) | 112 MB/s | 415 MB/s | 461 MB/s | 481 MB/s |
| lz4 (node-lz4, native) | 135 MB/s | 524 MB/s | 626 MB/s | 673 MB/s |
| pure-lz4 core, from memory (no streams, no I/O) | 509 MB/s | 526 MB/s | 528 MB/s | 527 MB/s |
| copy, no compression (I/O floor) | 121 MB/s | 1723 MB/s | 1442 MB/s | 3034 MB/s |
| lz4 tool (C, no JavaScript) | 740 MB/s | | | |

#### Decompress, file to file

| Library | 1 KiB | 16 KiB | 64 KiB | 1 MiB |
| --- | ---: | ---: | ---: | ---: |
| pure-lz4 (Web Streams) | 261 MB/s | 643 MB/s | 675 MB/s | 707 MB/s |
| pure-lz4 (async iterables) | 265 MB/s | 567 MB/s | 628 MB/s | 661 MB/s |
| lz4 (node-lz4, native) | 71 MB/s | 692 MB/s | 1293 MB/s | 1803 MB/s |
| pure-lz4 core, from memory (no streams, no I/O) | 764 MB/s | 775 MB/s | 780 MB/s | 781 MB/s |
| copy, no compression (I/O floor) | 121 MB/s | 1741 MB/s | 1689 MB/s | 3289 MB/s |
| lz4 tool (C, no JavaScript) | 2168 MB/s | | | |

- **pure-lz4's codec does not mind small chunks.** Fed 1 KiB pieces straight from memory, it compresses at 509 MB/s and decompresses at 764 MB/s, the same as with 1 MiB pieces.
- **At 1 KiB the file streams are the limit**, for every library: a plain copy through the same Node streams manages 121 MB/s. From 16 KiB up, pure-lz4 streams at 400–480 MB/s compressing and 570–710 MB/s decompressing, about 75–90% of its codec's speed.
- **Against native node-lz4**, pure-lz4 compresses 1.3–1.4× slower and, at large chunks, decompresses 1.9–2.6× slower. At 1 KiB chunks node-lz4's decoder falls to 71 MB/s, and pure-lz4 is 3.7× faster than it. The lz4 tool, C with no JavaScript at all, does 740 and 2,168 MB/s.
- Web Streams (`Readable.toWeb`) and async iterables (`stream.pipeline` with `compressChunks`) are within about 15% of each other.

### Browser: from memory

[bench/browser/stream-run.mjs](bench/browser/stream-run.mjs) pushes 32 MiB of the same content through each library's `TransformStream` from memory into a sink that counts bytes, so there is no I/O: the time is the codec and the streams. Each chunk is a new view of the input, as a network body delivers new chunks. A fresh page per case, median of 3 runs after a warm-up. gzip through the browser's own `CompressionStream` is for scale only: a different algorithm, in native code. Headless Chromium 159 (Playwright), 26 November 2026.

```sh
node bench/browser/playwright.mjs --stream chromium
```

#### Compress, 32 MiB from memory

| Library | 1 KiB chunks | 16 KiB chunks | 64 KiB chunks | 1 MiB chunks |
| --- | ---: | ---: | ---: | ---: |
| pure-lz4 | 296 MB/s | 468 MB/s | 481 MB/s | 496 MB/s |
| gzip, built in (reference) | 76 MB/s | 96 MB/s | 97 MB/s | 97 MB/s |

#### Decompress, 32 MiB from memory

| Library | 1 KiB chunks | 16 KiB chunks | 64 KiB chunks | 1 MiB chunks |
| --- | ---: | ---: | ---: | ---: |
| pure-lz4 | 485 MB/s | 667 MB/s | 679 MB/s | 688 MB/s |
| gzip, built in (reference) | 621 MB/s | 1229 MB/s | 1311 MB/s | 1311 MB/s |

- From 16 KiB chunks up, pure-lz4 streams at 470–500 MB/s compressing and 670–690 MB/s decompressing. At 1 KiB, the Web Streams step for every chunk costs about 1.4 µs per chunk compressing (32,768 chunks) and 1.9 µs per chunk decompressing (about 10,700 chunks of compressed input): 296 and 485 MB/s.
- pure-lz4 compresses 5× faster than the browser's built-in gzip stream, and decompresses at about half its speed (gzip is native code, and a different format).

## What made the difference

Each measured in its own process, on the workloads above:

- **Copying matches four bytes at a time through a DataView** instead of byte by byte: decompression of JSON logs 338 → 690 MB/s, source code 299 → 442 MB/s. In isolation, a DataView four-byte copy took 9 ns for 16 bytes against 25 ns byte by byte and 18 ns for `copyWithin`.
- **Copying the last bytes of a match as one more four-byte step** ending exactly at the end of the match, instead of a byte loop: source code 350 → 442 MB/s.
- **Reading the compressor's input through a DataView** for hashing, match checks, and match extension four bytes at a time: compression of JSON logs 272 → 475 MB/s, source code 177 → 250 MB/s.
- **No measurable change:** a 256-entry table for the five-byte hash's first-byte terms, and reusing the four bytes already read for the match check (kept: one multiply per hash instead of three); four-byte literal copies through a DataView over the block (dropped: literal runs in these workloads are mostly under four bytes).
- **Hash table size:** 2^13 to 2^16 entries with a four-byte hash changed compressed size by under 3%; the reference's five-byte hash made large text blocks 3–12% smaller. pure-lz4 uses the reference's choice for byte-identical output.

- **Small frames: decoding into exactly sized memory.** A small independent block is measured first and decoded straight into new memory of its size, without the window and the copy out of it; the window grows only to what blocks need. A 256-byte frame decompressed in 2.0 µs before and 1.1 µs after, a 4 KiB frame in 5.2 and 4.6 µs. With the content checksum of a whole input taken in one call, and frames written through the same staging buffer as blocks, compressing a 256-byte frame went from 2.5 to 0.95 µs.

## Where pure-lz4 is not ahead

Against the other pure-JavaScript libraries:

- **Compression of large inputs: lz4-lite is level or ahead**, by up to 1.3× on floats and short-period runs; lz4js is ahead on random data. lz4-lite does less work per match: it does not extend matches backwards, does not test for a match right after each one, and records fewer positions. That costs it compression: its blocks are 10% larger on JSON logs, 14% on English-like text and 5% on source code (on floats it uses a larger hash table and is 14% smaller). pure-lz4 follows the reference exactly; a faster mode that drops reference identity is possible future work, not done.
- **Decompression of float data: lz4-lite is 1.2× faster**, decoding its own, differently shaped blocks.
- **256-byte messages decompress level** with lz4js and lz4-lite: the time is mostly the output allocation.
- **Large frames decompress level with lz4-lite, not faster**, although raw blocks decompress 1.2–1.4× faster: pure-lz4 verifies the content checksum (3–8%), and decodes each large block into its window and copies it out. On random data lz4-lite's frames decode 3× faster: decoding is just copying stored blocks, so checksumming them dominates; with `contentChecksum: false` pure-lz4 is level (21.8 against 21.5 GB/s).

Against native and WebAssembly libraries, pure-lz4 is behind on compressible data by 1.2–4× when compressing and 2–5.6× when decompressing. They copy 8–16 bytes per instruction without bounds checks, where JavaScript manages four bytes per checked DataView access or pays about 18 ns per `copyWithin` call. pure-lz4 is ahead of them on incompressible data (stored literals are one native `set` call), on long runs of short periods, and on 256-byte messages, where they pay to cross from JavaScript into native or WASM code.

Within pure-lz4, finding the size of a block without being told it (`decompressBlock(block)` with no `size`) costs 10–30% over decoding with a known size: an extra pass over the block. Pass `size` when you have it.
