# Issues to fix — found 2026-12-14 (Master thread, UI simplification pass)

Each line says where it was seen. "Checked" = reproduced by me in this session.

## Host / engine (not UI)

1. **Replay sizing is broken for tiny-price tokens.** BONK RSI example: 588 buy fills of ~$0.0005 each (qty 239 BONK at $2.2e-6), 0 closed trades, return −0.0002%. The order is far below the strategy's size, so the entry fires every bar. Checked: `POST /api/studio/backtest` with the author output for "Buy BONK when RSI is oversold…". The template sizes by `qty: 50000000` (by deploy), not USD; the replay seems to read it wrong.
2. **Fixed 2026-12-15:** the cause was its saved `pair` (`coingecko:sol` / `coingecko:usdc`); saved as v2 with `spl:` names and redeployed (run #2), and it replays (−0.22% vs −21.47% holding, 30 days). Same cause as 26. Was: **The running SOL EMA Pullback can't be replayed:** "The pool and strategy assets differ. Rebuild this idea before replaying it." The deployed copy's pair does not match its pool. Checked: home dashboard replay of deployment #1.
3. **The prompt writer picks the wrong archetype.**
   - "Buy SOL when RSI drops below 30, sell above 70" builds a **dip buyer**, because the word "drops" wins over "RSI".
   - "Buy JUP on pullbacks in an uptrend" builds **RSI**, not EMA pullback.

   Checked: `POST /api/studio/author`.
4. **Fixed 2026-12-15 (the blocking part):** replays run on worker threads (`host/src/replay-worker.ts`); `/api/bootstrap` answers in 0.02 s during a replay. **Still slow:** a 30-day 1h replay with its parameter sweep takes ~25 s end to end. Measured with the new `replay.timing` host log line: pool lookup ~1 s, bars ~15 ms, the main replay (3 cost variants) ~10–12 s, the 5-row sweep ~12 s. Running the sweep beside the main replay did not shorten it (24.7 s vs 25 s), and unbounded workers fought over the cores (one replay took 94 s with ~7 running), so at most 2 replay workers run at once and the app now asks for the sweep separately (`POST /api/studio/sweep`) after the replay answers: the Backtest tab shows results in ~12 s, the report's Parameter sweep tab fills in ~12 s later. The replay itself is still ~12 s. Next: profile `replayCosts` (packages/tradespace/src/strategy/studio/replay.ts) per bar; the indicator calls (`indicators.ema` over all bars on every bar) are the first suspect. Was: **A replay blocks the host.**
   - One 30-day replay takes ~20–25 s.
   - While replays run, `/api/bootstrap` took 18 s.
   - The host looks single-threaded on backtests, so they need a worker or a queue.

   Checked: timed.
5. **No assistant model is configured** (`assistant.configured: false`). "Ask AI" answers come from the deterministic writer.
6. **The deployment never reports `lastEvalAt`.** Runtime has to show "Not reported" even after 4 h live. Checked: bootstrap deployment fields.
7. **Journal wording is raw.** Entries like `chat` and `Composer block root: idle → listening` reach the UI as-is. The host `summary` field needs plain sentences.
8. **Examples carry no USD order size, stop or take-profit in `visualGraph`.** Their action node only has `max_hold_ms`, so the cards can't show size or risk.
9. **Fixed 2026-12-15:** assets are named by their last part; an EVM token shows a shortened address (`0x4200…0006`), and a strategy with no pair input says "No pair set" instead of a made-up SOL / USDC (`assetSymbol` in packages/harness/src/graph.ts). Was: **`strategyToVisualGraph` mislabels EVM pairs.** ETH Pullback (pair `eip155:8453/erc20:…`) shows "EIP155 / EIP155". It splits on the first `:`.
9c. **Fixed:** the host now refuses a second run of a strategy that is already running (409). Deploy takes `strategyId` and adds a version to that strategy instead of making a new one. Strategies saved before this fix can still be doubled: "SOL RSI Reversion" exists twice (ids 2 and 3).
9b. **Fixed 2026-12-15:** limits can now be set from Guardrails (sector) and an orb's Settings tab (`PUT /api/sector/policy`, `PUT /api/orbs/:id/policy`). See "Found 2026-12-15" below for what is still open about them.

## Found 2026-12-15 (limits, orb page)

Context: limits are the rules the door checks on every new buy (docs/reference/laws/policy.mdx). Count limits need nothing; dollar limits need a price. Enforcement is in `packages/tradespace/src/trading/engine.ts` `policy()` (~L93), reached through `checkStart` / `admitEntry` for both strategy orders and hand orders (`trading.ts` L1289, L1311, L1372). Proven by `packages/tradespace/tests/limits.test.ts` (count limits refuse; a close is never blocked) and live on 2026-12-15 (a $5 per-trade limit refused a $50.59 buy; 0 trades a day refused the next buy).

19. **Option (a) done 2026-12-15:** Guardrails shows "A dollar limit couldn't be checked N times in the last day…" when buys were refused for want of a price. Options (b) and (c) still need the owner. **A dollar limit refuses any order it can't price.** Affects `max_per_trade`, `max_position`, `max_out_per_day` (orb), `max_out_per_day` and `reserve_floor_usd` (sector), and `max_at_risk_usd` (tradespace, live only).
    - Where: `trading.ts` `measureUsd()` (L738). When any of those limits is set, it prices the trade and every open mission through `deps.valuation.quoteOf(asset, { mode })`. A price older than 60 s, a thread that can't quote, or an asset with no source throws `NoValue`, which becomes `Refused("policy", "the limit is in USD and this can't be valued: …")`. A closed market becomes `Refused("instrument", "the market for X is closed…")`.
    - Effect: with a dollar limit on, a strategy stops buying whenever its price thread is slow or down. The refusal is safe (no unpriced order gets through) but silent to the user apart from a journal "blocked" line.
    - The sector reserve floor and the live tradespace limit also price every other open mission in the sector, so one unpriceable coin anywhere blocks every buy.
    - Fix options: (a) keep refusing, but show it: a Guardrails banner "Dollar limits can't be checked: no price for X" and a count of refusals; (b) let the user pick per limit "refuse when unpriced" vs "use the last known price up to N minutes old"; (c) at least retry once with a fresh quote before refusing. Decide with the owner; (a) is the minimum.
20. **Fixed 2026-12-15:** `missionsOfSector`/`missionFigures` value any non-empty result (`> 0`), and the host workaround is gone. Not yet seen live: no mission in sector 1 has closed with a result. Was: **One-asset mission results get no USD value.** `mission-list.ts` `missionsOfSector()` sets `realized_usd` only when `realized.length > 1`, so a mission that ends with only a USDC profit/loss (the usual case) has `realized_usd: null`. The new orb route `GET /api/orbs/:id/missions` (host `composition.ts` `orbMissions`) values those itself as a workaround. Fix the condition in the engine (`> 0`) and drop the workaround; check what else reads `realized_usd` first.
21. **Fixed 2026-12-15:** the engine writes dollars (`usd()` in packages/tradespace/src/trading/engine.ts); `plainReason` stays only to read entries written before. Was: **Refusal reasons arrive as raw units.** The door writes e.g. "5058564800 fiat:usd is over the limit of 500000000 per trade" (1e-8 USD units). The app rewrites them with a regex (`app/src/lib/plain.ts` `plainReason`), which breaks if the engine's wording changes. Fix: the host sends dollars, or a structured refusal `{ limit, value, unit }`, and the app formats it.
22. **"Missions holding at once" (`max_open_missions`) counts only missions in `live`/`closing`** (`MISSION_HOLDING`), not ones that are still exploring. This matches docs/concepts/policy.mdx ("counting runs only") but surprises people; the UI label says "holding" for that reason.
23. **Fixed 2026-12-15:** Guardrails history shows each change old → new ("Per trade none → $5"), by comparing with the previous change of the same scope in the loaded journal. Was: **Limits have no per-limit history in the UI beyond "Sector/Orb limits changed".** The journal `policy.changed` entry has the full policy; showing what changed (old → new) would help.
24. **Thread panels: asks wired 2026-12-15.** `POST /api/threads/:name/tools/:tool` calls one of a thread's own tools (404 for anything not in `manifest.tools`, so no `trade`/`transfer`/`cancel`), on the orb's instance when `orbId` is sent. The panel's `tool:<name>` merges the output into its data, `download:<name>` saves `{ filename, content, mime? }`, and a slot's `init` runs on open. Still open: `connect` only says it isn't available (no credentials form or secret store in this app); no installed panel has a button yet, so the asks are checked by calling the route, not by a click. Earlier notes: **Thread panels: built for viewing on 2026-12-15, buttons not yet.** Ported from agentix-full: host `host/src/threads-ui.ts` (allow-list checker + bridge srcdoc, from `host-old/src/threads/ui.ts`), route `GET /api/threads/:name/ui/:slot`; app `ThreadPanel.tsx` (sandboxed iframe, one MessagePort, unmounts on a second load) and "Manage account" on the orb header opening a side sheet. coingecko 1.0.1 ships `ui/orb.html`. Still open:
    - A panel's buttons (`data-ask`: `tool:<name>`, `download:<name>`, `connect`) do nothing: this host has no `POST /instances/:id/tools/:tool` route.
    - `init` tools aren't called on open, for the same reason.
    - The panel is always sent the light theme (the app has no dark mode yet).
    - A release that asks for more (new rooms, hosts, permissions) waits for a person: the Threads page now shows "Version X is waiting for you" with Install update (`POST /api/threads/:hash/trust`). coingecko 1.0.1 was installed this way on 2026-12-15; it also listens to `clock.4h` and `clock.1d`, which were already in the folder before this session.
    - Headless Chrome screenshots at 2× clip sandboxed iframes to a quarter; check panels at 1× (`deviceScaleFactor: 1`).
25. **The host doesn't reload code.** It runs as `bun host/src/main.ts` with no watch, so host changes need a manual restart (done three times on 2026-12-15). Started detached; log at the session scratchpad `host.log`.
26. **Fixed 2026-12-15:** same cause as 2 (strategy 1's saved pair). Gone from the log after the redeploy. Was: **Startup warning from the coingecko thread:** `agentix:thread: list failed: Unsupported quote asset "coingecko:usdc"; expected "spl:usdc"`. Something lists assets with the old `coingecko:` prefix. Hand orders must use `spl:sol` / `spl:usdc`.
27. **Test entries in the live journal.** Checking limits on 2026-12-15 wrote ~8 `policy.changed` and 2 `blocked` entries to sector 1; the journal is append-only so they stay. All test limits were cleared afterwards (`policy: {}` on sector and orb 1).

28. **"Since start" is only right for paper orbs.** The orb header shows `equity − startingUsdc`. `startingUsdc` comes from `orbs.paper.starting` (host `composition.ts` ~L582), and falls back to `config.defaultStartingUsdc` ($10,000) when it is missing.
    - Paper is exact: a paper orb gets one opening balance (`connect.ts` posts it against the ledger's `external` account), and simulated threads can't transfer (docs/concepts/capabilities.mdx rule 9), so no money ever comes in or out after the start.
    - Live would be wrong in two ways: a live orb has no `paper.starting`, so it would show the $10,000 fallback; and any deposit or withdrawal would show up as profit or loss.
    - Fix (before any live orb): measure against **net money put in**, not a starting number. Sum the orb's ledger legs on the `external` account (opening balance + deposits − withdrawals), each valued in USD when it was posted, and show "+$X on $Y put in". The ledger already records every flow through `external`, so this needs no new bookkeeping, only a per-orb sum. Performance (the orb's P&L chart) already uses closed missions' realized results, so it is not affected by deposits.

29. **Replays depended on CoinGecko accepting anonymous calls.** CoinGecko answered the SOL benchmark with HTTP 403 ("Please add a descriptive User-Agent"). **Fixed 2026-12-15:** coingecko 1.0.2 sends `User-Agent: Agentix market-data thread (coingecko)`; the benchmark returns points again. Any other thread calling a public API should send one too.
30. **Nothing writes `deployments.last_bar`,** so `lastEvalAt` (item 6) and a mission's `last_checked_at` (`mission-list.ts` ~L153) are always empty. The app no longer shows "Not reported", but the field is dead until the composer records the last bar it evaluated.
31. **"SOL RSI Reversion" is still saved twice (ids 2 and 3)** (item 9c). Not deleted: deleting a saved strategy can't be undone, so the owner should pick which one goes.

## UI (app/)

10. **Fixed 2026-12-15:** the Full tree view draws the real tree (`TreeCanvas.tsx`), with a Setup card on top; the 5-card view is the Summary tab. Was: **The strategy canvas is a lossy summary** (see the section below). It only draws Signal → When → Do from `strategyToVisualGraph`. Nested `line/if/race/watch/let/set/call` blocks (Scout calls, protection races, state writes) are not drawn.
11. **Ask AI and patching only work on the fields** the 3-node graph exposes.
12. **A strategy column shows only the latest saved version.** The API returns `versionId`/`versionCount` but no list of older versions to open or compare.
13. **Sweep "apply" in the full report** re-patches via the field key. It is untested on strategies whose field isn't in the graph.
14. **The kill switch lift** uses one DELETE per kill. It is not verified against a host with several kills.
15. **Checked at 390 px on 2026-12-15:** home, a strategy and an orb page lay out. The orb tab row hid its "Balances match" note on phones (it crowded the tabs). Still open: the Insights card covers about a third of a phone screen until dismissed. Was: **Not tested on mobile widths** (the dock moves to the bottom; the canvas is 440 px high).
16. **Dev server.** A Vite dev server on :3000 (not started by me) serves the app. The host on :4848 serves `app/dist`, so the build has to be re-run for 4848.

## Process

17. **No git history before today's snapshot.** The vendored `agentix` folder was not a repo. Commit `4ae0299` is the snapshot, and branch `look-back` keeps it.
18. **Arc's CDP port dropped once mid-session** (Arc restarted). Screenshots fell back to the Chrome DevTools MCP until Arc was back.

## Is the new canvas as strong as the old agentix-full builder? No.

- **Old builder** (`agentix-full/app/src/components/strategy-builder/live-flow.tsx`):
  - draws the **whole strategy tree**, every block with its number (1.5a.2.2·4), kind (wait/let/call/set/if/race/watch) and binding;
  - draws nested groups (IF → THEN, LINE "Manage position", RACE "first wins", WATCH "reactive watch");
  - has Add step, Build/Test/Live tabs, and per-block trace.
- **New canvas:**
  - calls `strategyToVisualGraph` (packages/harness/src/graph.ts), which walks the tree but **collapses it into 3 summary nodes**: signal, trigger (entry/exit rules) and action;
  - I then draw those as 5 fixed cards: Buy when → Buy, Sell when → Sell.

**If ETH Pullback (the screenshot) is loaded in the new UI:**
- It shows a pair card, one "Buy when" card and one "Sell when" card.
- It loses the Scout confirmation call, `resolve_verdict`, the `enter_if_go` branch, the RACE of four exits and the WATCH that bumps `high_water`.
- So it hides most of what makes the strategy readable and safe.

**Fix (proposal):** draw the real tree, using the old builder's layout and the new card style.
- Each block becomes a card in its group.
- Groups are frames.
- The 5-card view stays only as a plain-words "summary" toggle.

Source of truth: `strategy.tree`, not `visualGraph`.
