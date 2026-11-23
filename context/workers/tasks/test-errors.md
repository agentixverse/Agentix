# Task card: fix every failing host test (Worker 6)

From the manager, 2026-11-22. The owner's order: **Worker 6 fixes all the test errors**, using a way of working that keeps it fixing code instead of waiting on tests, with **GPT Sol 6.2 as its correctness enforcer**.

**Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-test-errors`, branch `fix/test-errors`, off main `64ea207`. It's already set up (node_modules linked, spec built). You commit nothing; the manager commits each group you finish.

## What is failing (main, `bun tests/run.ts --jobs=3 --timeout=420`, 2026-11-22)

| file | pass/fail |
|---|---|
| `unit/rules.test.ts` | 6 fail (ledger, table owners, the state ratchet, the casts ratchet, live CEL) |
| `integration/composer-versions.workerd` | 2/2 |
| `integration/indicators.workerd` | 3/2 |
| `e2e/capabilities` | 33/3 |
| `e2e/agents` | 13/2 |
| `e2e/composer-host` | 68/1 |
| `e2e/findings` | 14/5 |
| `e2e/host` | 19/1 |
| `e2e/errors` | 6/11 |
| `e2e/door` | 76/4 |
| `e2e/limits` | 22/2 |
| `e2e/paper-limit` | 25/4 |
| `e2e/paper` | 31/13 |
| `e2e/reflex` | 9/27 in parallel, 17/19 alone |
| `e2e/parity` | 14/3 |
| `e2e/revoke` | 12/2 |
| `e2e/permutations` | 206/6 alone; times out at 420 s in parallel |

The full-run log is `context/reports/tests-rewrite/mgr-final-full.log` in the main checkout. **Worker 7 owns two follow-ups; leave them alone:** splitting `permutations` into smaller files, and `paper`'s "wrong quote coin" and "wrong decimals" spend tests.

## The rules of this task

1. **Classify before you fix.** For each failing test, say which of these it is, with the evidence (the error line, the docs rule, the code line):
   - **P, a product bug:** the product breaks a docs rule. Fix the product. The failing test is your red test; keep it unchanged.
   - **T, an outdated test:** the test asserts behaviour the docs no longer require, for example the old studio engine that 6.10a deleted ("fills at the next bar's open", `report.signals`). Rewrite the test to the **current** docs rule and cite that rule's number. Never delete a check; never weaken one to make it pass.
   - **E, the environment:** load, timing, ports, leaks between tests. Fix it in the tests or fixtures, following `context/workers/testing.md`.
   - **Q, unclear:** the docs don't settle it. Write the question in your notes and move on. The manager takes it to the Master.
   Keep the table in your notes: test, class, evidence, fix, status.
2. **Sol is the correctness enforcer.** It is not optional. Use `delegate_task` only, never `t3_thread_launch`, with `target: { providerInstanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "medium" }] }`.
   - **Before you fix a group,** Sol checks your classifications. A test you called T is where a real bug could hide.
   - **After you fix a group,** Sol reviews the diff. Fix what it finds that is valid.
   - On the **money path** (the door, trading, kills, the books, reconciliation, fills), no fix is done without a Sol APPROVE.
   - If Sol's quota runs out, say so in your report and carry on classifying; the manager reviews instead.
3. **No product change without a red test,** and only where the docs say what is right.

## Work so you never wait on tests

The suite is slow (e2e files take 1–5 minutes), and a worker that waits on a run does nothing. So:

- **Tier first.** Reproduce each failure at the lowest tier that shows it: call the function in a `unit/` or `integration/` test that runs in seconds, rather than re-running a 3-minute e2e file. When a quick test pins the bug, fix against that test.
- **Run e2e files in the background, with a log**, for example `(cd host-old && bun test tests/e2e/x.test.ts > <worktree>/context/reports/test-errors/x-<n>.log 2>&1 &)`. Then **keep working**: read code, classify the next file, write the next fix. Read the log when it's done.
- **Never end a turn waiting on a run.** Before you end a turn, check the logs of every run you started. If one is still going, keep working on something else, or end the turn with a scheduled check-in (`schedule_task`, `everyMs: 600000`) that tells you which log to read. Don't rely on a background completion waking you: on some threads it doesn't arrive.
- **At most two e2e runs at once.** Worker 7 is also running tests, and a loaded machine makes timing tests lie. Use `-t "<test name>"` to run one test, not a whole file.
- **Batch by root cause, not by file.** One cause often fails tests in several files; the 14 studio tests in `reflex` are probably one. Fix the cause once, then re-run every file it touches.
- **Re-run only the files a fix touches.** The manager runs the full suite once, at the end.

## Milestones

Tick each one here when it's done and verified, and report it to the Manager thread as you go. These are reports, not STOPs: carry straight on.

- [x] **M1 Triage.** Classify every failing test (the table above) in your notes, with evidence, and get Sol's check of the classifications. Report the counts per class and the root-cause groups.
- [ ] **M2 `rules.test.ts`'s 6** (ledger, table owners, the state and casts ratchets, live CEL). These are code-hygiene rules, mostly fixed in the product.
- [ ] **M3 `reflex`'s studio group** and every other test written for the old studio engine: one root cause, probably T.
- [ ] **M4 Product bugs (P),** grouped by cause, money path first. Red test, fix, Sol APPROVE.
- [ ] **M5 Environment (E):** `errors`, `paper`, `reflex`'s gap between parallel and alone, and the rest.
- [ ] **M6 What's left,** and the Q list for the manager.

**STOP** when every test is green or is on the Q list with its question, or when you have a blocker only the manager can clear. Report to the Manager thread with the table, each file's pass/fail before and after, and Sol's verdicts.

## Files you don't touch

- `tests/e2e/permutations.test.ts`, and `paper.test.ts`'s two spend tests: Worker 7's.
- `docs/`: the docs are the law. If one looks wrong, it goes on the Q list.

## Manager ruling: M3 studio questions (2026-11-23)

Source: `docs/concepts/strategies.mdx` lines 36, 65–72, 183; `reference/composer/codes.mdx` `cel.unknown_name`.

- **Q1, an interval no thread serves: P, then T.** strategies.mdx's test table: "No past, and nothing said: the test is refused, by name. Quietly passing is how a test flatters you." A test that asks for 1s bars on a thread that offers 1m..1w has no past, so `POST /tests` must refuse it, naming the interval and the thread. Red test first. Then the studio tests move to an interval the fixture serves (1m), so they test what they mean to test.
- **Q2, refusals at save: split by what save can know.**
  - Probe `quote("bid")` with nothing declaring quotes: **P**. Line 36: every formula is checked before save, and "every name it reads exists". `cel.unknown_name` is a save code. Restore the save refusal, red test first.
  - A block needing 2w bars: **T**. Whether anything serves a connection is matched at deploy ("What nothing meets is refused, by name", line 183) and in a test (line 71), not at save. Rewrite to `POST /deployments` → 400 naming it, and a test → refused naming it.
  - A `live_only` block: **T if a test refuses it by name** (lines 70–71: no past and no `in_test` → refused), and save still takes it. If `POST /tests` runs it anyway, that's **P**, red test first.
- **Q3, `highest` has no composer equivalent: an accepted limit for this lane.** Rewrite the year-of-one-minute-bars test to an indicator the converter has (sma), keeping the year and the speed check. The converter gap goes on the 10.1d ledger (Manager adds it).
- **Q4 (d), report shape: T,** as you said. Assert the fills' own `at` and `basis`, citing `ReplayReport`.
- **Docs drift, for the Q list, don't edit:** strategies.mdx line 178's Note still says "Not built … a test as a replay through the composer (6.10a and 6.10b). Today a test is the whole deployment, in a sandbox". 6.10a built it.
- The P fixes aren't money path, but each needs a red test, and they go to Sol with Bundle B final.
