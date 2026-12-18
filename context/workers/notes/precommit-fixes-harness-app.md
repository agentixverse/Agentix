# Notes: Pre-Commit Review Fixes — Track B (`precommit-fixes-harness-app`)

## Now
- **Milestone:** M1 [STOP] APPROVED & M2 [STOP] COMPLETE — waiting on Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) review.
- **Next action:** Stop and wait for Master review (no commits or pushes).
- **Uncommitted:** All M1 (`packages/harness/**`, `host/**`) and M2 (`app/src/**`) fixes & regression tests. Zero commits or pushes; zero edits outside Allowed Files.
- **Open questions:** None.

## Review Findings Verdict (M1 + M2)
All M1 and M2 findings confirmed and fixed:
- **M1 (Backend — Approved):** P0-5, P0-6, P0-7, P0-8, P0-9, P0-10, P1-4, P1-5, P1-6, P1-7, P1-8, P1-9, P1-12, P1-13, P1-14, P1-17, P1-18, P2-1, P2-5.
- **M2 (Frontend — Complete):**
  - **P1-10 (`app/src/App.tsx`, `app/src/types.ts`, `app/src/api.ts`):** Stopped `replay(..., cachedOnly = true)` from auto-triggering `api.sweep(body)`; changed `onChangeDays` to `cachedOnly = !agentPrefs.autoBacktestOnEdit`; subscribed to SSE `preferences.updated` in `App.tsx` and aligned `AgentPreferences.notes` to `string[]`.
  - **P1-11 (`app/src/components/JsonEditor.tsx`, `app/src/components/StrategyView.tsx`, `app/src/App.tsx`):** Updated `onApply`/`onEdit` to return `Promise<boolean | void> | boolean | void`; `JsonEditor.apply()` only clears dirty state when commit succeeds (on 409 conflict, preserves local edits visible & dirty); `App.tsx` `applyEdit` commits non-optimistically and tracks `inFlightCommitsRef` across `syncInitialDraftHead`, `applyEdit`, and `handlePatch` so self-triggered SSE `draft.updated` does not cause redundant reloads.
  - **P1-15 (`app/src/lib/useAgentConversation.ts`, `app/src/components/ChatPanel.tsx`, `app/src/types.ts`):** Guarded `hydrate()` with `res.conversation.streamVersion >= lastAppliedVersionRef.current` and merged `entries` by `id` without dropping newer SSE entries; cleared `liveState.run` + `liveState.generation` on `idle` event and triggered silent `hydrate(true)` (no loading flash); matched optional `runId?: string` on `idle` event; made `ChatPanel.send` await `onSend` and only clear `setText("")` on success.
  - **P1-16 (`app/src/components/MissionThread.tsx`, `app/src/components/Board.tsx`, `app/src/App.tsx`):** Cut BOTH `MissionThread.tsx` and `Board.tsx` mission chat over to non-blocking `useAgentConversation("mission", missionId)` with live streaming, tool chips, Stop (`abort`), Steer/Follow-up while busy, and Retry (`continueRun`) — zero remaining `api.chatMission` callers in `app/src/`.
  - **P2-2 & P2-3 (`app/src/App.tsx`):** Persisted `draftId` in URL query param (`?draft=...`) on `open` and `handleBuild` and restored it via `api.getDraftState(urlDraftId)` on reload; deleted unused `askingName` state.

## Prove-Wrong Checks (M2)
1. **Zero blocking `api.chatMission` callers left in `app/src/`:** Grepped `chatMission` across `app/src/` — only the unused helper declaration in `app/src/api.ts:387` remains; zero UI callers.
2. **All `commitDraft` paths guarded against self-SSE reload:** Grepped `commitDraft` across `app/src/` — all 3 call sites (`syncInitialDraftHead`, `applyEdit`, `handlePatch`) increment/decrement `inFlightCommitsRef` in `try/finally`.
3. **Canonical `AgentPreferences.notes: string[]` across TS build:** Updated `app/src/types.ts`, `app/src/api.ts`, and `app/src/App.tsx` and verified `cd app && bun run check && bun run build` compiles with 0 errors.

## Evidence
- **M1 Log:** `/tmp/claude-501/w3-precommit-m1.log` (`EXIT 0`)
- **M2 Log:** `/tmp/claude-501/w3-precommit-m2.log` (`EXIT 0`):
  - `(cd app && bun run check && bun run build)`: `tsc --noEmit` 0 errors; `vite build` succeeded in 636ms.
  - `(cd host && bun run check && bun test)`: `tsc --noEmit` 0 errors; **39 pass, 0 fail** (407 expect() calls, 6 files).
  - `(cd packages/harness && bun run check && bun test)`: `tsc --noEmit` 0 errors; **54 pass, 0 fail** (566 expect() calls, 6 files).

## Helper
Not called.
