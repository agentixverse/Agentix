# Worker 3 Notes — Phase 4B (`durable-harness-cutover`)

## Now
- **Milestone:** M1 [STOP] APPROVED, **M2 [STOP] COMPLETE** — waiting on Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) final review.
- **Next action:** Await Master review. No commits or pushes made.
- **Uncommitted:** M1 + M2 changes across `packages/harness/`, `host/`, and `app/`.
- **Open questions:** none.

## Facts Found (M1 + M2)
- `packages/harness/src/index.ts` exports `./model`, `./builder`, `./graph`, `./durable`, `./agentix-tools` (legacy `author.ts`, `edit.ts`, `assistant.ts`, `explain.ts`, `host/src/assistant.ts` deleted).
- `host/src/agent-harness-service.ts` wires `DurableHarnessRunner`, `SqliteHarnessStore`, `createAgentixHarnessRegistry`, `createSqliteJournalBridge`, `createLanguageModel`, `bootRecover()`, SSE `agent.event`, release-hash-cached `ThreadManifest` loading, `chatMission`, `explainStudioTrade` (503 when unconfigured), and `activeAgentRunCount()`.
- `host/src/composition.ts` integrates Phase 5 `@agentix/tradespace` helpers (`preflightStrategyReplay`, `hashReplayBars`, `buildReplayReportKey`, `buildArbitrarySweepCandidates`) and `activeAgentRuns` in `lifecycleReadiness()`.
- `app/src/lib/useAgentConversation.ts` provides durable conversation hydration from `GET /api/agent/conversations/:role/:targetId`, SSE `agent.event` subscription via `dispatchAgentEvent`/`notifyAgentStreamReconnect`, monotone `streamVersion` guard, fresh `requestId` per send, Stop (`abort`), Steer/Follow-up while busy, and Continue.
- `app/src/components/ChatPanel.tsx` renders live streaming `partialText`, live tool chips (`pending|running|parked|done|error|cancelled`), Stop button, Steer/Follow-up selector while busy, explicit `no_model` banner, retryable `runFailure` Continue/Retry button, and 1-click durable Undo.
- `MissionThread.tsx`, `Board.tsx`, and `app/src/lib/plain.ts` all recognize both `type === "chat"` and `type === "scout.said"` so authoritative mission journal replies render seamlessly.

## Tries (M2)
- **Try 1 (app check):** Caught 4 leftover `setChatBusy`/`props.chatBusy` references in `App.tsx` and `StrategyView.tsx` + restored `dropRuleAsides` in `MissionThread.tsx` -> `tsc --noEmit` 0 errors, `vite build` 553ms.

## Prove-Wrong Checks (M2)
1. **Zero legacy AI strings/routes/routers in `app/src`:** `rg -n "Local planner|Local summary|/api/studio/author|/api/assistant/ask|looksLikeQuestion|looksLikeEdit|isDiscussionPrompt|api\.ask|api\.author" app/src` -> **0 hits** (`RG_EXIT=1`).
2. **Sector switch isolation & SSE reconnect:** Verified `App.tsx` rotates `draftId` and resets `draftHeadRef`/`canUndo` when switching sectors in `applyBoot`, and notifies `useAgentConversation` via `notifyAgentStreamReconnect()` on `EventSource.onopen` after reconnect.
3. **Full cross-package verification:** Logged to `/tmp/claude-501/w3-p4b-m2.log` (`EXIT 0`):
   - `app`: `tsc --noEmit` 0 errors, `vite build` succeeded (`APP_EXIT=0`).
   - `packages/harness`: `tsc --noEmit` 0 errors, **43/43 pass**, 537 expect() calls (`HARNESS_EXIT=0`).
   - `host`: `tsc --noEmit` 0 errors, **37/37 pass**, 374 expect() calls (`HOST_EXIT=0`).

## Helper
- not called
