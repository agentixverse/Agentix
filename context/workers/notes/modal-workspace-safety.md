# Worker 4 Notes — Modal & Cloudflare Workspace Safety + Upgrade Path

## Now
**Milestone:** M2 [STOP] — **COMPLETE & VERIFIED** (waiting for Master review).
**Phase 1 Status:** Both M1 [STOP] and M2 [STOP] complete and verified.

### M2 Verified Modal 1.7.1 SDK Contracts
- `modal.Volume.from_name(name, create_if_missing=True)` (`SDK/modal/volume.py:709-735`)
- `with vol.batch_upload(force=False) as batch: batch.put_file(io.BytesIO(...), "/<gen>/...")` (`SDK/modal/volume.py:1215-1248`) — commits atomically on exit without mounting live Volume on VM
- `b"".join(vol.read_file("/<gen>/..."))` (`SDK/modal/volume.py:978-1004`) — external read-back verification
- `modal.Volume.objects.delete(name, allow_missing=True)` (`SDK/modal/volume.py:424-460`) — permanent Volume deletion on `/purge`
- `sb.terminate(wait=True)` (`SDK/modal/sandbox/_sandbox.py:1080-1115`) — confirmed sandbox stop
- `sb.mount_image("/mnt/legacy-snapshot", modal.Image.from_id(...))` & `sb.unmount_image("/mnt/legacy-snapshot")` (`SDK/modal/sandbox/_sandbox.py:886-935`) — legacy v1 snapshot staging extraction without executing old app code

### M2 Prove-Wrong Checks
1. **Prefix-stripping bug caught in `deploy/modal/app.py`:** `member.name.lstrip("./")` strips ALL leading `.` and `/` characters (turning `"./..evil"` into `"evil"`). Fixed to exact prefix slice `member.name[2:] if member.name.startswith("./") else member.name` in both `validate_and_manifest_checkpoint` and `verify_checkpoint_readback`.
2. **Offline Python unit verification of allowlist & corruption detection:** Verified `is_allowed_checkpoint_path`, `validate_and_manifest_checkpoint`, and `verify_checkpoint_readback` directly under `python3` (stubbing `modal`), proving `api.token`, `host.pid`, `host.log`, `agentix.db-wal`, `agentix.db-shm`, `../etc/passwd`, `./..evil`, `workers/...`, `*.lock`, and 1-byte archive corruption are all rejected fail-closed.
3. **Failed legacy v1 -> v2 cutover retention:** Added explicit test in `deploy/cloudflare/tests/worker.test.ts` proving that when `/resume` fails (HTTP 500) on a legacy v1 workspace, D1 rolls back to `state: "asleep"` and retains the original `snapshotImageId` intact.

## Facts found
- **P0 idle-pause bug:** `host/src/composition.ts:929-949` maps `dep.state === "deployed"` to `status: "live" | "starting" | "failed"`. `packages/demo-provisioner/src/core/manager.ts:110-148` previously only checked `"running"` + `deployed | paused | winding_down | fitting`, causing live deployments to be paused.
- **Sector scope:** `host/src/composition.ts:1759` (`bootstrap`) lists deployments only for the selected `sectorId`, while `host/src/composition.ts:1462-1476` keeps deployments in all other sectors active. `deployments`, `missions`, `actions`, `tests` tables in `host/src/infrastructure/database/migrations/0003-trading.ts` & `0004-strategy.ts` hold all sectors; in-flight replays are tracked by `replayRunning` & `replayWaiting.length` at `host/src/composition.ts:1089-1090`.
- **Who else is in this? (Callers & tests):**
  - `WorkspaceStore` is implemented ONLY by `D1WorkspaceStore` (`deploy/cloudflare/src/store-d1.ts:75`).
  - `WorkspaceRuntime` is implemented ONLY by `ModalWorkspaceRuntime` (`deploy/cloudflare/src/runtime-modal.ts:45`).
  - `WorkspaceManager` is constructed in `deploy/cloudflare/src/worker.ts:33`.
  - `deploy/cloudflare/tsconfig.json:13` compiles `../../packages/demo-provisioner/src/core/**/*.ts` under `@cloudflare/workers-types` (Web-standard only).
  - `packages/demo-provisioner/tsconfig.json:8` references `"types": ["bun"]` with `typeRoots` pointing to `../../node_modules/@types` and `../../host-old/node_modules/@types` (pre-existing config; `@types/bun` is in `host/node_modules/@types`).

## Decisions and why
- **Monotone epoch + opId fencing in D1 (`0003_lifecycle_fencing.sql`, `store-d1.ts`):** Every `transitionWorkspaceState` increments `epoch = epoch + 1` and optionally enforces `AND epoch = ?` + `AND op_id = ?` (`TransitionOptions`). Preserves backwards compatibility with 3-arg calls while enforcing strict CAS fencing across `ensureRunningInner` and `reconcileLifecycle`.
- **All-sector readiness (`GET /api/lifecycle/readiness`):** Authenticated (behind `apiToken`), queries ALL sectors for active deployments (`fitting`, `deployed`, `paused`, `winding_down`), open missions (`exploring`, `live`, `closing`), unresolved actions (`requested`, `sent`, `unknown`, `resting`), and active jobs (`tests` in `queued`/`running` + `replayRunning + replayWaiting.length`). `WorkspaceManager` fails closed on non-200 (except 404 -> legacy `/api/bootstrap` fallback), malformed JSON, unknown version, or missing `safeToPause`.
- **Non-destructive registration & safe proxy retry:** Removed `forceResume` from `registerInner`; stopped retrying/force-resuming mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) on `UpstreamUnreachableError` (returns 503 JSON with `outcomeUnknown: true`), while preserving single recovery+retry for idempotent `GET`/`HEAD`.
- **Redaction:** `ModalWorkspaceRuntime.postControl` strips control-plane `detail` / startup logs / URLs from thrown errors; `handler.ts` returns generic `"internal workspace error"` for unexpected 500s.
- **Dual-read `runtime_state` JSON:** `parseModalRuntimeState` reads v1 (omitted or `1`) and v2 (`2`, preserving `volumeName`, `generationId`, `sha256`, `buildId`), rejects unknown `storageVersion` (returns `null`), and `pause()` throws if `/pause` response lacks a new checkpoint identifier.

## Prove-Wrong Checks (M1)
1. **Untested caller / `GET` retry vs `POST` non-retry & typecheck:** Ran `cd packages/demo-provisioner && bun run check` (hit pre-existing `TS2688: Cannot find type definition file for 'bun'` due to `typeRoots` in `packages/demo-provisioner/tsconfig.json`; `deploy/cloudflare` `tsc --noEmit` cleanly typechecks all of `packages/demo-provisioner/src/core/**/*.ts`). Added explicit test in `packages/demo-provisioner/tests/manager.test.ts` verifying idempotent `GET` on gateway 502 still recovers & retries once while `POST` does NOT retry or call `runtime.resume()`.
2. **Race/edge state in `reconcileLifecycle`:** Found a real bug on review: if idle-pause claimed `awake -> waking` (`epoch + 1`), failed `runtime.pause()`, and rolled back `waking -> awake` (`epoch + 2`), the subsequent rollover check in the same pass used stale `ws.epoch` and would silently skip! Fixed by tracking `currentEpoch` across the idle-pause rollback path in `packages/demo-provisioner/src/core/manager.ts`.
3. **Legacy v1 D1 row compatibility:** Added explicit migration test in `deploy/cloudflare/tests/worker.test.ts` inserting a legacy v1 row under `0001_init.sql` + `0002_signups.sql`, applying `0003_lifecycle_fencing.sql` on top, and verifying `epoch = 1`, `op_id = null`, `lease_until = null`, and `parseModalRuntimeState` parsing legacy JSON without `storageVersion` as `storageVersion: 1`.

## Tries
1. **Red tests first (`packages/demo-provisioner/tests/manager.test.ts`, `host/tests/lifecycle-readiness.test.ts`):**
   - `manager.test.ts`: 0 pass, 7 fail (reproduced P0 `live`/`starting`/`failed` idle pause, HTTP 500 fail-open, rollover skipped on idle error, stale-epoch overwrite, destructive `register` forceResume, `POST` retry on 502, error leakage).
   - `lifecycle-readiness.test.ts`: 0 pass, 3 fail (`buildId` undefined on `/health`, 404 on `/api/lifecycle/readiness`, and test fixture used `body.id` instead of `body.sector.id` and `/api/deployments` instead of `/api/deployments/deploy` + `valuesHash` on approve).
2. **After M1 implementation + test route fix (`w4-m1-host.log`, `w4-m1-prov.log`, `w4-m1-cf.log`):**
   - `host`: `tsc --noEmit` + `tests/lifecycle-readiness.test.ts` -> 3 pass, 0 fail (EXIT 0).
   - `packages/demo-provisioner/tests/`: 7 pass, 0 fail (EXIT 0).
   - `deploy/cloudflare`: `tsc --noEmit` + `bun test` -> 5 pass, 0 fail (EXIT 0).

## Lessons
- Always check actual route paths & response shapes in `host/src/api/server.ts` (`POST /api/sectors` returns `{ sector: { id } }`, `POST /api/deployments/deploy` deploys, `POST /api/deployments/:id/approve` requires `{ valuesHash }`).
- Tracking local `currentEpoch` after a rollback within a single `reconcileLifecycle` pass prevents subtle stale-epoch skips when multiple lifecycle phases share a loop iteration.
