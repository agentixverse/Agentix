# Task card: which "Waits on you" are already decided

**Owner:** Worker 5 · **Where:** read-only, in the main checkout (edit only your report and your notes) · **Notes:** `context/workers/notes/waits-audit.md` · **Output:** `context/reports/waits-audit.md` · **Written by the manager, 2026-11-20.**

## What it is

Each step in `context/build-plan.md` has a "**Waits on you.**" line naming decisions by number. The decisions table near the top of the build plan (`| 31 | …`) already answers many of them, and so do the Master's rulings recorded in the plan, but steps still say they wait. A step that thinks it's waiting gets held for nothing; decision 37 just was.

## Do

- [x] **W1: the table.** For every step from 6.9 on, list its "Waits on you" line. For each decision it names:
  - is it answered in the decisions table? (Quote the answer and its line.)
  - is it answered by a ruling recorded in a step, such as "The Master's ruling (2026-11-20)"? (Quote it.)
  - or is it really open?

  Also list each step plan in `context/reports/*.md` that says something "waits on the owner", "waits on you" or "goes to the Master", with the same three answers.
- [x] **W2: the report.** Write `context/reports/waits-audit.md`:
  - a table with one row per step and decision: step, decision, answered or open, where (file:line), and the quoted answer;
  - a short list of the **really open** ones, each with the question in one sentence, which steps it blocks, and what the docs already say that bears on it.

  **STOP.**

## Rules

- Quote; don't paraphrase an answer. Every claim has a file:line read today.
- Don't edit the build plan. The manager makes any changes from your report.
