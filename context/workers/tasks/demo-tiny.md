# Demo rebuild, tiny steps (2026-11-30, on the owner's order)

**Why this card exists.** All Phase D code was stripped from `main` back to `ca1e5689`. It is kept, for reference only, on the branch `wip/phase-d-snapshot-2026-11-30`. The one exception is the sidebar's Documentation link, which the owner asked for.

**How every step works:**
- One step is **one fix**, in **1–2 files plus one test**. Never more.
- A worker may read the snapshot branch to see an earlier attempt. It **never** copies a file over wholesale: it re-applies only the lines the step needs.
- Report with these parts:
  - the diff (paste it);
  - the test output (red, then green);
  - the tsc result.
- Then STOP. The Master reads the whole diff and re-runs the test before saying "next".
- Never delete or restyle existing UI.

| # | Step | Files | Who |
|---|---|---|---|
| T1 | Mission leak: `explore: { every }` starts at most one exploration per `every` (missions.mdx rule 2) | `host-old/src/composer/schedule.ts` plus one unit test | W1 |
| T2 | A strategy's bars come from the orb's thread that publishes market data (paper-net orb → paper-dex) | `host-old/src/reflex/lanes.ts`, one docs line in `uses-inputs-rooms.mdx:83`, plus one test | W1 |
| T3 | Dashboard shows $0.00: read `deployed.view.usd` | `app/src/components/organisms/dashboard-widgets.tsx` plus one test | W4 |
| T4 | The seed installs sector threads | `scripts/seed-demo.ts` | Master |
| T5 | True Markets connect panel shows on the orb page: the server lists `manifest.ui` slots, and the orb page gates on them | `host-old/src/api/server.ts` (one line), `$orbId.tsx` (one line), plus one test | next free worker |
| T6 | A True Markets starter strategy | `templates/truemarkets-starter.json` | after T2 |
| later | Threads page look, orb side panel, live mission side panel | one small step each, specified then | — |
