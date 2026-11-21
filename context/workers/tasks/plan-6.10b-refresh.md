# Task card: refresh the 6.10b plan against today's main

**Owner:** Worker 5 · **Where:** read-only, in the main checkout (edit only `context/reports/6.10b.md` and your notes) · **Notes:** `context/workers/notes/plan-6.10b-refresh.md` · **Written by the manager, 2026-11-20.**

## What it is

`context/reports/6.10b.md` (6.10b, "Each mode brings its own test part") was written before 6.8c and before 6.10a's decisions. Since then:
- 6.8c removed the live reflex;
- 6.10a decided the replay runs in a Bun Worker, driving the engine by asks (`context/reports/6.10a.md`, `6.10a-spike1.md`);
- the old engine fires every stop at the next open (`backtest-impl.ts:265-271` against `fill.js:79-87`; 6.10a R1);
- 10.1c puts modes in `packages/modes/` (`context/reports/10.1c.md`, Q1);
- 9.4b plans limits on paper (`context/reports/9.4b.md`).

## Do

- [x] **P1:** re-read each claim and line in `6.10b.md` against today's main.
  - Re-grep every file:line, and mark each one that moved or is gone.
  - Change any decision that today's facts change, and say why.
  - Add a section "Refreshed 2026-11-20" listing what changed.
  - Keep the 6.9 shape, and use the old code (rule 10) if the plan lacks that section.

  **STOP.**
