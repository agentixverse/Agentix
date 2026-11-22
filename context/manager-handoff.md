# Manager handoff, 2026-11-22 (updated by Gemini 4 Neon for Opus)

You are now the **Manager** of the Agentix build, in the thread `import:claudeAgent:6aba1dd2-b531-4ed7-8c96-7af30cced28a`. Read this file whole, then `context/build-plan.md` ("Where we are"), `context/build-history.md` (the last ~15 entries), `context/workers/handbook.md`, and the memory index the harness gives you.

## Update, 2026-11-22 night (Opus, Manager): read this first

- **The host test rewrite is merged** (`8d5bd5d`, Master P3 PASS in Round 3). Run the suite with `cd host-old && bun tests/run.ts --jobs=3 --timeout=420`: 14.5 min, against about 50 before. `gate.sh` still runs serially, so prefer `run.ts`. History entry and 10.1d updates are in `1abf8b8`.
- **Product fixes merged with it:** the composer socket leak (`3e2140e`), door refusals journaled (10.1d R3-2), and kills blocking new explorations (`72e9f64`).
- **Worker 7:** splitting `permutations` (it hit the 420 s per-file cap) and moving paper's two spend tests to the door directly, on `tests-followup` in its T3 worktree.
- **Next, waiting on the owner:** triage the remaining failures by cause, suggested for Worker 6 (Opus); the app UI walk-through the owner may want; then 9.6a and 9.6b live (testnet key and model env, via `request_secret`).
- **Helpers:** Sol has quota again.

## Update, 2026-11-22 afternoon (Opus, Manager): read this first

- **Merged and closed today:** 6.10b (`5546047`), 8.2b (`de62a19`), 6.10a part 2 with the Sol round (`b9d4031`). No step worktrees are left; main is the only checkout.
- **Live take_profit regression on main is fixed** (6.10a, `8c43a48`).
- **`gate.sh` was broken** from `d0cdc56` to `205eab1`: `/bin/bash` 3.2 has no `globstar`, so it matched no files and wrote only `DONE`. It now runs under `env bash`. The latest full gates are `context/reports/gate-6.10b.txt`, `gate-8.2b.txt` and `gate-6.10a-sol.txt`.
- **Helpers:** the owner counts Gemini 4 Neon (Low) as equal to Sol medium; either counts as the real review. **Both are out of quota** (Neon for about 138 h from ~15:00; Sol on a ChatGPT usage limit). Until one returns, the Manager reviews small fixes itself and the Master does full rounds.
- **Worker 7 has the go for P2 of the test rewrite** (sent 2026-11-22). Workers 3, 4 and 5 are standing by. **Nobody else runs host tests** until the rewrite is done.
- **10.1d gained four items:** 8.2b's M2 and the Master's note 4, and the Master's two 6.10a addendum notes (the one-sided ordinal, and plain `take_profit` against `take-profit.mdx` rule 3).
- **Worker 3 once used `t3_thread_launch`** for a review (a stray top-level Ember thread). The owner had it shut down. Helpers only ever go through `delegate_task`.
- **Next** is "After Worker 7 is done" below, unchanged.

## Update since 07:06 (what Gemini 4 Neon did)

- **Restarted Workers 3, 4, and 5** after all three `pi` (`meta/muse-ember-1.0`) threads failed on provider/network errors (`getaddrinfo ENOTFOUND api.meta.ai`).
- **Helper model switched to Gemini 4 Neon (Low) per owner:** ChatGPT/GPT Sol (`codex`, `gpt-6.2-sol`) hit the ChatGPT usage limit during Worker 4's #7 review and Worker 5's #4 review. Per the owner ("tell agents to use neon low"), directed Workers 3, 4, and 5 (and Master) to use `delegate_task` with `target: { providerInstanceId: "antigravity_agy_ibk", model: "gemini-4-neon", options: { thought_level: "low" } }` while ChatGPT quota is out.
- **6.10b (Worker 4, `step/6.10b-mode-test-parts` in `agentix-610b`):**
  - Worker 4 finished its #7 helper review (Gemini 4 Neon Low: **PASS**) and stopped with uncommitted fixes in `paper-core.js`.
  - Committed as `c8025e1` and sent to Master for Round 1 of 3.
  - Master returned **Round 1 FAIL** (F1: `modes.test.ts` only unit-tested `checkTestable` instead of public `createTest`/`prepareBatch` seams; F2: `sandboxes.ts` picked `Object.keys(trade)[0]` instead of writing a `modes` map; F3: `adoptPosition` coupled to `mode.test` + `paper-core.js` `fill()` throwing `Said` instead of `{ refused }` + comment/indentation).
  - Forwarded F1–F3 to Worker 4; Worker 4 fixed all three, got a **PASS** from Gemini 4 Neon (Low), and stopped uncommitted (10 files, +154/−40).
  - Committed as `d6dc55d` and sent to Master for **Round 2 of 3**.
  - Master returned **Round 2 FAIL** (1 regression: `paper-core.js:259` referenced `own` instead of `own(o)`, plus minor cleanup in `agx/test.ts:286,431` and `rules.test.ts:147-148`). Forwarded to Worker 4 for final Round 3 of 3.
- **8.2b (Worker 5, `step/8.2b-scout-test` in `agentix-82b`):**
  - Worker 5 closed all 6 helper findings, got a **SHIP** from Gemini 4 Neon (Low), and stopped uncommitted (6 files, +718/−11).
  - Committed as `b2fc9ef` and queued to Master for Round 1 of 3.
  - Master returned **Round 1 FAIL** (F1: branch based on stale `52b9c3e` pre-6.10a part 2 + missing `POST /deployments/:id/compare` in `build-plan.md` route ledger; F2: `liveCompares` module-global, leaks on `teardown()`, ignores `stopRequested`/`prepareBatch` cancel; F3: `difference_usd` applies `instrument.quote_decimals` to all realized assets; F4: vacuous rerun test, `// proves:` tag format, unpinned `at < to` boundary, dead `withStop` cleanup).
  - Forwarded F1–F4 to Worker 5 (`step/8.2b-scout-test` @ `b2fc9ef`); Worker 5 is currently working on merging `main` and fixing F1–F4.
- **6.10a-sol (Worker 3, `fix/6.10a-sol` in `agentix-610a-sol`):**
  - Restarted and steered to use Gemini 4 Neon (Low) for its helper review; still running (check status / last message on takeover).

## Who is who

| Who | Thread | Model | Now |
|---|---|---|---|
| Master (reviews) | `d26fe141-4dbe-4882-82ef-9004bda956f7` | Gemini | idle (awaiting 6.10b R3, 8.2b R2, 6.10a-sol R3 addendum) |
| Worker 1 | `d2e8f1b4-dfcc-4370-a335-ea4a07543e9b` | Ember | idle |
| Worker 2 | `bd0d786e-0d85-4ea2-b491-024c77aeb379` | Ember | idle |
| Worker 3 | `46ac19a1-f0ce-4b8b-bcde-1b877d4a8056` | Ember | **fixing 6.10a's Sol findings** on `fix/6.10a-sol` (`agentix-610a-sol`) |
| Worker 4 | `bfa4964a-295a-47f4-baa9-a9e4ba0be82b` | Ember | **6.10b**: fixing Master R2 regression (`own(o)` + test) on `step/6.10b-mode-test-parts` (`agentix-610b`) |
| Worker 5 | `6d5d3054-b321-4a23-b40f-a1de1a99e87f` | Ember | **8.2b**: merging `main` + fixing Master R1 F1–F4 on `step/8.2b-scout-test` (`agentix-82b`) |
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
