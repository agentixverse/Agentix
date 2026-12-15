# Issues to fix — found 2026-12-14 (Master thread, UI simplification pass)

Each line says where it was seen. "Checked" = reproduced by me in this session.

## Host / engine (not UI)

1. **Fixed 2026-12-15:** `parseOhlcvRow` in `threads/coingecko/logic/coingecko-core.js` (v1.0.3) now converts GeckoTerminal's USD bar volume (`row[5]`) into base-token units (`volume / close`), matching `fill-math.ts` `volumeCap()`. Was: **Replay sizing is broken for tiny-price tokens.** BONK RSI example: 588 buy fills of ~$0.0005 each (qty 239 BONK at $2.2e-6), 0 closed trades, return −0.0002%.
2. **Fixed 2026-12-15:** the cause was its saved `pair` (`coingecko:sol` / `coingecko:usdc`); saved as v2 with `spl:` names and redeployed (run #2), and it replays (−0.22% vs −21.47% holding, 30 days). Same cause as 26. Was: **The running SOL EMA Pullback can't be replayed:** "The pool and strategy assets differ. Rebuild this idea before replaying it." The deployed copy's pair does not match its pool. Checked: home dashboard replay of deployment #1.
3. **Fixed 2026-12-15:** `detectArchetype()` in `packages/harness/src/builder.ts` now matches plural `pullbacks?` and checks RSI/oversold before generic `drop(s)`/`dip` words. Was: **The prompt writer picks the wrong archetype.**
   - "Buy SOL when RSI drops below 30, sell above 70" builds a **dip buyer**, because the word "drops" wins over "RSI".
   - "Buy JUP on pullbacks in an uptrend" builds **RSI**, not EMA pullback.
4. **Fixed 2026-12-15 (blocking + indicator memoization):** replays run on worker threads (`host/src/replay-worker.ts`), `/api/bootstrap` answers in 0.02 s mid-replay, kept replays return in ~0.1 s (migration 0005), the sweep runs separately (`POST /api/studio/sweep`), and `createPureIndicatorInvoker()` (`host/src/indicators-wasm.ts`) now memoizes deterministic TA-Lib WASM calls per replay batch (4,000-entry bounded cache) so the 3 cost stress-test scenarios never recompute identical indicator series 3× over. Was: **A replay blocks the host.**
   - One 30-day replay takes ~20–25 s.
   - While replays run, `/api/bootstrap` took 18 s.
   - The host looks single-threaded on backtests, so they need a worker or a queue.

   Checked: timed.
5. **Fixed 2026-12-15:** copied `AGENTIX_MODEL`, `AGENTIX_MODEL_URL`, and `AGENTIX_MODEL_KEY` from `agentix-full/.env` into `.env` (gitignored, `chmod 600`; no wallet envs). Restart the host to activate (`assistant.configured: true`). Was: **No assistant model is configured** (`assistant.configured: false`).
6. **Fixed 2026-12-15:** see item 30 (`deployments.last_bar` is now recorded on `.bar.` room messages). Was: **The deployment never reports `lastEvalAt`.**
7. **Fixed 2026-12-15:** `formatJournalEntry` in `host/src/composition.ts` now writes plain sentences for `chat`, `block.moved`, `policy.changed`, `mission.live/closing/closed`, and `tool.answered`. Was: **Journal wording is raw.**
8. **Fixed 2026-12-15:** `packages/harness/src/graph.ts` now extracts template sizing/risk inputs (`qty`, `base_qty`, `stop_pct`, `tp_pct`, `risk_atr`, `trail_atr`, `tp_r`) and `app/src/lib/plain.ts` formats fractional percentages (`0.06` → `6%`). Was: **Examples carry no USD order size, stop or take-profit in `visualGraph`.**
9. **Fixed 2026-12-15:** assets are named by their last part; an EVM token shows a shortened address (`0x4200…0006`), and a strategy with no pair input says "No pair set" instead of a made-up SOL / USDC (`assetSymbol` in packages/harness/src/graph.ts). Was: **`strategyToVisualGraph` mislabels EVM pairs.** ETH Pullback (pair `eip155:8453/erc20:…`) shows "EIP155 / EIP155". It splits on the first `:`.
9c. **Fixed:** the host now refuses a second run of a strategy that is already running (409). Deploy takes `strategyId` and adds a version to that strategy instead of making a new one. Strategies saved before this fix can still be doubled: "SOL RSI Reversion" exists twice (ids 2 and 3).
9b. **Fixed 2026-12-15:** limits can now be set from Guardrails (sector) and an orb's Settings tab (`PUT /api/sector/policy`, `PUT /api/orbs/:id/policy`). See "Found 2026-12-15" below for what is still open about them.

## Found 2026-12-15 (limits, orb page)

Context: limits are the rules the door checks on every new buy (docs/reference/laws/policy.mdx). Count limits need nothing; dollar limits need a price. Enforcement is in `packages/tradespace/src/trading/engine.ts` `policy()` (~L93), reached through `checkStart` / `admitEntry` for both strategy orders and hand orders (`trading.ts` L1289, L1311, L1372). Proven by `packages/tradespace/tests/limits.test.ts` (count limits refuse; a close is never blocked) and live on 2026-12-15 (a $5 per-trade limit refused a $50.59 buy; 0 trades a day refused the next buy).

19. **Fixed 2026-12-15 (strict fail-safe + 1 fresh retry):** Guardrails banner (option a) + `measureUsd()` in `packages/tradespace/src/trading/trading.ts` now retries once (200 ms) on `NoValue` or stale (>60 s) quote before failing safe (option c). **A dollar limit refuses any order it can't price.** Affects `max_per_trade`, `max_position`, `max_out_per_day` (orb), `max_out_per_day` and `reserve_floor_usd` (sector), and `max_at_risk_usd` (tradespace, live only).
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
30. **Fixed 2026-12-15:** `packages/tradespace/src/strategy/composer/runtime.ts` now records `deployments.last_bar` whenever a `.bar.` room message is delivered to a deployment, feeding `lastEvalAt` and `last_checked_at`. Was: **Nothing writes `deployments.last_bar`,** so `lastEvalAt` (item 6) and a mission's `last_checked_at` (`mission-list.ts` ~L153) are always empty.
31. **Fixed 2026-12-15:** deleted identical duplicate "SOL RSI Reversion" (id 3; kept id 2). Was: **"SOL RSI Reversion" is still saved twice (ids 2 and 3)** (item 9c).

## UI (app/)

10. **Fixed 2026-12-15:** the Full tree view draws the real tree (`TreeCanvas.tsx`), with a Setup card on top; the 5-card view is the Summary tab. Was: **The strategy canvas is a lossy summary** (see the section below). It only draws Signal → When → Do from `strategyToVisualGraph`. Nested `line/if/race/watch/let/set/call` blocks (Scout calls, protection races, state writes) are not drawn.
11. **Ask AI and patching only work on the fields** the 3-node graph exposes.
12. **Fixed 2026-12-15:** `StrategyView` `Rules vN` now opens a version-history dropdown (`GET /api/strategies/:id`) listing every saved version (`v1`, `v2`, …) and loading any older version as a draft. Was: **A strategy column shows only the latest saved version.**
13. **Sweep "apply" in the full report** re-patches via the field key. It is untested on strategies whose field isn't in the graph.
14. **The kill switch lift** uses one DELETE per kill. It is not verified against a host with several kills.
15. **Fixed 2026-12-15:** `InsightsToast` now uses a compact full-width banner on phones (`< 640px`) and its fixed corner card on desktop. Checked at 390 px: home, strategy, and orb pages lay out cleanly. Was: **Not tested on mobile widths.**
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
