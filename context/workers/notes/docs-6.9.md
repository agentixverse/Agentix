# Notes: docs-6.9   (owner: Worker 5)

## Now
Milestone: E1–E3 done. STOP. Next action: wait. Uncommitted in the worktree `/Users/kelvx/Dev/projects/hackathons/agentix-docs69` on `docs/6.9-lanes`: docs/reference/laws/schema.mdx, docs/concepts/strategies.mdx, docs/concepts/orb.mdx, docs/reference/laws/door.mdx, docs/reference/laws/permutations.mdx. The card boxes are ticked. Open questions: none.

## Facts found
- 6.9's finished shape (`context/reports/6.9.md` Q1–Q11, card `context/workers/tasks/6.9.md`): a deployment belongs to its sector; `deployment_lanes (deployment_id, connection, orb_id, stopped_at)`; a mission's trades carry their own orb; `deployments.orb_id`, `missions.orb_id` and `missions.thread_id` drop last. `deployments.trade` stays one trade (migration `0022-trade` still adds it). Scout picking a lane is 7.2a.
- Worker 3's notes (`context/workers/notes/6.9.md`), read only: M0, waiting for M1. On-disk `0034` still rebuilds tables. The design is unchanged. These docs state the finished design.
- Check 7 reads step ids only from the first "build plan" in a page note (`packages/spec/tests/closure.test.ts:117-121`). "built in 6.9" names no step. The three page notes that 6.9's plan names (schema, strategies, orb) say "built in build plan 6.9".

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

- E3 verdicts. Changed: door.mdx note ("on one orb per deployment" → lanes name the orbs); permutations.mdx runner row (one lane stops; the deployment stops only when it was the last). Left: schema "A deployment's `trade` is one trade" (6.9 does not drop that column); concepts/door.mdx:6 "trades on one orb" (an action still has one orb; 6.8a is the rest); strategies.mdx:219 "one list on one lane" (7.1, one trade); expectations.mdx:72 and order.mdx:42 "its orb" (the policy range on that order's orb); state-machine.mdx "its orb" (the action's or the thread's orb); sector.mdx:14 already "one or more"; permutations.mdx:135 "one orb" is the create-retry unit and :152 "one orb's reconciliation" is a fault unit; kill-switch.mdx:125 "one orb" is two reasons over one orb; orb.mdx:25-29 already describes lanes.

## Tries
- Try 1: the three notes said "built in 6.9" with no "build plan". `cd packages/spec && bun test` EXIT 1, 1840 pass, 3 fail, check 7 on concepts/orb, concepts/strategies, reference/laws/schema ("the note names no build step"). Log `/tmp/claude-501/w5-docs69-spec.log`. docs:check on that text EXIT 0, `/tmp/claude-501/w5-docs69-check.log`.
- Try 2: those three notes say "built in build plan 6.9". `bun run docs:check` EXIT 0, validation passed, no broken links, `/tmp/claude-501/w5-docs69-check2.log`. `cd packages/spec && bun test` EXIT 0, 1843 pass, 0 fail, `/tmp/claude-501/w5-docs69-spec2.log`.

## Helper
- not called.

## Lessons
- A page note that says "settled" has to contain the words "build plan" and a step id, or check 7 fails even when the sentence is true.
