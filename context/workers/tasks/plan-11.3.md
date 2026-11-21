# Task card: plan for step 11.3

**Owner:** Worker 2 · **Where:** read-only, in the main checkout `/Users/kelvx/Dev/projects/hackathons/agentix` (edit nothing but your report and your notes) · **Notes:** `context/workers/notes/plan-11.3.md` · **Output:** `context/reports/11.3.md` · **Written by the manager, 2026-11-20.**

## What it is

Write the build plan for step 11.3, so a worker can build it from your plan without guessing. You change no code and run no host tests.

**The model to copy is `context/reports/6.9.md`:** its shape, its depth, and its file:line on every claim. Read it first.

## Read first

- Your step in `context/build-plan.md` ("#### 11.3 …"): What it is, Finished shape, Spikes, Do, Done when. Also read the steps around it, so you know what comes before and after.
- Every docs page in the step's "Read first", with the rules quoted by path and number.
- The code it changes. Find each place with grep, and read line ranges.

## State of main to plan against

- The door counts trades (6.8a).
- Strategy files run live on the composer in workerd (6.8b).
- Old deployments convert at boot, and the live reflex, `judge()` and `scout_on` are gone (6.8c).
- Indicators are TA-Lib tools on a data thread (6.9b).
- Deployments get lanes in 6.9 (being built now); groups 7 and 8 are planned in `context/reports/7.*.md` and `8.*.md`. This step runs the first two tutorials from a clean checkout: every command and every expected output, as a reader would meet them. Plan as if those have landed, and say where your step depends on them.

## Milestones

- [ ] **P1: the plan.** Write `context/reports/11.3.md` with these sections:
  1. **Answer first:** what changes, in plain words, and where the docs are ahead of or behind the code.
  2. **Decisions:** a table of questions, each with what the docs say (quoted) and a recommended default.
  3. **Finished shape, line by line:** each change, with its file:line, the rule it serves, and the test that proves it.
  4. **Spikes.**
  5. **Tests to add,** by file.
  6. **Suggested order, as milestones** of about an hour or ≤150 lines each, with the money-path and migration milestones marked STOP. The manager turns these into a task card.
  7. **Not checked.**

  **STOP** when written.

## Rules for this task

- Every claim about the code carries a file:line you read today.
- Where the docs and the code disagree, write it down as a decision. Don't pick silently.
- Your helper is for a rule you can read two ways. Log the question and answer.
