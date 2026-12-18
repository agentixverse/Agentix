# Worker 3 Notes — Durable Agent Harness Core

## Now
**Active Milestone:** M2 [STOP] — COMPLETE (both M1 [STOP] and M2 [STOP] ticked; 2 Master M1 review fixes applied with regression tests). Stopped and awaiting Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`) review.

### M1 + Review Fixes Delivered
- `packages/harness/src/durable/{types,truncate,signals,parks,prompt,compaction,registry,runner,index}.ts` + additive re-export in `packages/harness/src/index.ts:8`.
- **Master Review Fix #1 (`runner.ts:624,724`):** Reset `r.attempt = 0` on every successful turn (both tool-call and final/yield-continue branches) so transient provider errors on Turn 4+ still receive full retry backoff. Verified by `runner.test.ts` test #11.
- **Master Review Fix #2 (`runner.ts:274`):** Preserved `mode: req.mode` on queued busy submissions so retrying identical `{ requestId, mode: "input", payload }` while busy deduplicates instead of falsely throwing 409. Verified by `runner.test.ts` test #12.

### M2 Delivered Files
- `host/src/infrastructure/database/migrations/0006-agent-harness.ts` — 7 `STRICT` SQLite tables (`agent_conversations`, `agent_submissions`, `agent_tasks`, `agent_entries`, `agent_operation_receipts`, `agent_docs`, `agent_draft_revisions`) with `CHECK` constraints, `UNIQUE` indexes, and `verify(db)`.
- `host/src/infrastructure/database/migrations/index.ts` — Registered `m0006AgentHarness`.
- `host/src/agent-harness-store.ts` — `SqliteHarnessStore` (`HarnessStoragePort` over `bun:sqlite` with synchronous `db.transaction(...).immediate()`), `ScopeMismatchError` enforcement, atomic `commitDraftRevisionWithReceipt` (CAS + receipt dedup), `undoDraftGroup` (predecessor copy as new immutable head with CAS + dedup), `readUserPreference`/`writeUserPreference`, and `createSqliteJournalBridge` (calling `@agentix/tradespace` `append` with closed-mission `agent.read` refusal).
- `host/tests/agent-harness-store.test.ts` — 6 real-SQLite tests covering migration `0006`, scope enforcement, full crash/reopen `bootRecover()` with `DurableHarnessRunner`, draft CAS + receipt dedup + grouped Undo, versioned `agent_docs`, closed-mission mid-read `agent.read` refusal, transaction rollback atomicity, SQLite `CHECK` constraints, and cross-sector mission journal rejection.

---

## Facts found
- `host/src/infrastructure/database/connection.ts:7-51`: WAL, FULL, `foreign_keys = ON`, `busy_timeout = 5000`; `migrate()` records SHA-256 hash of each migration SQL in `schema_migrations`.
- `packages/tradespace/src/activity/journal.ts:95-100`: closed missions reject all entries except `chat`, `scout.said`, `user.feedback`, `mission.closed`.
- `packages/spec/runtime/journal.ts`: verified `chat` = `{ text }`, `scout.said` = `{ kind: "reply", text }`, `agent.read` = `{ tool, input, answer }`.
- `host/package.json`: does not depend directly on `ai` (only `@agentix/harness` does), so `host/tests/agent-harness-store.test.ts` uses a local minimal fake `LanguageModel` helper.

---

## Decisions and why
- Supported re-entrant `SqliteHarnessStore.transaction` (`if (this.db.inTransaction) return fn(tx); return this.db.transaction(() => fn(tx)).immediate();`) so composite host methods and journal bridge calls compose cleanly without nested-transaction errors.
- Put `agent_operation_receipts` in its own `STRICT` table with `operation_id TEXT PRIMARY KEY` and `ON CONFLICT DO NOTHING` so receipts are immutable and shared cleanly across `DurableHarnessRunner` tool recovery and `commitDraftRevisionWithReceipt` / `undoDraftGroup`.

---

## Prove-Wrong Checks (M2)
1. **Existing host migration compatibility:** Ran `host/tests/lifecycle-readiness.test.ts` (which boots the real host & runs all migrations including `0006-agent-harness`). Confirmed `"ran":["0001-core","0002-threads","0003-trading","0004-strategy","0005-replays","0006-agent-harness"]` and **3 pass, 0 fail** (EXIT 0).
2. **Transaction rollback atomicity & SQLite `CHECK` constraints:** Added test #6 proving a thrown error mid-`SqliteHarnessStore.transaction()` rolls back cleanly (zero partial writes), and inserting an invalid `agent_tasks.status` is rejected at the SQLite layer by the `STRICT` `CHECK` constraint.
3. **Cross-sector mission journal forgery:** Added test #6 proving `createSqliteJournalBridge` throws `ScopeMismatchError` when a caller supplies `otherSectorId` with Sector 1's `missionId`, preventing cross-sector journal leakage or writes.

---

## Tries
1. M1 review fixes: red tests (`runner.test.ts` #11, #12) failed as expected -> applied 2 fixes in `runner.ts` -> EXIT 0 (`12 pass, 0 fail`).
2. M2 red test: initial run failed on `Cannot find module 'ai/test'` in `host/` -> replaced with tiny local `createFakeStreamModel` in `host/tests/agent-harness-store.test.ts` -> failed cleanly on `Cannot find module '../src/agent-harness-store'`.
3. M2 first host typecheck: 2 TS errors in `host/tests/agent-harness-store.test.ts` (`ConstructorParameters` vs `Parameters`, union narrowing on `staleEdit.reason === "conflict"`); 0 TS errors in `host/src/`. Fixed test types -> EXIT 0.
4. Final M2 verification logged to `/tmp/claude-501/w3-m2.log`:
   - `packages/harness`: `tsc --noEmit` 0 errors, **46 pass, 0 fail** (436 expect calls), `HARNESS_EXIT 0`.
   - `host`: `tsc --noEmit` 0 errors, **6 pass, 0 fail** (37 expect calls), `HOST_EXIT 0`.

---

## Lessons
- Always check `host/package.json` dependencies before importing transitive test helpers like `ai/test` in `host/tests/`.
- `bun:sqlite` `db.transaction(...).immediate()` should check `db.inTransaction` for safe re-entrancy when higher-level store methods compose lower-level `HarnessTransaction` operations.
