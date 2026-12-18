# Task Card: `m0b-scan-wasm-and-fiber-patch` (owner: Worker 3)

## Objective
Close the install-time `.wasm` scan gap and prepare the exact, ready-to-run `fiber.wasm` build artifacts (`fiber-workerd.patch`, `deploy/modal/build_fiber.py`, and the `workerd` boot harness) so we can execute the Modal build the instant credentials are provided.

## Allowed files (strictly disjoint from Worker 4 & existing dirty files)
- `packages/sandbox/src/registry/scan.ts`
- `packages/sandbox/tests/scan-wasm.test.ts` (new)
- `host/src/agx/build.ts` (keep consistent with `scan.ts` if `BINARY` filter is now redundant or shared)
- `deploy/modal/build_fiber.py` (new)
- `deploy/propstream/fiber-workerd.patch` (new)
- `threads/propstream/tests/boot.capnp` and `threads/propstream/tests/boot.mjs` (new)
- Notes: `context/workers/notes/m0b-scan-wasm-and-fiber-patch.md`
- **Do NOT touch** `packages/modes/`, `packages/tradespace/`, `app/`, `host/src/main.ts`, `host/src/composition.ts`, `host/src/api/server.ts`, `package.json`, or `bun.lock`.
- **Do NOT run `cargo`, `git clone`, or `uvx modal run`** yet (disk ~3 GiB free; Modal auth pending).

## Milestones

- [x] **M1: Skip `.wasm` binaries in install-time `scan()`**
  - Read `packages/sandbox/src/registry/scan.ts` and grep every caller & test of `scan(` and `SHOWN_ONLY` across `packages/` and `host/`.
  - Write a red test in `packages/sandbox/tests/scan-wasm.test.ts` proving `scan()` skips `logic/*.wasm` (reporting it in `skipped`, 0 false undeclared-address/eval flags) while still scanning `logic/*.js` normally.
  - Update `packages/sandbox/src/registry/scan.ts` cleanly and verify `bun test packages/sandbox/` + `bun test host/tests/agx-build.test.ts` pass (logged to `/tmp/claude-501/w3-m0b-*.log`).

- [x] **M2: Write exact `fiber-workerd.patch`, `deploy/modal/build_fiber.py`, and `workerd` boot harness (STOP)**
  - Fetch the exact current lines of `crates/fiber-store/src/browser_test.rs`, `crates/fiber-wasm/Cargo.toml`, `crates/fiber-wasm/src/lib.rs`, and `rust-toolchain.toml` from `nervosnetwork/fiber@1705ddcb84e015b353c2271bcbe4bd5b988c4061` via `gh api` (read-only, no clone) so the unified diff in `deploy/propstream/fiber-workerd.patch` has 100% exact line numbers & context that applies cleanly with `git apply`.
  - Check `crates/fiber-wasm/Cargo.toml` for the exact `wasm-bindgen` version pin and `rust-toolchain.toml` for the exact Rust toolchain pin; encode both into `deploy/modal/build_fiber.py` (with a `@app.local_entrypoint()` that writes the returned `.wasm` + JS glue into `threads/propstream/logic/` and prints sizes).
  - Verify `python3 -m py_compile deploy/modal/build_fiber.py` passes (EXIT 0).
  - Write `threads/propstream/tests/boot.capnp` and `threads/propstream/tests/boot.mjs` (using `compatibilityDate = "2026-08-01"`, matching `packages/sandbox/src/spawner/config.ts:46`, and loading `fiber_wasm_bg.wasm` as a static `wasm` module). Verify `boot.mjs` parses cleanly with `bun --check` or `tsc`/syntax check.
  - **Prove yourself wrong** (3 concrete checks in notes: e.g. patch hunk context vs pinned commit, `wasm-bindgen --target web` static `CompiledWasm` init path in `workerd`, and `scan()` still catching `eval`/URLs in `.js` files).
  - Tick M1 & M2, update notes, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
