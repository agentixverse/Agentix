# Notes: tests-rewrite   (owner: Worker 7)

## Now
Milestone: P2 **M1 DONE**; starting **M2** (Tier 1 move + `replay-fixtures` single-parse cache + `errors`/`permutations` leak stopgap) in worktree `/Users/kelvx/.t3/worktrees/agentix/tests-rewrite-c3787f86f8854b38`.
Done in M1:
- Hardened `tests/fixtures/tmp.ts` (`agx-<pid>-*` < 30 chars, scans both `agx-<12hex>` and `agx-c-<10hex>` composer sockets).
- Created `tests/fixtures/threads-bundle.ts` (zero-copy symlinked threads cache + `writableThreadsDir`).
- Created `tests/fixtures/wait.ts` (`openSectorStream` SSE, `waitForJournalRoom` via `rooms.watch`, `waitUntil`).
- Created `tests/fixtures/test-host.ts` (Tier 3 shared-host harness, `AGENTIX_PORT=0`, `AGENTIX_DRAIN_MS=1500`, drained stdout/stderr, `freshSector`/`freshOrb`/`stream`/`killHard`/`stop`).
- Created `tests/fixtures/fake-venue.ts`, `tests/fixtures/in-process.ts`, `tests/fixtures/model-server.ts`.
- Fixed `tests/fixtures/trading-world.ts` (`await trading.stop()` before `db.close()` + `threadsBundle`).
- Upgraded `tests/fixtures/start-trade.ts` (cached `GET /threads`, 25ms poll, immediate `block.failed` detection).
- Created `tests/run.ts` (tiered LPT parallel + `--shard=k/n`) and added `test:unit`, `test:integration`, `test:e2e`, `test:parallel` to `host-old/package.json`.
- Verified: `tests/unit/` (6 pass, 0 fail, 367ms, `/tmp/claude-501/w7-m1-unit.log`) + `tests/e2e/fixtures-probe.test.ts` (1 pass, 0 fail, 220ms test / 2.95s total, `/tmp/claude-501/w7-m1-e2e-probe.log`).
Next action: M2 — single-parse cache + 15s timeout in `replay-fixtures.test.ts`, move pure/in-memory Tier 1 files into `tests/unit/` (fixing relative `../src/` → `../../src/` imports & updating `coverage-map.json`), fix `afterAll` host leaks in `errors.test.ts` & `permutations.test.ts`, verify `tests/unit/` + `coverage-map.test.ts`, and report M2.

## Manager decisions (2026-11-22, P1 accepted at `9acc575`)
- **Q1:** `gate.sh` now globs `tests/**/*.test.ts` recursively → use tier folders (`tests/unit/`, `tests/integration/`, `tests/e2e/`).
- **Q2:** Keep `sandbox.long.json` untouched; single-parse cache + explicit 15 s timeout in `replay-fixtures.test.ts`.
- **Q3:** Proceed without 10.2 or 11.1a; tag every remaining time wait `// clock-11.1a:`.
- **Q4:** Keep `bun test` working; add `test:unit`, `test:integration`, `test:e2e`, and `test:parallel` scripts in `host-old/package.json`. Default `"test"` changes only after Master's review passes.
- **Q5:** At M0 (before editing any test), run the 20 baseline-failing files once each on the quiet machine and freeze the table as `context/reports/test-baseline-quiet.txt`.
- **Addition 1:** `coverage-map.json` is a checked deliverable: every old test name, baseline result, quiet result, new location, and `// proves:` tags before and after.
- **Addition 2:** Report to Manager at the end of EVERY P2 milestone (non-STOP milestones: report and carry on in the same turn).
- **Addition 3 (owner, 2026-11-22 — `tasks/tests-rewrite.md:58-78`):**
  - At **M0** (before rewriting anything):
    - Write `context/workers/testing.md` (internal numbered rules, citable as "testing rule N"): tier choice (1/2a/2b/3), sharing a host & when a test needs its own, waiting on events or pinned clock (never `Bun.sleep`), temp/data/port per file, fixture builders to use, `// proves:` convention, red first & one file at a time. (Handbook already points to it.)
    - Write `host-old/tests/README.md` (how-to next to code: fixture builders by name, short "which tier?" guide, one example test per tier; links to `testing.md` without repeating it).
  - **Last (at M12, once old patterns are gone):** add ratchets in `rules.test.ts`:
    - no `Bun.sleep`/`setTimeout` outside the shrinking `// clock-11.1a:` list;
    - `tests/unit/` starts no host and no workerd;
    - no hard-coded port or data folder;
    - every `// proves:` rule from before the rewrite is still proved.

## Facts found
- **Suite totals (verified across all 62 `host-old/tests/*.test.ts`):**
  - 62 test files; baseline (`context/reports/test-baseline-2026-11-22.txt`, at `2049de6`, loaded machine) = 1,173 pass + 125 fail + `permutations.test.ts` timeout (212 tests in `gate-6.8-review1.txt`) → ~1,510 total tests.
  - **358 subprocess host boots** (`bun run fixtures/host.ts` / `src/main.ts`) + **192 in-process workerd worlds** (`tradingWorld`, `createSandboxes`, `testThread`, `startProgram`, `spawnComposer`, `createHost`) = **550 total workerd/host lifecycles** per suite run.
  - **129 sleeps/timers** in `host-old/tests/*.test.ts` (122 `Bun.sleep` + 7 `setTimeout`), plus polling sleeps in `fixtures/start-trade.ts:88,104,120` (`Bun.sleep(200)` and `stableFor >= 15` = 3,000 ms stall at `:119`) and `fixtures/stop.ts:19`.
  - **0 of 62 files** use `beforeAll` to share a host across tests; **18 files** copy-paste their own `boot()`/`host()`/`until()`/`afterEach()` harness.
- **Timing baseline (`host-old/tests/timings.json` + `context/reports/6.2e.md:57,60`):**
  - `timings.json` (6.2e run 10, `--parallel=8`, 8 cores / 8 GB RAM, 31 files) sums to **2,823.0 s (47.05 min)**. Top 15 slowest sum to **2,687.4 s (95.2% of `timings.json`)**.
  - Full 62-file serial suite today is ~50–60 min.
- **Root causes verified with `file:line`:**
  1. `sandboxes.ts:56,474-478`: `STOP_WAIT_MS = 2_000` on every workerd stop (kit WS holds workerd open, `10.2.md:13,30`). Inside 1 shared host, `sandboxes.ts:731` runs `Promise.all` (2 s once vs N×2 s sequentially).
  2. `errors.test.ts:11-15` & `permutations.test.ts:16-22`: leak all 17 hosts until `afterAll` (`permutations` stops them serially = 34 s). `trading-world.ts:191-192` omits `await trading.stop()` (`trading.ts:1147`), leaving sweep timer running against closed DB. `capabilities.test.ts:229-233` drops stdout reader (pipe-fill hazard).
  3. `tmp.ts:56-72`: `shutdown.ts:18-21` grace timer (`drainMs + 5_000`) races `host.ts:465,472,483` before `removeSocketFolder()` (`sandboxes.ts:736`); crash tests (`agents`, `findings`, `reflex`, `tradespace`, `host`) don't clean `socketFolderPath(dir)`; `sandboxes.ts:138` falls back to `/tmp` when `tmpdir().length >= 30`; `tmp.ts:59` misses `composer-spawn.ts:106` `agx-c-*` socket folders.
  4. `queue.ts:15,23,67` (`bunqueue` embedded `shutdownManager()` singleton, `manager.js:34`): rejects second DB path in same process → parallelism must be process-per-file.
  5. `journal.ts:66-69`: `tails` is a SINGLE listener per `Database`, owned by `relayJournal` (`journal.ts:223`). Tier 2 must subscribe via `rooms.watch`/`joinJournal`, never overwrite `onAppended`.
  6. Host-global/process-wide shared state: `migrations.ts:52` unique `command_id`, `host.ts:194`/`runner.ts:27` shared hourly budget, `trading.ts:656` live tradespace exposure across sectors, `sandboxes.ts:96,485` `thread_store`/no-orb reuse, `host.ts:171`/`broken.ts:13` `onBrokenRule`, `fail.ts:19` failpoints, `expectations.ts:740` `seenBars`, `agents.test.ts:17`/`compliance.test.ts:19` shared model script.
  7. `server.ts:211-238,548`: `GET /sectors/:id/stream` (SSE) pushes sector + mission journal entries after `: connected` (`followJournal` snapshots `MAX(seq)` at `journal.ts:347`); orb `connected` (`orbs.ts:224`) and studio test `done`/`failed`/`cancelled` (`studio.ts:507`) are non-journaled row transitions needing bounded `GET` waits.
  8. `replay-fixtures.test.ts:28-90`: re-parses 509 MB `fixtures/parity-reports/sandbox.long.json` 5× (~2.55 GB JSON.parse → 51.4 s, 4/4 timeouts).
  9. `threads/` is 1.8 MB; `cpSync` ×350+ copies ~630 MB per run.
  10. `packages/spec/tests/rules.ts`: 653 rules total, 288 unique proved across repo, **118 unique proved in `host-old/`** (189 mentions), **107 unique proved ONLY in `host-old/`**.
  11. `context/workers/bin/gate.sh:5`: non-recursive `tests/*.test.ts`.
- **Prove-wrong checks (P1):**
  1. Table completeness & read-only check: `rg -c '^\| \`tests/[^\`]+\.test\.ts\` \|' context/reports/tests-rewrite-plan.md` = **62**; `git status --short` shows only `context/reports/tests-rewrite-plan.md` (zero edits to `host-old/`, `packages/`, `docs/`, `threads/`).
  2. Flat-path dependency check across repo: grepped `host-old/tests/` across `packages/`, `host/`, `host-old/src/`, `scripts/`, `context/workers/bin/` — only doc comments (`packages/README.md:59`, `packages/kernel/src/rows.ts:7`, `packages/spec/cases/strategy-tie.json:57`) reference flat test paths; `gate.sh:5` is the only executable glob requiring update (flagged in §7.2 Q1).
  3. `AGENTIX_DRAIN_MS` safety check: `config.ts:26` allows `0..600_000`; grepped all tests — existing in-process tests already pass `drainMs: 0..1000`, and `TestHost` defaulting to `1500` (overridable by `host.test.ts` drain tests) gives `shutdown.ts` a 6.5 s grace window safely above `1.5 s` drain + `2.0 s` `STOP_WAIT_MS`.

## Decisions and why
- Separate Tier 2 into Tier 2a (in-process, no `workerd`) and Tier 2b (in-process with real `workerd`, no host subprocess) to drop subprocess/`bunqueue` overhead without weakening `workerd` boundary fidelity.
- Process-per-file parallelism (`tests/run.ts` with LPT scheduling, Tier 3 `C=3` local, `--shard=k/N` CI) because `bunqueue` embedded manager is process-global (`queue.ts:67`) and `tmp.ts:52` sets process-global `TMPDIR`.

## Tries
- None (P1 is read-only planning; no code/tests edited or run).

## Helper
- Q1: Asked GPT Sol 6.2 medium (`codex` / `gpt-6.2-sol`, `reasoningEffort: medium`) to audit 4 structural edges (Tier 3 shared-host global state leaks, SSE & in-process event waiters, `tmp.ts:71` socket/cross-process isolation, Tier 1/2/3 fidelity boundaries). Thread: [Review tests-rewrite P1 architecture edges](t3-thread://v2/cde082a3-b327-4a77-9e0e-d90bdbb8f994/thread:delegated-task:command%3Amcp%3A13146911-77e7-4c4b-bb6d-8b09d9ea4c5c%3Adelegate-task%3Aw7-tests-rewrite-p1-arch-review-1) → A1 (High confidence on static/cursor/callback/shutdown/socket findings; Medium on per-case demotions until case-by-case check): Surfaced host-wide `runner.ts:27` hourly budget, `trading.ts:656` cross-sector live exposure, `sandboxes.ts:96,485` `thread_store`/no-orb reuse, `host.ts:171`/`broken.ts:13` `onBrokenRule`, `trading-world.ts:191` missing `trading.stop()`, `composer-spawn.ts:106` `agx-c-*` missed by `tmp.ts:59`, non-journaled orb/studio row transitions, and separating host-subprocess vs `workerd` boundaries. All incorporated into `context/reports/tests-rewrite-plan.md`.

## Lessons
- Always check `host-old/tests/timings.json` and actual boot helper call sites instead of trusting estimates: `compliance.test.ts` boots 30 hosts (not 16) and `paper.test.ts` boots 36 hosts (not 16).
- `journal.ts:66` `tails` holds a single listener per `Database` owned by `relayJournal`; never call `onAppended` directly in a wired Tier 2 world.
