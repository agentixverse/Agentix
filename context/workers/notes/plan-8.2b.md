# Notes: plan-8.2b   (owner: Worker 4)

## Now
Milestone: P1 done, reported STOP (pending). Uncommitted: one citation fix in `context/reports/8.2b.md` (`strategies.mdx:134-157` → `:134-161`) and this file. The report itself is committed at `86219d8`. Open questions: none. Helper not called.

## Facts found
- HEAD `1af2e60` ("Plan for 8.1b (Worker 4)...; task card: plan for 8.2b"). Task card `context/workers/tasks/plan-8.2b.md` read; model `context/reports/6.9.md` (240 lines, sections 1-7) read first.
- 8.2b in build plan: `context/build-plan.md:1247-1271`. What: "the same version tested twice, once with the scout's recorded answers and once with every block that asks the scout disarmed as `pass`"; route `POST /deployments/:id/compare`; spec `composer/expectations.12` and `.13`; spikes "None"; done-when: "over a period where the scout answered no once, the two reports differ by that trade, and nothing in the deployment changed". 8.2a at `context/build-plan.md:1213-1246` (rules 1-11, `decided_price`, three journal types).
- Rules: `docs/reference/composer/expectations.mdx:116-123` — rule 12 "Comparing with the scout is a test you ask for: `POST /deployments/:id/compare` with a period the deployment ran live... one replaying the scout's recorded answers, and one with every block that asks the scout disarmed as `pass`. Both reports are saved, with the difference in USD."; rule 13 "The comparison changes nothing."
- `docs/concepts/strategies.mdx:79` — "A test over a range where live ran replays those recorded answers. Everywhere else, the block that needs a model is disarmed."; `:134-161` "A test" (replay as calculation, off main thread in a worker, report by hash, fidelity gaps); `:136` a test makes no sector/orb/mission/action/journal; `:144` a source with no past refuses entries; `:174` "What the scout was worth is a test you ask for"; `:176` "Live becomes history" (fingerprint of the window); `:186` "The deployment pins the version" (version + values); `:178` Note: expectations not built.
- `docs/reference/composer/connections.mdx:65-67` — "`in_test`: `"pass"` or `"block"`. It decides what a block that reads it does in a test that can't supply it. Left out, such a test is refused, by name." Agent channel: go answered with `fill("#check-news", "go", false)` ("Answering a go or no-go").
- `host-old/src/api/server.ts:92-108` `CreateTest` (`deployment_id?` :100); `:238-258` deployment routes; `:259-276` `POST /tests` (values checked via `cel.checked`/`checkedEntry` :260-273); `:144-148` `testView`; `:277-279` `GET /tests/:id`; `:280-285` cancel.
- `host-old/src/reflex/studio.ts:27-53` `TestSetup` (`deployment_id` :46-47); `:92-110` `createTest` (refusals :97-105); `:154-318` `prepareBatch` (recorded read :202-203, cause `signal:<deployment_id>:<asset>:<i>`; disarmed :220-221; USD history read :254-271 gated on `hasUsdLimit`); `:321-332` `runInSandbox` (thread `studio-<id>`).
- `host-old/src/composition/host.ts:245` `enqueueTest` → queue `test.run`; `:363-392` `runStudioTest` (report saved :387); `:360-363` `threadForOrb`.
- `host-old/src/reflex/backtest-impl.ts:22-54` `Batch` (`recorded` :45, `disarmed` :47); `:63-69` `GAPS`; `:80-99` `listen()` (disarmed pass → `said.passing` :86-88); `:224-232` `says()` (never consults `recorded`); `:437` "passed every time, which makes this test bolder than live"; `:441` "The scout's answers are replayed only for bars where it ran live" (the only use of `recorded`); `:407-447` `runBatch` report shape (`realized` per asset :402-404, `fidelity_gaps` :435-443, `fingerprint` :446).
- `host-old/src/infrastructure/migrations.ts:258-270` deployments (pins `version_id`); `:272-281` `tests (id, version_id, setup, state, report, reason, command_id UNIQUE, command_hash, created_at)`; `:896` last migration is `0033-drop-briefs-and-scout-on`, so 8.2b's migration comes after 8.1b's planned `0034-tradespace-policy` **[8.1b]**.
- `host-old/src/reflex/commands.ts:98` `fittedOf`; `:105-107` `valuesHash`; `:110,117` `deploymentView`/`readDeployment`; `:280` deployments INSERT.
- `host-old/src/trading/journal.ts:43` — `"scout.decided"` schema entry tagged `// 6.8b`. Grep over `host-old/src` finds no writer; `journal.scout-answered.schema.json:95,157` is the `scout.answered` shape. `packages/composer/src/channel.rs:67-68` journals `scout.answered` for `fill`; `:176-224` `fill/go` → `Reply::Scout`; `packages/composer/src/block/logic.rs:33-54` (`block.asked`; yes → `Act::Pass`, no → rest); `connection.rs:61-62,100` `in_test` kept "for 6.10a"; `connection.schema.json:403-404` the scout connection.
- `docs/reference/laws/schema.mdx:10` command_id idempotency; `:25` `tests` row. `docs/concepts/policy.mdx:22` USD whole numbers at 8 places ($100 = 10000000000). `packages/spec/tests/rules.ts:29-48` `proved()` scans `// proves:` in host + packages tests and `cases/*.json`.
- 6.10a: `context/build-plan.md:888-936` — replay reads `scout.answered` from the journal, disarms by `in_test`, and deletes the old studio engine + Go CEL (`:924` Gone list includes `runInSandbox`'s `studio-<id>` thread). "Carried from 6.8b": the journal reader gives no `deployment_id` on entries.
- Old code (`/Users/kelvx/Dev/projects/hackathons/agentix-retarded`, looked 2026-11-20): `host/src/services/trading/backtest/backtest-executor.ts:6-14` "For now, backtesting is disabled until this is implemented" (Python via pythonia, CoinGecko OHLCV); `backtest-service.ts` (revisions hold `results`, FIFO 5); `invariant-backtester.ts`; `infrastructure/queues/backtesting/processor.ts` + `worker.ts`; `host/src/services/strategy/probe-measurement-service.ts` (slippage from fills — 8.2a's); scout as sector beat: `infrastructure/cron/trading/trade-cycler.ts`, `services/trading/mission-population.ts:29,42-47,165-190` (`sector-scout-<id>`, opens missions). `grep -rni shadow` over host/app/threads: only CSS box-shadow + `host/src/infrastructure/database/schema.ts:283` comment. No compare, no replayed answers, nothing to carry.

## Decisions and why

- When to stop: the ladder, copied from the handbook:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

Plan decisions (report §2, Q1–Q8): Q1 request `{command_id, from, to, lane?}` with named refusals; Q2 deployment's pinned version + fitted values; Q3 recorded answers = journal `scout.answered` (fill go) read by the 6.10a replay via missions join, flat `scout.decided` read dies with the old engine (and nothing writes `scout.decided`); Q4 disarmed-as-pass = `go` yes, value asks can't-say + gap; Q5 lane default/refusal; Q6 difference priced host-side per fill, USD null + gap when unpriceable; Q7 new `comparisons` table linking two ordinary `tests` rows, ids `<cmd>:recorded`/`<cmd>:pass`; Q8 nothing else changes (rule 13). Milestones: migration STOP, replay STOP if 6.10a not landed.

## Tries
- P1: no code change. No test run.

## Helper
- Not called. No stuck try; the open items (Q3's journal scoping, Q4's value-ask rule, Q6's pricing basis) are recorded in the report as recommendations, not questions.

## Lessons
- Lesson (plan-8.1b): write down the old-code look even when it finds nothing — so I did: files named (`backtest-executor.ts:6-14`, `mission-population.ts:29,42-47`), grep stated ("shadow" only CSS + one comment), keep/cut stated.
- Finding worth re-reading: `recorded` in the flat engine is loaded and never consulted (`backtest-impl.ts` only at `:441`). A read that no evaluation uses is easy to miss in a plan; grep the field's uses before assuming a seam exists.
- Six citations in the first draft were off by a few lines (strategies `:145/:182/:191/:31`, policy `:31`, rules `:35-42`); verified each against the file and fixed to `:144/:176/:186/:22` and `packages/spec/tests/rules.ts:29-48`.
