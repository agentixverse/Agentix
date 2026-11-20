# Notes: plan-9.4b   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/9.4b.md and this notes file. Open questions: none. Helper not called.

## Facts found
- HEAD `1f89015`. Paper fills are fill.js and paper-core.js. fill.js:79-87 fires a stop inside a bar and treats anything else as a market fill at the open. No limit branch.
- paper-core.js:262-267 rests only order_type stop, and hold() at :222-235 locks coins for a sell or cost plus fee for a buy. A limit falls through to priceNow (:270).
- paper-dex agx.json:35-38 declares market and stop_loss only. spot.simulates is market and stop_loss (spot.ts:85). The door refuses any other type on paper (door.ts:100).
- Wake already replays the finest interval (paper-core.js:173-190). paper-dex intervals include 1m (agx.json:16-23, worker.js:33-35).
- The test engine fires one stop inside the bar and clears target with it (backtest-impl.ts:263-274). target is stored (:382) and never fired. fidelity_gaps is :434.
- strategies.mdx:146 is the tie rule. It is a bullet, not a numbered rule. limit.mdx:20-23 rules 1-4. oco is a different order; this step's case is two resting orders.
- Old repo: grep of limit buy, firedInBar and paper venue under agentix-retarded/host/src found nothing.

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

- A limit buy must not fill above its price, so slippage is capped at the limit. Written as Q1.
- The guess is the fill that loses more, which for a long is the stop. Written as Q3.
- OCO is not this step. Written in the answer.
- No helper call. The limit-versus-slippage reading is settled by limit rule 2.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
