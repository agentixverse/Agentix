# Notes: plan-11.1b   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/11.1b.md and this notes file. Open questions: none. Helper not called.

## Facts found
- HEAD `288d7d2`. 11.1a plan is the clock and the chance. This step consumes them. It does not add a second clock.
- Simulator rules 5 to 9 are state-machine-checks.mdx:29-33. Rules 10 to 13 are 11.1c.
- Failures table is state-machine.mdx:536-554, 17 rows. The stale-data row says no move until 9.6a (row 4).
- Paper drills already exist: lose_reply, reject_next, silence, rate_limit, change_balance, foreign_position, close_position (paper-core.js:303-318). paperDrill refuses a non-paper orb (sandboxes.ts:687).
- fault-dex names its faults in the asset (worker.js:7-22). FAULTS at worker.js:229. drift-net adds a balance with no action (worker.js:16). fault-net is the statement of a misbehaving venue (worker.js:5-12).
- fill.js prices with no clock (fill.js:1-4).
- createRunner calls generateText through the AI SDK (runner.ts:46). It has no slot for a stand-in model.
- Crash points are six rows (permutations.mdx:226-231). Token write is token.ts:18-21. Lock is one write of the pid (lock.ts:18). A release that asks for more stays scanned (releases.ts:173-175).
- stop() drains (host.ts:85, :437). start()'s failure path also stops the queue (host.ts:418-421). A crash must not call those.
- Old host: grep of fault-dex, lost_reply, simulator and pretend under agentix-retarded/host/src found no simulator and no fault venue.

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

- The sim lives in host-old/sim because that is the host that boots. Written as Q1.
- The schedule is built before boot from one Chance, so later id draws do not change which fault happens. Written as Q2.
- Stale data is produced and moves nothing until 9.6a. Written as Q3.
- The seed picks one of the six crash points. Dropping does not call stop(). Written as Q4.
- The trace prints clock time and the event, never the token. Written as Q5.
- No helper call. The stale-data row and the finished shape agree once "happens" means the event, not a new state move.

## Tries
- P1: no code change. No test run. The crash spike was not run.

## Helper
- not called.

## Lessons
- Lesson (plan-9.5): name a planned migration, never number it. This step has no migration.
- Lesson (plan-11.1a): a scan of the empty host/ tree proves nothing. The sim is written where the host actually boots.
