# UI Audit Report — Slice 3: Strategies, Live Builder + Vela Chart & Missions

- **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-ui-strategies` (branch `feat/ui-audit-strategies`, off `main` @ `def24022`)
- **Verification target:** `http://localhost:3006` (worktree Vite dev server proxying to live host on `127.0.0.1:4848` with `AGENTIX_DATA_DIR=/Users/kelvx/Dev/projects/hackathons/agentix/.data`)
- **Browser:** Arc Debug CDP (`--port 9227`, isolated tab `C73D82A7`)
- **Screenshots directory:** `/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/ui-audit/strategies/`

---

## 1. Pages Audited

1. **`/observatory/strategies`** — Strategy deployments & templates index
2. **`/observatory/strategies/new`** — New Strategy Builder (Build / Test / Live + Vela chart)
3. **`/observatory/strategies/1`** — Live Strategy Builder (`?mode=build`, `?mode=test`, `?mode=live` + Vela chart)
4. **`/observatory/strategies/mockup`** — Dead mockup route (verified 0 inbound links, deleted)
5. **`/actions`** — Aggregate Missions / Actions list
6. **`/actions/1`** — Closed mission transcript detail
7. **`/actions/3`** — Active (`exploring`) mission transcript & live intervention controls

---

## 2. Bugs Found (Root Causes Across the Stack) & Fixes Made

### A. Strategies & Live Strategy Builder + Vela Chart

1. **Vela Candlestick Chart Blank / Empty Fallback in Build, Live, and New Modes**
   - **Root cause:** `live-chart.tsx` only mounted `VelaTradingChart` when `report.bars` was an OHLCV array — which was **never true** because:
     1. In `host-old/src/reflex/studio.ts`, `report.bars` is a **number** (bar count), NOT an array of OHLCV candles.
     2. In Build, Live, and New modes (before running a Studio test), there is no `testView.report` at all, so `live-chart.tsx` fell back to a dark empty text box (`"No candles loaded yet"`).
   - **Fix:**
     - `host-old/src/reflex/studio.ts`: Emitted `ohlcv` (last 500 bars of `deps.batch.bars`) on the JSON test report alongside existing numeric `bars` count (backwards-compatible).
     - `app/src/components/strategy-builder/vela-chart.tsx`: Upgraded `VelaTradingChart` to support both offline OHLCV `bars` (from Studio `report.ohlcv`) AND live public candlestick preview via `@luxalgo/vela/providers/binance` (`BinanceProvider`, `liveSymbol`) with draggable stop-loss/TP/OCO price levels.
     - `app/src/components/strategy-builder/live-chart.tsx`: Wired `VelaTradingChart` to render `report.ohlcv` when available, falling back to `liveSymbol` (`ETHUSDT` / `SOLUSDT` / `BTCUSDT` derived from the strategy pair) so Vela renders real WebGL2/Canvas2D candlesticks immediately in Build, Test, Live, and New modes.

2. **`paper-dex` Asset ID Mismatch (`x:ETH` / `x:USDC` vs `paper:eth` / `paper:usdc`)**
   - **Root cause:** `threads/paper-dex/logic/worker.js` serves `["paper:eth", "paper:usdc"]`, `["paper:wbtc", "paper:usdc"]`, and `["paper:sol", "paper:usdc"]` (`qty_decimals: 18`, `quote_decimals: 6`), NOT `["x:ETH", "x:USDC"]`. Both `host-old/src/composition/seed.ts` (`SAMPLE_STRATEGY`), `createStarterStrategy()`, and `buildTradePayload()` emitted `x:ETH` / `x:USDC` (with `decimals: 8`), causing live missions (`#1`, `#2`, `#3`) and Studio test runs to fail with `"paper-dex has no x:ETH / x:USDC"`.
   - **Fix:**
     - `host-old/src/composition/seed.ts`: Updated `SAMPLE_STRATEGY` to `["paper:eth", "paper:usdc"]` and orb starting balance to `paper:usdc` (`decimals: 6`).
     - `app/src/components/strategy-builder/types.ts`: Updated `createStarterStrategy()` to emit `["paper:eth", "paper:usdc"]` for `paper-dex`.
     - `app/src/components/strategy-builder/api-extra.ts` (+ `payloads.test.ts`): Normalized `paper-dex` assets (`x:ETH` → `paper:eth`, `x:USDC` → `paper:usdc`, etc.) and used `decimals: 18, amount: "100000000000000000"` for `paper:` assets.

3. **Live Mode Missions Rail Showed Blank `"Orb #"`**
   - **Root cause:** `live-builder.tsx` used `useSectorMissions` (`GET /sectors/:id/missions`), which omits `orb_id`, rendering `"Orb #"` with no ID or name.
   - **Fix:** Switched `live-builder.tsx` (and prop types in `live-chart.tsx`, `live-flow.tsx`, `live-details.tsx`) to `useMissions()` (`GET /missions`, which includes `orb_id`), filtered by `sectorId`, and resolved real orb names (`Paper Desk`).

4. **Dead Mockup Route Still Registered**
   - **Root cause:** `app/src/routes/_main/observatory/strategies/mockup.tsx` was left over from the mockup phase (0 inbound links).
   - **Fix:** Deleted `mockup.tsx` and regenerated `app/src/routeTree.gen.ts`.

---

### B. Missions & Actions (`/actions`, `/actions/$actionId`, `use-trades.ts`, `entries.tsx`)

5. **`/actions` Always Rendered `"0 total trades · No trades found"`**
   - **Root cause:** `useAggregateTrades()` in `app/src/api/hooks/use-trades.ts` still returned a hardcoded stub `[]` with an old 9.1b comment, even though `GET /missions` (`missionsQueryFn`) exists and returns all missions.
   - **Fix:** Wired `useAggregateTrades()` to `missionsQueryFn()` and normalized `MissionRow` into `Trade` (`mission_state`, derived `status`, `summary`, ISO `created_at`). Updated `app/src/routes/_main/actions/index.tsx` to display missions cleanly with state badges and guarded dates.

6. **Active Mission (`/actions/3`, state `exploring`) Misclassified as Concluded Read-Only Archive + `"Created Invalid Date at Invalid Date"`**
   - **Root cause:** Host `GET /missions/:id` returns `{ id, sector_id, orbs, assets, state: "exploring"|"live"|"closing"|"closed", ... }` — it uses `state`, NOT `mission_state`, and omits `status` and `created_at`. `useTradeDetails()` passed the raw payload through untouched, so `tradePreview?.mission_state` was `undefined` → `isLive = false` (hiding all live controls and chat input on Mission `#3`) and `new Date(undefined)` rendered `"Created Invalid Date at Invalid Date"`.
   - **Fix:** Normalized `useTradeDetails()` and `useTrades()` in `app/src/api/hooks/use-trades.ts` to map `state` → `mission_state`, derive `status`, derive `trading_pair` from `assets`, and derive `created_at` from `raw.created_at` or the first journal entry's `at` timestamp. Guarded date rendering in `$actionId.tsx` so `Invalid Date` can never appear.

7. **Mission Detail Header Scrolled Off-Screen on Load**
   - **Root cause:** `$actionId.tsx` root used `h-full` (unbounded inside main scroll container) and called `messagesEndRef.current?.scrollIntoView()`, which scrolled the entire page viewport down past the sticky header.
   - **Fix:** Constrained root container to `h-[calc(100svh-4rem)] min-h-0 overflow-hidden` and changed `scrollToBottom()` to scroll only `chatContainerRef.current`.

8. **Stale `"moving it is 9.4a"` Blocker on Resting Stops**
   - **Root cause:** `$actionId.tsx` hid the trigger-price input and button whenever a resting stop existed, printing `"A stop is resting (...) — moving it is 9.4a."` even though `POST /missions/:id/stop` supports moving resting stops.
   - **Fix:** Kept a compact resting-stop note alongside the trigger-price input and `"Move stop"` button.

9. **Raw JSON Dumps on Mission Journal Cards & Rating Controls on User Messages**
   - **Root cause:** `app/src/journal/entries.tsx` lacked formatters for `mission.started`, `block.failed`, `block.cant_say`, and `expectation.drifted`, and `JournalEntryCard` rendered an always-expanded `<pre>` JSON dump + `<EntryRating>` on every entry (including `USER_ACTION`).
   - **Fix:** Added clean human-readable formatters and `oldType` mappings in `app/src/journal/entries.tsx`; collapsed raw payloads behind a `<details>Raw payload</details>` disclosure and hid `<EntryRating>` on `USER_ACTION` cards in `$actionId.tsx`.

10. **Hardcoded Fake Mark Price (`$2,482.50`) and Unrealized P&L (`+1.8%`) in Live Reflex Strip**
    - **Root cause:** `$actionId.tsx` rendered hardcoded fallback strings `"2,482.50"` and `"+1.8%"` in the `live-reflex-strip` whenever a mission was active.
    - **Fix:** Removed the fake `MARK` and `UNREALIZED` readouts; only render `REALIZED` when `trade.realized != null`.

---

## 3. Verification & Before/After Screenshots

All 8 routes were re-verified against `http://localhost:3006` via Arc CDP (`--port 9227`, tab `C73D82A7`), and all after-screenshots were visually inspected:

| Route | Before | After | Verified Fix |
| :--- | :--- | :--- | :--- |
| `/observatory/strategies` | `01-strategies-list-before.png` | `01-strategies-list-after.png` | Clean list of Deployment `#1` (`Paper Desk`) + Template `#1` |
| `/observatory/strategies/new` | `02-strategies-new-before.png` | `02-strategies-new-after.png` | **Live Vela WebGL2/Canvas2D candlesticks (`ETHUSDT`)**, `paper:eth`/`paper:usdc` starter |
| `/observatory/strategies/1` (Build) | `03-strategies-detail-build-before.png` | `03-strategies-detail-build-after.png` | **Live Vela candlesticks** + ReactFlow graph + 5 connection chips |
| `/observatory/strategies/1?mode=test` | `04-strategies-detail-test-before.png` | `04-strategies-detail-test-after.png` | Studio bar + **Live Vela candlesticks** |
| `/observatory/strategies/1?mode=live` | `05-strategies-detail-live-before.png` | `05-strategies-detail-live-after.png` | Missions rail shows `Paper Desk` (no blank `Orb #`) + **Live Vela candlesticks** |
| `/actions` | `06-actions-list-before.png` | `06-actions-list-after.png` | Shows all **3 missions** with real dates & states (was `0 total trades`) |
| `/actions/1` | `07-action-detail-1-before.png` | `07-action-detail-1-after.png` | Sticky header visible, valid date, clean journal cards with collapsed raw payload |
| `/actions/3` | `08-action-detail-3-before.png` | `08-action-detail-3-after.png` | Sticky header, `Exploring` + `Live` badges, live controls, no fake `$2,482.50`/`+1.8%`, clean journal |
