# Task card: docs-drift-audit, where the docs and today's main disagree

**Owner:** Worker 5 · **Where:** read-only, in the main checkout (edit only your report and your notes) · **Notes:** `context/workers/notes/docs-drift-audit.md` · **Output:** `context/reports/docs-drift.md` · **Written by the manager, 2026-11-21.**

## What it is

Your D1–D6 report found eight sentences where the docs and the code disagreed, and nobody had noticed. Do the same sweep for the laws and the composer reference, against main as it is today (6.8a–c and 6.9b landed). Find; don't fix.

## Scope

- `docs/reference/laws/*.mdx` (door, state-machine, kill-switch, and the rest).
- `docs/reference/composer/*.mdx` and `docs/reference/composer/blocks/*.mdx`.
- Leave out what a step not yet built will change: 6.9 lanes, 6.10a/b, 7.x, 8.x, 9.x. The build plan's "Finished shape" for each step says what it changes. A sentence a future step makes true isn't drift; list it under "Waits on a step", with the step.

## Milestones

- [ ] **P1: the report.** For each numbered rule in scope, check it against the code (file:line). Write a table: rule (path:line, quoted), what the code does (file:line), the verdict (matches / drift / waits on step N). Then list each drift with a one-line suggested fix, saying which side is wrong where you can tell (the D1–D6 shape). Stop at about 40 drifts; if there are more, say so and rank by money path first. **STOP.**

## Rules

- Every claim carries a file:line you read today.
- Rule 11: a decision in the build plan's table is answered; quote its row instead of calling it open.
- Plain words. Don't edit `docs/`.
