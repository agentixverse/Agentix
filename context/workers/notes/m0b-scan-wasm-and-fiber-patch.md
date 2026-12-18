# Notes: m0b-scan-wasm-and-fiber-patch (Worker 3)

## Now
M1 and M2 done. STOP: reported to the Manager. Nothing running. No cargo, no clone, no modal run.

## Facts found
- `scan(` callers: `packages/sandbox/src/registry/releases.ts:339` (`admit`, the install path, which decodes every file as text) and `host/src/agx/build.ts`. `SHOWN_ONLY` is used only inside scan.ts. No test or app code asserts the `not_checked` list (grep "obfuscated|not_checked").
- fiber pins at 1705ddcb:
  - `rust-toolchain.toml`: 1.95.0 (minimal, wasm32 target).
  - `Cargo.lock`: wasm-bindgen **0.2.130**. The Cargo.toml's "0.2.100" is only a caret floor.
  - `.cargo/config.toml`: `getrandom_backend="wasm_js"`.
  - Upstream binds with `--target web` (webpack.config.js) and loads with `initSync(wasm)` on a static wasm import (`crates/fiber-wasm/index.ts`).
- `Store::open_db` is called by `open_store_with_migrations` (store_impl/mod.rs:734), `check_validate` (:771), `fnn::store` mod.rs:60, and `archive_v1_channels` (before `fiber()`). So the patched store shares **one live map per isolate**; it doesn't hand out a fresh empty map on each open.
- `fnn` has no passthrough feature to fiber-store's `browser-test` (fiber-lib Cargo.toml:118-133), so fiber-wasm depends on fiber-store directly and Cargo feature unification switches the backend.
- `node_info()` is exported by fiber-wasm (api.rs:195).
- The wasm config comes from `config/testnet/config.yml`; `parse_from_str` panics with no services.

## Decisions and why
- **scan.ts:** add `COMPILED = /\.wasm$/i`, kept separate from `SHOWN_ONLY`. A `.wasm` runs, so it isn't "shown only", but its bytes aren't source. It is listed in `skipped`, and `not_checked` says so plainly. build.ts drops its own `BINARY` filter and makes the same call `admit` makes (one owner for the rule).
- **The patch** reuses `browser_test.rs` and adds thread-local PRELOAD, LIVE and DIRTY, plus `import_snapshot` (refused once open), `export_snapshot` and `take_dirty`. It uses bincode, which is already a dependency. The fiber-wasm side is three `#[wasm_bindgen]` re-exports.
- **build_fiber.py:** `--locked`, an explicit `--out-name fiber_wasm`, `git apply --check` before apply, and it skips `.d.ts` locally.
- **Boot harness:** three services (a tester and node-a/node-b, each its own isolate, sharing one definition), so restart means a fresh wasm memory. The config is upstream's testnet `scripts`/`ckb` blocks unchanged. `rpc` is dropped and bootnodes are emptied, because a wasm node has no sockets and the bootnodes are plain TCP.

## Tries
- M1 red: 2 pass / 2 fail. The wasm bytes were flagged (eval, dynamic import, undeclared address) → `/tmp/claude-501/w3-m0b-scan-red.log`.
- M1 green: `bun test` in packages/sandbox: 10 pass / 0 fail (3 files) → `w3-m0b-sandbox.log`. agx-build: 6/6 → `w3-m0b-agx-build.log`.
- M2: `py_compile` EXIT 0 (`w3-m0b-pycompile.log`; I removed the one `.pyc` it wrote). `node --check boot.mjs` EXIT 0 (`w3-m0b-bootcheck.log`).

## Prove-wrong
1. *Does the patch context match the pinned commit?* The `git hash-object` of each original equals the upstream blob sha at 1705ddcb (902fa47, 1c570d9, 51ff7e4, 527a7b3). `git apply --check` of `deploy/propstream/fiber-workerd.patch` on those bytes: EXIT 0 (`w3-m0b-patch-apply.log`). The applied tree diffs identical to the intended edits.
2. *Is the harness's bincode reader right?* It decoded hand-built bincode-1 bytes for `BTreeMap<Vec<u8>,Vec<u8>>` and `<.., Option<Vec<u8>>>` correctly and threw on trailing bytes (`w3-m0b-decode.log`). The static-wasm init path: workerd gives a `wasm =` module as `WebAssembly.Module`, and `initSync({ module })` is the wasm-bindgen ≥0.2.93 form that upstream's index.ts uses. That is proved only by reading; the real proof is the first boot run.
3. *Does scan() still catch JS?* The scan-wasm test asserts eval, new Function, dynamic import and undeclared-address flags on `logic/worker.js` next to a wasm. `fake.wasm.js` is still scanned. README is still skipped.

## Unproven until the remote build runs
- The Rust compiles: nothing was compiled locally, by the card's rule. The likeliest rough edges are clippy-only.
- `fiber()` accepting `bootnode_addrs: []` with the `listening_addr` ignored in wasm.
- The glue needing a `snippets/` module (the harness embeds only `fiber_wasm.js`; add the snippets if wasm-bindgen emits any).
- Outbound HTTPS to testnet.ckbapp.dev from workerd.
- Binary size.

## Helper
Not called.
