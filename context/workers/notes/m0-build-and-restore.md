# Notes: m0-build-and-restore (Worker 3)

## Now
M1, M2, M3 done. STOP: reported to the Manager. Nothing is running.

## Facts found
- **Registry exports**: `@agentix/sandbox` exports `Manifest` (rules in `superRefine`), `readReleaseFolder`, `text`, `scan`, `ScanReport` (`packages/sandbox/src/index.ts:4-10`). The agentix-full paths `../threads/{manifest,releases,scan}` became `packages/sandbox/src/{threads/manifest,registry/releases,registry/scan}.ts`.
- `readReleaseFolder` reads `agx.json`, README/CHANGELOG, `manifest.icon`, `logic/**`, `ui/**` (`registry/releases.ts:74`). It includes `logic/*.wasm`, which the old `build.ts` decoded and scanned as text.
- Callers of the new code: none yet. `host/src/agx/` was new. The root `package.json` has no `agx` script.
- **`createStorage` does not exist.** `env.store` is the `Store` class in the workerd bridge (`bindings/host.ts:29`), served by `storeRoute(db, thread, req)` (`spawner/workers.ts:140`) over the `thread_store` table (`host/.../migrations/0002-threads.ts:56`). `bindings/storage.ts` holds only `declaredLength`/`readCapped`. The M2 test uses `storeRoute`.
- `env.secrets` → `createSecrets` (`bindings/secrets.ts`), AES-256-GCM, AAD `["instance", id, name]`, table `instance_secrets` (FK to `instances` → `sectors`, `thread_registry`). Values are **strings**, so a 32-byte seed is stored as hex.
- **The restore chain** (verified by reading):
  1. CF `create()` makes `randomHex(32)` and keeps only `sealSecret(masterKey, wrapSecret)` in runtimeState (`deploy/cloudflare/src/runtime-modal.ts:87-88,108`).
  2. `pause()` keeps `sealedMasterKey`, sets `snapshotImageId` (`:136-145`).
  3. `resume()` unseals it (`:155`) and POSTs it to Modal `/resume` (`:156-160`).
  4. Modal `_start_host` writes it to stdin; the boot script reads it into `AGENTIX_MASTER_KEY` (`deploy/modal/app.py:28-29,94-96`). The key never touches `/var/lib/agentix-ws`.
  5. The host: `resolveMasterKey(dataDir, process.env.AGENTIX_MASTER_KEY)` → `parseMasterKey` (64 hex) (`spawner/workers.ts:269`).
- `sealSecret`/`unsealSecret` live in `packages/demo-provisioner/src/core/crypto.ts:207,215` (WebCrypto AES-GCM, `v1.<iv>.<ct>`).

### Panel audit (read-only)
| Feature | State | Where |
|---|---|---|
| `ui.<slot>.init` parsed and validated against the thread's own tools | wired | `host/src/threads-ui.ts:422-431` |
| `init` returned in the payload | wired | `threads-ui.ts:472` |
| `init` called once on open; output merged into panel data | wired | `app/src/components/ThreadPanel.tsx:76-83` |
| `data-ask` allow-list (`connect`, `tool:`, `download:`) | wired | `threads-ui.ts:73,100-108,240` |
| Bridge posts `{type:"ask"}` on a trusted click | wired | `threads-ui.ts:351-356` |
| `tool:<name>` → `POST /api/threads/:t/tools/:name` (with orbId) → merged | wired | `ThreadPanel.tsx:133-137`, `host/src/api/server.ts:329-335` |
| `download:<name>` | wired | `ThreadPanel.tsx:138-146` |
| **`connect`** | **gap: a stub** | `ThreadPanel.tsx:127-130` only sets the note "isn't available in this app yet". `ui.connect` is served (`server.ts:324`) but nothing mounts it. |
| **Where `main` mounts** | **gap: one place** | `ThreadPanel` is mounted only in `OrbsPage.tsx:415`, inside the orb's AccountSheet, with `panelSlot = first of main/orb/card` (`OrbsPage.tsx:156`). No thread-level page shows `ui.main` without an orb. |

## Decisions and why
- **Skip binary files (`.wasm`, `.png`) in `build.ts`'s scan.** `fiber.wasm` will carry URL-like strings; decoding the bytes as JS flags them as undeclared addresses and would block every Fiber build. `scan()` itself is unchanged, so install-time scanning (outside my card) still decodes wasm. Worth a Manager decision on whether `scan()` should do the same.
- **Parse the manifest before bundling**, unlike the old code: a manifest the registry refuses fails fast.
- **Pick the entry-point output** (`kind === "entry-point"`), not `outputs[0]`.
- `cli.ts` exports `main` and runs only when `import.meta.main`, so it can be tested and imported.

## Tries
- M1 green on the first run (6/6). Red check: with the binary skip removed, the wasm test fails (5 pass / 1 fail), then restored → `w3-agx-build-red.log`.
- M2 green on the first run (3/3).
- `tsc --noEmit` on host: no errors in `src/agx` or `tests/agx` (`w3-tsc.log`).

## Prove-wrong
1. *Could the wasm test pass for the wrong reason?* With the binary filter disabled it fails (`w3-agx-build-red.log`), so the filter is what makes it pass.
2. *Is the snapshot really plaintext-free, or just still in the WAL?* The test closes the DB (checkpoint), copies the **whole folder** (including any `-wal`/`-shm`), and byte-searches every file for the master key, the hex seed and the raw seed: none found.
3. *Does the AAD test only pass because the row is missing?* No. It copies a's sealed bytes verbatim into b's row; `get(b)` throws `SecretRefused` while `get(a)` still returns the value. Wrong key → `SecretRefused("can't be decrypted")`, never plaintext. A wrong `wrapSecret` → `unsealSecret` rejects.

## M3: fiber.wasm in workerd (plan; nothing built locally)
Source read remotely with `gh api` at `nervosnetwork/fiber@develop` 1705ddcb (no clone). Copies are in the scratchpad.

**Why the stock build can't run in workerd.** `fiber-store` on wasm32 defaults to `browser.rs`: a DB **Worker**, `SharedArrayBuffer` + `Atomics.wait` (`browser.rs:22-24,239-307,377`), and IndexedDB on the JS side. workerd has none of these. `browser_test.rs` is already the right base: a single-threaded `Rc<RefCell<BTreeMap>>`, selected by the `browser-test` feature (`fiber-store/src/lib.rs`). But it loses everything on stop, and `backup`/`restore` return `Err`.

**Patch (about 80 lines of Rust, 2 crates):**
1. `crates/fiber-store/src/browser_test.rs`
   - `thread_local! { static PRELOAD: RefCell<Option<BTreeMap<..>>>; static DIRTY: RefCell<BTreeMap<Vec<u8>, Option<Vec<u8>>>>; static LIVE: RefCell<Option<Rc<RefCell<BTreeMap<..>>>>> }`
   - `open_db`: take `PRELOAD` (or empty), wrap it in an `Rc`, register it in `LIVE`, and return the Store.
   - `put`/`delete`/`Batch::commit`: also record into `DIRTY` (`Some(v)` / `None`).
   - `pub fn export_snapshot() -> Vec<u8>`: bincode of the `LIVE` map (bincode is already a dependency).
   - `pub fn import_snapshot(bytes) -> Result<(), StoreError>`: decode into `PRELOAD`; error if `LIVE` is already set.
   - `pub fn take_dirty() -> Vec<u8>`: bincode of `DIRTY`, then clear it. This is the incremental flush.
   - `backup(path)`/`restore` stay `Err`. Persistence goes through the JS calls, not paths.
2. `crates/fiber-wasm/Cargo.toml`: add `fiber-store = { path = "../fiber-store", features = ["browser-test"] }`. Cargo feature unification switches `fnn`'s copy to the BTreeMap backend. `fnn` has no passthrough feature (`fiber-lib/Cargo.toml:118-133`), so this is the 1-line way. The feature name reads as test-only; upstream would want it renamed to `memory`.
3. `crates/fiber-wasm/src/lib.rs`: `#[wasm_bindgen] pub fn export_snapshot() -> Vec<u8>`, `import_snapshot(&[u8]) -> Result<(), JsValue>` (call before `fiber()`), `take_dirty() -> Vec<u8>`. The re-export is three lines each.
4. Remove the `set_shared_array_buffer` wiring from the workerd JS wrapper. With `browser-test`, `browser.rs` is not compiled, so no `SharedArrayBuffer`/`Atomics`/Worker reaches the module.

**Persistence in the thread.** On boot: `env.store.get("fiber/snapshot")` → `import_snapshot` → `fiber(config, …, fiber_key_pair = hex-decode(env.secrets "fiber_seed"))`. On each tick or alarm: `take_dirty()` → `env.store.put("fiber/dirty/<n>")`, and compact into `fiber/snapshot` every N. Note the 1 MiB secrets cap and the 100 MiB store quota; a channel DB is small, but the snapshot must stay below the quota. The seed and the keys come from `env.secrets`, which M2 showed survives Modal pause → resume.

**Other workerd risks to prove in the boot test (not storage):**
- (a) `tokio` with `rt`+`time` on wasm32: timers need `setTimeout`, which workerd has.
- (b) `jsonrpsee` `wasm-client` and tentacle's browser transport use `WebSocket`. workerd supports outbound `new WebSocket(url)`, but the compat date or flags must allow it.
- (c) `ckb-resource`/`ChainSpec::load_from` with a raw resource: check there is no fs access.
- (d) `wasm-bindgen` output must be the `--target web`/bundler ESM with `WebAssembly.instantiate` on an imported `.wasm` module. workerd forbids compiling wasm at runtime from bytes, so it needs a static `import wasm from "./fiber_wasm_bg.wasm"` (CompiledWasm module).
- (e) No `getrandom` js feature means no `crypto.getRandomValues`. workerd has it.

**workerd boot test (`threads/propstream/tests/boot.capnp` + `boot.mjs`, to write once the wasm exists):**
- capnp: one worker, `modules = [ (name="main", esModule=embed "boot.mjs"), (name="fiber_wasm_bg.wasm", wasm=embed "../logic/fiber_wasm_bg.wasm"), (name="fiber_wasm.js", esModule=embed "../logic/fiber_wasm.js") ]`, `compatibilityDate="2025-09-01"`, globalOutbound blocked except the testnet RPC origin.
- `boot.mjs` `fetch`:
  1. `import_snapshot(empty)`, then `fiber(testnetConfig, seed)`; assert `node_info` returns a pubkey.
  2. `take_dirty()` is non-empty; call `export_snapshot()`, then `stop()`.
  3. Restart a second isolate: `import_snapshot(prev)` → `fiber()` returns **the same pubkey and the same channel list**.
- Run with the repo's pinned `workerd` (`packages/sandbox` dependency 1.20260817.1): `workerd test boot.capnp`. This is light and can run locally (no cargo).

**Remote Modal build recipe (keeps the ~3 GiB local disk untouched):**
```python
# deploy/modal/build_fiber.py (Manager to place; not in my card)
import modal
img = (modal.Image.debian_slim()
  .apt_install("git", "curl", "build-essential", "clang", "pkg-config")
  .run_commands(
    "curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --target wasm32-unknown-unknown",
    "/root/.cargo/bin/cargo install wasm-bindgen-cli --version 0.2.100 --locked"))  # match fiber-wasm's wasm-bindgen
app = modal.App("agentix-fiber-build")
@app.function(image=img, cpu=8, memory=16384, timeout=3600)
def build(patch: bytes, rev: str = "1705ddcb84e015b353c2271bcbe4bd5b988c4061") -> dict:
    import subprocess, pathlib
    sh = lambda c: subprocess.run(c, shell=True, check=True, cwd="/w/fiber", env={"PATH": "/root/.cargo/bin:/usr/bin:/bin"})
    subprocess.run("git clone --filter=blob:none https://github.com/nervosnetwork/fiber /w/fiber", shell=True, check=True)
    sh(f"git checkout {rev}"); pathlib.Path("/w/p.diff").write_bytes(patch); sh("git apply /w/p.diff")
    sh("cargo build -p fiber-wasm --release --target wasm32-unknown-unknown")
    sh("wasm-bindgen --target web --out-dir /w/out target/wasm32-unknown-unknown/release/fiber_wasm.wasm")
    return {p.name: p.read_bytes() for p in pathlib.Path("/w/out").iterdir()}
```
Run it with `modal run deploy/modal/build_fiber.py` and a local entrypoint that writes the returned files into `threads/propstream/logic/`. Only the outputs (a few MB) come back. Then `bun host/src/agx/cli.ts build threads/propstream`, which leaves `logic/*.wasm` untouched (M1 test 4).

**Unknowns, ranked by impact:** (b) WebSocket p2p in workerd; (d) wasm-bindgen module loading; the binary size against the workerd script limit; the exact `rust-toolchain.toml` pin in the fiber repo (the build must honour it).

## Helper
Not called.

## Lessons
- Check the card's named APIs (`createStorage`) against the code before planning. This one didn't exist.
