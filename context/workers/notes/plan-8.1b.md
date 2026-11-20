# Notes: plan-8.1b   (owner: Worker 4)

## Now
Milestone: P1 (plan) — done and ready to report as a STOP. Next action: send the manager report with `t3_thread_send`; no code was changed. Uncommitted: `context/reports/8.1b.md` (new) and this notes file. Open questions: none.

## Facts found
- `docs/reference/laws/policy.mdx:10-24`: tradespace fields `thresholds`, `max_at_risk_usd`; sector `reserve_floor_usd`; orb/sector caps; deployment/set rules.
- `docs/reference/laws/policy.mdx:29-37`: rule 3 (floor refuses entry when free money falls below floor), rule 4 (no limit refuses a close), rule 1 (tradespace→sector→orb→deployment in one function), rule 6 (live sectors only), rule 7 (test prices from history).
- `docs/concepts/policy.mdx:31`: "Policy is not a gate in front of the door... checks policy and creates the action in one step: two missions can't both spend the last of the reserve."
- `host-old/src/trading/engine.ts:44-75`: `Rules` only has orb/sector; `OrbView` carries per-day counts and `usd?`; no sector mode, no tradespace, no deployment slot.
- `host-old/src/trading/engine.ts:117-160`: `policy()` checks orb assets, sector modes, orb limits, sector count/caps; `decideClose` skips policy; no floor/tradespace.
- `host-old/src/trading/engine.ts:167-188`: `decideExploration` checks sector/orb per-day caps; `decideEntry` runs `policy()` with `newMission=false`.
- `host-old/src/trading/door.ts:24-43`: Zod `SectorPolicy`/`OrbPolicy` local; `door.ts:138-160` `orbView`, reads sector state + policies, computes `orbTradesToday`/`sectorTradesToday`/`orbOutTodayUsd`/`sectorOutTodayUsd`.
- `host-old/src/trading/door.ts:105-114`: `committedByMission` sums an orb's open positions + in-flight size per coin; basis for sector/tradespace committed sums.
- `host-old/src/trading/books.ts:73-82`: `balanceOf(db, account, asset)` and `balancesOf(db, orbId)` (asset accounts only); used for sector free-money sums across orbs.
- `host-old/src/trading/valuation.ts:25-42`: `valueInUsd` refuses missing/old/one-sided/crossed price; `valuation.ts:95-102`: `priced()` returns a cached conversion usable inside the door transaction.
- `host-old/src/trading/trading.ts:380-411`: `measureUsd` only runs for orb `max_per_trade`/`max_position`, prices `atRisk` per pair, uses `withBuffer` (1%).
- `host-old/src/trading/trading.ts:414-422`: `checkThresholds(sectorId)` evaluates sector thresholds via `refuseOverThreshold` outside `decide`.
- `host-old/src/reflex/studio.ts:176-196`: test Rules copy only sector modes/max_open_missions; `studio.ts:254-271`: `hasUsdLimit` requires orb per-trade/per-position and reads history for the risk asset only.
- `host-old/src/reflex/backtest-impl.ts:348-357`: test `measure()` returns `trade` + `committed()` only (the test book), for `decideStart`/entries.
- `host-old/src/api/server.ts:371-378`: `/price_source` routes as the tradespace-row precedent; `server.ts:406-417`: `/sectors/:id/policy` and `/orbs/:id/policy` exist; no `/tradespace/policy`.
- `host-old/src/infrastructure/migrations.ts:418-420`: `users` has `price_source` prepended (tradespace row id=1); `migrations.ts:896` is the last migration (`0033`).
- `packages/spec/build.ts`: schemas → `types/` and snippets; `packages/spec/index.ts` re-exports named validators; 8.1b moves `SectorPolicy`/`OrbPolicy` there and adds `TradespacePolicy`.
- `host-old/tests/parity.test.ts`, `limits.test.ts`, `migrate.test.ts`, `door.test.ts`: existing refusal-table and cap tests; 8.1b adds floor + tradespace rows there.
- 6.9 model: `context/reports/6.9.md` sections 1-7 (Answer first / Decisions / Finished shape by subsection / Spikes / Tests by file / Suggested order / Not checked), file:line on every claim.

## Decisions and why
From `context/workers/handbook.md`, "When to stop: the ladder", copied verbatim:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

Plan decisions (see `context/reports/8.1b.md` §2 for the quoted table): free money = sector `asset:<coin>` postings minus open `position:<mission>` postings, fees/platform/external/suspense/trading excluded, unpriced refuses; boundary is `free_after < floor` refuse, `== floor` pass; live-only skip with `OrbView.sectorMode`, paper positions not counted; tradespace cap = sum of live-sector `atRisk` + buffered trade; store as `users.policy` (not a new table); no `policy.changed` journal for tradespace; tradespace thresholds refuse at the door on aggregate live facts, no global kill raise; `deployment: {}` slot; one price snapshot; floor/tradespace history needed in tests.

## Tries
- Plan only: researched policy.mdx, door.mdx, engine.ts, door.ts, trading.ts, books.ts, valuation.ts, server.ts, migrations, studio.ts, backtest-impl.ts, then wrote `context/reports/8.1b.md` in the 6.9 shape and this notes.

## Helper
Not called. No stuck try and no rule reading two ways a helper could settle; the manager's open items (free-money basis, tradespace `policy.changed` journal) are recorded in the report §2/§7.

## Lessons
- The floor and the tradespace cap are two new layers over a working USD/measure seam; the missing work is plumbing new basises (free money, live-sector committed sum) into `measureUsd` and `policy()`, not new price machinery.
- The spec move (Sector/OrbPolicy → `policy.schema.json`) touches every policy caller at once; the report keeps it as its own milestone before any door logic.
- `measureUsd` today only runs for orb per-trade/per-position; the floor and the tradespace cap each need their own trigger, and a test must read history for every free asset, not just the risk asset.
