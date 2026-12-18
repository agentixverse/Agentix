# Pre-Commit Adversarial Code Review — Agentix Durable Harness, Modal Safety & Replay Cadence

**Verdict:** **DO NOT COMMIT YET**  
**Scope:** Full read-only pre-commit audit of all uncommitted changes across Phases 1–5 (`git status` / `git diff` + all new files), verified directly against files on disk, Modal 1.7.1 SDK internals, SQLite schemas, and targeted read-only reproduction probes.

**Baseline Test Status:** `81 pass, 0 fail` across 11 test files (`packages/harness/tests`, `packages/tradespace/tests/replay-cadence.test.ts`, `packages/demo-provisioner`, `host/tests/{agent-harness-store,draft-revisions,lifecycle-readiness,agent-harness-e2e}.test.ts`).  
**Findings Summary:** **10 P0 Blockers**, **19 P1 Important Bugs / Edge Cases**, **6 P2 Polish / Nits**.

---

## Executive Summary by Phase

| Phase | Scope | P0 | P1 | P2 | Key Takeaway |
|---|---|---:|---:|---:|---|
| **Phase 1** | Modal / Cloudflare Safety & Seamless Updates | 4 | 3 | 0 | `EXPORT_CHECKPOINT_SCRIPT` is syntactically broken by nested quoting (100% of `/pause` & v1 cutovers fail); `forceResume` & pre-CAS sandbox termination can wipe live state; stdin restore crashes above 2 MiB. |
| **Phase 2** | Durable Harness Core & SQLite Store | 4 | 4 | 0 | Microtask lost-wakeup strands runs in `pending`; cross-sector `operationId` leak exposes another sector's draft; multi-tool turns run in random UUID order; abort/closed-mission side effects leak before fencing. |
| **Phase 3** | Nullable Lossless Graph, Draft CAS/Undo & UI | 0 | 4 | 2 | `patchStrategyFromNodeEdit` still fabricates RSI-14 strategies on custom trees (and runs during sweeps); `App.tsx` still auto-sweeps on open/patch & auto-replays on timeframe change; `JsonEditor` diverges on 409. |
| **Phase 4A/4B** | Domain Tools, Security, Host Service & 4 UI Surfaces | 2 | 6 | 1 | `readMission` queries non-existent `missions.closed_at` & `deployments.name` (100% crash, silently swallowed in prompt); Propstream allowlist has zero host/deploy enforcement + CEL regex bypass; preferences `notes` schema conflict; `useAgentConversation` hydration race & `idle` mismatch. |
| **Phase 5** | Replay Cadence, Preflight, Pinned Keys & Sweeps | 0 | 2 | 3 | `makeReplayBatch` omits `unsupplied` despite preflight accepting `in_test: "pass"` (0 vs 18 fills); `explore.every` stalls permanently after a no-trade mission; `buildArbitrarySweepCandidates` breaks `multipleOf` & `exclusiveMinimum`. |

---

## What Verified Cleanly (Strengths Worth Keeping)

- **Legacy AI retirement:** `host/src/assistant.ts`, `packages/harness/src/{assistant,author,edit,explain}.ts`, `/api/studio/author`, and `/api/assistant/ask` are cleanly deleted with zero dangling imports.
- **SQLite transaction discipline (core runner):** Async `streamText` and `tool.execute` calls occur outside `storage.transaction(...)` blocks; `0006-agent-harness.ts` tables (`STRICT`, foreign keys, `stream_version`) are well-structured.
- **Build ID resolution path:** `host/src/composition.ts:3314` resolves `../..` from `/opt/agentix/host/src/composition.ts` to `/opt/agentix/build-info.json`, matching `deploy/modal/build_bundle.ts:85` and `deploy/modal/app.py:300`.
- **Modal API token proxying:** `AGENTIX_REQUIRE_TOKEN=1` (`deploy/modal/app.py:192`) + `host/src/api/server.ts:104-106` aligns with `packages/demo-provisioner/src/core/proxy.ts:68`, which injects `Authorization: Bearer <hostToken>` on all proxied HTTP and SSE requests.
- **Role tool allowlist & indicator indexing:** `packages/harness/src/durable/registry.ts` enforces role allowlists at both declaration and execution; `packages/harness/src/agentix-tools/indicators.ts` builds a fast bounded index over the 237 tools in `threads/indicators/agx.json` without dumping the 277 KB manifest.
- **Standard trade-closing `explore.every` cadence:** When every mission opens and closes a position (including venue stops firing inside `walk(t)`), `explore: { every }` and `explore: "once"` honor spacing without lookahead.

---

## P0 — Blockers (Must Fix Before Commit)

### P0-1 [Phase 1]: Nested shell double-quoting corrupts `EXPORT_CHECKPOINT_SCRIPT` — 100% of `/pause` and v1 `/resume` cutovers fail
- **Location:** `deploy/modal/app.py:368-369`
- **Root Cause:**
  ```python
  export_cmd = f"AGENTIX_EXPORT_SRC={src_dir} bash -lc {json.dumps(EXPORT_CHECKPOINT_SCRIPT)}"
  proc = sb.exec("bash", "-lc", export_cmd)
  ```
  `json.dumps(...)` wraps the multiline bash script in double quotes (`"..."`) with `\n` escape sequences. When passed to the outer `bash -lc`, bash performs double-quoted parameter expansion immediately — expanding `$STAGE_DIR`, `$DB_WORK`, `$OUT_TAR`, `$SRC_DIR`, `$entry`, and `$name` to empty strings — and strips backslashes from `\n`, turning `\nset -euo pipefail` into `nset -euo pipefail` and `cp "$SRC_DIR/agentix.db" "$DB_WORK/agentix.db"` into `cp "/agentix.db" "/agentix.db"`.
- **Proof:** Executing `bash -lc "AGENTIX_EXPORT_SRC=/tmp/src bash -lc $(python3 -c 'import json; ...')"` fails immediately with `/bin/bash: nset: command not found` (`returncode=127`).
- **Fix:** Pass environment and script via `exec` argv with zero outer shell layer:
  ```python
  proc = sb.exec("env", f"AGENTIX_EXPORT_SRC={src_dir}", "bash", "-lc", EXPORT_CHECKPOINT_SCRIPT)
  ```
  (Verify `EXPORT_CHECKPOINT_SCRIPT` uses `set -euo pipefail` directly with `shlex`-free argv execution.)

---

### P0-2 [Phase 1]: Transient GET/HEAD hiccup triggers destructive uncheckpointed `forceResume`, wiping live unsaved state
- **Location:** `packages/demo-provisioner/src/core/handler.ts:231-247`, `packages/demo-provisioner/src/core/manager.ts:301-366`, `deploy/cloudflare/src/runtime-modal.ts:215-265`, `deploy/modal/app.py:621-655`
- **Root Cause:**
  1. On any `UpstreamUnreachableError` (transport hiccup, timeout, or transient non-JSON 502/503/504 from Modal tunnel) for GET/HEAD, `handler.ts:239` calls `manager.ensureRunning(ws, { forceResume: true })`.
  2. `ensureRunningInner` (`manager.ts:301-329`) transitions `awake -> waking` and invokes `runtime.resume(...)` **without probing whether the existing sandbox is actually dead and without checkpointing it first**.
  3. Modal `/resume` (`app.py:621-655`) creates a new sandbox from the last committed `generationId` — or a **completely blank DB** if the workspace has never been paused yet (`generationId: null, snapshotImageId: null`) — and immediately kills the still-live sandbox via `_cleanup_duplicate_sandboxes` (`app.py:655`) and `runtime-modal.ts:262-264`.
  4. **Compound rollback bug (`manager.ts:355-366`):** If `forceResume` fails mid-resume on a previously `awake` workspace, the `catch` block unconditionally rolls state back to `"asleep"` instead of the prior state (`"awake"`), guaranteeing the next user request boots from stale/blank state and destroys the live VM.
- **Fix:**
  - Before `forceResume`, inspect sandbox liveness via Modal control plane (e.g., `/inspect` or `Sandbox.from_id(...).poll()`). Only replace the sandbox if it is confirmed terminated (`poll() is not None`), or attempt a safe `/pause` checkpoint first if the sandbox is still alive.
  - Roll back `ensureRunningInner` on error to the workspace's prior state (`wasAwake ? "awake" : "asleep"`), not unconditionally `"asleep"`.

---

### P0-3 [Phase 1]: Competing `/resume` kills the winning live sandbox BEFORE D1 CAS commits, defeating epoch/opId fencing
- **Location:** `deploy/modal/app.py:561, 655`, `deploy/cloudflare/src/runtime-modal.ts:262-264`, `packages/demo-provisioner/src/core/manager.ts:315-342`
- **Root Cause:**
  - Both Modal `/resume` (`_cleanup_duplicate_sandboxes` at `app.py:655`, plus `/create` at `app.py:561`) and Cloudflare `ModalRuntime.resume` (`runtime-modal.ts:262-264`) terminate existing sandboxes for `workspaceId` **before** `manager.ts:315-329` verifies the D1 CAS (`expectedEpoch`, `expectedOpId`).
  - If Isolate A's `waking` lease expires and Isolate B wins the wake and serves live user writes, Isolate A's delayed `/resume` executes `_cleanup_duplicate_sandboxes`, killing Isolate B's live sandbox. Then Isolate A fails D1 CAS at `manager.ts:330` and terminates its own newly created sandbox (`manager.ts:331`). Both sandboxes are now dead and Isolate B's uncommitted writes are permanently lost.
- **Fix:**
  - Remove `_cleanup_duplicate_sandboxes` from `/create` and `/resume`, and remove the pre-CAS `/terminate` at `runtime-modal.ts:262-264`.
  - Perform old-sandbox termination **only after** `transitionWorkspaceState` CAS succeeds in `manager.ts`, or reconcile orphaned sandboxes strictly against the authoritative `sandboxId` stored in D1.

---

### P0-4 [Phase 1]: `_restore_bytes_into_sandbox` buffers entire archive in stdin before `drain()`, crashing with `BufferError` above 2 MiB
- **Location:** `deploy/modal/app.py:420-427` (verified against Modal 1.7.1 `modal/io_streams.py:701-704, 767, 822`)
- **Root Cause:**
  ```python
  for i in range(0, len(archive_bytes), chunk_size):
      write_proc.stdin.write(archive_bytes[i : i + chunk_size])
  write_proc.stdin.write_eof()
  write_proc.stdin.drain()
  ```
  In Modal 1.7.1, `StreamWriter.write()` only appends to an internal buffer and raises `BufferError` when buffered bytes exceed `MAX_BUFFER_SIZE` (`2 * 1024 * 1024` server / `16 * 1024 * 1024` TCR) unless `drain()` flushes between chunks. Any workspace whose checkpoint archive exceeds 2 MiB crashes on every `/resume`.
- **Fix:** Call `write_proc.stdin.drain()` **inside** the chunk loop after each `write()` (or mount the Volume read-only / copy via Modal Volume API instead of piping through stdin).

---

### P0-5 [Phase 2]: Microtask lost-wakeup race permanently strands newly submitted runs in `pending`
- **Location:** `packages/harness/src/durable/runner.ts:857-894`
- **Root Cause:**
  ```ts
  private scheduleConversation(conversationId: string): void {
    if (this.activeLoops.has(conversationId)) return;
    const loop = this.driveConversation(conversationId)
      .catch((err) => { ... })
      .finally(() => {
        this.activeLoops.delete(conversationId);
        this.resolveIdleWaiters(conversationId);
      });
    this.activeLoops.set(conversationId, loop);
  }
  ```
  When `driveConversation` transitions `activeRunId -> null` inside its final SQLite transaction and returns `{ action: "done" }`, `this.activeLoops` still contains `conversationId` for 1–2 microtasks until `.catch(...).finally(...)` executes. Any `submit()`, `deliverSignal()`, or timer firing in that window creates a new `pending` run and calls `scheduleConversation(conversationId)`, which returns early because `activeLoops.has(conversationId)` is still `true`. Then `.finally()` deletes the entry and resolves idle waiters **without re-checking SQLite for newly runnable tasks**.
- **Proof:** Deterministically reproduced by submitting a follow-up right as `idle` is emitted (turns 1 and 2 leave `conv.activeRunId` non-null and the run task stuck in `["pending"]` indefinitely with no active loop).
- **Fix:** Either:
  1. Track a `rescheduleRequested` set checked in `.finally()`, or
  2. In `.finally()`, after `this.activeLoops.delete(conversationId)`, check in SQLite whether `conv.activeRunId !== null` (with non-parked runnable tasks) and immediately re-invoke `this.scheduleConversation(conversationId)` instead of resolving idle waiters.

---

### P0-6 [Phase 2]: Cross-sector / cross-conversation `operationId` collision leaks another sector's draft revision
- **Location:** `host/src/agent-harness-store.ts:340-356, 400-408`, `host/src/infrastructure/database/migrations/0006-agent-harness.ts:109-113, 129-138`
- **Root Cause:**
  - `agent_operation_receipts.operation_id` (`PRIMARY KEY`) and `agent_draft_revisions.operation_id` (`UNIQUE`) are globally unique across all conversations and sectors.
  - `commitDraftRevisionWithReceipt` (`agent-harness-store.ts:341-356`) looks up `SELECT * FROM agent_draft_revisions WHERE operation_id = ?` and returns `{ ok: true, deduplicated: true, revision }` **without checking `existingRevRow.conversation_id === params.conversationId`**.
  - `undoDraftGroup` (`agent-harness-store.ts:401-408`) has the identical bug (and skips `expectedHead` validation on collision).
- **Proof:** Reproduced directly: Sector 1 commits a draft with `operationId = "op"` containing `{"name":"private A"}`. Sector 2 then calls `commitDraftRevisionWithReceipt` (or `undoDraftGroup`) with its own `conversationId` and `operationId = "op"`; the store returns `{ ok: true, deduplicated: true }` containing Sector 1's `revA` (`{"name":"private A"}`).
- **Fix:**
  - Scope `operation_id` uniqueness to `(conversation_id, operation_id)` (both in `agent_draft_revisions` and `agent_operation_receipts`, or add `conversation_id` to `agent_operation_receipts`), AND assert `existingRevRow.conversation_id === params.conversationId` (throwing `ScopeMismatchError` / `409` if mismatched).
  - Verify payload/intent digest on receipt dedup so reusing an `operationId` with different arguments returns `409` rather than silently succeeding.

---

### P0-7 [Phase 2]: Multi-tool turns execute tool calls out of order sorted by random UUID
- **Location:** `host/src/agent-harness-store.ts:607-614`, `packages/harness/src/durable/runner.ts:930, 1343-1377`
- **Root Cause:**
  - When a model emits multiple tool calls in one turn (`runner.ts:1343-1377`), every tool task is created with the exact same `createdAt: now` and a random UUID `id: \`tool-${randomUUID()}\``.
  - `SqliteHarnessStore.listTasksForRun` (`agent-harness-store.ts:610`) orders by `ORDER BY created_at ASC, id ASC`, and `driveConversation` (`runner.ts:930`) executes `tools[0]!`.
  - Because `created_at` ties across all calls in the turn, SQLite orders them lexicographically by random UUID.
- **Proof:** Reproduced with an 8-call turn (`0..7`): calls executed in randomized order `[2, 3, 4, 1, 5, 6, 7, 0]`. In Studio, a model emitting `[set_draft, run_backtest]` or two sequential `patch_draft_input` calls will frequently run `run_backtest` *before* `set_draft` or apply patches in reverse order.
- **Fix:** Persist an explicit `call_index INTEGER` (or zero-padded sequence suffix / monotonic counter) on `agent_tasks` and sort by `ORDER BY created_at ASC, call_index ASC, id ASC`.

---

### P0-8 [Phase 2]: Mid-tool abort still commits receipts and `agent.read` journal entries, AND closed-mission tools run side effects before refusal
- **Location:** `packages/harness/src/durable/runner.ts:1800-1808, 1888-1939`
- **Root Cause:**
  1. **Unfenced `commitReceipt` (`runner.ts:1800-1808`):** `ctx.commitReceipt` writes directly into `agent_operation_receipts` without checking whether the task's `epoch === intentEpoch && !abortRequested`. A late-completing aborted tool can still persist an operation receipt.
  2. **Unfenced `recordToolEvidence` (`runner.ts:1888-1939`):** `this.journal.recordToolEvidence(...)` runs **outside** the settlement transaction and **before** the `t.epoch !== intentEpoch || t.abortRequested` check at `runner.ts:1924`. An aborted tool writes an `agent.read` row into the execution journal even though its tool result is discarded.
  3. **Closed-mission side-effect leak (`runner.ts:1888-1904` vs `MissionThread.tsx:407`):** On a closed mission (`missions.state = 'closed'`), tools are still offered to the model and `def.execute(args, ctx)` executes **before** `recordToolEvidence` inspects `missions.state`. Calling `remember_preference` on a closed mission writes `agent_docs` first, then gets `"Evidence discarded: mission closed..."` afterwards.
- **Proof:** Reproduced directly:
  - Aborted mid-flight tool wrote both `agent_operation_receipts` and a journal `agent.read` row despite abort rejection.
  - Closed-mission `remember_preference` mutated `agent_docs` to `{"autoBacktestOnEdit":true,"notes":["changed while closed"]}` before `recordToolEvidence` returned `evidenceRecorded: false`.
- **Fix:**
  - Fence `ctx.commitReceipt` on `t.epoch === intentEpoch && !t.abortRequested` inside the same SQLite transaction.
  - Move `recordToolEvidence` **inside** the settlement transaction *after* verifying `t.epoch === intentEpoch && !t.abortRequested` (keeping `JournalBridgePort.recordToolEvidence` synchronous on `bun:sqlite`).
  - Gate tool offering in `buildToolSet` / `resolveTool` when `scope.role === "mission"` and the mission is closed so **zero** tools are offered or executable on closed missions (matching `MissionThread.tsx:407` and `prompts.ts:135`).

---

### P0-9 [Phase 4A]: `readMission` queries two non-existent SQLite columns (`missions.closed_at` and `deployments.name`), breaking `read_mission` and `<mission_state>` 100% of the time
- **Location:** `host/src/agent-harness-service.ts:600-619` vs `host/src/infrastructure/database/migrations/0003-trading.ts:6-17` and `0004-strategy.ts:23-46`
- **Root Cause:**
  - `agent-harness-service.ts:611`: `SELECT id, sector_id, state, deployment_id, created_at, closed_at FROM missions WHERE id = ?` — `missions` (`0003-trading.ts:6-17`) has **no `closed_at` column**.
  - `agent-harness-service.ts:617`: `SELECT name FROM deployments WHERE id = ?` — `deployments` (`0004-strategy.ts:23-46`) has **no `name` column** (strategy name lives on `templates.name` via `template_versions.template_id = templates.id` and `deployments.version_id = template_versions.id`).
  - Every invocation of the `read_mission` tool crashes with `SQLiteError: no such column: closed_at`.
  - Worse, `missionStateSection.render()` (`packages/harness/src/agentix-tools/prompts.ts:124`) calls `ports.readMission(...)`, and `renderSections()` (`packages/harness/src/durable/prompt.ts:98-105`, invoked from `runner.ts:1060` without an `onError` handler) **silently swallows the exception** — so `<mission_state>` (including the `"NOTICE: This mission is CLOSED"` instruction) is omitted from every mission conversation prompt!
- **Proof:** Verified directly against migrated DB: `SELECT ... closed_at FROM missions` throws `no such column: closed_at`; `SELECT name FROM deployments` throws `no such column: name`.
- **Fix:**
  - Remove `closed_at` from the `missions` query (derive `closedAt` from the closing journal entry if needed, or omit).
  - Join `deployments -> template_versions -> templates` (or parse `deployments.file` JSON `name`) to read `strategyName`.
  - Pass an `onError` logger to `renderSections` in `runner.ts:1060` so prompt-section crashes are never invisible, and add an integration test invoking `read_mission` and asserting `<mission_state>` renders on a real SQLite DB.

---

### P0-10 [Phase 4A]: Propstream stateful panel tool allowlist is NOT enforced on host commit/save/deploy/runtime, and its CEL regex is bypassed with whitespace
- **Location:** `packages/harness/src/agentix-tools/security.ts:108`, `host/src/composition.ts:1949, 2583`, `packages/tradespace/src/strategy/composer/manager.ts:77-92`
- **Root Cause:**
  1. `inspectStrategyForDeniedTools` is **only** called inside agent tools (`packages/harness/src/agentix-tools/tools.ts`). There are **zero** calls in `host/src/` or `packages/tradespace/`.
  2. Any client (JSON editor, `POST /api/studio/drafts/:id/commit`, `POST /api/strategies`, or `POST /api/deployments/deploy`) can save and deploy a strategy with `{ kind: "call", tool: "p.arena_status" }` (or `join_round`, `toggle_auto_renew`, `claim_winnings`, `pause_participation`). `composerCheck` returns `passed: true`, and `manager.ts:77-92` dispatches it directly to the bus with `{ host: true }`.
  3. Even inside `security.ts:108`, `CEL_TOOL_CALL_RE = /\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g` fails to match valid CEL whitespace around `.` (e.g., `p . arena_status({})`).
- **Proof:** Reproduced via Bun probe:
  - `composerCheck` on `{ uses: { p: { orb: "propstream" } }, tree: { children: [{ kind: "call", tool: "p.arena_status", input: {} }] } }` returned `passed: true`.
  - `inspectStrategyForDeniedTools` on `if: "p . arena_status({}) != null"` returned `{ ok: true, violations: [] }`, whereas `p.arena_status({})` returned `{ ok: false }`.
- **Fix:**
  - Enforce `inspectStrategyForDeniedTools` inside `host/src/composition.ts` (`checkStrategyFile`, `commitStudioDraft`, `saveStrategy`, and `deployStrategyToPaperOrb`) AND enforce a runtime guard in `packages/tradespace/src/strategy/composer/manager.ts:77-92` before forwarding `callTool` to `ro.call`.
  - Update `CEL_TOOL_CALL_RE` (`security.ts:108`) to allow whitespace/newlines around `.` (`/\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g`), or better, validate via Composer's AST/surface metadata by excluding `panel`-only/stateful tools from the Composer surface itself.

---

## P1 — Important Bugs & Edge Cases

### Phase 1 — Modal / Cloudflare Workspace Safety

#### P1-1: Failed `/pause` after `_stop_host_verified` leaves the host dead while D1 rolls back to `awake`
- **Location:** `deploy/modal/app.py:584-595`, `packages/demo-provisioner/src/core/manager.ts:706-720, 773-785`
- **Detail:** `/pause` stops the host process first (`app.py:584`). If `_export_from_sandbox_to_volume` fails afterwards, the host is never restarted, `/pause` returns 500, and `manager.ts` rolls D1 back to `"awake"`. The next user GET hits a dead host (502), triggering `forceResume` (P0-2), which destroys the sandbox containing the unexported DB and boots stale/blank state.
- **Fix:** Restart `_start_host(sb, ...)` in `/pause`'s exception handler when export fails (if the sandbox is still alive), or export via SQLite `VACUUM INTO` / `.backup` before stopping the host so the host stays alive if export/upload fails.

#### P1-2: Empty `tar.gz` (`files: {}`, missing `agentix.db`) passes checkpoint validation and readback, wiping workspace on restore
- **Location:** `deploy/modal/app.py:83-176, 294`
- **Detail:** `validate_and_manifest_checkpoint` and `verify_checkpoint_readback` accept a valid gzipped tar containing zero files (`files: {}`) with no `agentix.db`. If `SRC_DIR` is empty or wrong during `/pause` or v1 cutover, an empty generation is published and `RESTORE_CHECKPOINT_SCRIPT` (`app.py:294`: `rm -rf ...`) wipes `/var/lib/agentix-ws`.
- **Fix:** Require `"agentix.db"` to exist in `files` with `size > 0` (and valid SQLite header `SQLite format 3\x00`) in both `validate_and_manifest_checkpoint` and `verify_checkpoint_readback`.

#### P1-3: Idle-pause CAS loss drops fresh generation; failed `registerInner` leaks Volume; build-ID mismatch causes infinite rollover loop
- **Location:** `packages/demo-provisioner/src/core/manager.ts:489-492, 690-705, 734-744`
- **Detail:**
  1. `manager.ts:690-705`: If `runtime.pause()` succeeds (terminating the sandbox and exporting a new Volume generation) but the subsequent D1 CAS fails, `pausedState.runtimeState` (holding the new `generationId` and `sha256`) is discarded silently.
  2. `manager.ts:490`: On failed `createWorkspace` in `registerInner`, `this.runtime.destroy(...)` terminates the sandbox but leaves the newly created `modal.Volume` (`app.py:557`) leaked (should call `purge`).
  3. `manager.ts:734-744`: If `AGENTIX_DESIRED_BUILD` differs from the build baked into the Modal base image, `reconcile` rolls over every idle workspace on every cron tick indefinitely (never converging because `/resume` boots the same old image `actualBuild`).

---

### Phase 2 — Durable Agent Harness Core & SQLite Store

#### P1-4: `agentHarness.stop()` durably aborts all active conversations on graceful shutdown
- **Location:** `host/src/agent-harness-service.ts:960-973`, `host/src/composition.ts:1523`
- **Detail:** On SIGTERM / host restart / Modal rollover, `agentHarness.stop()` queries every conversation with `active_run_id IS NOT NULL` and calls `runner.abort(c.id, c.active_run_id)`. That marks durable runs as `"aborted"` and withdraws queued submissions instead of pausing in-memory streams/timers so `bootRecover()` can durably resume them on next boot.
- **Fix:** Add a non-destructive `runner.shutdown()` that cancels in-memory `AbortController`s and clears timers *without* writing `abortRequested = true` or withdrawing submissions in SQLite.

#### P1-5: `bootRecover()` skips queued `steer` boundary; idle `submit()` ignores previously kept (`onAbort: "keep"`) queued submissions
- **Location:** `packages/harness/src/durable/runner.ts:347-368, 705-716`
- **Detail:**
  1. In `bootRecover()` (`runner.ts:705-716`), when a `waiting` run has all tool tasks already `terminal`, it flips `runTask.status = "pending"` directly without calling `applyPostToolsBoundary(...)`, silently skipping any queued `steer` submissions until after the next turn.
  2. In `submit()` (`runner.ts:347-368`), when a conversation is idle after an abort that left `onAbort: "keep"` submissions in `queued` state, a new `mode: "input"` only places the new submission and does not drain previously kept queued submissions in `orderSeq` order.

#### P1-6: Uncaught compaction / `checkSleep` exceptions fault runs; `renderSections` silently drops prompt errors
- **Location:** `packages/harness/src/durable/runner.ts:1044, 1060, 1850`, `packages/harness/src/durable/prompt.ts:98-105`
- **Detail:**
  1. Auto-compaction (`runner.ts:1044`) passes no registered `AbortSignal` and runs outside the generation retry `try/catch`, so a transient LLM/network failure during compaction immediately faults the run non-retryably (and cannot be aborted cleanly).
  2. `checkSleep` (`runner.ts:1850`) runs inside a transaction without `try/catch`; invalid sleep arguments throw out of the worker loop and fault the entire run instead of settling a tool error.
  3. `renderSections` (`runner.ts:1060`) omits `onError`, silently hiding section crashes (which masked P0-9).

#### P1-7: Secondary harness/store invariants (`scope` validation, dedup `runId`, empty completion)
- **Location:** `packages/harness/src/durable/runner.ts:227-230, 264-269, 1437-1448`, `host/src/agent-harness-store.ts:276-286`
- **Detail:**
  - `ensureConversation(key, scope)` (`runner.ts:227-230`) returns an existing conversation without verifying `scope` matches.
  - `assertScopeMatches` (`agent-harness-store.ts:276-286`) ignores `workspaceId` and `principalId`.
  - Deduplicated `submit()` (`runner.ts:264-269`) returns `runId: conv.activeRunId` (which is `null` after the original run completes, or a completely different later run's ID). Store `runId` on `SubmissionRecord`.
  - Empty LLM completion (`chunks: []`, 0 tool calls) commits an empty `{ text: "" }` assistant entry and an empty `scout.said` journal row (`runner.ts:1437-1448`).

---

### Phase 3 — Lossless Graph, Unified Draft CAS/Undo & UI Decoupling

#### P1-8: `patchStrategyFromNodeEdit` corrupts custom strategies into fabricated RSI-14 + venue-stop specs (and is called during every parameter sweep!)
- **Location:** `packages/harness/src/graph.ts:779-794`, `host/src/composition.ts:2348`
- **Detail:** Any strategy whose root is a `line` with `tree.children[0].id === "entry_signal"` and `inputs.order_usd` enters the legacy rebuild branch (`graph.ts:779-794`), calling `extractSpecFromStrategy` (which defaults to the RSI-14 archetype) + `buildAgentixStrategy`, overwriting `cloned.directions`, node `title`s, and `rooms.bars.last` — and throwing RSI/EMA cross errors on unrelated inputs. Worse, `runSweep` (`host/src/composition.ts:2348`) invokes `patchStrategyFromNodeEdit` for every sweep candidate!
- **Proof:** Verified via Bun probe on a 2-step unprotected custom strategy (`directions: "Hold without protection"`): patching `custom_thresh` overwrote `directions` to `"Buy SOL/USDC on 15m bars when RSI(14) falls below 30; exit above RSI 70, on take profit, stop loss, or timeout. Size $200 per trade with a venue-resting -8% stop loss, +20% take profit, and 72h max hold."`
- **Fix:** Gate `graph.ts:779` strictly on `evaluateLosslessSubset(cloned).lossless` (and ideally exact archetype recognition), and in `host/src/composition.ts:2348` (`runSweep`), clone `strategyForReplay` and mutate `inputs[paramKey].default = val` directly without calling `patchStrategyFromNodeEdit`.

#### P1-9: `strategyToVisualGraph` still fabricates misleading summaries on edge-case valid trees
- **Location:** `packages/harness/src/graph.ts:258-290, 471, 579-699`
- **Detail:**
  - `evaluateLosslessSubset` checks block presence without verifying order or that declared inputs are actually referenced by the tree (e.g., a tree with `[buy, wait]` or fixed `qty: 1.0` + no stop-loss still renders `"Buy $999 · SL -12%"` when unused `inputs.order_usd`/`stop_loss_pct` exist).
  - `intervalMatch` (`graph.ts:471`) uses `[mhdw]`, omitting `s` seconds supported by Composer's `clock.ts`.

#### P1-10: Unrequested auto-sweep & auto-replay remain in `App.tsx`, and `agentPrefs` never refreshes after `remember_preference`
- **Location:** `app/src/App.tsx:159, 285-301, 447-452, 503-509, 557, 780, 1124-1127`
- **Detail:**
  1. `replay(..., cachedOnly = true)` (`App.tsx:285-301`, called automatically on `open()` at line 557 and `handlePatch` at line 780) still invokes `withSweep(kept.report)` -> `api.sweep(body)` whenever a cached replay has no `sweep` array.
  2. `onChangeDays` (`App.tsx:1124-1127`) unconditionally calls `replay(strategy, d, poolAddress)` (default `cachedOnly = false`), triggering a fresh backtest even if the user never asked to backtest.
  3. When the agent updates `autoBacktestOnEdit` via `remember_preference`, no SSE event invalidates `agentPrefs` in `App.tsx`, so the UI keeps using the stale boolean from initial load until full reload.

#### P1-11: `JsonEditor.tsx` & `App.tsx` optimistic edit / 409 conflict divergence
- **Location:** `app/src/App.tsx:503-509, 587-630`, `app/src/components/JsonEditor.tsx:74-88`
- **Detail:** `JsonEditor.apply()` clears dirty state (`setSyncedText(formatted)`) and calls `onApply(parsed)` synchronously; `App.tsx:596` calls `setStrategy(next)` optimistically before `api.commitDraft` completes. If `commitDraft` fails with `409 DraftConflictError`, React `strategy` remains at the rejected local JSON while `JsonEditor` believes it is synced — diverging silently from the host until the user manually clicks Reload. Additionally, SSE `draft.updated` (`App.tsx:503-509`) can arrive before the `commitDraft` HTTP promise updates `draftHeadRef.current`, triggering an unnecessary `reloadDraftFromHost`.

---

### Phase 4A & 4B — Domain Tools, Security, Host Service & UI Cutover

#### P1-12: Sector-switch isolation bugs in `commitStudioDraft`, `runStudioBacktest`, `runStudioSweep`, and `replayKey`
- **Location:** `host/src/composition.ts:2007, 2209, 2235, 2257`, `host/src/agent-harness-service.ts:475, 513`
- **Detail:**
  - `commitStudioDraft` (`composition.ts:2007`) emits `draft.updated` with the mutable host closure `sectorId` instead of `targetSector`.
  - `replayKey`, `runStudioBacktest`, and `runStudioSweep` (`composition.ts:2209, 2235, 2257`) key and store replays under closure `sectorId` rather than the caller's `scope.sectorId`. If the user switches sectors while a studio agent run is executing in Sector A, SSE events and replay cache entries leak into Sector B.

#### P1-13: User preferences `notes` schema conflict (`string[]` vs `string`) wipes agent-saved notes on any `PUT /api/agent/preferences`
- **Location:** `host/src/composition.ts:2117, 2132-2156` vs `host/src/agent-harness-service.ts:660, 675-689`
- **Detail:**
  - `remember_preference` stores `data.notes` as `string[]` (`agent-harness-service.ts:675-688`).
  - `GET /api/agent/preferences` (`composition.ts:2117`) checks `typeof doc?.data.notes === "string"` — returning `""` whenever `notes` is an array.
  - `PUT /api/agent/preferences` (`composition.ts:2132-2156`) reads `existingNotes = typeof existing?.data.notes === "string" ? existing.data.notes : ""` and writes `{ autoBacktestOnEdit, notes: existingNotes }`. Toggling `autoBacktestOnEdit` via the API immediately **erases** every note previously saved by `remember_preference`.
- **Proof:** Verified directly via Bun probe on `SqliteHarnessStore`: `notes: ["prefer 1h timeframe", "avoid meme coins"]` -> `GET` saw `""` -> `PUT { autoBacktestOnEdit: true }` overwrote `data.notes` to `""`.
- **Fix:** Standardize on one canonical schema (`notes: string[]` or separate `userNote: string` + `agentNotes: string[]`) shared by both `composition.ts` and `agent-harness-service.ts`.

#### P1-14: `explainStudioTrade` reuses conversation key `sector:<sectorId>:explain:fill-1` across all strategies and backtests
- **Location:** `host/src/agent-harness-service.ts:877`, `host/src/composition.ts:2440`
- **Detail:** `studioReplay` assigns sequential per-report IDs `fill-1`, `fill-2`, ... (`composition.ts:2440`). `explainStudioTrade` keys conversations by `explain:${input.fill.id}` (`agent-harness-service.ts:877`). Explaining `fill-1` on Strategy B appends into the durable conversation history of `fill-1` from Strategy A (and concurrent clicks on `fill-1` collide on the same conversation).
- **Fix:** Key by a unique request/fill digest (e.g. `explain:${reportHash}:${fill.id}` or `explain:${randomUUID()}`).

#### P1-15: `useAgentConversation.ts` stale `hydrate()` clobbers live SSE state, `idle` event omits `runId`, and `ChatPanel` clears text on failed send
- **Location:** `app/src/lib/useAgentConversation.ts:157-180, 217-221, 236`, `app/src/types.ts:732`, `packages/harness/src/durable/types.ts:401`, `packages/harness/src/durable/runner.ts:2207`, `app/src/components/ChatPanel.tsx:82-88`
- **Detail:**
  1. `hydrate()` (`useAgentConversation.ts:163-171`) unconditionally overwrites `lastAppliedVersionRef.current`, `entries`, and `liveState` when its HTTP GET resolves — even if SSE has already delivered a higher `streamVersion` and newer entries while the GET was in flight.
  2. Backend `runner.ts:2207` emits `{ type: "idle", conversationId }` with **no `runId` field**, whereas `app/src/types.ts:732` declares `{ type: "idle"; conversationId: string; runId: string }` and `useAgentConversation.ts:219` invokes `onIdleRef.current?.(event.runId)` with `undefined`. Also, `idle` clears `activeRunId` without clearing `liveState.run` (keeping `busy` true until `hydrate()` returns while flashing `setLoading(true)`).
  3. `ChatPanel.tsx:86-87` calls `void onSend(t, mode); setText("");` without awaiting, losing the user's message if the submit request fails.

#### P1-16: Mission chat surfaces (`MissionThread.tsx` & `Board.tsx`) still use blocking `api.chatMission`, disabling steer/follow-up and Board streaming
- **Location:** `app/src/components/MissionThread.tsx:119, 199-227, 388-403`, `app/src/components/Board.tsx:390-415`, `host/src/agent-harness-service.ts:817-867`
- **Detail:**
  - `MissionThread.tsx` mounts `useAgentConversation("mission", id)` for live rendering and Stop, yet sends via blocking `api.chatMission(...)` (which blocks the HTTP request on `runner.waitForIdle(...)`) and disables the input (`disabled={!!pending || missionAgent.busy}`), making steering and follow-up impossible on missions and risking proxy timeouts on long tool-using runs.
  - `Board.tsx` does not use `useAgentConversation` at all — mission chat from the Board has no live streaming, no Stop button, no steer/follow-up, and no reconnect recovery.

#### P1-17: Host model config env handling contradicts `packages/harness/src/model.ts` and `ChatPanel.tsx` banner
- **Location:** `host/src/infrastructure/config.ts:33-54`, `host/src/composition.ts:376-385`, `packages/harness/src/model.ts:35-66`, `app/src/components/ChatPanel.tsx:101-102`
- **Detail:**
  - `config.ts:35` returns `null` if `AGENTIX_MODEL` is unset, rejecting `AGENTIX_MODEL_URL` + `AGENTIX_MODEL_KEY` alone (despite `ChatPanel.tsx:101-102` telling users to set `AGENTIX_MODEL_URL` and `AGENTIX_MODEL_KEY`).
  - `config.ts:37,42` ignores `OPENAI_BASE_URL` and drops `OPENAI_API_KEY` whenever `AGENTIX_MODEL_URL` is set.
  - `composition.ts:377` requires `apiKey` to be truthy, disabling keyless local OpenAI-compatible endpoints (Ollama/vLLM/LM Studio) that `packages/harness/src/model.ts` explicitly supports.

---

### Phase 5 — Replay Cadence, Preflight, Pinned Report Keys & Arbitrary Sweeps

#### P1-18: `makeReplayBatch` omits `unsupplied`, silently zeroing replays that preflight approved with `in_test: "pass"`; `studioReplay` hits network before preflight and ignores `supportedIntervals` & `reportKey` cache
- **Location:** `host/src/composition.ts:1168-1239, 2224-2247, 2279-2313`, `packages/tradespace/src/strategy/studio/studio.ts:210-226`
- **Detail:**
  1. `studioReplay` (`composition.ts:2298-2304`) runs `preflightStrategyReplay` with `suppliedRooms: [suppliedBarRoom]`, which approves rooms declaring `in_test: "pass"` with warning `"Room 'aux' has no replay data and will run with in_test: 'pass'"`. However, `makeReplayBatch` (`composition.ts:1186-1238`) **never passes `unsupplied`** (even though `@agentix/tradespace` exports `unsuppliedConnectionsFromRooms`). Thus `replay.ts:1871` sends `unsupplied: []` to Composer, which blocks waiting for the unsupplied room forever.
  2. `studioReplay` runs `resolvePoolViaWorkerd` (`composition.ts:2281`) and `fetchBarsViaWorkerd` (`composition.ts:2292`) *before* `preflightStrategyReplay` (`composition.ts:2298`), burning external network requests even on empty/invalid strategies, and never passes `supportedIntervals` to `preflightStrategyReplay` (allowing invalid bar intervals like `3h`).
  3. `runStudioBacktest` writes the `datasetHash`-pinned `r.reportKey` row (`composition.ts:2235`), but nothing in the codebase ever reads it (`savedStudioReplay` at `composition.ts:2244` only queries `"latest"`).
- **Proof:** Verified via Bun probe on a valid `aux` room strategy with `in_test: "pass"`:
  - `preflightStrategyReplay`: `ok: true`, warning `room_in_test_override`.
  - `replayBatch` without `batch.unsupplied` (`composition.ts` behavior): **`0 fills`**.
  - `replayBatch` with `batch.unsupplied = unsuppliedConnectionsFromRooms(...)` (`["aux"]`): **`18 fills`**.
- **Fix:** Pass `unsupplied: unsuppliedConnectionsFromRooms(JSON.stringify(strategy), new Set([suppliedBarRoom]), assets)` in `makeReplayBatch`; run structural preflight + `checkStrategyFile` before network fetches and pass the orb's `supportedIntervals`.

#### P1-19: `replay.ts` `explore.every` stalls permanently after a no-trade mission; `buildArbitrarySweepCandidates` violates JSON Schema `multipleOf` and `exclusiveMinimum`
- **Location:** `packages/tradespace/src/strategy/studio/replay.ts:647-672, 1476, 1516, 1838`, `packages/tradespace/src/strategy/studio/studio-helpers.ts:59-67, 363-392`
- **Detail:**
  1. **No-trade mission stalls `explore.every` (`replay.ts`):** `retireIfClosed` is only called when a book position closes (`fireStopUnderBar` / `fillAt`). If a mission's Composer tree finishes cleanly (or fails on entry) without ever opening a trade (e.g., an `if` guard skips trading on bar 0), `retireIfClosed` is **never** called, `missionOpen` stays `true` forever, and no future `explore.every` mission ever opens.
  2. **`multipleOf` anchored to `min` instead of `0` (`studio-helpers.ts:367, 380-385`):** `extractBounds` merges `schema.multipleOf` into `step`, and `normalizeCandidate` computes `anchor = bounds.min ?? 0; anchor + Math.round((out - anchor) / step) * step`. For `{ minimum: 1, maximum: 8, multipleOf: 2 }`, valid values `[2, 4, 6]` (and `default: 4`) are shifted to invalid odd values `[3, 5, 7]` (`currentValue: 5`). Furthermore, if `max` is not a multiple of `step` (e.g. `min: 0, max: 5, multipleOf: 2`), clamping `6 -> 5` produces an invalid odd value `5`.
  3. **`exclusiveMinimum` / `exclusiveMaximum` ignored (`studio-helpers.ts:59-67, 363-374`):** `GenericInputSchema` ignores `exclusiveMinimum`/`exclusiveMaximum`, which are used in Agentix's own canonical reference example (`composer-ref.ts:86-87`: `stop_pct: { exclusiveMinimum: 0, maximum: 0.5 }`). Overrides or expansions can emit `0` or negative values.
- **Proof:** Verified via Bun probes:
  - `cond-skip` strategy (`explore: { every: "15m" }`, bar 0 `close=100` takes empty `if` branch, bars 1..9 `close=110` should buy/close): `composerCheck passed: true`, **`fills: 0`**.
  - `buildArbitrarySweepCandidates({ inputs: { k: { schema: { type: "integer", minimum: 1, maximum: 8, multipleOf: 2 }, default: 4 } } }, { paramKey: "k", values: [2, 4, 6] })` -> **`{ values: [3, 5, 7], currentValue: 5 }`**.
  - `buildArbitrarySweepCandidates` on `stop_pct` (`exclusiveMinimum: 0, maximum: 0.5`) with `[-0.1, 0, 0.06]` -> **`{ values: [-0.1, 0, 0.06] }`**.
  - `buildArbitrarySweepCandidates` on `even_max5` (`minimum: 0, maximum: 5, multipleOf: 2`) with `[5]` -> **`{ values: [2, 5] }`**.

---

## P2 — Polish & Nits

1. **P2-1 (`host/src/api/server.ts:93` vs `:363`):** CORS `Access-Control-Allow-Methods` lists `GET,POST,PUT,DELETE,OPTIONS` — missing `PATCH` for the newly added `PATCH /api/orbs/:id` route.
2. **P2-2 (`app/src/App.tsx:688`):** `handleBuild` creates an ephemeral client-side `newDraftId()` without persisting it to the URL (`/strategies/new?panel=ai`), so a page reload drops the active draft & conversation link.
3. **P2-3 (`app/src/App.tsx:173`):** `askingName` is unused dead state left over from the legacy AI refactor.
4. **P2-4 (`packages/tradespace/src/strategy/studio/studio-helpers.ts:101-273`):** `preflightStrategyReplay` does not verify `agentix === 2` or validate that `call.tool` prefixes exist in `strategy.uses` (allows `missing.trade` with `ok: true, errors: []`).
5. **P2-5 (`host/src/composition.ts:2253-2260`):** `runStudioSweep` only backfills `sweep` onto the `"latest"` cache row (leaving the `datasetHash`-pinned `reportKey` row without `sweep`), and custom `sweepOverride` keys never match the backtest `"latest"` row.
6. **P2-6 (`packages/tradespace/src/strategy/studio/replay.ts:1619`):** `flattenAborted` filters `stops` by `stops[i]!.ask.mission === line.mission`, comparing 0-indexed book mission IDs (`stops.ask.mission`) against 1-indexed recorded mission IDs (`line.mission`) — pre-existing latent bug when arbitrary trees abort with resting stops.

---

## Recommended Fix Order Before Commit

1. **Modal/Cloudflare safety first (P0-1 to P0-4, P1-1 to P1-3):** Fix `EXPORT_CHECKPOINT_SCRIPT` argv execution, `drain()` inside the restore chunk loop, empty-archive rejection, post-CAS duplicate cleanup, and liveness-checked `forceResume` + state-preserving rollback.
2. **Harness core correctness (P0-5 to P0-8, P1-4 to P1-7):** Fix the `activeLoops` reschedule race, scope `operation_id` per conversation, add explicit `call_index` ordering for multi-tool turns, fence `commitReceipt` + `recordToolEvidence` inside the settlement transaction, disable tools on closed missions, and add non-destructive `runner.shutdown()`.
3. **Host/domain/security fixes (P0-9, P0-10, P1-12 to P1-17):** Fix `readMission` SQL (`closed_at`, `deployments.name`), enforce `inspectStrategyForDeniedTools` at host commit/deploy/runtime + fix `CEL_TOOL_CALL_RE`, unify preferences `notes` schema, scope `explainStudioTrade` keys uniquely, fix `useAgentConversation` hydration race + `idle.runId`, and fix sector-closure leaks.
4. **Graph, UI & Replay polish (P1-8 to P1-11, P1-18, P1-19):** Guard `patchStrategyFromNodeEdit` (and remove it from `runSweep`), pass `unsupplied` in `makeReplayBatch`, handle no-trade mission completion in `replay.ts`, fix `multipleOf` & `exclusiveMinimum` in `buildArbitrarySweepCandidates`, and remove remaining unrequested auto-sweep/auto-replay triggers in `App.tsx`.
