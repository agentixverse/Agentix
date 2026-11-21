# Notes: plan-6.10b-refresh   (owner: Worker 5)

## Now
Milestone: P1 correction done, STOP. Next action: wait for the manager. Uncommitted: `context/reports/6.10b.md` (6.8c-landed sentences fixed), this notes file, the P1 tick. Open questions: none.

## Facts found
- Decision 20 (`context/build-plan.md:157`): same money sums and same door refusals, and no more. Decision 30 (`:167`): threshold via the composer's CEL. Both already answered. 6.10b's "Waits on you" names them; not open (handbook rule 11).
- `firedInBar` (`host-old/src/threads/kit/fill.js:82`) matches `order.order_type === "stop"`. Engine passes the Ticket (`backtest-impl.ts:266`). Ticket field is `type`. Paper maps `stop_loss` → `order_type: "stop"` (`paper-core.js:375`) before calling it. 6.10a R1: 10 of 27 worlds differ, fills at the next open (`context/workers/notes/6.10a.md`).
- Docs: a stop fires inside the bar (`docs/concepts/strategies.mdx:146`). A stop fires when the price reaches it (`docs/reference/threads/paper-venue.mdx:72`).
- Spike 1 child process withdrawn. Q2 is a Bun Worker (`context/reports/6.10a-spike1.md:58-62`). Decision 47 still open (`build-plan.md:183`).
- `priced` imports `../modes` (`backtest-impl.ts:8`) and `fill.js` (`:4`). `listen` is `:79`. `priced` is `:113`. `toward` `:120`. `moneyOf` `:156`. `leaveDust` `:185`. `sellable` `:192`.
- `Mode` starts `modes/index.ts:34`. `simulates` `:43`. Spot `simulates` `spot.ts:85`.
- Deposit mode `modes.test.ts:156-200`. Door reads `:185-198`.
- Ratchet `rules.test.ts:144-148`: agx/test.ts, backtest-impl.ts, commands.ts, studio.ts. Build plan Gone list (`:954`) still names engine.ts and threads/paper.ts. `engine.ts` has no spot, buy, or sell. `paper.ts:11` is `tradesOnPaper`.
- Shims: `commands.ts:19-26`, `studio.ts:65-71` (`readSetup`), side comment `:148`. `prepareBatch` `:157`. `measuredCosts` `:123`. `runInSandbox` `:321`.
- `instruments.ts:49` refuses empty `simulates` when simulating. `doorQuestion` `:58`. `door.ts:100` paper doesn't simulate the type. `engine.ts` Book `qty` `:294`.
- `paper-core.js`: `fill` `:75`, `hold` `:222`, `statement` `:330`, `side: "long"` `:340`. `fill.js`: `atQuote` `:53`, `walkBook` `:56`, `firedInBar` `:79`, `MONEY` `:118`, `moneyOf` `:121`.
- `agx/test.ts:24`, `:422-423`, `:444` still spot.
- 6.8c landed as `321cc58` ("the live reflex goes"), and that commit is an ancestor of HEAD. `reflex.ts` exports are the deployment row (`:16`), `warmUpOf` (`:40`), `lookback` (`:43`), `createThresholds` (`:50`) and `versionHash` (`:102`). No `createReflex`. `host.ts:19` imports `createThresholds`. Migration `0033` (`migrations.ts:895-899`) drops `briefs` and `scout_on`. `step.ts`, `blocks.ts`, `studio.ts` and `backtest-impl.ts` remain until 6.10a (`build-plan.md:786-791`).
- 10.1c Q1: modes move later to `packages/modes/src/` (`context/reports/10.1c.md:25`).
- 9.4b Q1: limit branch on `firedInBar`, not this step (`context/reports/9.4b.md:19`, `:26`).
- Old host: `invariant-backtester.ts:82` `trade.side === "buy"`. No paper fill, no mode test part.

## Decisions and why
- Q2: `resting` implements the documented inside-the-bar fire on a Ticket. Copying today's next-open miss would freeze a shape mismatch. Limit stays 9.4b's, on the hook if 6.10b has landed.
- Q1 second home withdrawn. Worker can import `host-old/src/modes`. Field added there; 10.1c moves the file.
- 3b converts `priced` in place. The "no backtest-impl.ts" sentence was wrong once 6.10a's report existed.

## Tries
None. Read-only refresh. No test run.

## Helper
not called

## Lessons
- A "Waits on you" decision number is a dependency. Decision 20 was already the bound, not a question to reopen.
- Paper and the test engine do not hand `firedInBar` the same shape. The paper path maps the ticket first.
- Check whether a step has landed in `git log`, not from the build plan's text. The plan still describes 6.8c as a step to do. `321cc58` is on main, and `reflex.ts` holds only the thresholds.

## Ladder
- One try is one change plus one test run.
- Tries 1 and 2: fix it yourself.
- Try 3 fails: call the helper.
- Still failing after the helper: stop.
- Stop at once when the card and the docs disagree, a rule reads two ways, the work needs a file the card doesn't name, or the only way to green is a shortcut.
- A milestone marked STOP: report, then wait.
