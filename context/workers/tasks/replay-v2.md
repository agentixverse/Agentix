# Task: replay-v2: bring `replay.test.ts` onto the v2 strategy file

Owner: Worker 5. Set by the Master on 2026-11-29. Notes go in `context/workers/notes/replay-v2.md`.

## Why

There is an uncommitted composer and spec rewrite in the main checkout. After it, the composer loads only `agentix: 2` files: `uses` and `kind` instead of `connections` and `type`. The fixture files in `host-old/tests/fixtures/strategies/*.json` were already moved to v2 in that rewrite.

`host-old/tests/integration/replay.test.ts` still builds 34 strategies inline in the v1 shape: `connections:` at lines 22, 158, 209, 240, 330 … 1390, and `doc.connections.instruments` at 1546. As a result, 56 of its 63 tests fail with "composer load refused: … 'connections' not allowed".

The evidence is in `context/reports/host-issues-threads/replay.log`. Worker 4 diagnosed it.

## The Rosetta stone

`git diff host-old/tests/fixtures/strategies/studio-level.json` (and the other fixtures there) shows each v1 file next to its v2 form. Convert by copying that mapping exactly. Never invent a v2 field.

The law is in `docs/reference/composer/strategy-file.mdx` and `docs/reference/composer/uses-inputs-rooms.mdx`.

## Scope

- You may edit **only** `host-old/tests/integration/replay.test.ts`.
- Don't touch fixtures, `src`, `docs`, `app`, or anything of Worker 4's (Worker 4 is in `host-old/src` right now).
- **Never** change an assertion's expected number or weaken an assertion. The strategy's **meaning** must stay the same: the same rooms, the same instruments, the same blocks, the same values.
- If a v1 idea has no v2 form, **stop** and report. Don't drop the test.

## Steps (one at a time; each one is reported, then wait for the Master's "next")

- [ ] **S1. Map it (read-only, no edits).**
  1. Write the v1 → v2 mapping table from the fixture diffs: field by field, with the file:line of each example.
  2. List all 34 inline docs plus the one at :1546, each with its line and the test names that use it.
  3. Group them into batches of about 5.
  4. Flag any v1 field the table doesn't cover.

  STOP.
- [ ] **S2. Batch 1:** the docs at :22, :158, :209.
  1. Convert them.
  2. Run `bun test tests/integration/replay.test.ts -t "<those test names>"`, logged.
  3. Report pass/fail.

  STOP.
- [ ] **S3 … Sn.** One batch of about 5 per step, the same way. STOP after each one.
- [ ] **Last step: the leftovers.**
  - `doc.connections.instruments` at :1546.
  - "a test is checked against the release its thread is pinned to" (it must reject on `take_profit` again).
  - One whole-file run, logged.

  "The host keeps answering through a whole sweep" (364 ms against 250 ms) is a load test. Run it once alone, at load under 8, and report the number. Don't touch its limit.

## Each report has

- the step;
- the changed lines;
- the command, its exit code, the pass/fail counts and the log path (`context/reports/replay-v2/`);
- one prove-wrong check: show that a converted strategy still means the same thing.

## Owed items found along the way (the Master carries these to the build plan)

- **Door refusal wording.** A zero-quantity `stop_loss` while 100 is held is refused with "nothing is left to lock on this coin". The sentence is misleading: the stop has no quantity, and the position isn't empty. A host item for the door's admission refusal. Found in S3, `replay.test.ts` r3-q0.
- **Replay `refused[].at` is 0.** It should be the time of the refused ask. The entry also doesn't say which block or tool was refused. Found in S3b.
- **Off-lot asked stop is floored in replay (S4, money-path, goes to Worker 4).** The uncommitted rewrite changed `reflex/replay.ts:1116` and `:~371` from `held ? "held" : true` to `false`, so an asked 0.5005 on a 0.001 lot is floored to 0.5 and fires. Live `door.ts:423` still fits strictly (`placed.asked`), so replay and live disagree.
  - **Master's ruling:** `door.mdx` rule 4 holds ("a size off a lot step is refused, never rounded"). Fitting applies only to sizes the door computes itself: a `close` fraction (`runtime.mdx:53`) and `"held"` (rule 29).
  - **Docs fix:** `composer/tool-outputs.mdx:47` ("The Door fits quantities… before submission") must say that.
  - The test "an off-lot standalone stop is refused, not floored" stays as written. It stays red until this is fixed.
- **v2 replay quietly answers non-pure `call`s (S7b, goes to Worker 4).** `reflex/replay.ts:1581-1600` answers every non-money v2 outbox call with `{ ok: true, simulated: true }` and never reads `toolAnswered`. The only `toolAnswered` lookup is in the legacy gather branch at `:1650-1653`.
  - This breaks `docs/concepts/strategies.mdx:60-71`: a non-pure tool has a past "only where live ran, from the journal". With no past and no `in_test`, "the test is refused, by name. Quietly passing is how a test flatters you". With `in_test`, the block is disarmed and the report lists it.
  - **Fix:** v2 `call` answers come from recorded answers. With no record, the `in_test` rule applies, else the test is refused by name. Then delete the legacy gather branch (destroy old things).
  - The test "a gather that returns a buy commit produces fills" stays red until this is fixed. It gets converted after the fix, as the Master ruled in S7b.
- **`door.mdx` rule 29 describes `"held"`, which v2 can't express (S9, goes to Worker 4, docs first).** v2's trade input schema has no `"held"` qty. Rule 29 and any live-door `"held"` path are unreachable from a v2 strategy or from the agent's trade tool.
  - Rewrite rule 29 for v2: door-computed sizing applies to `close` fractions only.
  - Remove the unreachable `"held"` code path from the door and replay, after a grep of every caller.
  - Replay's 9.4d `"held"` describe and the F8 snap-to-tick describe are deleted only after S10's coverage map shows that each property they guard is covered by a v2 test, or gets a new one.
- **REVISED (after S10): the off-lot ruling above is withdrawn.** `door.mdx` rule 4's "refused, never rounded" is written for entries. v2 exits are sized from `entry.qty` (net after fee, usually off the lot), so exit sizes are fitted down to the lot (`tool-outputs.mdx:47`). Replay's floor is likely right.
  - The live path `trading.ts:971` (`asked: true`) may refuse every template stop. This is Worker 4's Step E1: a red test, then a STOP before any fix.
  - The off-lot standalone-stop test changes to "fits down" once the docs land.
- **The pinned-release check gap (S10, Worker 4).** `studio.ts:463-469` doesn't refuse `take_profit` (`tie-engine.json:112`) against a pinned release that doesn't declare it.
- **e2e reds from the v2 rewrite (C1, a task of their own).** compare.test.ts (19, v1 `connections` body on `/templates/save-group`), composer-host (41), agents (2 v1 fixtures, plus a scout.answered timeout), capabilities (1, refusal wording).
