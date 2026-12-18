# Task Card: Pre-Commit Review Fixes — Track A: Modal/Cloudflare Safety & Tradespace Replay (`precommit-fixes-infra-replay`)

**Owner:** Worker 4
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Dispatched (M1 -> STOP)

## Objective
Fix every Phase 1 and Phase 5 / Tradespace finding from Astra xhigh's pre-commit audit (`context/reports/astra-precommit-review.md`):
- **P0-1, P0-2, P0-3, P0-4** (Modal & Cloudflare workspace safety blockers)
- **P1-1, P1-2, P1-3** (Modal `/pause` failure recovery, non-empty SQLite checkpoint validation, idle-pause CAS/Volume leak/infinite rollover)
- **P0-10 (runtime half)** (Propstream stateful panel tool runtime guard in `packages/tradespace/src/strategy/composer/manager.ts`)
- **P1-19, P2-4, P2-6** (`replay.ts` no-trade mission cadence stall + `flattenAborted` mission ID bug; `studio-helpers.ts` `multipleOf`/`exclusiveMinimum`/`exclusiveMaximum` & `preflightStrategyReplay` `agentix === 2` + `uses` prefix checks)

## Required Reading (Read First)
- `context/reports/astra-precommit-review.md` (read P0-1..P0-4, P0-10, P1-1..P1-3, P1-19, P2-4, P2-6 carefully!)
- `deploy/modal/app.py`
- `deploy/cloudflare/src/runtime-modal.ts`
- `packages/demo-provisioner/src/core/{ports,manager,handler}.ts`
- `packages/tradespace/src/strategy/studio/{replay,studio-helpers}.ts`
- `packages/tradespace/src/strategy/composer/manager.ts`

## Allowed Files (STRICTLY DISJOINT FROM WORKER 3!)
- `deploy/modal/app.py`
- `deploy/cloudflare/src/runtime-modal.ts`
- `deploy/cloudflare/tests/worker.test.ts`
- `packages/demo-provisioner/src/core/{ports,manager,handler}.ts`
- `packages/demo-provisioner/tests/manager.test.ts`
- `packages/tradespace/src/strategy/studio/{replay,studio-helpers}.ts`
- `packages/tradespace/src/strategy/composer/manager.ts`
- `packages/tradespace/tests/replay-cadence.test.ts`
- `context/workers/notes/precommit-fixes-infra-replay.md`, `context/workers/tasks/precommit-fixes-infra-replay.md`
- **DO NOT touch** `packages/harness/**`, `host/**`, or `app/**` (Worker 3 owns those in parallel!).

## Exact Fixes Required (Red-Then-Green Regression Test for EVERY P0 & P1!)

### Part 1 — Modal & Cloudflare Safety (P0-1..P0-4, P1-1..P1-3)
1. **P0-1 (`deploy/modal/app.py:368-369`):**
   - Replace nested `bash -lc "AGENTIX_EXPORT_SRC=... bash -lc $(json.dumps(...))"` with zero-outer-shell argv invocation:
     `proc = sb.exec("env", f"AGENTIX_EXPORT_SRC={src_dir}", "bash", "-lc", EXPORT_CHECKPOINT_SCRIPT)`
   - Prove-wrong check: run `env AGENTIX_EXPORT_SRC=<tmp> bash -lc "$EXPORT_CHECKPOINT_SCRIPT"` locally against a real SQLite DB in `/tmp` via Python subprocess and verify it produces a valid `checkpoint.tar.gz` passing `validate_and_manifest_checkpoint`!
2. **P0-4 (`deploy/modal/app.py:420-427`):**
   - Call `write_proc.stdin.drain()` **inside** the chunk loop right after each `write_proc.stdin.write(chunk)` so >2 MiB archives never trigger Modal 1.7.1 `BufferError`.
3. **P1-2 (`deploy/modal/app.py:83-176`):**
   - In BOTH `validate_and_manifest_checkpoint` and `verify_checkpoint_readback`, REQUIRE `"agentix.db"` to exist in `files` with `size > 0` AND verify its first 16 bytes equal `b"SQLite format 3\x00"` (reject empty `files: {}` or corrupt/non-SQLite `agentix.db` with `ValueError`!).
4. **P1-1 (`deploy/modal/app.py:578-596`, `deploy/cloudflare/src/runtime-modal.ts:149-165`):**
   - Pass `masterKey` (unsealed from `parsed.sealedMasterKey`) on `POST /pause` (optional in `PauseRequest` for backward compatibility).
   - In `deploy/modal/app.py` `/pause`: if `_export_from_sandbox_to_volume` fails AFTER `_stop_host_verified(sb)` while the sandbox is still alive (`sb.poll() is None`) and `req.masterKey` is provided, attempt best-effort `_start_host(sb, req.masterKey)` in the `except:` block before raising HTTP 500 so D1 rolling back to `awake` doesn't leave a dead host!
5. **P0-3 (`deploy/modal/app.py:561, 655`, `deploy/cloudflare/src/runtime-modal.ts:262-264`, `packages/demo-provisioner/src/core/manager.ts:315-342`):**
   - Remove `_cleanup_duplicate_sandboxes` from `/create` and `/resume` in `app.py` (keep it ONLY in `/purge`!).
   - Remove pre-CAS `/terminate` from `ModalWorkspaceRuntime.resume` (`runtime-modal.ts:262-264`).
   - In `WorkspaceManager.ensureRunning` (`manager.ts`), terminate the OLD sandbox (`this.runtime.destroy(currentWs.id, previousRuntimeState)`) **ONLY AFTER** the D1 CAS committing the new `awake` `runtimeState` succeeds!
6. **P0-2 (`deploy/modal/app.py`, `deploy/cloudflare/src/runtime-modal.ts`, `packages/demo-provisioner/src/core/{ports,manager,handler}.ts`):**
   - Add `POST /inspect` on `deploy/modal/app.py` (`{ sandboxId }` -> `{ alive: boolean, exitCode: int | null }` via `modal.Sandbox.from_id(sandboxId).poll()`) and optional `inspect?(workspaceId, runtimeState): Promise<{ alive: boolean }>` on `WorkspaceRuntime` (`ports.ts` + `runtime-modal.ts`).
   - In `WorkspaceManager.ensureRunning` when `forceResume === true` and `currentWs.state === "awake"`:
     - First check `this.runtime.inspect?.(currentWs.id, currentWs.runtimeState)`:
       - If `alive === true`: do NOT blindly destroy and boot stale/blank state! Instead attempt a safe checkpoint (`this.runtime.pause`) if appropriate or return `503` transient unavailable (`"workspace temporarily unreachable, please retry"`) so live uncommitted state is NEVER wiped by a transient tunnel hiccup!
       - Only boot fresh from last checkpoint if `alive === false` (sandbox confirmed terminated)!
   - Fix the compound rollback bug (`manager.ts:355-366`): remember `const priorState = currentWs.state;` (`"awake"` vs `"asleep"`), and on `resume()` error roll back to `priorState`, NOT unconditionally `"asleep"`!
7. **P1-3 (`packages/demo-provisioner/src/core/manager.ts:489-492, 690-705, 734-744`):**
   - In `registerInner`: on failed `insertWorkspace`, call `(this.runtime.purge ?? this.runtime.destroy)` so the newly created Volume is not leaked.
   - In `reconcileLifecycle` idle-pause: if `runtime.pause()` succeeds (sandbox stopped + new generation exported) and the `waking -> asleep` CAS fails, do NOT silently discard `pausedState.runtimeState` — log explicitly and if D1 row is still `asleep`/stale, avoid losing the pointer (and ensure `pausedState.runtimeState` is written before any state release, matching rollover's pattern!).
   - In `reconcileLifecycle` build-upgrade rollover: prevent infinite rollover loops when `AGENTIX_DESIRED_BUILD` differs from the image's `actualBuild`. Trigger build-upgrade rollover ONLY when `this.desiredBuild && ws.actualBuild !== this.desiredBuild && ws.desiredBuild !== this.desiredBuild`, and record `desiredBuild: this.desiredBuild` on the workspace when the upgrade rollover completes (so it attempts once per new `AGENTIX_DESIRED_BUILD`, never looping on every cron tick!).

### Part 2 — Tradespace Runtime Guard & Replay/Sweep Fixes (P0-10 runtime, P1-19, P2-4, P2-6)
8. **P0-10 Runtime Guard (`packages/tradespace/src/strategy/composer/manager.ts:77-92`):**
   - Explicitly deny Propstream stateful panel tools (`arena_status`, `join_round`, `toggle_auto_renew`, `claim_winnings`, `pause_participation`) right in Composer's `callTool` before forwarding to `ro.call` (return a clear tool refusal error `{ error: { kind: "denied", message: ... } }` — never execute!).
9. **P1-19 (`packages/tradespace/src/strategy/studio/replay.ts` — no-trade mission stall):**
   - Inspect how Composer signals that a mission tree completed cleanly (without opening a trade) in `replay.ts` (`handleCommit` / `mission_done` / `done` / `failed` in `ans`!).
   - When the current auto-mission finishes its Composer tree with zero open position (e.g., an `if` guard took an empty branch on bar 0), retire/close it (`missionOpen = false`, schedule `nextExploreDueAt = lastMissionStartedAt + exploreEveryMs` if `exploreEveryMs !== null`, or reopen immediately if continuous, or stop if `"once"`) so `explore.every` NEVER stalls permanently after a no-trade mission!
   - Reproduce Astra's exact `cond-skip` probe (bar 0 `close=100` skips empty `if`, bars 1..9 `close=110` buy/close) as a red-then-green test in `replay-cadence.test.ts`!
10. **P2-6 (`packages/tradespace/src/strategy/studio/replay.ts:1619`):**
    - Fix `flattenAborted` comparing 0-indexed `stops[i]!.ask.mission` against 1-indexed `line.mission` -> use `recordedOf(stops[i]!.ask.mission) === line.mission`!
11. **P1-19 + P2-4 (`packages/tradespace/src/strategy/studio/studio-helpers.ts`):**
    - Separate `multipleOf` (anchored at `0`, rounded inward so values strictly respect both `multipleOf` AND `min`/`max`) from UI `step`.
    - Support JSON Schema `exclusiveMinimum` and `exclusiveMaximum` (strictly `> exclusiveMinimum` and `< exclusiveMaximum` — never emit `0` or negative for `{ exclusiveMinimum: 0, maximum: 0.5 }`).
    - In `preflightStrategyReplay`: validate `agentix === 2` and validate every `call.tool` prefix `<alias>.<tool>` exists in `strategy.uses` (reject `missing.trade`!).

## Milestones

- [x] **M1 [STOP] — All Track A P0/P1/P2 Fixes + Red-Then-Green Tests**
  - Apply all 11 fixes cleanly within Allowed Files.
  - Add red-then-green regression tests covering EVERY P0 and P1:
    - Python offline checks: `py_compile`, REAL local `env AGENTIX_EXPORT_SRC=... bash -lc "$EXPORT_CHECKPOINT_SCRIPT"` execution against a real SQLite DB, empty/corrupt tar rejection (`P1-2`), chunked `drain()` per chunk (`P0-4`).
    - `packages/demo-provisioner/tests/manager.test.ts` & `deploy/cloudflare/tests/worker.test.ts`: `P0-2` (live sandbox NOT destroyed on transient GET 502 + failed `forceResume` rolls back to `"awake"`), `P0-3` (delayed isolate losing CAS does NOT kill winner's live sandbox), `P1-1` (`/pause` passes `masterKey`), `P1-3` (failed `registerInner` calls `purge`; `desiredBuild` mismatch rolls over once, not infinitely).
    - `packages/tradespace/tests/replay-cadence.test.ts`: `P0-10` (runtime Composer guard blocks `propstream.arena_status`), `P1-19` (`cond-skip` no-trade mission no longer stalls `explore.every`, `multipleOf: 2` with `minimum: 1` keeps `[2,4,6]`, `exclusiveMinimum: 0` rejects `0` and `-0.1`, `minimum: 0, maximum: 5, multipleOf: 2` never emits `5`), `P2-4` (`preflightStrategyReplay` rejects `agentix !== 2` and unknown `uses` prefix).
  - **Verify (log to `/tmp/claude-501/w4-precommit.log`):**
    - `python3 -m py_compile deploy/modal/app.py` + local Python verification script
    - `bun test packages/demo-provisioner/tests/`
    - `(cd deploy/cloudflare && bun run check && bun test)`
    - `(cd packages/tradespace && bun run check && bun test)`
  - **STOP and report back to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) via `t3_thread_send`.** No commits or pushes.
