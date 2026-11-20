# Notes: plan-8.2a   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/8.2a.md, this notes file, the one-line Q6 edit in context/reports/7.2b.md, and the helper line in context/workers/notes/plan-7.2b-7.3.md. Open questions: none.

## Facts found
- HEAD `1395b12`. expectations.mdx:71-81 rules 1-11. Measures table :42-48. Host defaults :59-67. Open: resting orders, :115.
- order.mdx:9 says rule 12 is 9.2a. The rule itself is :42. policy.mdx:23 expectations field, :34 rule 8. journal.mdx:116, :128, :160-162. schema.mdx:23 already names `decided_price`. bar.mdx:33-34: `time` is open, `visible_at` is close. Example `sent` is 412 ms later (:51).
- quote.mdx:50-52 price source is midpoint vs fiat:usd. valuation.ts:10-14 and :24 do that. venueQuote is the pair (trading.ts:361-369). prepare reads it at :442 before measureUsd (:380-407).
- actions insert has `usd`, no `decided_price` (door.ts:211-213). send() moves to sent with no timestamp (trading.ts:317).
- SectorPolicy and OrbPolicy are strict and have no expectations (door.ts:24-47). setPolicy stores any JSON (sectors.ts:63-68, orbs.ts:218-223). A bad policy makes orbView unreadable (door.ts:149-151).
- expect is on the order schema (strategy.schema.json:1261). check.rs:175-188 checks normal ≤ limit only, not which measure applies.
- Journal types are LATER_TYPES (packages/spec/runtime/journal.ts:27-29). Host append will throw.
- Drifted content requires block, measure, value, normal, limit (journal.expectation-drifted.schema.json:125-132). Missed also requires by and on_miss (:149-156). value may be null.
- status output state includes resting (tool.status.output.schema.json:13-20). action machine sent → resting (machines.ts:51).
- Door ask carries block (door-bridge.ts:23) but AskRef is only id and to (trading.ts:237). Bridge drops the block (:171).
- measuredCosts (studio.ts:123-153) is the old slippage, against a signal bar, live fills only. backtest-impl.ts:246 adds slippage to a simulated fill. Different thing.
- open() inserts an issue (adjustments.ts:47-49). Scout listens (scout.ts:17-28) do not include expectation.missed. managers tick hears every journal type (host.ts:321) then filters.
- rules.ts:35-42: a `// proves:` comment in a host test counts a rule. Cases too.
- Decision 48 is build-plan.md:184. Decision 31 is :168, already matched.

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

- Rule 1 can be read as the USD midpoint or the pair midpoint. Written as Q1 with a default. Helper not called: the fill's price is in the pair, and the door already holds that quote.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
