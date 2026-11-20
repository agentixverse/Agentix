# Notes: plan-9.3   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/9.3.md and this notes file. Open questions: none. Helper not called.

## Facts found
- HEAD `76ebe07`. Screens over existing routes. No new money path except flatten, which the kill and revoke routes already send.
- kill-switch.mdx:50-57 rules 3, 4, 10. Registry :63-81. Revoke steps :87-93. Price source clears at :93.
- policy.mdx:10-18 layers. :39 a stop at the venue holds offline. :45 the UI says which limits hold offline.
- door.ts:24-47 SectorPolicy and OrbPolicy. No reserve floor in the code yet; 8.1b adds it and GET/PUT /tradespace/policy.
- getSector omits policy (sectors.ts:11, :17-19). getOrb omits it (orbs.ts:28). PUT replaces the whole object (sectors.ts:63-68).
- standingKills has no lifter (kills.ts:73-86). REASONS.lifter is you, condition, or final (:27-57). liftKill refuses a condition kill (:126-127). trading.kill always raises pressed (:965-969) and flatten calls exitScope. lift returns the standing list (:974-977).
- Revoke body is { flatten?: true } (server.ts:111). revokeRelease forgets the price source when the release was installed (revoking.ts:30). publicRelease has state, not what revoking waits on (server.ts:150-163). nothingOpen is orbs.ts:146.
- Price source GET/PUT server.ts:371-377. forgetPriceSource valuation.ts:55. No journal write.
- agx --json prints and does not write a file (cli.ts:44). Report shape is TestReport (test.ts:32-33).
- Attach is { thread } (server.ts:71, :497). Detach is DELETE :500.
- Old app has no kill or policy screen. Threads page lists the local registry and refuses a fake install (observatory/threads.tsx:32-39). Policy was removed from onboarding (onboarding-slides.tsx:52-58).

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

- The screen cannot edit a policy it cannot read. Written as Q1.
- Who may lift is in the registry, not in the kill row. Written as Q2.
- --json prints. The page draws a saved report. Written as Q4.
- No helper call.

## Tries
- P1: no code change. No test run.

## Helper
- not called.

## Lessons
- Lesson (plan-7.2b): give the helper only the question template, never the handbook or its Reporting section.
