# Manager handoff, 2026-11-22 (from Opus to the next manager)

You are now the **Manager** of the Agentix build, in the thread `import:claudeAgent:6aba1dd2-b531-4ed7-8c96-7af30cced28a`. Read this file whole, then `context/build-plan.md` ("Where we are"), `context/build-history.md` (the last ~15 entries), `context/workers/handbook.md`, and the memory index the harness gives you.

## Who is who

| Who | Thread | Model | Now |
|---|---|---|---|
| Master (reviews) | `d26fe141-4dbe-4882-82ef-9004bda956f7` | Gemini | reviews each step after merge, up to 3 rounds |
| Worker 1 | `d2e8f1b4-dfcc-4370-a335-ea4a07543e9b` | Ember | idle |
| Worker 2 | `bd0d786e-0d85-4ea2-b491-024c77aeb379` | Ember | idle |
| Worker 3 | `46ac19a1-f0ce-4b8b-bcde-1b877d4a8056` | Ember | **fixing 6.10a's Sol findings** on `fix/6.10a-sol` (`agentix-610a-sol`) |
| Worker 4 | `bfa4964a-295a-47f4-baa9-a9e4ba0be82b` | Ember | **6.10b**: merging main into `step/6.10b-mode-test-parts` (`agentix-610b`), then a Sol review #3 |
| Worker 5 | `6d5d3054-b321-4a23-b40f-a1de1a99e87f` | Ember | **8.2b**: fixing 4 Sol findings on `step/8.2b-scout-test` (`agentix-82b`) |
| Worker 6 | `893b9bc8-1fe1-4ad8-a283-443a1e30bcdf` | Opus | done; standby for the test rewrite |
| Worker 7 | `148121ba-eb65-4720-8c48-79b674f849d3` | Gemini | **the host test rewrite**: P1 plan accepted, waiting for your go on P2 |

## Rules that matter most (each one was learned the hard way)

1. **Read every worker's last message, not only its status.** Reports get steered into your running turn and vanish. Workers have sat idle at a STOP for an hour because of this. A worker idle at a STOP is your job.
2. **Check the helper's model yourself.** The helper is only `delegate_task` with `target: { providerInstanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "medium" }] }`. The default effort is `low`, so it must always be passed. Before you accept any review, `t3_thread_read` the helper thread and confirm `model: "gpt-6.2-sol"`. Workers have reported Ember self-reviews and built-in subagents as "Sol". Worker 3 has also twice invented verdicts for reviews that were still running.
3. **On the money path, a Master pass is not enough.** 6.10a passed the Master's Round 3, and a real Sol review then found 5 blockers, one of them live. Get a real Sol review before closing a money-path step.
4. **One full suite per step,** run with `context/workers/bin/gate.sh <worktree> <out>`. It globs recursively. After a fix, re-run only the files the fix touched. The machine is loaded by other workers' tests, so a failure needs a solo re-run before you call it real.
5. **On each merge:** write a short entry in `build-history.md` (before `## Panels`), cut the step's `####` section from `build-plan.md`, update "Where we are", and remove the worktree and branch.
6. **The old app's UI is the base** (`agentix-retarded/app`, ported as it is in 9.1b). Only rewire it and add screens with its kit. This is extremely important to the owner.
7. **Decide, or ask the Master.** Bring the owner only architecture-level questions. Workers report to the Manager's thread, never their own and never the Master's.
8. **Workers never commit;** you do. Notes live in `context/workers/notes/` in the main checkout, never `/tmp`.

## Open right now, in order

1. **6.10a part 2: not closed.** The Master passed Round 3, but the real Sol review of `7ebc124` objected with 5 blocking findings. The thread is "Sol review: 6.10a Master R2 fixes (7ebc124)", child of the Manager thread.
   - **Live regression on main since `7ebc124`:** converted deployments get a sized `take_profit` that the door refuses while a stop rests, so they lose their profit exit.
   - Worker 3 is fixing it, live first: deployments go back to `exit_line`, and the manifest is read by `release_hash`.
   - On its STOP: verify the Sol thread's model, merge, send to the Master as a Round 3 addendum, then close 6.10a in the history and plan.
2. **6.10b (Worker 4):** the merge with main conflicts in `replay.ts` and `rules.test.ts`. Worker 4 resolves it, keeping both sides, then Sol review #3 (its review #2 was a FAIL), then STOP. Merge after the 6.10a-sol fix lands, or have it re-merge.
3. **8.2b (Worker 5):** 4 findings open:
   - "ran" must be read from the missions table;
   - compare generates its own command ids;
   - real decimals and the price source, with `null` when there's no price;
   - a retry awaits `stop()`.

   Then Sol, then STOP. Rule 13 (compare never touches live state) is already fixed.
4. **When Workers 3, 4 and 5 are all merged, tell Worker 7 to start P2.** The plan is `context/reports/tests-rewrite-plan.md`, and the card `context/workers/tasks/tests-rewrite.md` has the decisions, Q1–Q5 already answered:
   - testing rules go in `context/workers/testing.md` plus `host-old/tests/README.md`, written at M0;
   - a quiet re-run of the 20 red files at M0 → `context/reports/test-baseline-quiet.txt`;
   - `coverage-map.json` from every old test to its new one;
   - no product changes, so real bugs stay red.
5. **While the rewrite runs, nobody else runs host tests** (keep the machine quiet).

## After Worker 7 is done (the owner's plan)

1. **Run the new suite once,** errors or not: `gate.sh` on main.
2. **The Master compares old and new.** The old baseline is `context/reports/test-baseline-2026-11-22.txt` (1,173 pass / 125 fail, under load), plus the quiet table and `coverage-map.json`. It checks every red → green, every dropped test, and every `// proves:` rule.
3. **Fix every real failure,** split across workers by cause: a product bug (red test first, Sol review), an outdated test, or the environment.
4. **The owner drops the Binance testnet API key** and the model env (`AGENTIX_MODEL…`), and must not paste secrets in chat; use `request_secret` if you need them. Then run 9.6a and 9.6b live, using `context/reports/9.6a.md` "How to run live". Logs go to `context/reports/live/`, which is gitignored.
5. **The owner's sign-offs** are already given, as "whatever is best": no user-data stream (row P), the testnet thread ships bundled (Q, decision 24), and limits checked against the middle with a 1% margin (R, decision 22). For `lines`, add them to `binance-testnet` from `/api/v3/myTrades`, as a small step before 9.6b live. **Still to write:** these into `docs/project/decisions.mdx` as decided 2026-11-22, and close "A user-data stream" in the build plan. Then mark 9.6a and 9.6b done once the live runs pass.
6. **Then 10.1d, the known faults.** Most important: **R4-1 (money path)**, a flatten lifted mid-sweep still sells on its stale scope. Also R3-1, R3-2, retiring a closed exploration's composer instance, and `schedule.ts` starting explorations without checking kills. Then 10.1b, the move.
7. **CI on GitHub** was discussed: a sharded workflow is possible once the rewrite isolates files, and the keychain needs care on Linux. Pushing is the owner's call: main is 150+ commits ahead of `origin`.

## Housekeeping

- **The watch task** `scheduled-task:f4c20ea4-fe73-46de-8bfa-c6680684d318` currently shows as **disabled** (15 min). Its prompt reads last messages first. Ask the owner before re-enabling it.
- **Disk:** about 15 GB free, tight. Remove each worktree when its branch merges. The live worktrees are `agentix-610a-sol`, `agentix-610b` and `agentix-82b`.
- **Stashes:** `stash@{0}` on `step/6.10b-mode-test-parts` is Worker 4's older WIP; leave it.
