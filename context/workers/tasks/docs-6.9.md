# Task card: the docs for 6.9 (a strategy on more than one orb)

**Owner:** Worker 5 · **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-docs69` · **Branch:** `docs/6.9-lanes` (from main, set up) · **Notes:** `context/workers/notes/docs-6.9.md` · **Written by the manager, 2026-11-20.**

## What it is

6.9 is being built now (Worker 3, `step/6.9-orbs`). Its docs are written here, in parallel, and merge **together with** 6.9. They state the settled design: a deployment belongs to its sector, each `trade` connection has a lane naming an orb, and a mission's trades carry their own orb. The decisions are in `context/reports/6.9.md` (Q1 to Q11) and the card `context/workers/tasks/6.9.md` (the manager's split migration).

## The edits

Each comes from `context/reports/6.9.md` section 6, step 8, or its Q10:
- [ ] **E1:** `docs/reference/laws/schema.mdx:20-21`. `deployments` holds sector, template version and each lane's values, plus a new row for `deployment_lanes (deployment_id, connection, orb_id, stopped_at)`. `missions` loses "orb, the thread it trades through".
- [ ] **E2:** `docs/concepts/strategies.mdx`. The "Today a deployment has one lane" line (near `:49`), and the "Built today … for one orb" note (near `:193`). Change them to say what 6.9 builds, marked as built in 6.9.
- [ ] **E3:** any other place the docs say a deployment or a mission has one orb. Grep `orb_id`, "one orb" and "its orb" in `docs/reference/composer`, `docs/reference/laws` and `docs/concepts`. Change only what 6.9 makes untrue. List each hit and your verdict in your notes.

## Rules

- Write only what 6.9's card builds. Where you're unsure whether 6.9 builds something, check its card. Don't guess, and don't write ahead of it.
- Read Worker 3's notes, `context/workers/notes/6.9.md`, read-only, for anything the build changed. Never edit Worker 3's files.
- **Done when:** `bun run docs:check` and `cd packages/spec && bun test` pass, logged. Report each edit with its before and after. **STOP.** The manager merges this with 6.9.
