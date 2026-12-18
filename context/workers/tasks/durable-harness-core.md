# Task Card: Phase 2 — Durable Agent Harness Core (Worker 3)

**Owner:** Worker 3 (`46ac19a1-f0ce-4b8b-bcde-1b877d4a8056`)  
**Manager:** Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`)  
**Handbook:** `context/workers/handbook.md` (NOTE: report to Master thread `d26fe141-4dbe-4882-82ef-9004bda956f7`, NOT the old Propstream manager ID!)  
**Notes file:** `context/workers/notes/durable-harness-core.md`

## Mandatory Reading Before Coding
1. `context/reports/agentix-durable-harness-research.md`
2. `context/reports/astra-durable-harness-audit.md` (§1, §2, §5, §7 — EVERY invariant there is binding!)
3. Reference implementation study (read-only): `/tmp/pi-durable-study/package/dist/harness/{generation,tool,inbox,submissions,compaction,prompt,parks,scheduler,live}.js` and `/tmp/pi-durable-study/package/dist/signals.js`
4. Existing Agentix files (read-only):
   - `packages/harness/package.json` & `packages/harness/src/model.ts`
   - `packages/tradespace/src/activity/journal.ts` & `packages/tradespace/src/ports.ts`
   - `packages/spec/runtime/journal.ts`
   - `host/src/infrastructure/database/connection.ts` & `host/src/infrastructure/database/migrations/{index,0001-core,0003-trading,0004-strategy,0005-replays}.ts`
   - `docs/reference/threads/rooms/journal.mdx` & `docs/reference/laws/state-machine.mdx` (Safety Rule S11)

## Allowed Files (STRICT — Worker 4 is running in parallel in the same repo!)
- `packages/harness/src/durable/**` (NEW)
- `packages/harness/tests/durable/**` (NEW)
- `packages/harness/src/index.ts` (additive exports ONLY — keep all existing exports intact until Phase 4!)
- `host/src/infrastructure/database/migrations/0006-agent-harness.ts` (NEW)
- `host/src/infrastructure/database/migrations/index.ts` (register migration `0006`)
- `host/src/agent-harness-store.ts` (NEW — concrete `bun:sqlite` implementation of the harness storage port)
- `host/tests/agent-harness-store.test.ts` (NEW)
- `context/workers/notes/durable-harness-core.md`
- `context/workers/tasks/durable-harness-core.md` (tick checkboxes ONLY)

**FORBIDDEN:** Do NOT edit `deploy/**`, `packages/demo-provisioner/**`, `app/**`, `host/src/api/server.ts`, `host/src/composition.ts`, or legacy `packages/harness/src/{assistant,author,edit,builder,graph,explain}.ts`. Do NOT run `bun install`, `git commit`, `git push`, or Rust builds.

## Hard Architectural Invariants (from Astra Audit)
1. **Pure harness / host-owned SQLite:** `packages/harness/src/durable/` MUST have ZERO `bun:sqlite` imports — define clean synchronous/transactional port interfaces (`HarnessStoragePort`, `JournalBridgePort`, `EventSink`) implemented concretely in `host/src/agent-harness-store.ts`.
2. **Vercel AI SDK only:** Use `ai@7.0.177` (`streamText`) + `@ai-sdk/openai-compatible@3.0.93` already in `packages/harness/package.json`. Use `streamText`'s `stream` (NOT `textStream` which drops errors, NOT deprecated `fullStream`). Always pass `maxRetries: 0` + explicit `abortSignal` so our durable runner is the sole owner of retry accounting and timeouts. Never execute partial/malformed tool call JSON.
3. **One authoritative record (Journal law):** Never duplicate mission user/agent text into an independent editable transcript. Store operational checkpoints, submissions, tasks, system/tool fingerprints, compaction boundaries, and draft revisions in `agent_*` tables, and project conversation text/evidence via the journal bridge (`chat`, `scout.said`, `agent.read`). Enforce the closed-mission rule: if a mission is closed (or closes mid-read), `agent.read` MUST be refused and evidence discarded before reaching the model.
4. **Operation receipts + CAS for mutations:** Local mutations (like draft edits) are NOT blindly `replay: "safe"` — commit `{ operationId, expectedRevision, receipt }` atomically with the mutation so a crash after commit returns the stored receipt instead of mutating twice.
5. **Explicit `runFailure`, NEVER silent fallback:** Surface `no_model | model_error | turn_limit | aborted | interrupted | restart_limit | faulted | nothing_to_answer` with sanitized diagnostic detail (never leak API keys, headers, or raw auth tokens).
6. **Non-resetting budgets & crash-loop breaker:** `maxTurns` and `restartLimit` count across attempts and `onYield` continuations; identical state / partial deltas never reset `restarts`.
7. **Safety Rule S11:** Distinguish chat/draft runs (which resume cleanly after restart) from pre-restart live strategy judgment asks (which fail closed after restart).
8. **Zero `as <Type>` casts where avoidable** — keep strict TypeScript (`bun run check` 0 errors) and zero unhandled rejections.

## Milestones

- [x] **M1 [STOP] — Pure Durable Harness Core (`packages/harness/src/durable/`)**
  - Implement clean white-room modules in `packages/harness/src/durable/`:
    - `types.ts`: `ConversationRecord`, `SubmissionRecord`, `TaskRecord`, `EntryRecord`, `LiveState`, `ToolSlot`, `RunFailure`, `DraftRevision`, `UserPreferenceDoc`, `HarnessStoragePort`, `ToolDef`, `HookDef`, `PromptSection`.
    - `truncate.ts`: Bounded line/byte tool output truncation (head/tail + truncation notice).
    - `signals.ts` & `parks.ts`: Exact signal delivery state machine (`delivered | duplicate | invalid | closed | not_found`), early signal delivery, one-wait-per-key consumption, deadline expiry (`until`), Zod payload validation, `isPark`/`parkError` validation, and `cancel()` hook support.
    - `prompt.ts`: Composable prompt sections + positional diff (only emit system update when sections or offered tools actually change).
    - `compaction.ts`: `selectCut` (NEVER splits an assistant tool-call from its tool-results, never splits a user entry from an outstanding result), stale-head rejection, summary entry creation.
    - `registry.ts`: Role-scoped tool/section/hook registry (`studio`, `mission`, `sector`) with positive allowlist enforcement on BOTH declaration and invocation.
    - `runner.ts`: Sequential per-conversation durable runner + single-process scheduler:
      - Idempotent `submit({ requestId, payload, mode: "input" | "steer" | "followUp" | "continue" })` with canonical payload digest conflict check (`409`).
      - Generation loop (`prepare → streamText → tool round → next turn → finish`) with `maxTurns`, retry backoff, `restartLimit`, and `beforeTool`/`afterTool`/`onYield` hooks.
      - Tool execution with durable intent commit before `execute()`, operation-receipt lookup on recovery, `replay: "safe" | "unsafe"` enforcement, and 3-channel result (`output` for model, `structuredOutput` for hooks, `details` for UI).
      - Monotone `streamVersion` + throttled partial-delta callback (drains/invalidates pending throttle before final settlement so stale deltas never regress final state).
      - Clean `abort(runId)` (persists cancellation + fences epoch BEFORE signalling abort controller; withdraws queued inputs; rejects late commits).
      - `bootRecover()` scanning all live statuses (`pending`, `running`, `waiting`, `sleeping`, `cancelling`), reconciling finished tool rounds, enforcing `restartLimit`, re-arming nearest sleep/deadline timer.
    - `index.ts`: Export clean public surface and re-export from `packages/harness/src/index.ts`.
  - **Red-then-green tests (`packages/harness/tests/durable/`):**
    - Use a deterministic fake Vercel `LanguageModel` + in-memory `HarnessStoragePort` covering:
      1. Parallel submissions with identical `requestId` (dedup) and changed payload (conflict).
      2. Multi-round tool calling (`streamText` `.stream` with tool calls + results + final text + usage tracking).
      3. Mid-stream crash recovery, retry backoff, and `restartLimit` termination.
      4. Tool recovery: `replay: "safe"` reruns, `replay: "unsafe"` settles `interrupted`, operation receipt prevents duplicate local mutation.
      5. `abort(runId)` mid-stream and mid-tool rejects late commits and withdraws queued inputs.
      6. Busy conversation `steer` (lands after current tool round) vs `followUp` (lands after final answer) vs `continue` (only when idle & answerable).
      7. Compaction `selectCut` never splits tool-call/result pairs and rejects stale heads.
      8. Signals & parks: early delivery, duplicate, expired, closed, invalid payload, and `cancel()` on abort while parked.
  - **Verify:** `(cd packages/harness && bun run check && bun test)` (log to `/tmp/claude-501/w3-m1.log`).
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**

- [x] **M2 [STOP] — Host SQLite Persistence & Journal Bridge (`0006-agent-harness.ts` + `host/src/agent-harness-store.ts`)**
  - Add migration `host/src/infrastructure/database/migrations/0006-agent-harness.ts` and register it in `migrations/index.ts`:
    - `STRICT` SQLite tables: `agent_conversations`, `agent_submissions` (`UNIQUE(conversation_id, request_id)` + payload digest), `agent_tasks` (status check `pending|running|waiting|sleeping|cancelling|terminal`, epoch, operation_id, receipt_json, wake/due_at, restarts), `agent_entries` (projection referencing `journal_seq` where applicable + system/tool fingerprints + compaction `head`), `agent_docs` (typed versioned docs including user preferences/memory), `agent_draft_revisions` (immutable revision chain with parent_id, operation_id, source_group, strategy_json, check_json, CAS head on conversation/draft).
  - Implement `host/src/agent-harness-store.ts`:
    - Synchronous `db.transaction(() => ...).immediate()` commits (ZERO async I/O inside SQLite transactions).
    - Scope verification (`sector_id`, `role`, `target_id`) on every read/write/resume.
    - Journal bridge calling `packages/tradespace/src/activity/journal.ts`'s `append` for mission/chat/tool evidence, explicitly enforcing the closed-mission `agent.read` prohibition (refuses & cancels if mission closed mid-read!).
    - Atomic draft revision commit + grouped Undo (append predecessor as new head with CAS check on expected head).
  - **Red-then-green tests (`host/tests/agent-harness-store.test.ts`):**
    - Real `bun:sqlite` DB (migrated through `0006`), full boot/crash/reopen recovery test, draft revision CAS conflict test, grouped Undo test, user preference doc read/write test, and closed-mission `agent.read` refusal test.
  - **Verify:** `(cd host && bun run check && bun test tests/agent-harness-store.test.ts)` and `(cd packages/harness && bun run check && bun test)` (log to `/tmp/claude-501/w3-m2.log`).
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
