# Task Card: Phase 1 — Modal & Cloudflare Workspace Safety + Upgrade Path (Worker 4)

**Owner:** Worker 4 (`bfa4964a-295a-47f4-baa9-a9e4ba0be82b`)  
**Manager:** Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`)  
**Handbook:** `context/workers/handbook.md` (NOTE: report to Master thread `d26fe141-4dbe-4882-82ef-9004bda956f7`, NOT the old Propstream manager ID!)  
**Notes file:** `context/workers/notes/modal-workspace-safety.md`

## Mandatory Reading Before Coding
1. `context/reports/astra-durable-harness-audit.md` (§6 & §7 — EVERY P0 finding and lifecycle invariant there is binding!)
2. `deploy/modal/app.py` & `deploy/modal/README.md` & `deploy/modal/build_bundle.ts`
3. `deploy/cloudflare/migrations/*.sql`, `deploy/cloudflare/src/{store-d1,runtime-modal,worker}.ts`, `deploy/cloudflare/tests/worker.test.ts`
4. `packages/demo-provisioner/src/core/{ports,manager,handler,proxy,landing,crypto}.ts` & `packages/demo-provisioner/tests/**`
5. `host/src/api/server.ts`, `host/src/composition.ts` (around lines 920–955, 1455–1535, 1755–1790, 3040–3050), `host/src/main.ts`

## Allowed Files (STRICT — Worker 3 is running in parallel in the same repo!)
- `packages/demo-provisioner/**`
- `deploy/cloudflare/**`
- `deploy/modal/app.py`, `deploy/modal/README.md`, `deploy/modal/build_bundle.ts`
- `host/src/api/server.ts` (ONLY additive `GET /api/lifecycle/readiness` + `buildId` on `/health`)
- `host/src/composition.ts` (ONLY additive `lifecycleReadiness()` method + `buildId` on `status()`)
- `host/tests/lifecycle-readiness.test.ts` (NEW)
- `context/workers/notes/modal-workspace-safety.md`
- `context/workers/tasks/modal-workspace-safety.md` (tick checkboxes ONLY)

**FORBIDDEN:** Do NOT edit `packages/harness/**`, `host/src/infrastructure/database/migrations/**`, `host/src/agent-harness-store.ts`, `app/**`, or `threads/**`. Do NOT deploy to Modal or Cloudflare (Master handles live deploys after review). Do NOT run `bun install`, `git commit`, or `git push`.

## Hard Architectural Invariants (from Astra Audit §6)
1. **Fix the reproduced P0 idle-pause bug:** `host/src/composition.ts:929-949` maps deployed strategies to `live | starting | failed`, while `packages/demo-provisioner/src/core/manager.ts:106-148` only recognized `running` + 4 internal states — causing idle cron to pause live deployments! Fix BOTH:
   - Host exposes authenticated `GET /api/lifecycle/readiness` inspecting **ALL sectors** (not just selected `sectorId`!) for active deployments, open missions, active jobs, and `buildId`.
   - `WorkspaceManager` queries `/api/lifecycle/readiness` first, falls back safely on legacy hosts (recognizing `live`, `starting`, `failed`, `running`, `deployed`, `paused`, `fitting`, `winding_down`), and **treats HTTP errors, timeouts, unknown versions, or missing fields as UNSAFE to pause** (fail-closed!).
2. **D1 Lifecycle Fencing & Safe Recovery:**
   - Add `deploy/cloudflare/migrations/0003_lifecycle_fencing.sql` with `epoch`, `op_id`, `lease_until`, `desired_build`, `actual_build`, `cleanup_state`.
   - Every D1 state transition MUST compare-and-swap on `(id, state, epoch)` and check the returned boolean (never ignore transition results!).
   - Remove destructive `forceResume` side effect from public-key re-registration (`manager.ts:306-345`).
   - Do NOT blindly retry mutating `POST`/`PUT`/`PATCH`/`DELETE` requests after a gateway 502/503/504 in `handler.ts:194-236` (only probe/recover safely for idempotent `GET`/`HEAD` or return explicit recoverable error so a live write is never double-executed or rolled back to an old snapshot!).
3. **Never mount live writable SQLite across concurrent Modal Volumes:**
   - `modal.Volume` has no distributed lock (last-writer-wins) and requires `commit()` inside the mounting container.
   - Keep writable `agentix.db` on VM local disk (`/var/lib/agentix-ws`).
   - On `/pause`, `/rollover`, or upgrade: cleanly stop `host` (verify exit code, fail on drain timeout — never ignore!), export a verified closed SQLite checkpoint archive (`agentix.db`, `sector`, `releases/<hash>` — strict allowlist; exclude PIDs, locks, logs, worker dirs, `api.token`!) + SHA-256 manifest into an immutable generation directory on a private per-workspace `modal.Volume` (committed inside the sandbox/helper and verified by read-back).
   - Dual-read `runtime_state` JSON (`storageVersion: 1` legacy `snapshotImageId` vs `storageVersion: 2` `{ volumeName, generationId, sha256, buildId }`). Never discard `snapshotImageId` until a verified v2 generation is committed in D1!
   - On `/resume` for a v2 workspace: ALWAYS boot from latest `_resolve_base_image()` and restore `/var/lib/agentix-ws` from the verified Volume generation — so every existing user automatically receives backend/harness/thread updates on resume!
   - On `/resume` for a legacy v1 workspace (has `snapshotImageId`, no v2 generation yet): stage-extract `/var/lib/agentix-ws` from the legacy snapshot into a fresh `_resolve_base_image()` sandbox (without executing old app code as root) and cut over cleanly to v2!
   - Separate `/terminate` (stop sandbox only, wait for confirmed stop) from `/purge` (reap at 3-day TTL: stop sandbox + delete named per-workspace Volume + keep retryable cleanup record until verified so sleeping workspaces NEVER leak Volumes!).
   - Redact control-plane tokens, URLs, and raw startup logs from public HTTP error responses.

## Milestones

- [x] **M1 [STOP] — P0 Idle-Pause Fix, All-Sector Readiness Endpoint, and D1 Lifecycle Fencing**
  - Host: add `GET /api/lifecycle/readiness` (`all-sector` count of active deployments, open missions, active jobs, `safeToPause: boolean`, `buildId`) and expose `buildId` in `/health` (`host/src/composition.ts`, `host/src/api/server.ts`, `deploy/modal/build_bundle.ts` writing a build ID manifest/env).
  - Provisioner & Cloudflare:
    - Update `packages/demo-provisioner/src/core/{ports,manager,handler,proxy}.ts`:
      - All-sector readiness check with fail-closed legacy fallback (recognizing `live`/`starting`/`failed`).
      - Checked CAS transitions with `epoch`, `opId`, `leaseUntil`.
      - Remove destructive `forceResume` from re-registration (`manager.ts:306-345`).
      - Stop blind `POST` retry on gateway errors in `handler.ts:194-236`.
      - Keep `reconcileLifecycle` checking rollover independently even if an idle check errors.
    - Add `deploy/cloudflare/migrations/0003_lifecycle_fencing.sql` and update `deploy/cloudflare/src/store-d1.ts` + `runtime-modal.ts` (dual-read versioned `runtime_state` JSON, checked CAS transitions, redacted errors).
  - **Red-then-green tests:**
    - Reproduce the P0 idle-pause bug (`status: "live"`, `"starting"`, `"failed"` MUST produce `paused: 0`, and readiness HTTP 500 MUST produce `paused: 0`!).
    - Test `host/tests/lifecycle-readiness.test.ts` proving a deployment in Sector B blocks `safeToPause` even when Sector A is selected!
    - Test D1 epoch fencing (stale lease/epoch transition returns `false` and never overwrites a newer wake), non-destructive re-registration, and non-retried `POST` on gateway 502.
  - **Verify:** `(cd host && bun run check && bun test tests/lifecycle-readiness.test.ts)`, `bun test packages/demo-provisioner/tests/`, `(cd deploy/cloudflare && bun run check && bun test)` (log to `/tmp/claude-501/w4-m1.log`).
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**

- [x] **M2 [STOP] — Verified Closed-Checkpoint Modal Volume Export/Restore, Legacy Cutover, and Purge**
  - Update `deploy/modal/app.py` (and `deploy/modal/README.md`) + `deploy/cloudflare/src/runtime-modal.ts` + `packages/demo-provisioner/src/core/manager.ts`:
    - Implement verified stop + SQLite checkpoint/backup export (strict allowlist: `agentix.db`, `sector`, `releases/<hash>`; exclude locks, PIDs, logs, `api.token`, worker dirs) → immutable generation on private per-workspace `modal.Volume` with SHA-256 manifest + read-back verification.
    - Implement `/resume` always booting from latest `_resolve_base_image()` and restoring from verified Volume generation, plus legacy v1 `snapshotImageId` staging extraction bridge (preserving old `snapshotImageId` until v2 generation is committed in D1).
    - Separate `/terminate` (stop sandbox with confirmed termination) from `/purge` (permanent Volume deletion + cleanup state tracking on 3-day reap so sleeping workspaces never leak Volumes).
    - Update `packages/demo-provisioner/src/core/landing.ts` wake copy if needed (remove snapshot-specific wording).
  - **Red-then-green tests:**
    - `python3 -m py_compile deploy/modal/app.py`
    - Expand `deploy/cloudflare/tests/worker.test.ts` and `packages/demo-provisioner/tests/` to cover: v2 Volume pause/resume round-trip, v1 legacy `snapshotImageId` → v2 cutover retaining fallback on failure, failed export retaining old pointer, sleeping-workspace reap calling `/purge` and keeping cleanup record on failure.
  - **Verify:** `python3 -m py_compile deploy/modal/app.py`, `bun test packages/demo-provisioner/tests/`, `(cd deploy/cloudflare && bun run check && bun test)` (log to `/tmp/claude-501/w4-m2.log`).
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
