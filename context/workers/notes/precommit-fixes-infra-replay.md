# Worker 4 Notes — Pre-Commit Review Fixes (Track A: Modal/CF Safety & Tradespace Replay)

## Now
- **Milestone:** M1 [STOP] — COMPLETE & VERIFIED. Waiting on Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).
- **Next action:** STOP — no further edits until Master responds. Do NOT commit or push.
- **Uncommitted:** All 11 Track A fixes + red-then-green regression tests strictly inside Allowed Files.
- **Open questions:** None.

## Findings Verdicts & Changes
All 11 Track A findings from `context/reports/astra-precommit-review.md` were **confirmed** and fixed red-then-green:

1. **P0-1 (`deploy/modal/app.py:386`):** Replaced nested `bash -lc "AGENTIX_EXPORT_SRC=... bash -lc $(json.dumps(...))"` with zero-outer-shell `sb.exec("env", f"AGENTIX_EXPORT_SRC={src_dir}", "bash", "-lc", EXPORT_CHECKPOINT_SCRIPT)`.
2. **P0-4 (`deploy/modal/app.py:438-445`):** Added `write_proc.stdin.drain()` inside the 256 KiB chunk loop in `_restore_bytes_into_sandbox` so >2 MiB archives never trigger Modal `BufferError`.
3. **P1-2 (`deploy/modal/app.py:49, 94-127, 162-197`):** Added `SQLITE_HEADER = b"SQLite format 3\x00"` validation and non-empty `agentix.db` requirement to BOTH `validate_and_manifest_checkpoint` and `verify_checkpoint_readback`.
4. **P1-1 (`deploy/modal/app.py:530-534, 613-645`, `deploy/cloudflare/src/runtime-modal.ts:154-164`):** Added optional `masterKey` on `PauseRequest`, unsealed & passed `masterKey` from `ModalWorkspaceRuntime.pause()`, and added best-effort `_start_host(sb, req.masterKey)` recovery in `/pause`'s `except:` block when `host_stopped` and `sb.poll() is None`.
5. **P0-3 (`deploy/modal/app.py:581, 700`, `deploy/cloudflare/src/runtime-modal.ts:262-265`, `packages/demo-provisioner/src/core/manager.ts:355-364`):** Removed `_cleanup_duplicate_sandboxes` from `/create` and `/resume` (kept only in `/purge`); removed pre-CAS `/terminate` from `ModalWorkspaceRuntime.resume()`; added post-CAS old-sandbox `destroy()` in `WorkspaceManager.ensureRunningInner`.
6. **P0-2 (`deploy/modal/app.py:535-536, 600-611`, `deploy/cloudflare/src/runtime-modal.ts:272-285`, `packages/demo-provisioner/src/core/ports.ts:110`, `packages/demo-provisioner/src/core/manager.ts:299-319, 376-389`):** Added `POST /inspect` + `WorkspaceRuntime.inspect`; `ensureRunningInner` probes liveness before `forceResume` on an `awake` workspace (failing closed with 503 if `alive === true` or inspect fails); rollback on `resume()` error restores `priorState` (`"awake"` vs `"asleep"`).
7. **P1-3 (`packages/demo-provisioner/src/core/manager.ts:522-527, 739-753, 783-805, 864-872`):** `registerInner` calls `purge` (falling back to `destroy`) on failed `insertWorkspace`; idle-pause CAS loss logs `provisioner.reconcile_idle_cas_lost` and preserves `pausedState.runtimeState` when row is not awake; build-upgrade rollover checks `ws.desiredBuild !== this.desiredBuild` and records `desiredBuild: this.desiredBuild` on completion so it rolls over once per desired build.
8. **P0-10 Runtime Guard (`packages/tradespace/src/strategy/composer/manager.ts:17-31, 96-105`):** Exported `DENIED_PROPSTREAM_PANEL_TOOLS` and `assertComposerToolAllowed(thread, toolName)` and enforced before `ro.call` in `createComposerManager`'s `callTool`.
9. **P1-19 No-trade mission stall (`packages/tradespace/src/strategy/studio/replay.ts:615-622, 654-690, 1640-1656, 1769`):** Extracted `rootBlockId` and added `retireCompletedNoTradeMissions` handling Composer's `to: "passed" | "done" | "failed"` trace lines so no-trade missions retire cleanly and advance `explore.every` (and guard continuous mode against same-timestamp loops).
10. **P2-6 (`packages/tradespace/src/strategy/studio/replay.ts:1635`):** Fixed `flattenAborted` stop filtering to compare `recordedOf(stops[i]!.ask.mission) === line.mission`.
11. **P1-19 + P2-4 (`packages/tradespace/src/strategy/studio/studio-helpers.ts:59-69, 112-160, 389-550`):** Separated `multipleOf` (anchored at `0`, rounded inward) from UI `step`, added `exclusiveMinimum`/`exclusiveMaximum` enforcement (returning `null` and filtering out invalid boundary/out-of-range values), and added `agentix === 2` (`invalid_version`) + `uses` alias (`unknown_tool_alias`) validation to `preflightStrategyReplay`.

## Verification (Logged to `/tmp/claude-501/w4-precommit.log`, `EXIT 0`)
- `python3 -m py_compile deploy/modal/app.py` + real local `env AGENTIX_EXPORT_SRC=... bash -lc "$EXPORT_CHECKPOINT_SCRIPT"` against real SQLite DB + P1-2 + P0-4 + P0-3 checks: **PASS**
- `bun test packages/demo-provisioner/tests/`: **15 pass, 0 fail**
- `(cd deploy/cloudflare && bun run check && bun test)`: **tsc clean, 7 pass, 0 fail**
- `(cd packages/tradespace && bun run check && bun test)`: **tsc clean, 35 pass, 0 fail** (6 files)

## Prove-Wrong Checks
1. **Modal `/create`/`/resume` duplicate cleanup check:** Verified `deploy/modal/app.py` has exactly 2 occurrences of `_cleanup_duplicate_sandboxes` (definition + `/purge` call only).
2. **Legacy malformed `sealedMasterKey` during `/pause`:** Caught in `worker.test.ts:492` during verification — `unsealSecret(...).catch(() => null)` ensures `/pause` still sends `masterKey` for every valid workspace while not breaking pause on unparseable legacy keys.
3. **Composer terminal state on no-trade mission:** Probed `cond-skip` directly against WASM Composer and discovered Composer emits `to: "passed"` (not `"done"`) when a block completes cleanly; updated `retireCompletedNoTradeMissions` to handle `"passed" | "done" | "failed"`, turning `cond-skip` green with zero regressions across all 35 tradespace tests.

## Tries
- Try 1 on `cond-skip` P1-19: checked `to === "done" || to === "failed"` -> still 0 fills; probed WASM Composer trace -> emits `to: "passed"`; added `"passed"` -> green immediately.
- Try 1 on `worker.test.ts:492`: `unsealSecret` threw on dummy `"v1.abc.def"` -> added `.catch(() => null)` for optional `masterKey` on `/pause` -> green immediately.

## Helper
Not called.
