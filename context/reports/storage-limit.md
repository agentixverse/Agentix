# Storage write limit: measurement and decision

Worker 2, host lane. Decision 43 (commit 8f6301f) sets one storage write at **128 MiB, 134,217,728 bytes of the UTF-8 body, refused before it is read**. This change applies it in `host-old`. The composer's own limit (`WRITE_LIMIT`, 5,000,000 UTF-16 units) and `docs/reference/composer/runtime.mdx` rule 17 still say the old number until Worker 1 changes them.

## Answer

- **Limit:** 128 MiB per write, counted in bytes of the UTF-8 body. A write over it gets 413 before the rest of the body is read.
- **Per-thread total:** the same check. Storage is one row per thread and orb, and each write replaces it, so the stored value is the last accepted body, at most 128 MiB.
- **Measured on the applied code, real path:** a 128 MiB write stores in 3.7 s and reads back in 0.7 s. The host peaks at 562 MB while it does. A write one byte over is refused with the host at 35 MB.
- **Nothing breaks up to 128 MiB** on this machine. The first hard limit a thread meets is V8's string length, at about 512 MiB.

## What the code does now

- `host-old/src/sandbox/sandboxes.ts`: `STORAGE_MAX_BYTES = 128 * 1024 * 1024` replaces `MAX_STORAGE = 5_000_000`. The `PUT` route reads its body with `readCapped(req.body, declaredLength(req.headers), STORAGE_MAX_BYTES)`. Over the cap it answers 413 `too large: a write holds at most 134217728 bytes (128 MiB)`. The route serves `/storage`, `/network-storage` and `/account`, so all three get the cap.
- `host-old/src/sandbox/capped.ts` (new): `declaredLength` takes a `Content-Length` only when it is plain digits. `readCapped` refuses a declared length over the cap with nothing read. Otherwise it counts the bytes as they arrive: the stream errors the moment the count passes the cap, and the rest is never read. Text is decoded by the `Response` as it always was.
- `host-old/tests/capped.test.ts` (new, 8 tests): a declared over-cap body reads nothing; a chunked over-cap body is read to exactly the cap plus one chunk and then cancelled; an exact-cap body passes; a length declared under the cap doesn't stand in for the count; a UTF-8 character split across chunks decodes whole; no body is an empty text; `declaredLength` takes digits only.
- `host-old/tests/sandbox.test.ts`: a new test, "a 20 MiB write is stored and reads back intact", using two new probe tools (`probe_fill`, `probe_pad`).
- `docs/reference/threads/bindings/storage.mdx`, rule 3: the limit, the unit, the 413 before reading, and that a write replaces the whole value.

**Fail first.** Before the change the 20 MiB test failed with `probe-net: storage write failed: 413`, from the 5,000,000-unit cap. The capped tests failed on the missing module. After the change: capped 8/8, sandbox 46/46.

## Method

- **The real path.** A sandbox (workerd) runs a probe thread that writes and reads through the real `agentix:storage` binding (`BINDINGS.storage`, as `env.storage`). The host side is the real `hostSide` route in `sandboxes.ts`, reached through the same world the sandbox test builds. Harness: `measure.ts`, run by `run.sh`, one process per size.
- **The value** is `{"pad":"xxx…"}`, sized so its UTF-8 bytes are exactly the size asked for. All ASCII, so bytes equal UTF-16 units.
- **Times.** `worker_ms` is the thread's clock around the binding's write or read (binding, link and host together). `call_ms` is the host's clock around the sandbox call.
- **Memory.** Host RSS is sampled every 20 ms. Workerd RSS is sampled with `ps` about every 20 ms. Peaks are sampled, so a very short peak can be missed.
- **Versions.** Bun 1.4.3. Workerd 2026-08-17 (`host-old/node_modules/workerd`). Machine: 8 GB RAM, 8 cores, swap in use during the runs.
- **Variants.** *Shipped*: the code before this change. *Uncapped*: a scratch copy with only `MAX_STORAGE` changed (`uncapped.diff`). *Prototype*: a scratch copy with a 16 MiB streamed cap (`proposed-route.diff`), superseded by decision 43. *Applied*: the code in this change.
- **One run per size.** Timings are indicative, not a benchmark.

## Results

### Shipped code (cap 5,000,000 UTF-16 units)

| Size | Bytes | Outcome | Write, thread (ms) | Host RSS peak (MB) | Workerd RSS peak (MB) |
|---|---:|---|---:|---:|---:|
| 1 MiB | 1,048,576 | stored; read back intact | 15 | 44.3 | 34.5 |
| 5 MiB | 5,242,880 | 413, after the whole body was read | 16 | 49.2 | 49.8 |
| 16 MiB | 16,777,216 | 413, after the whole body was read | 52 | 66.8 | 93.7 |
| 32 MiB | 33,554,432 | 413, after the whole body was read | 88 | 97.9 | 157.7 |
| 64 MiB | 67,108,864 | 413, after the whole body was read | 169 | 161.8 | 285.6 |
| 128 MiB | 134,217,728 | 413, after the whole body was read | 346 | 248.4 | 368.1 |

Host RSS at idle is about 35 MB. The old cap refused everything above 5,000,000 units (about 4.77 MiB), but only after the body was in memory: at 128 MiB the host peaked 213 MB above idle before it refused.

### Uncapped (what each size costs)

| Size | Stored | Write, thread (ms) | Read back, thread (ms) | Host RSS peak (MB) | Workerd RSS peak (MB) | DB file (MB) | WAL after write (MB) |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 MiB | yes | 16 | 2 | 41.3 | 32.5 | 0.0 | 1.8 |
| 5 MiB | yes | 104 | 11 | 60.5 | 64.5 | 5.2 | 5.8 |
| 16 MiB | yes | 317 | 34 | 91.0 | 109.8 | 16.2 | 16.9 |
| 32 MiB | yes | 835 | 64 | 171.0 | 158.7 | 32.2 | 33.0 |
| 64 MiB | yes | 1,089 | 152 | 236.8 | 290.2 | 64.3 | 65.2 |
| 128 MiB | yes | 3,165 | 991 | 428.9 | 541.9 | 128.3 | 129.7 |

Every size stored and read back intact, and the stored length equals the size asked for. Nothing failed up to 128 MiB, so the old cap was the only limit in play.

### Applied (128 MiB, the code in this change, real path)

| Size | Outcome | Write, thread (ms) | Read back, thread (ms) | Host RSS peak (MB) | Workerd RSS peak (MB) |
|---|---|---:|---:|---:|---:|
| 16 MiB | stored; read back intact | 280 | 26 | 104.3 | 106.2 |
| 128 MiB, exact | stored; read back intact | 3,652 | 722 | 562.2 | 541.9 |
| 128 MiB + 1 byte | refused (see the race below) | 131 to 200 | none | 35 to 37 | 394 |

The refused row shows the thread's own cost: it builds its value before the host sees it, so workerd still peaks at 394 MB.

For comparison, the first applied version decoded each chunk into strings and joined them. It peaked at 118 MB at 16 MiB and 625 MB at 128 MiB (`results-applied-pieces.jsonl`), so the pull-based reader is the one kept. In a separate harness with the JSON parse the route does, the uncapped `req.text()` read peaked at 276 MB, the pull-based reader at 393 MB, and the per-chunk strings at 441 to 449 MB (`read-variants-results*.jsonl`).

### Standalone chunked body (no sandbox, applied reader)

The binding always sends `Content-Length`. This check covers a client that doesn't. One case per process (`chunked-check-applied.ts`, `chunked-results-applied-pull.jsonl`).

| Case | Status | Peak RSS (MB) |
|---|---:|---:|
| Control: refuse at once, 128 MiB chunked | 413 | 6.0 |
| Chunked, exactly 128 MiB | 200; length 134,217,728 | 394.5 |
| Chunked, 128 MiB + 1 | 413 (the client lost the body text) | 136.9 |
| Declared 129 MiB | 413 | 135.5 (the client's own 129 MB string is in this process) |

A chunked body over the cap holds up to the cap before it is refused. A declared body over the cap holds nothing. In the sandbox the binding always declares its length, so the first case isn't reached from there.

## Where it breaks

| Limit | Measured or derived | Result |
|---|---|---|
| The old cap | 5,000,000 UTF-16 units (4.77 MiB) | Refused everything above it, after reading the body. Replaced by decision 43. |
| The new cap | 128 MiB (134,217,728 bytes) | Enforced before the rest is read. Reached at 3.7 s to write. |
| Bun request body | Up to 128 MiB, `req.text()` | No refusal. The Bun 1.4.3 binary's serve options contain `maxRequestBodySize: Number.MAX_SAFE_INTEGER`, which I read as the default; I did not find it documented. |
| Workerd memory | Up to 128 MiB | No failure. The thread's own peak is about 4.2 times the value (542 MB at 128 MiB), whatever the host's cap. |
| SQLite | Blob length, bisected in Bun's SQLite 3.43.2 | Accepts up to 2,147,483,645 bytes (about 2 GiB). Not reached. The WAL keeps about the value's size after a write (129.7 MB after 128 MiB). |
| V8, inside the thread | Probe, `v8-probe/` | A string of 536,870,889 characters fails with `RangeError: Invalid string length`, before any allocation. A thread can't build a body above about 512 MiB minus 24 bytes. This is the first hard limit a thread meets. |

I did not write a value near 512 MiB. Extrapolating from 128 MiB gives about 2.2 GB for workerd and 1.6 to 1.7 GB for the host. This machine has 8 GB and was using swap during the runs.

## The refusal race

A declared body over the cap is refused before any of it is read, so the route answers while the client is still sending. Its socket then closes with unread data, and the client can lose the response.

- **Sandbox, applied code, 128 MiB + 1, five runs:** the thread saw `storage write failed: 413` four times and `Network connection lost.` once (`results-applied-pull-refusal.jsonl`). The earlier pieces version gave the same split, 4 and 1.
- **Standalone, chunked and declared:** status 413 in every run. In the four over-cap runs the client got the status but none of the body text.

Only the error text differs. The route refuses before its transaction runs, so nothing is stored in either case, and the binding throws in both. Two options:

1. **Keep it** (what this change does). It matches the decision: refuse before reading past the cap. A thread may see a connection error instead of 413 for an over-size write.
2. **Discard the rest of a declared body in small pieces, then answer 413.** The client would always get the 413. But it reads past the cap, in network bytes, though not in memory. That contradicts "before reading past it", so it is the owner's call.

I recommend option 1 and recording that the binding's error for an over-size write can be `Network connection lost.`.

## Memory cost of counting before decoding

At 128 MiB the counted read holds about one more body copy than the old `req.text()` did: 562 MB against 429 MB on the real path. At 16 MiB it is 104 MB against 91 MB. Decoding each chunk first was worse (625 MB), so the reader counts bytes through a pull stream and lets the `Response` decode once. Reducing this further would take a different design, for example checking the JSON as it streams. I didn't pursue that. Several concurrent 128 MiB writes would each hold this much on the host, which is worth knowing when the owner reads decision 43.

## Prototype (superseded): 16 MiB streamed cap, scratch copy

Kept as evidence for the choice of a streamed cap. Its numbers match the applied code's behaviour at 16 MiB.

| Size | Outcome | Write, thread (ms) | Host RSS peak (MB) | Workerd RSS peak (MB) |
|---|---|---:|---:|---:|
| 1 MiB | stored; read back intact | 18 | 42.1 | 29.0 |
| 16 MiB, exactly | stored; read back intact (36 ms) | 279 | 123.1 | 95.0 |
| 16 MiB + 1 byte | 413; thread gets `storage write failed: 413` | 23 | 36.9 | 45.9 |
| 64 MiB | 413; thread gets `storage write failed: 413` | 72 | 35.9 | 285.8 |
| 128 MiB | 413; thread gets `storage write failed: 413` | 161 | 37.2 | 517.0 |

## Why 128 MiB, and what is left

Decision 43 (8f6301f) chose 128 MiB: the largest size measured working, about a quarter of V8's string ceiling, with a write of about 3 s inside the 10 s deadline. The numbers support it. A tool that writes and reads both runs under the host's 10 s tool deadline (`tools.ts`, `CALL_DEADLINE_MS`), and at 128 MiB one read and one write take about 4.4 s on an idle machine.

**Applied in this change:** `host-old/src/sandbox/capped.ts` (new); `host-old/src/sandbox/sandboxes.ts` (constant, route); `host-old/tests/capped.test.ts` (new); `host-old/tests/sandbox.test.ts` (probe tools and the 20 MiB test); `docs/reference/threads/bindings/storage.mdx` rule 3; `context/reports/6.6a.md` (the discrepancy, now resolved, in the paragraph and item 9).

**Not applied (other lanes; not touched):**
- `packages/composer/src/cycle.rs`: `WRITE_LIMIT` is still 5,000,000 and counts `encode_utf16`. It should count UTF-8 bytes (`len()`) and be 134,217,728.
- `packages/composer/tests/cases.rs` and `packages/spec` (`composer.answer.ts:22`, `composer.answer.schema.json:241`, "in UTF-16 code units").
- `docs/reference/composer/runtime.mdx:155`, rule 17 (5,000,000 UTF-16 units).

Until those land, the composer refuses commits over 5,000,000 units even though the host accepts up to 128 MiB.

**Left alone, on purpose:**
- `docs/reference/threads/bindings/secrets.mdx` row 25 ("one thread on one orb: at most 16 MiB") is about secrets' own total, not storage.
- `storeRoute` (`sandboxes.ts`) now reads its value through the same counted reader, against its 100 MiB quota, in bytes, and refuses a declared-over value with nothing read (`sandbox.test.ts`, "the store"). `docs/reference/threads/bindings/store.mdx` rule 2 now states the limit as 100 MiB (104,857,600 bytes) and the unit.
- Decision 43's store limit (64 values of up to 1 MiB) is the composer block's `keep` store, enforced in `packages/composer` (Worker 1). The host's `/store` route doesn't enforce it.

## Caveats

- One run per size; timings are indicative, and the machine had swap in use.
- Sizes above 128 MiB were not written, because of memory. The V8 limit was shown by a probe that allocates nothing.
- The applied route's peak at 128 MiB (562 MB on the host) is the cost of counting before decoding, and several concurrent writes would multiply it.
- The host cap does not limit what a thread holds in memory: the thread builds its own value first.
- The refusal race above.

## Files

- `context/reports/storage-limit/measure.ts`, `run.sh`: the sandbox harness. Reproduce with `HOST_ROOT=<a host-old tree> RUNS_DIR=<scratch folder> sh run.sh results.jsonl 1 16 128 128:134217729`.
- Shipped, prototype and uncapped runs: `results-shipped.jsonl`, `results-proposed.jsonl`, `results-uncapped.jsonl`. Their scratch copies are described by `uncapped.diff` and `proposed-route.diff`.
- Applied runs: `results-applied-pull.jsonl` (final), `results-applied-pull-refusal.jsonl` (the race, five runs), `results-applied-pieces.jsonl` and `results-applied-pieces-refusal.jsonl` (the earlier per-chunk version, kept for comparison).
- Standalone chunked check: `chunked-check.ts` with `chunked-results.jsonl` (the prototype), and `chunked-check-applied.ts` with `chunked-results-applied-pull.jsonl` (final) and `chunked-results-applied-pieces.jsonl` (the earlier version).
- Read variants: `read-variants.ts` with `read-variants-results.jsonl` and `read-variants-results2.jsonl`.
- V8 string-length probe: `v8-probe/` (`worker.js`, `config.capnp`, `result.json`).
