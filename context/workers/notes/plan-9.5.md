# Notes: plan-9.5   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/9.5.md and this notes file. Open questions: the catch-up cap of 8 is a recommendation. Helper not called.

## Facts found
- HEAD `d953cf5`. `checkin.due` and `user.answered` are in `LATER_TYPES` (`packages/spec/runtime/journal.ts:27-29`). `append` only writes keys of `SCHEMAS` (`host-old/src/trading/journal.ts:104`), and `SCHEMAS` spreads narrative, written and unwritten (`:23-26`), not `LATER_TYPES`. A closed mission refuses every type except chat, scout.said, user.feedback and mission.closed (`:81`).
- `asks_user` is already `"go"` on a logic block (`packages/spec/schemas/strategy.schema.json:840-843`). The same object forbids both `asks_scout` and `asks_user` (`:856-860`). The turn in `logic.rs:43-44` asks the scout with `{ asks, of: "user" }`, not `block.asked`. A deadline is stamped only when the body type is `block.asked` (`packages/composer/src/block/mod.rs:883`). The host then journals a missing type as `block.notified` (`host-old/src/composer/runtime.ts:179`).
- A scout ask whose deadline has passed moves to listening and does not run the catch (`block/mod.rs:1284-1288`). A door ask in that same loop is the timeout catch (`:1289-1292`). A late scout reply does the same move (`:1249-1253`). `fill` of `go` matches only `asks_scout` (`channel.rs:196-199`).
- The scout listens for `block.asked` (`scout.ts:17-27`). With no model it answers only `to: "scout"` (`:236`). With a model, `pending` does not look at `to` (`:118-141`), so a question meant for the person would wake the scout.
- There is no check-in route. The host clock is `recheckMs`, default 5s (`host.ts:311`, `:344-348`). `managers.tick` runs on that clock (`:348`).
- Screens rule 13 is `screens.mdx:55`. Agent-channel rule 10 is `agent-channel.mdx:72`. Logic rule 4 is `logic.mdx:28`. The schedule sentence is `agents.mdx:93`.
- Old repo: grep of `checkin`, `asks_user` and `every_ms` under `agentix-retarded` hit unrelated uses of the word "checking". No schedule and no question to the person.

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

- Silence is a no that returns the block to listening, which is logic rule 4 and the card's done-when. Agent-channel rule 3's timeout catch is the door branch the composer already separates. Written as Q1. No helper call: the card and the existing scout branch agree.
- One check-in per mission, stored in a new table because no journal type holds the next time. That migration is the STOP. Written as Q2 and Q3.
- A gap longer than one interval writes at most 8 dues, then jumps ahead. The two-turn test steps one interval at a time so each due is its own wake. Written as Q3.
- A question with `to: "user"` does not wake the scout. Written as Q4.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
