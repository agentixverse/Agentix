# Task Card: Phase 4A — Agentix Domain Tools, Prompt Sections & Security Allowlist (`agentix-domain-tools`)

**Owner:** Worker 4
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Dispatched (M1 -> STOP)

## Objective
Build the pure, dependency-inverted Agentix domain toolset, prompt sections, cached 237-indicator search, verified `agentix: 2` Composer reference, and positive security allowlist in `packages/harness/src/agentix-tools/` — ready for host wiring in Phase 4B and 100% file-disjoint from Worker 3's Phase 3 work.

## Required Reading (Read First)
- `context/reports/astra-durable-harness-audit.md` (§5 Security & Tool Boundary, §6 Harness Contracts)
- `packages/harness/src/durable/types.ts` & `packages/harness/src/durable/registry.ts` & `packages/harness/src/durable/runner.ts`
- `threads/indicators/agx.json` (inspect schema structure of the first ~80 lines ONLY — it is 277 KB; do NOT dump the full file!)
- `threads/propstream/agx.json` (inspect declared panel tools to verify exact names we deny!)
- `templates/` (inspect 2–3 real `agentix: 2` JSON templates in `templates/` to verify exact `agentix: 2` syntax, node kinds, CEL expressions, `uses`, `inputs`, `rooms`, `explore`).

## Allowed Files (STRICTLY DISJOINT FROM WORKER 3!)
- `packages/harness/src/agentix-tools/ports.ts` (new)
- `packages/harness/src/agentix-tools/security.ts` (new)
- `packages/harness/src/agentix-tools/composer-ref.ts` (new)
- `packages/harness/src/agentix-tools/indicators.ts` (new)
- `packages/harness/src/agentix-tools/tools.ts` (new)
- `packages/harness/src/agentix-tools/prompts.ts` (new)
- `packages/harness/src/agentix-tools/index.ts` (new)
- `packages/harness/tests/agentix-tools/agentix-tools.test.ts` (new)
- `context/workers/notes/agentix-domain-tools.md`, `context/workers/tasks/agentix-domain-tools.md`
- **DO NOT touch** `packages/harness/src/index.ts`, `packages/harness/src/graph.ts`, `packages/harness/src/durable/**`, `host/**`, `app/**`, `packages/tradespace/**`, or legacy `author.ts`/`edit.ts`/`assistant.ts`.

## Invariants & Engineering Rules
1. **Zero `bun:sqlite`, zero `host/` imports, zero raw `bash`/filesystem tools**: `packages/harness/src/agentix-tools/` MUST remain 100% pure TypeScript depending only on `../durable/*` and `zod` (and `node:crypto` if needed).
2. **Explicit Security Allowlist & Propstream Panel Tool Denial (`security.ts`)**:
   - Inspect `threads/propstream/agx.json` to get the exact names of all Propstream panel/stateful tools (e.g. `arena_status`, `arena_claim`, etc.).
   - Implement `inspectStrategyForDeniedTools(strategy, installedThreadManifests)` and `filterAllowedThreadTools(threadName, manifest)`:
     - Explicitly DENY all Propstream panel/stateful tools from being listed by `list_thread_capabilities` AND reject any `set_draft` / `validate_draft` strategy whose tree calls a denied panel tool (even if static `composerCheck` would otherwise pass it!).
     - Never register any `deploy`, `policy`, `kill_switch`, `secrets`, `bash`, or filesystem tool in `createAgentixHarnessRegistry`.
3. **237-Indicator Indexed Search (`indicators.ts`)**:
   - Build a lightweight, deterministic in-memory search index over `indicators/agx.json`'s `tools` map (name, description, parameter names, category keywords).
   - `search_indicators({ query, limit })` returns at most `limit` (default 10, max 20) compact `{ name, description, requiredParams }` summaries — NEVER dumps the 277 KB manifest!
   - `describe_indicator({ names })` returns exact schema, defaults, min/max, and lookback notes for 1–5 requested indicator names (unknown names return structured `notFound` list + closest suggestions).
4. **Full Typed Toolset (`tools.ts`)**:
   - Every tool uses Zod `inputSchema`, explicit `roles: AgentRole[]`, explicit `replay: "safe" | "unsafe"`, and returns 3-channel `ToolResult` (`output` compact text for model, `structuredOutput` for hooks, `details` for UI chips).
   - **Read-only (`replay: "safe"`):**
     - `inspect_workspace` (`["studio", "mission", "sector"]`)
     - `list_thread_capabilities` (`["studio", "sector"]` — filters denied panel tools)
     - `search_indicators` (`["studio"]`)
     - `describe_indicator` (`["studio"]`)
     - `resolve_market` (`["studio", "sector"]`)
     - `get_composer_reference` (`["studio"]`)
     - `read_draft` (`["studio"]`)
     - `query_journal` (`["studio", "mission", "sector"]`)
     - `read_mission` (`["studio", "mission", "sector"]`)
     - `validate_draft` (`["studio"]` — checks denied tools + `port.validateDraft`)
     - `run_backtest` (`["studio"]` — explicit backtest execution; NEVER auto-invoked by `set_draft` or `patch_draft_input`)
     - `run_sweep` (`["studio"]` — arbitrary numeric input sweep)
     - `remember_preference` (`["studio", "mission", "sector"]` — persists explicit user preference such as `autoBacktestOnEdit`, `notes`)
   - **Draft Mutating (`replay: "unsafe"`, atomic receipt + CAS):**
     - `set_draft` (`["studio"]`): accepts full `agentix: 2` strategy JSON + optional `expectedHead` + optional `summary`. Checks `inspectStrategyForDeniedTools` FIRST, then `port.validateDraft` (refuses commit if invalid unless `allowIncomplete: true`), then calls `port.commitDraft` with `operationId: ctx.operationId`, `sourceGroup: ctx.runId`, and `expectedHead` (defaulting to current `readDraft().revisionId` if omitted), commits `ctx.commitReceipt(...)` on success, and surfaces CAS conflicts cleanly so the model re-reads instead of clobbering!
     - `patch_draft_input` (`["studio"]`): surgical update to one or more declared `inputs.<key>.default` values on the current draft without altering the tree; checks bounds (`min`/`max`), validates via `port.validateDraft`, commits atomically via `port.commitDraft` with `operationId: ctx.operationId` + `sourceGroup: ctx.runId` + `ctx.commitReceipt(...)`.
5. **Composable Prompt Sections (`prompts.ts`)**:
   - Register clean role-scoped `PromptSection`s (`identity`, `studio_rules`, `mission_rules`, `sector_rules`, `workspace_context`, `user_preferences`, `draft_state`, `mission_state`).
   - Explicitly encode:
     - Backtest ONLY when the user asks OR `preferences.autoBacktestOnEdit === true`.
     - Never fabricate prices, fills, indicators, or capabilities; always inspect first.
     - Closed missions are strictly text-only over recorded journal history (no live tool calls).
     - Deployment to paper/live orbs is always user-initiated via the UI button — never claim to have deployed.
6. **Zero `Bun.sleep`, zero silent catches, zero commits/pushes.**

## Milestones

- [x] **M1 [STOP] — Full Pure `agentix-tools/` Module + Red-Then-Green Integration Tests with `DurableHarnessRunner`**
  - Implement `ports.ts`, `security.ts`, `composer-ref.ts`, `indicators.ts`, `tools.ts`, `prompts.ts`, `index.ts` under `packages/harness/src/agentix-tools/`.
  - Write comprehensive tests in `packages/harness/tests/agentix-tools/agentix-tools.test.ts` running against the REAL `DurableHarnessRunner` + `MockLanguageModelV4` + real `threads/indicators/agx.json` & `threads/propstream/agx.json`:
    1. Role scoping: `mission` and `sector` roles CANNOT see or invoke `set_draft`, `patch_draft_input`, `run_backtest`, or `run_sweep`; NO role has any `deploy`/`bash`/`policy` tool.
    2. Security: `list_thread_capabilities` hides Propstream's stateful panel tools, AND `set_draft` refuses a strategy calling a Propstream panel tool BEFORE calling `port.commitDraft` (even if `port.validateDraft` returns `ok: true`!).
    3. Indicator search against the REAL `threads/indicators/agx.json` (237 tools): `search_indicators({ query: "bollinger" })` and `search_indicators({ query: "rsi" })` return bounded compact hits (< 8 KB), and `describe_indicator({ names: ["rsi", "bbands"] })` returns exact parameter schemas without dumping the 277 KB manifest.
    4. End-to-end `DurableHarnessRunner` studio turn: model calls `search_indicators` -> `set_draft` (commits revision with `operationId`, `sourceGroup: runId`, receipt saved) -> returns final explanation; verify `run_backtest` was NOT called; verify CAS conflict returns a clear tool error without mutating; verify `patch_draft_input` updates ONLY the requested input default while preserving the tree byte-for-byte.
    5. `remember_preference` updates `autoBacktestOnEdit: true` and the next prompt render reflects it in `user_preferences` section!
    6. `mission` role on a closed mission: `query_journal` / `read_mission` + `JournalBridgePort` closed-mission guard prevents `agent.read` evidence writes.
  - **Verify (log to `/tmp/claude-501/w4-p4a-m1.log`):**
    - `(cd packages/harness && bun run check && bun test)`
    - Grep `packages/harness/src/agentix-tools` for `bun:sqlite` or `host/` -> 0 hits.
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
