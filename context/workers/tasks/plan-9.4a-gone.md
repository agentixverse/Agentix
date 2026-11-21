# Task card: add the `gone` notice to the 9.4a plan

**Owner:** Worker 5 · **Where:** read-only, main checkout (edit only `context/reports/9.4a.md` and your notes) · **Notes:** `context/workers/notes/plan-9.4a-gone.md` · **Written by the manager, 2026-11-21.**

## What it is

The Master ruled (docs-drift #2) that a stop the venue drops must be re-armed, and that 9.4a owns the host's half. The build plan's 9.4a "Do" now has a line for it (grep `gone` in `context/build-plan.md`). Plan it inside `context/reports/9.4a.md`, in the same shape as the rest of that plan.

## Milestones

- [ ] **P1.** Add to 9.4a.md: a Decisions row, a Finished-shape row and a Tests row, plus a milestone in its Suggested order (STOP: money path). Answer each of these with file:line:
  - **The composer's half, as built:** `Step.gone`, `VenueGone { ask, by_us }`, and what the composer does with it. Grep `gone` in `packages/composer/src`; `cycle.rs:1010-1012` fills it with `vec![]` today.
  - **The wire:** where `gone` belongs in `packages/spec/schemas/composer.event.schema.json` (or the step input), and how the host hands it to the program (grep where `cycle`/`step` is called from `host-old/src/composer`).
  - **The trigger:** where the host learns that a resting stop ended `cancelled`/`failed` with nothing filled (grep `resting`, `open_orders`, `cancelled` in `host-old/src/trading`). How does it tell "by us" (our cancel, e.g. moving a stop, door rule 27) from "by the venue"? Quote door rule 27 and the stop rules.
  - **The test:** paper drops a resting stop; the next cycle re-arms it, once; our own cancel does not re-arm.
  - **Order:** 9.4a's stop moving (Q1, the owed stop) cancels stops too. Make sure a moved stop's cancel is `by_us: true`, so it isn't re-armed twice.

  **STOP** when written.

## Rules

Every claim carries a file:line read today. Where the docs and the code disagree, record it as a decision; don't pick silently. Use your helper on anything that reads two ways.
