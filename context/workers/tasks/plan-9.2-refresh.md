# Task card: refresh the 9.2b–9.2e plans onto the old app

**Owner:** Worker 5 · **Where:** read-only, main checkout (edit only `context/reports/9.2b.md`, `9.2c.md`, `9.2d.md`, `9.2e.md` and your notes) · **Notes:** `context/workers/notes/plan-9.2-refresh.md` · **Written by the manager, 2026-11-21.**

## What it is

The plans for 9.2b–9.2e were written for 9.1's hand-written frame. The base is now the old app, ported as it is (build plan "#### 9.1b"), and your `context/reports/ui-map.md` (with the manager's placements at its end) says which old screen each step lands in. Refresh each plan so a builder works **inside the old screen**, not on a new page.

## Milestones

- [ ] **P1.** For each of the four plans, add a "Refreshed 2026-11-21: on the old app" section and fix the Finished-shape rows in place:
  - the old file each change goes into (`agentix-retarded` path, which becomes `app/src/...` after the port), with the old component or organism it reuses;
  - which old hook it rewires, and to which new route;
  - each "Not connected yet: step N" it turns into a connected screen;
  - and any row that still says to make a new page: change it to the old screen, or say why the old app has no home for it.

  Keep the plans' decisions and tests. Change only where things go. **STOP.**

## Rules

Every claim carries a file:line from the old app and from the new host. The old app's version wins where it reads two ways.
