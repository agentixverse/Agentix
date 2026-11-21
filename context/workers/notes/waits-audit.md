# Notes: waits-audit   (owner: Worker 5)

## Now
Milestone: W2 done. STOP. Next action: wait. Uncommitted: context/reports/waits-audit.md, this notes file, and the card boxes. Open questions: none. The build plan was not edited.

## Facts found
- From 6.9 on there are 42 steps. Waits lines are at build-plan.md:848, 882, 930, 964, 1012, 1059, 1096, 1128, 1170, 1206, 1241, 1268, 1314, 1354, 1388, 1423, 1455, 1499, 1536, 1573, 1605, 1633, 1663, 1703, 1733, 1776, 1807, 1842, 1881, 1925, 1964, 2005, 2044, 2087, 2119, 2159, 2193, 2221, 2247, 2267, 2287, 2316, 2353, 2389, 2415, 2443, 2471, 2504, 2535.
- The table intro (build-plan.md:135) says the docs are written on the answer shown, so no step waits. Decision 47's cell says "open" (:183).
- decisions.mdx is rows A–O only (:11-25). No account stream, no Effect.
- together.mdx and notifications.mdx are not in the tree. blocks/ has overview, order, logic, listen.
- Master's ruling lines are finished shapes: 6.9b :862 (wait is Nothing :882) and 9.4c :1617 (wait is Nothing :1633).
- 9.1.md:104 says 37 goes to the Master; :117 says it is already decided.
- 6.8a.md:166 takes Q1–Q8. 6.7c.md has no manager section; D1–D6 are still the report's open list (:9). The step's wait is Nothing at build-plan.md:391, not :432 (that line is 6.7d). Door rule 3 is door.mdx:56 today, and state-machine.mdx:144 still says open is live or closing.
- Used by on the decisions table matches the waits lines from 6.9 on. No step names a decision the table does not list, except the account stream, Effect, the mode, and the four approvals.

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

- A table cell with an answer counts as answered, including cells with no "Decided" date, because :135 says the docs are written on that answer. Only "open" (47) is an unanswered cell.
- 9.6a's "decided from the thirty fills" is the step's measurement. The table already says the middle. It is not a hold in front of the step.
- Approving a page the step has not written is open, and it is not a decision made earlier.

## Tries
- Read-only. No test run. The card names none.

## Helper
- not called.

## Lessons
- A wait that names a decision the table has already answered holds the step for nothing. 9.1 and decision 37 are the example: the question is still written at :1314, and the answer is at :173.
