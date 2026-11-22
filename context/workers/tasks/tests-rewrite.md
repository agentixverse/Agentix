# Task card: tests-rewrite, a fast, well-arranged host test suite

**Owner:** Worker 7 · **Where now (P1):** read-only in the main checkout, `/Users/kelvx/Dev/projects/hackathons/agentix`. Edit only your report and your notes. · **Notes:** `context/workers/notes/tests-rewrite.md` (main checkout) · **Output:** `context/reports/tests-rewrite-plan.md` · **Written by the manager, 2026-11-22, from the owner's direction.**

## What it is

The owner wants the host's tests rewritten for speed and for arrangement. Think deeply about the structure: where each test runs, what it shares, how it waits, how files run side by side.

The plan is in phases:
1. **Now (P1):** the other workers are still finishing their steps. You read, measure what you can without loading the machine, and write a plan. You don't edit any test or code.
2. **After every current worker reports done (P2):** you rewrite, file by file, following the plan the manager approves.
3. **Then:** the new suite runs once. The Master compares the old suite with the new one to find anything that was lost.

The old suite is `host-old/tests/` (62 files). Its baseline, run one at a time on 2026-11-22 at main `2049de6`, is `context/reports/test-baseline-2026-11-22.txt`: 1,173 pass, 125 fail, and `permutations.test.ts` timed out. **The machine was loaded during that run** (up to 10 `bun test` processes), so some of those failures are load, not faults. Fixtures are in `host-old/tests/fixtures/` (`host.ts`, `tmp.ts`, …).

## What the manager already sees (check it; don't trust it)

- **A real host per test.** `compliance.test.ts` boots about 16 hosts for 33 tests (about 114 s, so roughly 7 s per boot). `paper.test.ts` boots 16 and `parity.test.ts` 15. A boot is SQLite on disk plus workerd sandboxes for the threads.
- **Fixed sleeps.** There are 129 `Bun.sleep`/`setTimeout` calls in tests, including `Bun.sleep(1500)` ×9, `(500)` ×11 and `(25)` ×28, mostly in polling loops. They're slow on a quiet machine and they fail under load.
- **Files can only run one at a time.** Hosts collide on ports and temp folders. The full suite takes about an hour.
- **What fast looks like:** `books.test.ts` runs 91 tests in about 1 s, on in-memory SQLite with no host.
- **What you inherit, so read their notes:**
  - step 10.2, "Fast, against numbers", covers the product's speed, not the tests;
  - 11.1a builds one clock and one source of chance, which is useful for pinning time in tests;
  - `tests/fixtures/tmp.ts:71` "socket folders outlived their host" fails sometimes.

## Milestones

- [x] **P1: the plan.** Write `context/reports/tests-rewrite-plan.md`:
  1. **The map of today's suite:** every file, with its test count, host boots, sleeps, wall time (from the baseline, or measured on a quiet run if you can get one), and what it proves (`// proves:` tags). Rank the 15 slowest.
  2. **The suspected paths:** the specific patterns that make it slow or flaky, each with file:line examples and the time you think it costs.
  3. **The new structure, the heart of the plan:**
     - **Tiers:** pure logic, with no host and in-memory SQLite; host-in-process; full host with workerd. Say which tests belong in which tier, and why.
     - **Sharing:** one host per file where tests can stay apart by sector; fixture builders; where fixtures live.
     - **Waiting:** wait for the journal entry or bus message that matters, with a timeout. Use a pinned clock where time is the point (11.1a). Fixed sleeps go.
     - **Isolation, for running in parallel:** a port and a data folder per file, then running files side by side, here and on a sharded CI.
     - **Folder layout and naming,** and how a new test picks its tier.
  4. **The rules the rewrite must keep. These are not optional:**
     - **The coverage map, old → new:** every old test is listed with the new test that covers the same thing, or the reason it's dropped. Every rule proved today (`// proves:`, and what `packages/spec/tests/rules.ts` counts) is still proved after.
     - **No product change.** Tests only. A test that's red because the product is wrong **stays red** and is listed. It is never rewritten to pass.
     - **The baseline, frozen:** for each old test, its baseline result goes into the map, so the Master can check every red → green.
     - **No fakes in `src`.** Fixtures stay in `tests/`.
  5. **The order of work:** milestones of about an hour each, file by file or tier by tier, each with times measured before and after, and each leaving the suite runnable.
  6. **What you expect to gain,** as numbers: the whole suite and the 15 slowest files, before and after.
  7. **Risks and open questions** for the manager.

  **STOP** when written. The manager reviews it, and the owner may too. You start P2 only after the manager says every other worker is done.

## Rules

- **P1 is read-only.** Don't edit tests or code.
- **Keep the machine quiet:** other workers are testing on it. If you time a test file, run at most one at a time, note the load (`ps aux | grep -c "bun test"`), and log the run.
- Every claim carries a file:line.
- Your helper is a must when you're blocked, and worth calling on the structure: `delegate_task` with `target: { providerInstanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "medium" }] }`. Report its result only after it has arrived, pasted in full.
- Read the handbook first: `context/workers/handbook.md`.


## Added 2026-11-22: the testing rules get one home (internal)

The way Agentix's tests are written is internal, for the agents who write them, so it does not go in `docs/`. It lives in three places, each with one job:
- **`context/workers/testing.md`, the rules.** A numbered list, so a rule can be cited ("testing rule 3"):
  - how to pick a test's tier (1, 2a, 2b or 3);
  - sharing a host and when a test needs its own;
  - waiting on events or a pinned clock, never `Bun.sleep`;
  - a temp folder, data folder and port per file;
  - the fixture builders to use;
  - the `// proves:` convention;
  - red first, and one file at a time.

  The handbook points to it.
- **`host-old/tests/README.md`, the how-to next to the code:** the fixture builders by name, a short "which tier?" guide, and one example test per tier. It links to `testing.md` and doesn't repeat it.
- **Ratchets in `rules.test.ts`,** added last, once the old patterns are gone:
  - no `Bun.sleep`/`setTimeout` outside the shrinking `// clock-11.1a:` list;
  - `tests/unit/` starts no host and no workerd;
  - no hard-coded port or data folder;
  - every `// proves:` rule from before the rewrite is still proved.

Write `testing.md` and the README at **M0**, before rewriting, so the rewrite follows them. The Master reviews them with the rest.
