# Task Card: Phase 3 — Unified Versioned Draft, Nullable Graph & UI Decoupling (`unified-draft-and-ui`)

**Owner:** Worker 3
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Dispatched (M1 -> STOP -> M2 -> STOP)

## Objective
Fix the reproduced P0 strategy representation bugs and unify manual + future AI draft mutations on one versioned host-owned CAS + Undo pipeline:
1. Eliminate fabricated `"Buy SOL"` visual graphs in `packages/harness/src/graph.ts` by making `strategyToVisualGraph()` return `VisualGraph | null` strictly for proven lossless 3-stage subsets (Tree + JSON become authoritative everywhere).
2. Wire `SqliteHarnessStore` into `host/src/composition.ts` + `host/src/api/server.ts` to expose ONE unified versioned draft commit/Undo + user-preference API (`draft_head_id` CAS, operation receipt dedup, grouped Undo, SSE `draft.updated`, and scoped `agent_docs` user preferences).
3. Decouple `app/` from non-null `graph`, give `blankStrategy()` a first-class incomplete draft state, fix `JsonEditor.tsx` unsaved-typing clobbering, route manual UI edits + Undo through the host revision/CAS endpoints, and stop unrequested automatic `studioReplay` firing on strategy open/edit (keep cached saved-replay lookup; only run a fresh backtest when clicked or when `autoBacktestOnEdit === true` in user preferences).

## Required Reading (Read First)
- `context/reports/astra-durable-harness-audit.md` (§2, §4, §6 — exact P0 reproductions for `graph.ts`, `blankStrategy`, `JsonEditor.tsx`, `App.tsx`, and Undo/CAS contract)
- `host/src/agent-harness-store.ts` (your M2 store with `commitDraftRevisionWithReceipt`, `undoDraftGroup`, `readUserPreference`, `writeUserPreference`)
- `packages/harness/src/graph.ts`
- `host/src/composition.ts` (strategy validation, check, patch, SSE, `createHost`) & `host/src/api/server.ts`
- `app/src/types.ts`, `app/src/lib/blank.ts`, `app/src/api.ts`, `app/src/components/JsonEditor.tsx`, `app/src/components/StrategyView.tsx`, `app/src/App.tsx`

## Allowed Files (STRICTLY DISJOINT FROM WORKER 4!)
- `packages/harness/src/graph.ts`, `packages/harness/src/index.ts`
- `packages/harness/tests/graph.test.ts` (new), `packages/harness/tests/harness.test.ts`
- `host/src/composition.ts`, `host/src/api/server.ts`
- `host/tests/draft-revisions.test.ts` (new)
- `app/src/types.ts`, `app/src/lib/blank.ts`, `app/src/api.ts`, `app/src/components/JsonEditor.tsx`, `app/src/components/StrategyView.tsx`, `app/src/App.tsx`
- `context/workers/notes/unified-draft-and-ui.md`, `context/workers/tasks/unified-draft-and-ui.md`
- **DO NOT touch** `packages/tradespace/**`, `deploy/**`, `packages/demo-provisioner/**`, or legacy AI files (`author.ts`, `edit.ts`, `assistant.ts` — those retire in Phase 4).

## Invariants & Engineering Rules
1. **Red-then-green tests**: reproduce Astra's P0 (`graph.ts` fabricating `"Buy SOL"` for a Composer-valid 9-kind tree with zero trades) BEFORE fixing `graph.ts`.
2. **Never fabricate a visual graph**: `strategyToVisualGraph(strategy, meta)` MUST return `VisualGraph | null`. Export `isLosslessFlowSubset(strategy): boolean`. Return `null` whenever a strategy has zero `main.trade` entry calls, multiple distinct entry trades, non-linear/multi-branch/data-only/9-kind trees that cannot be losslessly summarized into the 3-stage Signal -> Trigger -> Action flow, or incomplete drafts (`!strategy.tree?.children?.length`).
3. **One host-owned draft mutation + Undo path**: Manual edits (`onEdit`, `onPatch`, JSON apply) and future Phase 4 AI tools share `commitStudioDraft` and `undoStudioDraft` backed by `SqliteHarnessStore` (`commitDraftRevisionWithReceipt` + `undoDraftGroup`).
   - Every commit carries `expectedHead: string | null`, `operationId: string`, optional `sourceGroup: string | null`, and `strategy: AgentixStrategyFile`.
   - On CAS mismatch, return HTTP `409` with `{ error, currentHead, strategy, check, visualGraph }` so the UI can surface a clear conflict instead of silently clobbering.
   - Blank/incomplete drafts are first-class (`incomplete: true` on check result rather than crashing UI or pretending to be valid for deploy).
   - Emit SSE `{ type: "draft.updated", draftId, revisionId, sourceGroup }` after commit/undo.
4. **No clobbering unsaved edits in `JsonEditor.tsx`**: track whether the user has local unsaved text (`dirty`). When `value` prop changes while `dirty === true`, DO NOT overwrite `v`; instead display a non-destructive banner (`"Draft updated externally"` with `"Load latest"` and `"Keep mine"` buttons). Only sync `v` cleanly when not dirty, or on explicit Reset / Load latest / successful Apply.
5. **No unrequested backtests**: opening or editing a strategy may fetch an already-saved cached replay (`savedStudioReplay`), NEVER automatically execute a fresh `runStudioBacktest` unless the user clicks Backtest OR has opted into `autoBacktestOnEdit: true` via `/api/agent/preferences`.
6. **Zero silent catches, zero `Bun.sleep` in tests, zero commits/pushes.**

## Milestones

- [x] **M1 [STOP] — Nullable Lossless Graph + Host Unified Draft Revision / Undo / Preferences API**
  - Update `packages/harness/src/graph.ts` (and export `isLosslessFlowSubset` from `packages/harness/src/index.ts`):
    - `strategyToVisualGraph(...)` returns `VisualGraph | null`.
    - Never fabricate `"Buy SOL"` or fake action nodes when a tree has zero trades or falls outside the lossless 3-stage subset.
    - Keep `patchStrategyFromNodeEdit(...)` working cleanly (`visualGraph: VisualGraph | null`).
  - Wire `SqliteHarnessStore` in `host/src/composition.ts` + `host/src/api/server.ts`:
    - Ensure `visualGraph` is `VisualGraph | null` across all host responses (`studioReplay`, `checkStudioStrategy`, `patchStudioStrategy`, drafts, templates).
    - Add endpoints (authenticated like other `/api/*` routes):
      - `GET /api/studio/drafts/:draftId/state` — returns `{ draftId, conversationId, revisionId, strategy, check, incomplete, visualGraph, canUndo, revisionsCount }` (auto-ensures conversation scope `sectorId`, `role: "studio"`, `targetId: draftId`).
      - `POST /api/studio/drafts/:draftId/commit` — `{ expectedHead, operationId, sourceGroup?, strategy }` -> validates (or marks `incomplete: true` for unfinished drafts), commits via `SqliteHarnessStore.commitDraftRevisionWithReceipt`, returns `200 { deduplicated, revisionId, strategy, check, incomplete, visualGraph, canUndo }` or `409 { error, currentHead }`, emits SSE `draft.updated`.
      - `POST /api/studio/drafts/:draftId/undo` — `{ expectedHead, operationId }` -> calls `SqliteHarnessStore.undoDraftGroup`, returns `200 { deduplicated, revisionId, strategy, check, incomplete, visualGraph, canUndo }` or `409` / `400`, emits SSE `draft.updated`.
      - `GET /api/agent/preferences` & `PUT /api/agent/preferences` — reads/writes scoped `agent_docs` preference doc (`{ autoBacktestOnEdit: boolean, notes?: string }`, default `{ autoBacktestOnEdit: false }`).
  - **Red-then-green tests:**
    - `packages/harness/tests/graph.test.ts`: reproduce Astra's exact P0 (Composer-valid 9-kind tree with zero trades -> returns `null`, NOT `"Buy SOL"`), incomplete blank strategy -> `null`, valid linear 3-stage template -> returns valid `VisualGraph`.
    - `host/tests/draft-revisions.test.ts`: full HTTP round-trip testing `GET /state`, `POST /commit` (initial, dedup retry, CAS 409 conflict, incomplete blank draft), `POST /undo` (grouped undo + CAS 409 + nothing-to-undo 400), and `GET/PUT /api/agent/preferences` persistence.
  - **Verify (log to `/tmp/claude-501/w3-p3-m1.log`):**
    - `(cd packages/harness && bun run check && bun test)`
    - `(cd host && bun run check && bun test tests/draft-revisions.test.ts tests/agent-harness-store.test.ts tests/lifecycle-readiness.test.ts)`
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**

- [x] **M2 [STOP] — Frontend Decoupling (Nullable Graph, Authoritative Tree/JSON, Safe JsonEditor, Host Draft Revisions & No Auto-Replay)**
  - Update `app/src/types.ts`, `app/src/lib/blank.ts`, `app/src/api.ts`:
    - Make `visualGraph` / `graph` nullable (`VisualGraph | null`) everywhere.
    - Add typed API client methods for draft state/commit/undo and agent preferences.
    - Give `blankStrategy()` clean incomplete draft metadata/helper (`isIncompleteDraft`).
  - Update `app/src/components/JsonEditor.tsx`:
    - Fix external prop updates clobbering dirty user edits; show clear `"Updated externally"` notice with `"Load latest"` / `"Keep editing"` actions.
  - Update `app/src/components/StrategyView.tsx` & `app/src/App.tsx`:
    - Never gate strategy rendering on `graph !== null`!
    - Keep **Tree** and **JSON** always available; when `graph === null`, clearly indicate in Summary/Flow view that this strategy uses advanced/incomplete structure edited in Tree or JSON (and switch/default cleanly to Tree).
    - Wire manual edits (`onEdit`, `onPatch`, JSON apply) and `onUndo` to the host `/api/studio/drafts/:draftId/commit` and `/undo` endpoints with `expectedHead` + `operationId` (keeping `draftHeadId` synced via response & SSE `draft.updated`, surfacing 409 conflict cleanly with reload option).
    - Remove unrequested auto-backtesting on strategy load/edit (keep cached `savedStudioReplay` lookup; only fire fresh `runStudioBacktest` when the user clicks Backtest or when preference `autoBacktestOnEdit === true`).
  - **Verify (log to `/tmp/claude-501/w3-p3-m2.log`):**
    - `(cd app && bun run check && bun run build)`
    - `(cd host && bun run check && bun test tests/draft-revisions.test.ts)`
    - `(cd packages/harness && bun run check && bun test)`
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
