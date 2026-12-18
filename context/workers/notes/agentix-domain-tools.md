# Worker 4 Notes — Phase 4A (`agentix-domain-tools`)

## Now
- **Milestone:** M1 [STOP] — COMPLETE & VERIFIED. Waiting on Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) review.
- **Next action:** Wait at M1 [STOP] for Master's OK / next assignment.
- **Uncommitted:** New files under `packages/harness/src/agentix-tools/` and `packages/harness/tests/agentix-tools/agentix-tools.test.ts`, plus notes and ticked M1 box in task card. Zero disallowed files touched.
- **Open questions:** None.

## Facts found
- `packages/harness/src/durable/types.ts:1-430`: `AgentRole = "studio" | "mission" | "sector"`, `ToolDef`, `ToolExecuteContext` (`conversationId`, `runId`, `operationId`, `scope`, `commitReceipt?`), `PromptSection`, `JournalBridgePort`.
- `packages/harness/src/durable/registry.ts:1-57`: `HarnessRegistry` enforces positive allowlist on `getToolsForRole(role)` and `resolveTool(role, name)`.
- `packages/harness/src/durable/runner.ts:1630-1638,1718-1747`: `commitReceipt` saves `OperationReceipt` in storage tx; `journal.recordToolEvidence` returns `{ ok: false, reason: "mission_closed" }` to discard evidence on closed missions.
- `packages/harness/src/durable/prompt.ts:31-37`: calls `z.toJSONSchema(tool.inputSchema)` for tool fingerprinting.
- `threads/propstream/agx.json:68-957`: exact 5 Propstream panel/stateful tools (all non-pure): `arena_status`, `join_round`, `toggle_auto_renew`, `claim_winnings`, `pause_participation`.
- `threads/indicators/agx.json:1-80`: 237 pure TA-Lib indicators under `tools.<name>` (277 KB).
- `templates/{bonk-rsi-reversion,sol-ema-pullback,wif-dip-buyer}.json`: verified `agentix: 2` syntax, 9 node kinds, CEL expressions, `{ "cel": "..." }` in `call.input`, `rooms`, `inputs`, `explore`, and venue stop-loss protection pattern.

## Changed (M1)
- `packages/harness/src/agentix-tools/ports.ts`: Pure dependency-inverted `AgentixDomainPorts` and typed domain DTOs (zero `bun:sqlite`, zero host imports).
- `packages/harness/src/agentix-tools/security.ts`: `DENIED_THREAD_TOOLS` (all 5 Propstream panel tools), `STATEFUL_PANEL_THREADS`, `assertSafeRegistryToolName`, `filterAllowedThreadTools`, `inspectStrategyForDeniedTools` (walks both `call.tool` and CEL expressions across `if`/`values`/`state`/`input`, fails closed on trees exceeding 500 nodes / depth 16).
- `packages/harness/src/agentix-tools/composer-ref.ts`: Verified `agentix: 2` Composer specification reference (`getComposerReference(topic)`).
- `packages/harness/src/agentix-tools/indicators.ts`: Cached deterministic `IndicatorIndex` (`createIndicatorIndex`) over all 237 indicators with bounded `search` (max 20) and `describe` (1–5 names + suggestions).
- `packages/harness/src/agentix-tools/tools.ts`: All 15 role-scoped Zod v4 typed tools (13 `replay: "safe"`, 2 `replay: "unsafe"` atomic CAS + receipt tools `set_draft` and `patch_draft_input`).
- `packages/harness/src/agentix-tools/prompts.ts`: 8 composable role-scoped `PromptSection`s (`identity`, `studio_rules`, `mission_rules`, `sector_rules`, `workspace_context`, `user_preferences`, `draft_state`, `mission_state`).
- `packages/harness/src/agentix-tools/index.ts`: Barrel exports + `createAgentixHarnessRegistry(ports, options)`.
- `packages/harness/tests/agentix-tools/agentix-tools.test.ts`: 7 integration/unit tests against real `DurableHarnessRunner`, `MockLanguageModelV4`, real `threads/indicators/agx.json`, real `threads/propstream/agx.json`, and real `templates/bonk-rsi-reversion.json`.

## Evidence
- Red-first run: `/tmp/claude-501/w4-p4a-m1-red.log` — EXIT 1 (`Cannot find module '../../src/agentix-tools'`).
- Try 1: `/tmp/claude-501/w4-p4a-m1-try1.log` — EXIT 2 (`noUncheckedIndexedAccess` on `DENIED_THREAD_TOOLS.propstream`). Fixed with `as const satisfies Record<string, ReadonlySet<string>>`.
- Final verify: `/tmp/claude-501/w4-p4a-m1.log` — `(cd packages/harness && bun run check && bun test)` -> **61 pass, 0 fail, 712 expect() calls, 0 TS errors**, EXIT 0; `grep -rn "bun:sqlite\|host/" packages/harness/src/agentix-tools` -> **0 hits**.

## Prove-wrong checks
1. **Oversized/deeply nested tree bypass in `inspectStrategyForDeniedTools` & `allowIncomplete: true`:**
   - Found a real bug: `walkNode` originally returned silently when `depth > 16` or `visitedNodes > 500`, which would allow a strategy to hide `arena.join_round` at depth 17 and pass `ok: true`. Fixed `security.ts` to fail closed (record violation) when bounds are exceeded. Also verified `set_draft` with `allowIncomplete: true` still rejects denied panel tools before commit. Covered in test 7.
2. **`readDraft` contract from `PromptRenderContext` (no `conversationId`):**
   - `PromptRenderContext` only provides `scope` (with `scope.targetId`), not `conversationId`. Made `conversationId?: string` optional on `AgentixDomainPorts.readDraft(scope, conversationId?)` and updated `draft_state` section to pass `ctx.scope` clearly so Phase 4B host wiring handles both conversation-scoped and targetId-scoped reads cleanly.
3. **Indicator index caching & Zod v4 `z.toJSONSchema` compatibility:**
   - Verified `getIndicatorManifest()` is called only once across multiple `search_indicators` and `describe_indicator` calls (zero per-call re-indexing of the 277 KB manifest), and verified `z.toJSONSchema(tool.inputSchema)` succeeds on all 15 registered tools. Covered in test 7.

## Helper
not called
