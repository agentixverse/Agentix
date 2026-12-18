# Worker 3 Notes — Phase 3 (`unified-draft-and-ui`)

## Now
- **Milestone:** M2 [STOP] — Complete and verified! Stopped at M2 [STOP], awaiting Master review.
- **Next action:** Wait for Master review / next assignment. Do NOT commit or push.
- **Uncommitted (M1 + M2):**
  - M1: `packages/harness/src/graph.ts`, `packages/harness/tests/graph.test.ts`, `packages/harness/tests/harness.test.ts`, `host/src/composition.ts`, `host/src/api/server.ts`, `host/tests/draft-revisions.test.ts` (plus Master's 1-line edit in `packages/harness/src/author.ts:65`)
  - M2: `app/src/types.ts`, `app/src/lib/blank.ts`, `app/src/api.ts`, `app/src/components/JsonEditor.tsx`, `app/src/components/StrategyView.tsx`, `app/src/App.tsx`
  - Docs/notes: `context/workers/tasks/unified-draft-and-ui.md`, `context/workers/notes/unified-draft-and-ui.md`

## Facts Found (M2)
- `app/src/components/StartDialog.tsx:60` — Only reads `graph.directions`. Passing fallback `{ strategyName: strategy.name, directions: strategy.directions ?? "", nodes: [], edges: [], blockToNodeId: {} }` in `App.tsx` allows deploying strategies with `graph === null` without modifying `StartDialog.tsx`.
- `app/src/components/StrategyView.tsx:146-150` — Previously had a `useEffect` that auto-ran `onEnsureReplay()` whenever `page === "backtest" && rulesReady && !backtest`, causing edits on Backtest tab to fire unrequested fresh backtests. Removed; kept explicit click (`runBacktestStep` and `BacktestView`'s button).
- `app/src/App.tsx:215-236` — Previously auto-fired fresh `api.backtest` for running strategies on Home even without explicit user request. Now checks `savedReplay` only unless explicitly requested via `replayAsk` or `agentPrefs.autoBacktestOnEdit === true`.

## Prove-Wrong Checks (M2)
1. **Open-vs-first-edit CAS race:** `open()` starts `syncInitialDraftHead(...)` asynchronously; an immediate manual edit could have sent `expectedHead: null` and hit 409 before init settled. Fixed by storing `draftInitPromiseRef.current` and awaiting it at the start of `applyEdit`, `handlePatch`, `handleAsk`, and `handleUndo`.
2. **Home `savedReplay` re-query loop:** When `savedReplay` returns `null` for a running strategy (not explicitly asked), deleting `replays[name]` would have caused `useEffect` to re-fetch `savedReplay` repeatedly. Fixed with `checkedSavedReplays` ref (cleared on sector switch) and pruning `replayAsk` after processing.
3. **`JsonEditor` Apply formatting normalization:** When user typed unformatted valid JSON and clicked `Apply`, `syncedText` updated to formatted JSON while `v` kept unformatted whitespace, leaving the `"Changes not applied"` bar visible. Fixed by calling `setV(formatted)` alongside `setSyncedText(formatted)` on Apply.

## Verification
- M1 (`/tmp/claude-501/w3-p3-m1.log` + Master's verification): `packages/harness` 0 TS errors, 54/54 pass; `host` 0 TS errors, 15/15 pass.
- M2 (`/tmp/claude-501/w3-p3-m2.log`):
  - `cd app && bun run check && bun run build` → **EXIT 0** (0 TS errors, Vite built in 696ms).
  - `cd host && bun run check` → **EXIT 0** (0 TS errors).
  - `cd host && bun test tests/draft-revisions.test.ts` → **EXIT 0** (6 pass, 0 fail).

## Helper
not called
