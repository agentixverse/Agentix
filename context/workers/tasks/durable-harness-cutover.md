# Task Card: Phase 4B — Full Durable Harness Cutover & Legacy AI Retirement (`durable-harness-cutover`)

**Owner:** Worker 3
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Ready (M1 -> STOP -> M2 -> STOP)

## Objective
Complete the full migration of Agentix onto the new white-room Durable Agent Harness and retire all legacy preset/regex AI code:
1. **M1 [STOP] (Backend & Harness Cutover + Legacy Retirement):**
   - Export `agentix-tools` from `packages/harness/src/index.ts`.
   - Delete legacy AI modules (`packages/harness/src/{author,edit,assistant,explain}.ts`, `packages/harness/tests/{assistant,edit}.test.ts`, `host/src/assistant.ts`) and clean up `packages/harness/tests/harness.test.ts` (keep `model.ts` + `builder.ts` types/schema + `graph.ts` + `durable/**` + `agentix-tools/**`).
   - Implement `host/src/agent-harness-service.ts` wiring `DurableHarnessRunner`, `SqliteHarnessStore`, `createAgentixHarnessRegistry(ports)`, `createSqliteJournalBridge(db)`, `createLanguageModel(harnessModelConfig)`, `bootRecover()` on host open, and SSE `agent.event` emission.
   - Wire Phase 5's `@agentix/tradespace` studio helpers (`buildReplayReportKey`, `hashReplayBars`, `preflightStrategyReplay`, `buildArbitrarySweepCandidates`) into `host/src/composition.ts`, retiring the legacy 4-archetype `buildSweepCandidates(spec)`.
   - Replace legacy `/api/studio/author` and `/api/assistant/ask` in `host/src/api/server.ts` with durable conversation endpoints (`GET /api/agent/conversations/:role/:targetId`, `POST /api/agent/conversations/:role/:targetId/submit`, `POST /api/agent/conversations/:role/:targetId/abort`), and route `POST /api/missions/:id/chat` and `POST /api/studio/explain` through `DurableHarnessRunner`.
2. **M2 [STOP] (Frontend Cutover of All 4 AI Surfaces):**
   - Cut over `BuildHome`, `StrategyView`/`ChatPanel`, BOTH mission chat senders (`MissionThread` + `Board`), workspace/sector assistant, and `explainStudioTrade` onto the durable harness API + SSE `agent.event` streaming.
   - Upgrade `ChatPanel.tsx` with live streaming partial text, live tool execution chips (`pending|running|done|error`), Stop (abort) button, Steer/Follow-up input while busy, Continue/Retry on `runFailure`, explicit unconfigured-model notice (zero silent fake "Local planner" fallback!), and 1-click durable Undo.
   - Remove all legacy client regex routers (`looksLikeQuestion` / `looksLikeEdit` / `authorStrategy` / `api.ask`) from `app/src/`.

## Required Reading (Read First)
- `packages/harness/src/durable/{types,runner,registry,compaction,index}.ts`
- `packages/harness/src/agentix-tools/{ports,security,tools,prompts,index}.ts`
- `packages/tradespace/src/strategy/studio/studio-helpers.ts`
- `host/src/agent-harness-store.ts`
- `host/src/composition.ts` & `host/src/api/server.ts`
- `app/src/api.ts`, `app/src/types.ts`, `app/src/App.tsx`, `app/src/components/{BuildHome,StrategyView,ChatPanel,MissionThread,Board,BacktestView}.tsx`

## Allowed Files
- `packages/harness/src/index.ts`, `packages/harness/src/builder.ts` (if trimming dead preset helpers only — keep `AgentixStrategyFile`, `AgentixNode`, `CheckStrategyResult` types intact!)
- Delete: `packages/harness/src/{author,edit,assistant,explain}.ts`, `packages/harness/tests/{assistant,edit}.test.ts`, `host/src/assistant.ts`
- Update: `packages/harness/tests/harness.test.ts`
- `host/src/agent-harness-service.ts` (new)
- `host/src/composition.ts`, `host/src/api/server.ts`
- `host/tests/agent-harness-e2e.test.ts` (new)
- `app/src/types.ts`, `app/src/api.ts`, `app/src/lib/useAgentConversation.ts` (new), `app/src/App.tsx`
- `app/src/components/{BuildHome,StrategyView,ChatPanel,MissionThread,Board,BacktestView}.tsx` (and any assistant drawer/panel component in `app/src/components/` that called `api.ask`)
- `context/workers/notes/durable-harness-cutover.md`, `context/workers/tasks/durable-harness-cutover.md`
- **DO NOT touch** `deploy/**`, `packages/demo-provisioner/**`, or `packages/tradespace/**`.

## Invariants & Engineering Rules
1. **Zero silent fake fallbacks**: When `harnessModelConfig === null`, `DurableHarnessRunner` surfaces explicit `runFailure.reason === "no_model"` (and `/api/studio/explain` returns clear 503/error JSON `{ error: "No language model configured..." }`). NEVER silently fall back to hardcoded 4-archetype templates or fake canned explanations!
2. **Real concrete `AgentixDomainPorts` in `host/src/agent-harness-service.ts`**:
   - `inspectWorkspace`: real orbs, deployments, installed threads, sector name/mode from `db`.
   - `listThreadManifests`: real installed thread manifests from `thread_registry`.
   - `getIndicatorManifest`: cached parse of installed `indicators` manifest (parsed ONCE per release hash, never re-parsed per tool call!).
   - `resolveMarket`: calls `resolvePoolViaWorkerd` / installed market thread.
   - `readDraft` / `validateDraft` / `commitDraft`: directly uses the unified host `getStudioDraftState` / `checkStrategyFile` / `commitStudioDraft` so AI edits and manual edits share ONE CAS revision chain + SSE `draft.updated`!
   - `runBacktest` / `runSweep`: calls `runStudioBacktest` / `runStudioSweep` (using Phase 5's `preflightStrategyReplay`, `buildReplayReportKey` + `hashReplayBars`, and `buildArbitrarySweepCandidates`!).
   - `queryJournal` / `readMission`: reads real `journal` & `missions` scoped to `scope.sectorId`, respecting closed-mission rules cleanly.
   - `getPreferences` / `updatePreferences`: reads/writes scoped `agent_docs` preference doc (`autoBacktestOnEdit`, `notes`).
3. **Host boot recovery & lifecycle readiness**:
   - Call `await agentHarness.bootRecover()` inside `host.open()`!
   - Include active agent runs (`agent_tasks` with `status != 'terminal'`) in `host.lifecycleReadiness()` (`activeAgentRuns` count; blocks `safeToPause` while a live chat/draft run is streaming so Modal NEVER pauses mid-generation!).
4. **Live SSE streaming & monotone `streamVersion`**:
   - Emit `{ type: "agent.event", event }` on the host SSE stream for every `HarnessEvent` (`live`, `entry`, `submission`, `sleeping`, `idle`).
   - In `app/src/lib/useAgentConversation.ts`, drop any incoming `live` event whose `streamVersion` is `<= lastAppliedVersion`, hydrate cleanly from `GET /api/agent/conversations/:role/:targetId` on mount/reconnect, and pass a stable `requestId` per user send.
5. **All 4 AI surfaces cut over cleanly**:
   - Surface 1: `BuildHome` prompt -> creates a new studio draft, opens `StrategyView` immediately, and submits the prompt to `role: "studio"` conversation so the user watches the agent inspect indicators/markets, commit the draft live onto the canvas, and stream its explanation.
   - Surface 2: `StrategyView` + `ChatPanel` -> full durable `role: "studio"` conversation with live partial streaming, tool chips, Stop (`abort`), Steer/Follow-up when busy, Continue on `runFailure`, and 1-click durable Undo.
   - Surface 3: BOTH `MissionThread.tsx` AND `Board.tsx` -> durable `role: "mission"` conversation (`targetId: String(missionId)`), preserving authoritative `journal` rendering + live streaming indicator + closed-mission text-only behavior.
   - Surface 4: Workspace/Sector assistant + `explainStudioTrade` -> durable `role: "sector"` / durable `/api/studio/explain` (zero legacy `api.ask` or `explain.ts`!).
6. **Zero `Bun.sleep` in tests, zero silent catches, zero commits/pushes.**

## Milestones

- [x] **M1 [STOP] — Host Durable Harness Wiring, Phase 5 Studio Helpers Integration & Legacy Backend Retirement**
  - Export `./agentix-tools` from `packages/harness/src/index.ts`; delete `packages/harness/src/{author,edit,assistant,explain}.ts`, `packages/harness/tests/{assistant,edit}.test.ts`, and `host/src/assistant.ts`; update `packages/harness/tests/harness.test.ts`.
  - Implement `host/src/agent-harness-service.ts` (real `AgentixDomainPorts` + `DurableHarnessRunner` + `bootRecover()` + injectable `modelOverride` for deterministic testing).
  - Wire into `host/src/composition.ts` & `host/src/api/server.ts`:
    - `GET /api/agent/conversations/:role/:targetId`
    - `POST /api/agent/conversations/:role/:targetId/submit`
    - `POST /api/agent/conversations/:role/:targetId/abort`
    - Route `POST /api/missions/:id/chat` and `POST /api/studio/explain` through `DurableHarnessRunner`.
    - Remove `/api/studio/author` and `/api/assistant/ask`.
    - Wire `buildReplayReportKey`, `hashReplayBars`, `preflightStrategyReplay`, and `buildArbitrarySweepCandidates` from `@agentix/tradespace` into `studioReplay`/`replayKey`/`runStudioSweep`.
    - Include active agent runs in `lifecycleReadiness()`.
  - Write red-then-green end-to-end host tests in `host/tests/agent-harness-e2e.test.ts` (using injectable mock `LanguageModel` on `createHost`):
    1. Studio submit -> agent calls `search_indicators` + `set_draft` -> emits SSE `agent.event` + `draft.updated` -> `GET /api/studio/drafts/:id/state` shows committed revision -> `POST /undo` restores previous draft.
    2. `no_model` configuration surfaces explicit `runFailure.reason === "no_model"` (never silent template fallback).
    3. `POST /api/agent/conversations/:role/:targetId/abort` cancels active run and rejects late commits.
    4. `POST /api/missions/:id/chat` records `chat` + `scout.said` in authoritative `journal` and refuses `agent.read` on closed missions.
    5. `lifecycleReadiness()` reports `safeToPause: false` while an agent run is active and `true` once idle.
  - **Verify (log to `/tmp/claude-501/w3-p4b-m1.log`):**
    - `(cd packages/harness && bun run check && bun test)`
    - `(cd host && bun run check && bun test)`
    - Confirm zero references to `authorStrategy`, `answerQuestion`, `explainTrade`, or `buildSweepCandidates` remain in `packages/harness/src` and `host/src`.
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**

- [x] **M2 [STOP] — Frontend Cutover of All 4 AI Surfaces (`app/`)**
  - Update `app/src/types.ts` and `app/src/api.ts` (remove `authorStrategy` & `api.ask`; add durable conversation API + SSE `agent.event` types).
  - Create `app/src/lib/useAgentConversation.ts` (monotone `streamVersion`, live partial text, tool chips, Stop/Steer/Follow-up/Continue, reconnect hydration).
  - Upgrade `app/src/components/ChatPanel.tsx` with streaming partial message, tool call chips (`pending|running|done|error`), Stop button, Steer/Follow-up while busy, Continue/Retry on `runFailure`, explicit unconfigured-model banner, and durable Undo button.
  - Cut over `BuildHome.tsx`, `StrategyView.tsx`, `App.tsx` (delete client regex routers!), `MissionThread.tsx`, `Board.tsx`, and `BacktestView.tsx` (trade explain) onto the durable harness.
  - **Verify (log to `/tmp/claude-501/w3-p4b-m2.log`):**
    - `(cd app && bun run check && bun run build)`
    - `(cd host && bun run check && bun test)`
    - `(cd packages/harness && bun run check && bun test)`
    - Grep `app/src` for `Local planner`, `Local summary`, `/api/studio/author`, `/api/assistant/ask` -> **0 hits**.
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
