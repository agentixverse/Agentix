# Task Card: Pre-Commit Review Fixes — Track B: Harness Core, Security, Host Service & UI (`precommit-fixes-harness-app`)

**Owner:** Worker 3
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Dispatched (M1 -> STOP -> M2 -> STOP)

## Objective
Fix every Phase 2, Phase 3, Phase 4A/4B, and Host-Replay finding from Astra xhigh's pre-commit audit (`context/reports/astra-precommit-review.md`):
- **P0-5, P0-6, P0-7, P0-8, P0-9, P0-10 (host + security.ts)**
- **P1-4..P1-18**
- **P2-1, P2-2, P2-3, P2-5**

## Required Reading (Read First)
- `context/reports/astra-precommit-review.md` (read P0-5..P0-10, P1-4..P1-18, P2-1..P2-3, P2-5 carefully!)
- `packages/harness/src/durable/{types,runner,prompt}.ts`
- `packages/harness/src/agentix-tools/{security,tools,prompts}.ts`
- `packages/harness/src/graph.ts`
- `host/src/infrastructure/database/migrations/0006-agent-harness.ts`
- `host/src/infrastructure/config.ts`
- `host/src/agent-harness-store.ts`, `host/src/agent-harness-service.ts`, `host/src/composition.ts`, `host/src/api/server.ts`
- `app/src/lib/useAgentConversation.ts`, `app/src/components/{ChatPanel,JsonEditor,MissionThread,Board}.tsx`, `app/src/App.tsx`, `app/src/types.ts`

## Allowed Files (STRICTLY DISJOINT FROM WORKER 4!)
- `packages/harness/src/**` & `packages/harness/tests/**`
- `host/src/**` & `host/tests/**`
- `app/src/**`
- `context/workers/notes/precommit-fixes-harness-app.md`, `context/workers/tasks/precommit-fixes-harness-app.md`
- **DO NOT touch** `deploy/**`, `packages/demo-provisioner/**`, or `packages/tradespace/**` (Worker 4 owns those in parallel!).

## Exact Fixes Required (Red-Then-Green Regression Tests for EVERY P0 & P1!)

### M1 [STOP] — Backend: Harness Core, Store, Security, Graph & Host Service (`packages/harness/` + `host/`)

1. **P0-5 (`packages/harness/src/durable/runner.ts:857-894` — Microtask lost-wakeup race):**
   - In `scheduleConversation`'s `.finally()`, AFTER `this.activeLoops.delete(conversationId)`, check in SQLite whether `conv.activeRunId !== null` with a runnable (non-parked/non-sleeping/non-terminal) task (or track a `rescheduleRequested` set). If runnable work exists, immediately call `this.scheduleConversation(conversationId)` instead of notifying idle waiters!
2. **P0-6 (`host/src/infrastructure/database/migrations/0006-agent-harness.ts`, `host/src/agent-harness-store.ts:340-356, 400-408`):**
   - Scope `operation_id` uniqueness to `(conversation_id, operation_id)` on BOTH `agent_draft_revisions` AND `agent_operation_receipts` (add `conversation_id TEXT NOT NULL` and `payload_digest TEXT` to `agent_operation_receipts`, `PRIMARY KEY (conversation_id, operation_id)` — `0006-agent-harness.ts` is uncommitted/undeployed so edit cleanly in place!).
   - In `commitDraftRevisionWithReceipt` and `undoDraftGroup`, query strictly `WHERE conversation_id = ? AND operation_id = ?`, AND verify payload digest matches on dedup (throw/return 409 conflict if the same `(conversation_id, operation_id)` is reused with different strategy/intent!).
3. **P0-7 (`0006-agent-harness.ts`, `packages/harness/src/durable/{types,runner}.ts`, `host/src/agent-harness-store.ts:610`):**
   - Add `call_index INTEGER NOT NULL DEFAULT 0` to `agent_tasks` (`callIndex?: number` on `TaskRecord`).
   - Assign `callIndex = 0, 1, 2, ...` sequentially in `runner.ts` when persisting multi-tool turns.
   - Sort `listTasksForRun` by `ORDER BY created_at ASC, call_index ASC, id ASC` (and in `InMemoryHarnessStorage` too!).
4. **P0-8 (`packages/harness/src/durable/runner.ts:1800-1808, 1888-1939`):**
   - Fence `ctx.commitReceipt` inside `storage.transaction(...)` verifying `t.epoch === intentEpoch && !t.abortRequested` BEFORE saving the receipt (ignore/reject if aborted or epoch advanced!).
   - Move `this.journal.recordToolEvidence(...)` **inside** the settlement `storage.transaction(...)` AFTER verifying `t.epoch === intentEpoch && !t.abortRequested` (so an aborted tool NEVER writes `agent.read`!).
   - Gate tool offering & `resolveTool` when `conv.role === "mission"` and `this.journal?.isMissionClosed?.(conv.scope) === true`: offer **zero** tools to `streamText` AND reject any tool invocation BEFORE `def.execute()` runs (so closed-mission `remember_preference` can NEVER mutate `agent_docs`!).
5. **P0-9 (`host/src/agent-harness-service.ts:600-619`, `packages/harness/src/durable/runner.ts:1060`):**
   - Fix `readMission` SQL against the real schema (`0003-trading.ts` + `0004-strategy.ts`):
     - Query `SELECT id, sector_id, state, deployment_id, created_at FROM missions WHERE id = ?` (derive `closedAt` from the latest `type = 'mission.closed'` row in `journal` if present).
     - Join `deployments d LEFT JOIN template_versions tv ON tv.id = d.version_id LEFT JOIN templates t ON t.id = tv.template_id` (falling back to parsing `d.file` JSON `.name`) to resolve `strategyName` — NEVER query non-existent `deployments.name` or `missions.closed_at`!
   - Pass an explicit `onError` logger to `renderSections(...)` in `runner.ts:1060` (and add `onPromptError?: (err: unknown, sectionKey: string) => void` on `DurableHarnessRunnerOptions`) so section crashes are NEVER silently swallowed!
6. **P0-10 (`packages/harness/src/agentix-tools/security.ts:108`, `host/src/composition.ts`):**
   - Update `CEL_TOOL_CALL_RE` in `security.ts:108` to `/\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g` (catching `p . arena_status({})` whitespace/newline tricks!).
   - Enforce `inspectStrategyForDeniedTools(strategy, installedManifests)` inside `host/src/composition.ts` in ALL FOUR gates: `checkStrategyFile` (append refusal + `passed: false`), `commitStudioDraft`, `saveStrategy`, and `deployStrategyToPaperOrb`!
7. **P1-4 (`packages/harness/src/durable/runner.ts`, `host/src/agent-harness-service.ts:960-973`):**
   - Add non-destructive `runner.shutdown()` that aborts in-memory `AbortController`s and clears timers **without** setting `abortRequested = true` or marking submissions `"unanswered"` in SQLite (so `bootRecover()` resumes them cleanly after restart!). Call `runner.shutdown()` in `agentHarness.stop()` instead of `runner.abort(...)`!
8. **P1-5 (`packages/harness/src/durable/runner.ts:347-368, 705-716`):**
   - In `bootRecover()`, when a `waiting` run has all tool tasks already `terminal`, call `applyPostToolsBoundary(...)` before flipping `runTask.status = "pending"`.
   - In idle `submit()`, drain any previously kept `onAbort: "keep"` queued submissions in `orderSeq` order together with the new submission.
9. **P1-6 (`packages/harness/src/durable/runner.ts:1044, 1060, 1850`):**
   - Pass an `AbortController` registered in `this.abortControllers` to auto-compaction and catch transient compaction errors gracefully (log & continue turn rather than permanently faulting the run).
   - Wrap `checkSleep(...)` in `try/catch` so invalid sleep arguments settle cleanly as a tool error result instead of crashing the worker loop.
10. **P1-7 (`packages/harness/src/durable/runner.ts`, `host/src/agent-harness-store.ts:276-286`):**
    - Verify `scope` matches in `ensureConversation(key, scope)` (throw `ScopeMismatchError` / error if key exists with a different scope).
    - Check `workspaceId` and `principalId` in `assertScopeMatches`.
    - Persist `runId` on `SubmissionRecord` (`0006-agent-harness.ts` `run_id TEXT` column) so deduplicated `submit()` returns the original `submission.runId`.
    - Do not write an empty `scout.said` journal row when an LLM returns `text === ""` with 0 tool calls.
    - Include `runId` on the emitted `{ type: "idle", conversationId, runId }` event!
11. **P1-8 & P1-9 (`packages/harness/src/graph.ts`, `host/src/composition.ts:2348`):**
    - Gate `patchStrategyFromNodeEdit`'s legacy rebuild branch (`graph.ts:779`) strictly on `isLosslessFlowSubset(cloned)` (never corrupt arbitrary custom strategies into RSI-14 specs!).
    - In `host/src/composition.ts` `runSweep`, clone `strategyForReplay` and set `inputs[paramKey].default = val` directly without calling `patchStrategyFromNodeEdit`!
    - Fix `intervalMatch` (`graph.ts:471`) to support `[smhdw]` seconds, and ensure `strategyToVisualGraph` verifies entry-before-exit order and only displays `order_usd`/`stop_loss_pct`/`take_profit_pct` inputs actually referenced by the tree.
12. **P1-12, P1-13, P1-14, P1-17, P1-18, P2-1, P2-5 (`host/src/`):**
    - **P1-12:** Use explicit `targetSector` / `scope.sectorId` (never mutable closure `sectorId`) in `commitStudioDraft` SSE, `replayKey`, `runStudioBacktest`, and `runStudioSweep`.
    - **P1-13:** Standardize preferences `notes` as `string[]` everywhere (`composition.ts` `getAgentPreferences`/`putAgentPreferences` + `agent-harness-service.ts` `getPreferences`/`updatePreferences`, gracefully accepting `string` or `string[]` on PUT without wiping existing notes!) and emit SSE `{ type: "preferences.updated", sectorId, preferences }` on update.
    - **P1-14:** Key `explainStudioTrade` conversations uniquely (`explain:${randomUUID()}` or reportHash + fillId) so different strategies' `fill-1` never collide.
    - **P1-17 (`host/src/infrastructure/config.ts`, `host/src/composition.ts:376-385`):** Match `packages/harness/src/model.ts` env precedence: support `AGENTIX_MODEL_URL` + `AGENTIX_MODEL_KEY` without requiring `AGENTIX_MODEL` (default model id when URL is set), support `OPENAI_BASE_URL` + `OPENAI_API_KEY`, and allow keyless local OpenAI-compatible endpoints (`apiKey` optional when custom `baseURL` is configured!).
    - **P1-18 & P2-5 (`host/src/composition.ts`):** Pass `unsupplied: unsuppliedConnectionsFromRooms(JSON.stringify(strategy), new Set([suppliedBarRoom]), assets)` in `makeReplayBatch`; run structural `preflightStrategyReplay` + `checkStrategyFile` BEFORE network fetches (`resolvePoolViaWorkerd`/`fetchBarsViaWorkerd`) and pass the orb's `supportedIntervals`; backfill `sweep` cleanly on cached rows.
    - **P2-1 (`host/src/api/server.ts:93`):** Add `PATCH` to CORS `Access-Control-Allow-Methods`.

- [x] **M1 [STOP] — Complete All Backend Fixes & Red-Then-Green Regression Tests**
  - Add targeted regression tests in `packages/harness/tests/`, `host/tests/agent-harness-store.test.ts`, `host/tests/draft-revisions.test.ts`, and `host/tests/agent-harness-e2e.test.ts` reproducing EVERY P0-5..P0-10 and key P1s (microtask lost-wakeup, cross-sector `operationId` isolation, 8-tool-call deterministic ordering, mid-tool abort zero receipt & zero `agent.read`, closed-mission zero tools/zero `agent_docs` mutation, real SQLite `read_mission` + `<mission_state>` prompt rendering, host-level Propstream denial + `p . arena_status({})`, non-destructive `shutdown()` + `bootRecover()`, preferences `notes: string[]` preservation, `in_test: "pass"` `unsupplied` replay, `patchStrategyFromNodeEdit` custom strategy preservation).
  - **Verify (log to `/tmp/claude-501/w3-precommit-m1.log`):**
    - `(cd packages/harness && bun run check && bun test)`
    - `(cd host && bun run check && bun test)`
  - **STOP and report back to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) via `t3_thread_send`.**

### M2 [STOP] — Frontend Fixes (`app/src/`)

- [x] **M2 [STOP] — Fix P1-10, P1-11, P1-15, P1-16, P2-2, P2-3 in `app/src/`**
  - **P1-10 (`app/src/App.tsx`):**
    - When `replay(..., cachedOnly = true)` runs on open/patch, do NOT automatically trigger `api.sweep(body)` when a cached replay lacks a `sweep` array.
    - Make `onChangeDays` check cached replay only (`cachedOnly = true`) unless `agentPrefs.autoBacktestOnEdit === true` (user clicks Backtest to run a fresh replay!).
    - Subscribe to SSE `preferences.updated` in `App.tsx` so `agentPrefs` refreshes immediately after `remember_preference`!
  - **P1-11 (`app/src/components/JsonEditor.tsx`, `app/src/App.tsx`):**
    - Make `onApply` return `Promise<boolean> | boolean | void` so `JsonEditor.apply()` ONLY clears dirty state (`setSyncedText(formatted)`) if `onApply` succeeds (on 409 conflict, keep the user's local edits visible and dirty rather than silently diverging!).
    - In `App.tsx`, track in-flight commit `operationId`s (or avoid optimistic `setStrategy(next)` before CAS response / revert on 409) so SSE `draft.updated` for our own commit does not trigger redundant `reloadDraftFromHost`.
  - **P1-15 (`app/src/lib/useAgentConversation.ts`, `app/src/components/ChatPanel.tsx`, `app/src/types.ts`):**
    - Guard `hydrate()` against clobbering newer SSE state: only overwrite `liveState`/`activeRunId` if `res.conversation.streamVersion >= lastAppliedVersionRef.current`, and merge `entries` by `id` without dropping newer SSE entries!
    - On `idle` event, clear `liveState.run` cleanly alongside `activeRunId` and trigger a **silent** re-hydration (do NOT flash `setLoading(true)`). Match `event.runId` emitted by backend.
    - In `ChatPanel.tsx`, await `onSend(t, mode)` and only clear `setText("")` on success so failed sends never lose the user's typed text!
  - **P1-16 (`app/src/components/MissionThread.tsx`, `app/src/components/Board.tsx`, `app/src/App.tsx`):**
    - Cut BOTH `MissionThread.tsx` AND `Board.tsx` mission chat submits over to non-blocking `useAgentConversation("mission", missionId)` (unlocking live streaming, Stop button, Steer/Follow-up while busy, and reconnect recovery — zero blocking `api.chatMission`!).
  - **P2-2 & P2-3 (`app/src/App.tsx`):**
    - Persist `draftId` in URL query param (`?draft=...`) so refreshing the page preserves the active draft & conversation.
    - Delete unused `askingName` state.
  - **Verify (log to `/tmp/claude-501/w3-precommit-m2.log`):**
    - `(cd app && bun run check && bun run build)`
    - `(cd host && bun run check && bun test)`
    - `(cd packages/harness && bun run check && bun test)`
  - **STOP and report back to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) via `t3_thread_send`.** No commits or pushes.
