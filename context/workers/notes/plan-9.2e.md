# Notes: plan-9.2e   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/9.2e.md and this notes file. Open questions: none. Helper not called.

## Facts found
- HEAD `79eaa20`. Plan as if 6.10a and 7.2a have landed. 6.10a replaces the studio's reflex replay with a composer replay and a test report. 7.2a adds fitting, sources including scout, reasons inside fitted, and POST /deployments/:id/chat.
- strategies.mdx:18 templates are tradespace-wide, current sector first. :180-188 deploying steps. :197-203 undeploy's two choices. :221 with no model the order ticket fills one-trade.
- strategy-file.mdx:48-59 rules 1, 5, 11, 12. Example tree at :83.
- blocks/overview.mdx:127-129 the side pane's five things. Rule 2 at :134, the card's two letters.
- runtime.mdx:35 Trace is one line per block per cycle. composer.trace.schema.json:27-54 from/to are the block states.
- scout-tools/read.mdx:11 fields, properties, store, up to 16 trace lines.
- deployments.mdx:24-29 rules 1-6. expectations.mdx:81-86 rules 11-13.
- state-machine.mdx:452-468 test machine. :470 deployment machine.
- modifiers.mdx:37 rule 5. Tutorial docs/tutorials/snap-to-the-tick.mdx:16-26 is the CEL the helper may write. The tool's field is tick_size (tool.instruments.output.schema.json:109), not instruments.tick.
- Decision 42 is build-plan.md:178. The door refuses an off-tick price. The studio reminds. It does not snap a value the user wrote.
- server.ts:222 POST /templates still saves reflex blocks. No GET /templates. No POST /templates/check. Deploy routes :233-258. Tests :259-284. testView :144-148. Undeploy refusal is commands.ts:163-164, and the client receives details at server.ts:529.
- templates have no sector column (migrations.ts:241-247). template_versions have no file column yet (7.2b adds it). deployments.file is migrations.ts:859.
- composer check returns passed plus names plus file, or refusals with block (lib.rs:33-74). file.rs:28 Refusal has block.
- deploymentView returns from, not sources (commands.ts:110). 7.2a renames it.
- blockTool read exists for a live mission (manager.ts:126, scout.ts:77). No HTTP route calls it for the app.
- A commit's trace is on ComposerAnswer (composer-spawn.ts:52). It is not stored for the app.
- Old studio: strategy-studio.tsx:7-16 server validity, no local tree surgery. compile-approval.tsx:10-27 itemised choices. undeploy-dialog.tsx:21-24 the question comes only from the refusal.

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

- Templates have no sector, and the docs say the current sector comes first. Written as Q1, with a migration.
- Check does not return block numbers on success. The spike compares a local numbering function with a planted refusal. Written as Q2.
- The snap helper must not invent an instruments connection. Written as Q3.
- No helper call.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
