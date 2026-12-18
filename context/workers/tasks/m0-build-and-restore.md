# Task Card: `m0-build-and-restore` (owner: Worker 3)

## Objective
Lay the verified foundation for `threads/propstream` (in-thread `fiber.wasm` + declarative platform UI + Modal secret/store restore) without touching `packages/modes/` (owned by Worker 4) or any existing dirty files on `main`.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/host-old/src/agx/build.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/host-old/src/agx/cli.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/threads/concordium/agx.json` and `ui/main.html`
- `/Users/kelvx/Dev/projects/hackathons/agentix/packages/sandbox/src/bindings/secrets.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/cloudflare/src/runtime-modal.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/modal/app.py`
- `/Users/kelvx/Dev/projects/hackathons/agentix/host/src/threads-ui.ts`
- `/Users/kelvx/Dev/projects/hackathons/agentix/app/src/components/ThreadPanel.tsx`

## Allowed files (strictly disjoint from Worker 4 & existing dirty files)
- Create/edit under `host/src/agx/` (new directory)
- Create/edit tests under `host/tests/agx-build.test.ts` and `packages/sandbox/tests/modal-secret-restore.test.ts`
- Create spike design note at `context/workers/notes/m0-build-and-restore.md`
- **Do NOT edit** `packages/modes/`, `app/`, `host/src/main.ts`, `host/src/composition.ts`, `host/src/api/server.ts`, `package.json`, or `bun.lock`. (If a root script entry in `package.json` is needed, list the exact 1-line diff in your report for the Manager to apply.)
- **Do NOT run `cargo` or clone `nervosnetwork/fiber` locally** (only ~3 GiB free disk!).

## Milestones

- [x] **M1: Port `agx build` (`buildThread`) into `agentix`**
  - Inspect how `packages/sandbox` loads manifests, release folders, and scans threads in `agentix` (check `packages/sandbox/src/threads/` and `packages/sandbox/src/registry/` — do not assume `agentix-full` paths exist unchanged).
  - Implement `host/src/agx/build.ts` and `host/src/agx/cli.ts` (`bun host/src/agx/cli.ts build <thread-dir>`), bundling `<dir>/src/worker.ts` → `<dir>/logic/worker.js` via `Bun.build({ target: "browser", format: "esm", minify: true, external: ["agentix:thread"] })`, stripping harmless doc URLs, and running the repo's thread manifest + scan checks.
  - Write `host/tests/agx-build.test.ts` proving: (1) a minimal temp thread with `src/worker.ts` + `agx.json` builds to `logic/worker.js` with 0 blocking flags, (2) a thread with `eval(...)` or an undeclared fetch origin is flagged as blocking, (3) existing `logic/*.wasm` files in the thread folder are preserved untouched.

- [x] **M2: Independent verification of Modal session restore (`env.secrets` + `env.store`) & panel `init`/`data-ask`**
  - Trace the full secret + storage restore chain across `deploy/cloudflare/src/runtime-modal.ts`, `deploy/modal/app.py`, `packages/sandbox/src/bindings/secrets.ts`, and `packages/sandbox/src/bindings/storage.ts`.
  - Write `packages/sandbox/tests/modal-secret-restore.test.ts` proving end-to-end (with real SQLite DB + `sealSecret`/`unsealSecret` + `resolveMasterKey` + `createSecrets` + `createStorage` across DB close/reopen simulating Modal filesystem snapshot pause → resume):
    1. A random 32-byte Fiber seed stored in `env.secrets` and KV state stored in `env.store` are recovered byte-for-byte after pause → resume with the unsealed `masterKey`.
    2. Opening with a wrong `masterKey` fails cleanly (`SecretRefused`), never returns plaintext.
    3. Reading under a different `instance_id` fails cleanly (AAD instance-binding verified).
  - Audit `host/src/threads-ui.ts`, `host/src/api/server.ts`, and `app/src/components/ThreadPanel.tsx` (read-only) to verify whether `ui.main`/`ui.orb` `init` tool auto-load and `data-ask="tool:<name>"` + `data-ask="connect"` are already wired end-to-end in `agentix`, or list exact file:line gaps in your notes + report.

- [x] **M3: `fiber.wasm` in `workerd` build spec & harness prep (STOP)**
  - Inspect what minimal Rust patch is needed on `nervosnetwork/fiber` (`crates/fiber-store/src/browser_test.rs` + `crates/fiber-wasm/src/lib.rs`) to add `export_snapshot()` / `import_snapshot()` (or dirty-batch flush) on the single-threaded `BTreeMap` `StorageBackend` with zero `Worker` / zero `IndexedDB` / zero `SharedArrayBuffer`.
  - Document the exact patch plan, `workerd` boot test script, and remote Modal build recipe (so we don't touch the 3 GiB local disk) in `context/workers/notes/m0-build-and-restore.md`.
  - **STOP and report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`) with all logs, audit findings, and prove-wrong checks.
