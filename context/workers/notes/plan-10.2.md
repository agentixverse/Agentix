# plan-10.2 — Worker 4

Now: P1 done, ready to report STOP — `context/reports/10.2.md` written (on main at f23da0c; the 10.1c plan landed same morning and governs the destinations baseline). No code edited (only the report and these notes). No tests run (read-only brief).

Next: report P1 STOP to the manager.

Uncommitted: `context/reports/10.2.md`, this note.
Open questions: none in the plan; Q1–Q12 are the decisions the manager picks at review. Most load-bearing: Q1 (two years-tests = studio 7-9s vs in-process 26s as separate rows) and Q10/Q11 (whether 64KB stands after the max-reply instrument, and cold-open target from re-measurement).

## Facts found

- Step text: `context/build-plan.md:1885-1928` (10.2; medium, :1889; Done-when :1927). Next step 11.1a at :1933 would make clock/chance ports — 10.2 deliberately doesn't.
- Model: `context/reports/6.9.md` (shape/depth/file:line-on-every-claim) — read first.
- Read list items: `context/build-history.md:311` (year 7–9s at 44,300 fills; pause ~3s at 350,000 fills from storing report; temp folders 20GB) and `:501` (open 4.8–5.7s on 2.5 MB exchangeInfo; 64 KB listed as unmeasured).
- Read first docs: `docs/reference/threads/tools/overview.mdx:78` (rule 9: venue answer "cut at 64 KB"), `docs/reference/threads/rooms/journal.mdx:157` (`agent.read` row "cut at 64 KB"), `docs/concepts/strategies.mdx` was cited for a-test shape.
- 64 KB code: `host-old/src/agents/reads.ts:21-23` — `REPLY_CAP_BYTES = 64 * 1024` with "My number, to check against a real venue at 3.4." File confirmed today.
- Year test path: `host-old/src/reflex/studio.ts:154-336` (`prepareBatch`, `runInSandbox`); the serial awaits: instrument `:170`, statement `:189`, first readBars `:225`, per-interval loop `:232-239` (`await readBars` each at `:236`), data roles `:247`, USD history `:265`. Parallel precedent: `:209` `Promise.all`.
- Bars parse: `host-old/src/reflex/bars.ts:48-71` `readBars` — `Bars.safeParse` at `:60` plus `canonicalHash({..., bars})` at `:70` (two full walks).
- Sandbox stop: `host-old/src/sandbox/sandboxes.ts:56` `STOP_WAIT_MS = 2_000` with the race at `:475`; cause per `context/reports/6.6d.md` — the host's idle kit link (`host-old/src/sandbox/kit.ts:8-9`, "One WebSocket on the worker's own socket carries everything both ways", `connectKit`).
- Gate file: `context/workers/gate-6.8-review1.txt` exists today with one line (`tests/agents.test.ts: 14 pass 0 fail`). Manager's summary numbers (permutations 345→127s after manifest cache; year of 1-min bars via composer ~26s) cited in the report.
- exchangeInfo: `threads/binance-testnet/logic/worker.js:66-67` (cache by INFO_FOR_MS), `:73,160` full map/filter over the 2.5MB, `:260` stream fetch.
- Composer: `host-old/src/composer/manager.ts:12,118-125` (tick/tickExplorations wiring); the cycle numbers (9,740 µs at 50 coins; fresh CEL context + 5 list functions + JSON conversion) are the build plan's own words (`context/build-plan.md:1905`).

## Decisions and why

Handbook, "When to stop: the ladder" (verbatim):

> **When to stop: the ladder.** Try once. Then, if it fails:
> - **Tries 1–2:** fall back to the simplest known-good version, or the documented fallback path.
> - **Try 3 fails:** stop. Name the pattern, hypotheses, tradeoffs, and one recommended choice. Summarize it as a STOP.
> - **Stop at once** and summarize: concepts aren't landing; auth/permission errors; conflicting instructions; repeated setup errors; rules with no documented fallback.
>
> Each milestone's result is read by its own instructions: its `## Done when` line. Mark milestones that are likely to stop a worker with STOP, so no worker jumps into a known blind run.

- Q1: the report's "year's test" is two rows (studio 7–9s with fills vs composer in-process ~26s) because they measure different harnesses; collapsing them would hide the real number.
- Q3/Q4: the same discipline as 10.1c — wherever the docs and the shape from history differ, say so in the decisions table instead of picking silently.
- Q10/Q11: numbers stand from their own annotations — 64 KB is "my number" (a guess admitted in code) and the cold open re-measures from a pristine cache rather than inheriting build-history's 4.8–5.7 s as gospel.
- Q12: a row that fails stays visible; no silent green.

## Tries

- P1: read the Citadel-passing model — done, no code written, no test run (read-only per card).

## Helper

Not called — no helper needed (`context/reports/6.6d.md` and the build-history lines carry the stop cause and the seeds already).

## Lessons

- Perf steps inherit other steps' measurements (`build-history:311,501`, 6.5 spike 2, 6.6d); a plan must reconcile "measured today" vs "measured at first" explicitly or the implementer measures the wrong harness.
- Machine flakiness surfaced in raw outputs (blank greps instead of errors); validating by two independent greps on the same claim is the reliable check (used for the git header and the SCHEMAS/key citations in 10.1c the same way).
