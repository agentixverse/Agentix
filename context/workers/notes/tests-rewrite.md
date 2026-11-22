# Notes: tests-rewrite   (owner: Worker 7)

## Now
Milestone: P1 (the plan, read-only).
Next action: Wait for GPT Sol 6.2 medium architectural audit (`w7-tests-rewrite-p1-arch-review-1`) to complete and wake this thread, incorporate its findings into `context/reports/tests-rewrite-plan.md`, tick P1? (Wait: P1 is a STOP — tick P1 box when plan is written and verified, report to manager, and STOP).
Uncommitted: none (only notes edited so far).
Open questions: awaiting GPT Sol audit on 4 structural edges before finalizing plan.

## Facts found
- **Suite totals (verified across all 62 `host-old/tests/*.test.ts`):**
  - 62 test files; baseline (`context/reports/test-baseline-2026-11-22.txt`, at `2049de6`, loaded machine) = 1,173 pass + 125 fail + `permutations.test.ts` timeout (212 tests in `gate-6.8-review1.txt`) → ~1,510 total tests.
  - **358 subprocess host boots** (`bun run fixtures/host.ts` / `src/main.ts`) + **192 in-process workerd worlds** (`tradingWorld`, `createSandboxes`, `testThread`, `startProgram`, `spawnComposer`, `createHost`) = **550 total workerd/host lifecycles** per suite run.
  - **129 sleeps/timers** in `host-old/tests/*.test.ts` (122 `Bun.sleep` + 7 `setTimeout`), plus polling sleeps in `fixtures/start-trade.ts:88,104,120` (`Bun.sleep(200)` and `stableFor >= 15` = 3,000 ms stall at `:119`) and `fixtures/stop.ts:19`.
  - **0 of 62 files** use `beforeAll` to share a host across tests.
  - **18 files** copy-paste their own `boot()`/`host()`/`until()`/`afterEach()` harness.
- **Timing baseline (`host-old/tests/timings.json` + `context/reports/6.2e.md:57,60`):**
  - `timings.json` was recorded in 6.2e run 10 (`--parallel=8`, 8 cores / 8 GB RAM, 31 files) summing to **2,823.0 s (47.05 min)** across those 31 files (8m 21s wall time with 64 load-induced failures, 51 hosts that never opened; serial at 6.2e was ~20 min for 31 files; today with 62 files + composer + 9.x it's ~50–60 min serially).
  - Top 15 slowest in `timings.json`: `reflex.test.ts` (501.4s, 38 boots), `parity.test.ts` (304.2s, 17 boots), `door.test.ts` (256.3s, 14 host + 40 tradingWorld), `permutations.test.ts` (253.3s, 17 boots, TIMEOUT in baseline), `paper.test.ts` (203.2s, 36 boots), `agx.test.ts` (196.6s, 44 `testThread`), `findings.test.ts` (167.8s, 23 boots), `agents.test.ts` (158.3s, 11 boots), `compliance.test.ts` (157.8s, 30 boots), `errors.test.ts` (121.8s, 17 boots), `sandbox.test.ts` (102.1s, 44 `createSandboxes`), `revoke.test.ts` (90.5s, 11 boots), `host.test.ts` (63.8s, 28 boots), `tradespace.test.ts` (60.7s, 43 boots), `limits.test.ts` (49.6s, 6 host + 8 tradingWorld). Top 15 = 2,687.4s (95.2% of `timings.json`).
  - Untimed newer heavy files: `one-trade.test.ts` (65.7s fail in baseline, 3 boots), `replay-fixtures.test.ts` (51.4s fail in baseline — parses **509 MB** `fixtures/parity-reports/sandbox.long.json` **5 times** = 2.55 GB JSON.parse!), `paper-limit.test.ts` (9 boots, 8 sleeps), `composer-host.test.ts` (1 host + 13 composer workerd), `templates.test.ts` (8 boots for 2 read/check routes!), `door-stops.test.ts` (8 tradingWorld), `indicators.test.ts` (4 worlds), `officer-96b.test.ts` (3 boots).
- **Specific root causes found with file:line:**
  1. `host-old/src/sandbox/sandboxes.ts:56,474-478`: `STOP_WAIT_MS = 2_000`; workerd doesn't exit on SIGTERM while kit WS is open (`context/reports/10.2.md:13,30`), so every workerd stop stalls 2.0 s before SIGKILL. Inside ONE host, `stopAll()` stops all live sandboxes in parallel (`Promise.all` at `sandboxes.ts:731`) = 2.0 s total; across 35 sequential hosts = 70 s wasted!
  2. `host-old/tests/errors.test.ts:11-15` and `host-old/tests/permutations.test.ts:16-22`: **host leak until `afterAll`**! All 17 hosts + workerd sandboxes stay alive simultaneously across the entire file, causing massive CPU/RAM starvation and `never: live`/`never: unverified`/timeout failures! `permutations.test.ts:18-21` also stops all 17 hosts sequentially (`for (const h of hosts) { h.kill("SIGTERM"); await h.exited; }` = 34s in `afterAll` alone).
  3. `host-old/tests/fixtures/tmp.ts:56-72` ("socket folders outlived their host" at `:71`): traced to 3 mechanisms:
     - `host-old/src/composition/shutdown.ts:18-21` grace timer (`drainMs + 5_000` = 15 s) fires `process.exit(1)` BEFORE `host.ts:465` (`drainMs` 10 s) + `host.ts:472` (`queue.stop` 10 s) + `host.ts:483` (`sandboxes.stopAll` → `removeSocketFolder()` at `sandboxes.ts:736`); `process.on("exit")` only calls `killWorkers()`, NOT `removeSocketFolder()`.
     - Crash tests calling `proc.kill("SIGKILL")` in `agents.test.ts:115`, `findings.test.ts:63`, `reflex.test.ts:63`, `tradespace.test.ts:14`, `host.test.ts:13` never remove `socketFolderPath(dir)` (unlike `door.test.ts:55-59`).
     - `sandboxes.ts:138` `socketFolderPath` only puts socket folders inside `tmpdir()` when `tmpdir().length < 30`; shortening `tmp.ts:51` prefix from `agx-run-${process.pid}-` (up to 27 chars on 7-digit PID) to `agx-${process.pid}-` guarantees `< 30` chars everywhere.
  4. `host-old/src/infrastructure/queue.ts:15,23,67`: `bunqueue` embedded mode uses a process-global singleton (`shutdownManager()`). Two `createHost` instances CANNOT share one OS process safely until 11.1a's `createClockQueue` lands; therefore parallelism across Tier 2/3 files MUST be process-per-file (`bun test <file>`), and Tier 2 in-process worlds wire `serve()`/`createTrading`/etc. without `bunqueue` (like `take-profit.test.ts:24-80` and `foreign-adopt.test.ts:35-80`).
  5. `host-old/src/trading/journal.ts:66-69`: `const tails = new WeakMap<Database, () => void>()` holds a **SINGLE** listener per `Database`! Calling `onAppended(db, ...)` overwrites `relayJournal`'s listener! Tier 2 event waiting MUST subscribe via `joinJournal(rooms, ...)` + `rooms.watch("journal.{sector}.{mission}", ...)` (multi-subscriber), NOT `onAppended` directly!
  6. `host-old/src/trading/expectations.ts:740-745`: module-level `seenBars = new Set<string>()` keyed by `${room}|${barClose}` persists across tests in the same process — Tier 1/2 tests calling `measureBarLate` must use unique `(room, barClose)` per test.
  7. `host-old/src/api/server.ts:211-238,548`: `GET /sectors/:id/stream` (SSE) already exists and pushes every sector + mission journal entry as it happens! Replaces polling `GET /sectors/:id/journal` every 25–200 ms.
  8. `host-old/tests/capabilities.test.ts:229-233`: breaks out of `proc.stdout` reader after `state: open`, creating a pipe-fill deadlock hazard.
  9. `threads/` is 1.8 MB; `cpSync(THREADS, ...)` runs ~350+ times (~630 MB copied to disk every suite run).
  10. `host-old/tests/replay-fixtures.test.ts:28,34,52,67,82,90`: re-reads and `JSON.parse`s 509 MB `fixtures/parity-reports/sandbox.long.json` 5 separate times (~2.55 GB JSON.parse), exceeding Bun's 5 s default timeout on all 4 tests.
  11. `context/workers/bin/gate.sh:5`: globs `tests/*.test.ts` (flat, non-recursive!). `packages/spec/tests/rules.ts:35` globs `host-old/**/*.test.ts` (recursive!). `host-old/tests/rules.test.ts:96` globs `host-old/tests/**/*.ts` (checks package index-only imports).
  12. Rules coverage (`packages/spec/tests/rules.ts`): 653 total docs rules; 288 unique proved across repo; **118 unique proved in `host-old/`** (189 mentions), **107 unique proved ONLY in `host-old/`**.
  13. Likely real baseline bugs (fast deterministic failures that MUST stay red in P2 per Rule 2): `modes.test.ts` (1 fail, 7.3ms), `rules.test.ts` (7 fail, 6–22ms), `composer-versions.test.ts` (2 fail, 144–237ms), `composer-host.test.ts` (1 fail, 248ms), `door.test.ts` (`what's committed on an orb`, 2 fails, 50–52ms), `host.test.ts` (`401 without token, then 404`, 1 fail, 1089ms), `indicators.test.ts` (`sma through host tool router`, 300ms).

## Decisions and why
- Parallelism must be process-per-file (`bun test <file>` via `tests/run.ts` with LPT scheduling and bounded Tier 3 concurrency ~3–4), not multi-host in one process, because `bunqueue` embedded mode has a process-global singleton (`queue.ts:67`) and `tmp.ts:52` mutates `process.env.TMPDIR`.
- Tier 2 journal waiting uses `joinJournal`/`rooms.watch` instead of `onAppended` because `journal.ts:66` `tails` is single-listener and owned by `relayJournal`.

## Tries

## Helper
- Q1 (in-flight): Asked GPT Sol 6.2 medium (`codex` / `gpt-6.2-sol`, `reasoningEffort: medium`) to audit 4 structural edges (Tier 3 shared-host global state leaks, SSE `GET /sectors/:id/stream` races/shutdown blocking, `tmp.ts:71` socket/cross-process collisions, and Tier 1/2/3 fidelity boundaries). Thread: [Review tests-rewrite P1 architecture edges](t3-thread://v2/cde082a3-b327-4a77-9e0e-d90bdbb8f994/thread:delegated-task:command%3Amcp%3A13146911-77e7-4c4b-bb6d-8b09d9ea4c5c%3Adelegate-task%3Aw7-tests-rewrite-p1-arch-review-1).

## Lessons
