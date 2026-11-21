# Task card: ui-map, every old screen mapped to the new host

**Owner:** Worker 5 · **Where:** read-only (edit only your report and notes) · **Notes:** `context/workers/notes/ui-map.md` · **Output:** `context/reports/ui-map.md` · **Written by the manager, 2026-11-21.**

## What it is

The owner has made the old app's UI the base (build plan "#### 9.1b"): `agentix-retarded/app/src` is ported **as it is**, and only the wiring and new screens change. Worker 4 is porting it now. This map tells Worker 4 (P3) and every later 9.x step exactly what each old screen needs. The old app is at `/Users/kelvx/Dev/projects/hackathons/agentix-retarded/app/src`, a sibling folder (rule 10). It is in reach: read it there.

## Milestones

- [ ] **P1: the map.** For each old route in `routes/_auth` and `routes/_main` (19 files), and each organism it renders, write one row:
  - the old route and file:line;
  - what it shows and does: each data read and each write (the old `api/hooks/*` call it makes);
  - the new host route that serves it, from `host-old/src/api/server.ts` (grep the ROUTES table), or "none";
  - the build plan step that connects it: one already built, or the step that will (grep `context/build-plan.md`: 8.1a, 9.2a–e, 9.4, 9.5…);
  - and, for 9.3's new screens (`agentix-93/app/src/routes/controls/*`) and 9.2a's mission screen, which old screen each one belongs inside, by file.

  Then a short list of what the old app shows that no step plans to connect (a gap the manager must place), and of old screens that call the old host's own concepts (accounts, profile, probes…) with their nearest new-host meaning. **STOP.**

## Rules

Every claim carries a file:line from either app. Don't edit either app.
