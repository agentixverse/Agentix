# Notes: docs-settled   (owner: Worker 5)

## Now
Milestone: D1–D4 done. STOP. Next action: wait. Uncommitted in the worktree: docs/reference/composer/runtime.mdx and docs/concepts/strategies.mdx, on docs/settled-fixes at 6711282. The card boxes are ticked. Open questions: none.

## Facts found
- deployment event is composer.event.schema.json:176, state enum deployed, paused, winding_down. take() stores it like scout_down and does not queue it (cycle.rs:453-459). A buy while it isn't deployed holds with "only exits run" (order.rs:52-53). The trace word is "winding down" (block/mod.rs:253). The event value is winding_down.
- Door answer price is optional number, "The fill price, when the action has filled" (composer.door-answer.schema.json:31-33). filled is a string (:28-29). The generated snippet lists only body, as_of and age, so it was left alone.
- Manager on 6.10a-spike1.md:54-55: the replay is a child process, a cancel is a kill, and past a few dozen cost points, memoize by the fill stream.
- The live test code still calls runInSandbox (studio.ts:321). The sentences that say where a test runs were updated to the settled process. The note's "Today ... in a sandbox" still matches that code, so it stayed.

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

- The deployment row follows the proposed sentence and adds "does not queue", because take() stores it the same way as scout_state.
- The sandbox sentence in the built note stayed, because runInSandbox is still the code.

## Tries
- D1–D4: one docs edit. docs:check EXIT 0 (/tmp/claude-501/w5-docs-check.log). packages/spec bun test EXIT 0, 1843 pass, 0 fail (/tmp/claude-501/w5-spec-test.log).

## Helper
- not called.

## Lessons
- A generated snippet that lists only the envelope is not the field list. The fields are in the schema.
