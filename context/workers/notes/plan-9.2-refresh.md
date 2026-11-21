# Notes: refresh the 9.2b–9.2e plans onto the old app

## Now

**P1 done (2026-11-21).** Read the card, the four plans (9.2b 100 lines, 9.2c 145, 9.2d 87, 9.2e 110) and the manager's placements at the end of `context/reports/ui-map.md` (lines 113-123). Refreshed all four: added a "Refreshed 2026-11-21: on the old app" section and fixed Finished-shape rows in place (plus §2/§7 file mentions; each old claim carries file:line from the old app and the new host). **STOP reported.**

## Facts found

- **Manager's placements (ui-map, `context/reports/ui-map.md:113-123`, accepted by manager):** (1) placement + cadence → 9.2e; (2) `/probes` → 9.2e reads `GET /threads`; (3) the dashboard widgets not covered by the six figures stay "Not connected yet", 8.1a owes them by name; (4) DEX composition → 9.2d (the install screen); (5) `/backtests/strategies` calls `/tests` in 9.2e; (6) `POST /missions` stays 7.1; (7) `run-cycle` → 9.2b's "Look now".
- 9.2b: six fixed cards replace the whole canvas (`dashboard-canvas.tsx` 508 lines, `dashboard-widgets.tsx`, `constants/widget-registry.ts` 13 entries) on `routes/_main/dashboard.tsx` (`dashboard.tsx:26` active sector, `:30` `useSectorStream` SSE); look-now replaces run-cycle (`routes/_main/actions/$actionId.tsx` quick-action chips `:370-371`, `use-trades.ts` `useRunCycle` `:125-139` POST `/trades/:id/run-cycle`); history rewires `useAggregateTrades` (`history.tsx:3`, `use-trades.ts:40` GET `/trades/aggregate`) to `GET /missions` behind `DataSurface` (history.tsx:37). The registry's 7 non-figure widgets by name: `native.portfolio-value`, `native.active-trades`, `native.total-pnl`, `native.performance-chart`, `native.trades-table`, `native.sector-pnl`, `thread.placeholder`; the six figure widgets: `native.vs-inflation-flagship`, `native.win-rate`, `native.drawdown`, `native.per-pair`, `native.open-risk`, `native.deployments`.
- 9.2c: agents page is `routes/_main/observatory/agents.tsx` (`AgentsPage` :52, `Population` :107, `ScoutRow` :257 with `useSetPlacement` :265 / `useSetCadence` :263 from `strategy-studio` adapter); the officer card keeps the name (role + what it thinks about + past issues/reviews + daily closes); model budget lives in the settings theme card (9.1b decision), not on the agents screen; placement/cadence leave agents.tsx for 9.2e. Issue screen: old app has NO issues page (ui-map; plan §3) so it's a dedicated new page `routes/_main/issues/$id.tsx` off the pinned sidebar entry (old `app-sidebar.tsx`'s Issues never-fold block + `molecules/sector-switcher.tsx` for the marks, rules 10/12).
- 9.2d: orb page is old `routes/_main/observatory/orbs/$orbId.tsx` (`OrbDetailPage`-style header `:159-170`, `holdsPosition` `:120`, `use-orbs.ts` hooks); install screen is `routes/_main/observatory/threads.tsx` (`ThreadDetail` `:90-150`) with `use-thread-registry.ts` `useRegistry` (GET /api/threads :21-44) / trust (:92-99); DEX composition is `orb-create-modal.tsx`'s `dex_registry_id` (`:29`, `:104-123`, property `:215` "DEX thread for this network") owning asset choice from installed DEX threads — it moves onto the install screen.
- 9.2e: the studio is `components/organisms/strategy-studio.tsx` (+ `strategy-studio.ts` adapter) behind dead shells `routes/_main/observatory/strategies/*`; the plan's `app/src/studio/tree.ts`/`pane.tsx` are parts of that organism; placement/cadence & model budget read/written against `PATCH /strategies/:id { placement, cycle_minutes }` (strategy-studio.ts:230, 270) land as the strategy page's toggles rewired to the deployment's explore schedule (`host-old/src/composer/schedule.ts`); probes reads go to installed threads' manifests (`GET /threads`); backtests list calls `/tests`.
- New host facts cited: `/missions/:id/chat` `server.ts:344-346`; `GET /orbs/:id/balances` `:443-448`; `PUT /sectors/:id/policy` `:407-413`.

## Tries

- Looked for `/deployments` schedule routes: the new host has no explore-schedule write route (only approve/decline/pause/resume/undeploy at `server.ts:234-258`); the explore schedule itself lives in `host-old/src/composer/schedule.ts` (6.8b Q5) — flagged in 9.2e's "Not checked".

## Helper

Not called — the manager's placements in the accepted ui-map are the whole missing input, and they were read.

## Lessons

- The four plans differ in structure (Finished shape is §3 in 9.2b/9.2d, §4 in 9.2c/9.2e); the refresh section goes at the end of each plan (renumbering would break cross-refs), like the 9.4a/c precedent.
- Old app's `agents.tsx` (`AgentsPage` :52) — the officer card stays the page's grammar (Card/CardHeader/CardTitle + the old page's own line "Nothing here is stored and nothing is invented"), roster/`ScoutRow` go.
