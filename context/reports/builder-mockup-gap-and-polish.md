# Strategy Builder Mockup: Backend Feature Gap & UI Polish Review

- **Mockup audited (read-only):** `/Users/kelvx/Dev/projects/hackathons/agentix-builder` (`feat/builder-mockup` @ `6e304c22`, 10 files including `context/design/strategy-builder.md`)
- **Backend ground truth:** `/Users/kelvx/Dev/projects/hackathons/agentix` (`main` — `packages/composer`, `packages/spec/schemas/strategy.schema.json`, `host-old/src/{api,modes,reflex,trading}`, `docs/reference/composer/`)
- **Author:** Worker 6 (Neon)
- **Date:** 2026-11-24

---

## Executive Summary

The mockup in `agentix-builder` nails the core product thesis from `context/design/strategy-builder.md`: plain-language sentences with in-place controls, a self-explaining annotated chart with a draggable stop line, a Build / Test / Live mode switcher, URL-addressed deep links, and a Developer JSON toggle hidden by default.

However, auditing it against the real Agentix backend reveals **two structural gaps** that must be closed before wiring it to the host:

1. **Backend fidelity (Part 1):** The mockup's sample `strategyFile()` in `data.ts:374–431` **does not validate against `strategy.schema.json`** — it invents non-existent block types (`value`, `after`), uses wrong field names (`store` instead of `keep`, `order_type`/`trigger` instead of `via` + `fields`, `branches`/`then` instead of `if.children`, `on_pass: { off: ".exits" }` instead of `[selector, "active", false]` tuples, bare-string `modifiers.out`), and omits core composer concepts (`each` fan-out, `bound`, `ask` deadlines/catches, `channel` connections, tree numbering `1.3a`/`1.4·1`, draft vs deployable `open` values). Beyond the schema, entire backend surfaces — 6 of 7 spot order types (including `oco` as a qualifying stop per 9.4f), Studio replay fidelity gaps / cost sources / sweeps / scout comparisons, and live safety surfaces (multi-layer kills & policies, reconciliation/issues, adopt/outside-care, lost-stop/lost-OCO `gone` re-placement, version upgrades) — have no home in the UI yet.
2. **UI/UX, motion, and craft (Part 2):** The mockup uses hardcoded viewport heights (`h-[880px]`, `h-[620px]`) that clip on standard laptops, clashes neon violet-fuchsia / rose-orange gradients against the app's terracotta `--primary`, has **zero `prefers-reduced-motion` handling** despite four simultaneous infinite animations, animates layout properties (`left-[18px]`, `transition-all`) instead of GPU transforms, omits `AnimatePresence` on major state transitions (Live missions rail, Details panel views/tabs, `DevJson`), and lacks keyboard/backdrop dismissal on `ReviewDialog` and `:active` tactile press feedback across controls.

---

# Part 1 — Backend Feature Gaps & Misrepresentations

Priorities:
- **Must-have:** Blocks wiring to the real host/composer or misleads the user about money/risk.
- **Should-have:** Real, shipped backend capability that users need for serious strategy work.
- **Nice-to-have:** Power-user or secondary workflow already supported by the backend.

---

## 1.1 Composer Tree, Blocks, Connections & Schema Fidelity

### 1. `strategyFile()` JSON is schema-invalid across 10+ fields — **Must-have**
- **Backend ground truth:** `packages/spec/schemas/strategy.schema.json` (lines 1–3159), `packages/composer/src/tree.rs:17–95`, `packages/composer/src/connection.rs:67–103`, `packages/composer/src/check.rs:1–25`, `docs/reference/composer/blocks/overview.mdx:14–42`.
- **Mockup location:** `app/src/components/builder-mockup/data.ts:374–431` (`strategyFile`), `details.tsx:179–189` (`DevJson`), `data.ts:125–265` (`BLOCKS`).
- **What is misrepresented:** The design doc (`context/design/strategy-builder.md:58`) says *"so the Developer toggle shows the real shape"*, but `strategyFile()` in `data.ts` would be rejected on every node by `composerCheck`:
  1. **Invented block types:** Composer has **only 3 blocks** (`logic`, `listen`, `order`) and **only 3 groups** (`line`, `if`, `all`). `data.ts` invents `type: "value"` (`size`, line 406) and `type: "after"` (`stalled`, line 424), and uses `type: "if"` as a single condition leaf (`trend` line 398, `dip` line 401, `target` line 423) instead of `type: "logic"`.
  2. **Wrong `if` group shape:** `buy` (`data.ts:408–416`) uses `branches: [{ label, when, then }]`. Real `if` groups use `children: [{ id, title, when, children: [...] }]` where branches are untyped nodes (`tree.rs:85–87`).
  3. **Wrong `order` block shape:** `buy_full`, `buy_half`, `stop`, and nested `then` orders (`data.ts:413–425`) use `order_type`, `trigger`, and omit `via` and `fields`. Real `order` blocks require `via: "<trade-connection>"` and `fields: { type, side, qty, trigger_price, ... }`.
  4. **Wrong store key:** `dip` uses `store: { low, atr, at }` (`data.ts:404`). Real blocks use `keep: { ... }` (`strategy.schema.json:796`).
  5. **Wrong `on_pass` shape & missing `tags`:** `data.ts:422–425` writes `on_pass: { off: ".exits" }`. Real `on_pass` is an array of 3-tuples `[[".exits", "active", false]]` (`tree.rs:30, 68–72`, `check.rs:11`), and none of the four exit blocks carry `tags: ["exits"]`, so `.exits` matches nothing.
  6. **Wrong `modifiers` shape:** `venue` (`data.ts:392`) writes `modifiers: { out: "snap_to_tick" }`. Real `modifiers.in` / `modifiers.out` are **arrays of strings** (`strategy.schema.json:85–90`, `connection.rs:89–99`).
  7. **Wrong `ask` shape & invented `ask: "user"`:** `news` (`data.ts:425`) writes `ask: "user"` and `then: { ... }`. In composer, `listen` does not have `then` (a `line` sequences `listen` → `order`), and `ask` is a structured object (`strategy.schema.json:713, 935, 1144`) for asking the **scout** (with `deadline` and `catch`), not a bare `"user"` string. User confirmations go through check-ins / mission answers (`POST /missions/:id/answer`), not `ask: "user"`.
  8. **Missing `id` on root `line` and nested orders:** `tree.rs:113–140` (`tree.missing_id`) requires a unique `id` on every block, group, and branch in the tree.
- **Fix:** Replace `strategyFile()` with a genuinely schema-valid strategy JSON checked against `composerCheck`, and update `BLOCKS` / `KIND_LABEL` (`flow.tsx:40–46`) to map cleanly onto the real 3 blocks (`logic`, `listen`, `order`) and 3 groups (`line`, `if`, `all`).

### 2. Missing `each` (multi-asset fan-out) group property — **Must-have**
- **Backend ground truth:** `packages/composer/src/tree.rs:35, 74`, `packages/composer/src/connection.rs:212–223` (`jobs`/`answers` batching), `packages/composer/src/group/each.rs`, `packages/composer/src/check.rs:30–37`.
- **Mockup location:** `flow.tsx:167–230` (`FrameNode`), `builder-mockup.tsx:193–207` (`SourcesRail`).
- **What is missing:** Any group (`line`, `if`, `all`) can carry `each: "<room-connection>"` to run one parallel copy per asset list in `assets` (up to 1,000 lists per connection). The mockup assumes a single-asset strategy (`SOL/USDT`) everywhere — title, chart, frame headers, mission list, and stop price.
- **Fix:** Add an `EACH <conn> (N assets)` badge on `FrameNode`, an asset selector/pill in the Chart & Live mission views when a strategy fans out, and show per-copy status in Live mode.

### 3. Missing `bound`, `ask` (deadline & `catch` recovery), `notify`, and `active` toggle — **Must-have**
- **Backend ground truth:** `docs/reference/composer/blocks/overview.mdx:54–78` (`bound`: `once`, `max n`, `ttl n`, `cooldown n`; `active`; `runs`; `passed_at`; `failed` catches: `retry`, `back`, `end_group`, `up`), `packages/composer/src/check.rs:9–10`, `packages/composer/src/block/listen.rs` (`notify`).
- **Mockup location:** `details.tsx:104–121` (`DetailsTab`), `flow.tsx:100–163` (`CardNode`), `ui.tsx:105–127` (`StateBadge`).
- **What is missing:**
  - `bound` (`once`, `max n`, `ttl n`, `cooldown n`) is invisible on cards and in `DetailsTab`, even though `spent` is in `LiveState`.
  - `ask` configuration (what the scout is asked, `deadline`, and `catch`: `retry` / `back <block>` / `end_group` / `up`) has no UI, and `back` edges are not drawn on the canvas.
  - `active` (mutable via `set(selector, "active", false)`) is never shown as a live badge/dimmed state on cards, even though `on_pass` toggles it.
  - `listen`'s `notify` (notify scout vs pass to next block vs both) is not distinguished.
- **Fix:** Surface `bound`, `ask` + `catch`, and `active` state in `DetailsTab` and on `CardNode` (e.g., muted/strikethrough chip when `active === false`, small dashed return arc for `catch: { back }`).

### 4. Draft vs Deployable checks, `open` values, and Surface/Capability validation — **Must-have**
- **Backend ground truth:** `host-old/src/reflex/commands.ts:306` (`openValuesOfFile`), `1090` (`templateState`: `"draft" | "ready"`), `host-old/src/api/server.ts:314` (`POST /templates/check`), `packages/composer/src/connection.rs:6–13` (surface rooms/tools/trading capabilities), `packages/composer/src/check.rs:14–15` (500 nodes, 16 depth, 64 store values, 1 MiB cap, cycle of stores check).
- **Mockup location:** `builder-mockup.tsx:119–139` (`RiskStrip`), `builder-mockup.tsx:74` (version pill `v7 · approved`), `details.tsx:191–220` (`SourcePanel`).
- **What is missing:**
  - `RiskStrip` hardcodes `"Needs: all 8 connected"` and `"A stop on every trade"`, with no refusal list or error state. In reality, `POST /templates/check` returns structured `Refusal[]` (`{ block, pointer, code, reason }`) covering schema errors, missing/wrong-branch/wrong-coin stops (`no stop`, `stop on another coin`, `stop in another branch`), unknown rooms/tools, non-pure tools, unsupported order types, and store cycles.
  - A strategy with `set_by: "open"` values (like `max_hold` in `data.ts:387`) is a **draft** until every `open` value is filled before deploy (`blocks/overview.mdx:51`). The mockup never distinguishes `draft` vs `ready` or shows an approval-time form for `open` values.
- **Fix:** Make `RiskStrip` interactive with a collapsible/drawer **Check Refusals** panel that clicks through to the offending `?block=<id>`, show `draft` vs `ready` state in `TopBar`, and highlight unfilled `open` values in `SourcesRail` and at deploy time.

### 5. Missing `channel` connections, `wake` rules (`every` / `all` + missed coins), `in_test: "block"`, and `modifiers.in` — **Should-have**
- **Backend ground truth:** `packages/composer/src/connection.rs:25–55` (`Wake::Each | Every | All`, `CHANNELS = ["scout", "journal", "mission"]`, `in_mods` / `out_mods`), `connection.rs:197–200` (`connection.missed`), `strategy.schema.json:77–84` (`in_test: "pass" | "block"`).
- **Mockup location:** `builder-mockup.tsx:193–207` (`SourcesRail`), `details.tsx:191–220` (`SourcePanel`).
- **What is missing:**
  - `SourcePanel` only shows `label`, `from`, `now`, and `Read by`. It hides `wake` rules (`each`, `every`, `all` with deadline + `connection.missed` alerts), `last: N` window size, `in_test` policy (`pass` vs `block` vs omitted = refuse test), and `modifiers.in` / `modifiers.out` pipeline.
  - Built-in `channel` connections (`scout`, `journal`, `mission`) and their modifiers are absent.
- **Fix:** Expand `SourcePanel` with structured rows for **Wake**, **Window (`last`)**, **In test (`pass` / `block` / `refuse`)**, and **Modifiers (`in` / `out`)**, plus a Channels section in `SourcesRail` (or Developer view).

### 6. Tree numbering (`1.2`, `1.3a`, `1.4·1`), `tags`, CSS selectors, `directions`, and `explore: "once"` — **Nice-to-have**
- **Backend ground truth:** `packages/composer/src/tree.rs:4–7, 84–91` (place-derived numbers `1.2`, `1.3a`, `1.4·1`), `docs/reference/composer/blocks/overview.mdx:81–102` (selectors like `order[state=waiting]`, `.exits`, `#buy-full`), `strategy.schema.json:16–42` (`directions` at root & block level; `explore: { every } | "once"`).
- **Mockup location:** `flow.tsx:124` (uses flat `1..5` step integers), `details.tsx:85–94` (`Affects` tab), `details.tsx:300–321` (`Overview`).
- **What is missing:** Cards use flat numbers `1–5` instead of canonical tree numbers (`1.1`, `1.4a`, `1.5·1`) that match composer refusals and journal traces; `tags` aren't shown on cards; `Affects` shows hardcoded prose instead of the actual `on_pass` selector target preview; root/block `directions` (scout prose) and `explore` cadence (`every` vs `once`) aren't editable in `Overview`.

---

## 1.2 Spot & Mode Order Shapes, Sizing & Door Rules

### 7. Only 2 of 7 spot order types shown; `oco` qualifying stop & `stop_loss_limit` non-qualifying rule missing — **Must-have**
- **Backend ground truth:** `host-old/src/modes/spot.ts:20, 30–41` (`market`, `limit`, `stop_loss`, `stop_loss_limit`, `take_profit`, `take_profit_limit`, `oco`), `packages/composer/src/check.rs:108–120` (`is_qualifying_stop_fields` — 9.4f + Master D7: `stop_loss` qualifies; spot `oco` sell qualifies **only** if its `stop_loss` leg has `trigger_price` and **no** limit `price`; `stop_loss_limit` does **not** qualify as an entry's stop).
- **Mockup location:** `sentences.tsx:35–64`, `data.ts:413–425`, `builder-mockup.tsx:128–130` (`RiskStrip`).
- **What is missing:** The mockup only depicts `market` and `stop_loss`. A user building a strategy with a `limit` entry, `take_profit` / `take_profit_limit` exit, or an `oco` (stop + take-profit bracket at the venue) has no card grammar, chart representation, or explanation of why `stop_loss_limit` fails the "stop on every trade" check while an `oco` with a market stop leg passes.
- **Fix:** Add order-type selector/templates for all 7 spot order types in order cards & `DetailsTab`, render `oco` as a paired stop+target bracket on the chart, and display the Master D7 rule inline whenever `stop_loss_limit` or `oco` with a limit stop leg is chosen.

### 8. Missing order sizing & execution controls (`quote_qty`, `post_only`, `time_in_force`, `brackets`, tick/lot rules) — **Must-have**
- **Backend ground truth:** `host-old/src/modes/spot.ts:13–29` (`qty` vs `quote_qty` spend-sized market buy, `post_only`, `time_in_force`, `stop_loss`/`take_profit` attachments when `brackets: true`), `spot.ts:44–83, 110–120` (strict tick/lot refusal for asker-written prices/sizes vs `held` flooring onto lot step and refusing if floored to 0).
- **Mockup location:** `sentences.tsx:35–56`, `details.tsx:104–121`, `chart.tsx:43–49` (stop drag rounds to `0.1 × ATR`, ignoring venue `tick_size`).
- **What is missing:**
  - No distinction between base-sized `qty`, quote-spend `quote_qty` (market buy only), and `qty: "held"` (door-computed, floored to lot step).
  - No `time_in_force` (`GTC`/`IOC`/`FOK`), `post_only`, or `brackets` attachment fields.
  - Dragging the stop on the chart (`chart.tsx:47`) doesn't snap to the venue's `tick_size` or warn when a raw formula price would be refused off-tick (unless `snap_to_tick` modifier is attached).
- **Fix:** Add size-mode toggle (`base qty` / `spend quote` / `held`) and execution flags (`TIF`, `post_only`) in order `DetailsTab`, and show tick/lot-step snapping status on the chart stop handle.

### 9. Mode capabilities (`test: null`) and Mode-first refusal order (D5) — **Should-have**
- **Backend ground truth:** `host-old/src/modes/index.ts:83–110` (`test: TestPart | null`, `checkTestable`), `host-old/src/modes/spot.ts:90, 92–95` (`simulates: ["market", "limit", "stop_loss"]`, `openProblem`: spot can't open with sell or oco), `host-old/src/reflex/studio.ts:91–101` (D5: `test: null` refused by name before storing).
- **Mockup location:** `builder-mockup.tsx:76–92` (`TopBar` mode switcher), `data.ts:389–393`.
- **What is missing:** The `Test` tab is always enabled with no concept of mode testability (`test: null` → simulation-only / paper mode) or `spot.simulates` subset warnings when a strategy uses order types outside `["market", "limit", "stop_loss"]`.
- **Fix:** Disable or badge the `Test` mode tab with the mode's exact explanation when `mode.test === null`, and flag non-simulated order types in `Test` mode.

---

## 1.3 Studio, Testing, Replay & Scout Comparison

### 10. Missing `fidelity_gaps` and `cost_sources` transparency — **Must-have**
- **Backend ground truth:** `host-old/src/reflex/studio.ts:31–39` (`FILLS_TO_MEASURE = 30`, base `GAPS`), `522–528` (`cost_sources`: measured from your live fills vs `"a fixed default"`), `624–638` (`fidelity_gaps`, including disarmed `in_test: "pass"` boldness warning and older-version D8 gaps).
- **Mockup location:** `builder-mockup.tsx:144` (`ModeLegend`), `builder-mockup.tsx:198` (tiny hover `title` tooltip on `news_room`), `builder-mockup.tsx:335–382` (`KpiTiles`).
- **What is missing:** In `Test` mode, the mockup presents win rate, avg P&L, and drawdown as unqualified truth. The only hint that `news` wasn't replayed is an invisible HTML `title` attribute on a chip (`builder-mockup.tsx:198`). Real Studio tests return explicit `fidelity_gaps[]` (including *"passed every time, which makes this test bolder than live"* and D8 older-version warnings) and `cost_sources` (`fee_bps`, `slippage_bps`, `delay_ms`, `volume_share_bps` — measured from ≥30 live fills vs fixed defaults).
- **Fix:** Add a visible **Test Fidelity & Cost Assumptions** strip/popover in `Test` mode listing every `fidelity_gaps` entry and whether each cost came from live fills or a fixed default.

### 11. Missing Test configuration, Async Run Lifecycle, Saved Tests, and Parameter `sweep` — **Must-have**
- **Backend ground truth:** `host-old/src/reflex/studio.ts:45–66` (`TestSetup`: `from`, `to`, `interval`, `costs`, `fee_in`, `starting` / `orb_id`, `deployment_id`, `scout_pass`, `values`, `sweep` up to `MOST_RUNS = 256`), `103–132` (`createTest` returning `queued` job), `host-old/src/api/server.ts:394–418` (`POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel`).
- **Mockup location:** `builder-mockup.tsx:144`, `data.ts:104–121` (`testStats` recomputes synchronously on every param click with fake math).
- **What is missing:**
  - No Test Setup bar (date range `from`–`to`, bar `interval`, starting capital or `orb_id`, `fee_in: "received" | "quote"`, cost overrides).
  - No Run / Cancel button, progress state (`queued` → `running` → `done` / `cancelled`), or Saved Tests history pinned to specific `version_id`s.
  - No `sweep` matrix/ranking view (real Studio runs up to 256 combinations of parameter/cost ranges and ranks them — the natural engine behind the mockup's "Insight" card!).
- **Fix:** Add a compact **Test Run Bar** in `Test` mode (date range, capital/orb, costs, Run/Cancel, Saved runs dropdown) and a **Sweep** tab/modal showing ranked combinations.

### 12. Missing Scout Comparison (`POST /deployments/:id/compare` & `scout_pass`) — **Should-have**
- **Backend ground truth:** `host-old/src/api/server.ts:407` (`POST /deployments/:id/compare`), `host-old/src/reflex/studio.ts:58–61, 582–583` (replaying recorded scout answers over the bars where it ran vs `scout_pass: true` baseline).
- **Mockup location:** `builder-mockup.tsx:211–247` (`InsightCard`), `builder-mockup.tsx:335–382` (`KpiTiles`).
- **What is missing:** The mockup has a static scout Insight card, but no way to compare **"With Scout" vs "Without Scout (`scout_pass`)"** on a deployment's history to see whether the scout actually added alpha.
- **Fix:** Add a **Compare Scout** toggle/view in `Test` mode (available when linked to a deployment) displaying side-by-side KPI deltas (same diff table pattern as `ReviewDialog`).

### 13. Pure tools on gather (D3) & resting limit/TP/OCO sells in replay (9.4e) — **Nice-to-have**
- **Backend ground truth:** `host-old/src/reflex/pure-tools.ts:2, 77` (`pure: true` indicator tools run in-process during replay gather), `host-old/src/reflex/replay.ts` (9.4e: resting `limit`, `take_profit`, `take_profit_limit`, `oco` sells filled against bar high/low).
- **Mockup location:** `details.tsx:191–220` (`SourcePanel`), `chart.tsx:76–115`.
- **What is missing:** `SourcePanel` doesn't indicate whether a function connection is `pure: true` (replayable in-process) vs impure (disarmed in test), and the chart only draws a resting stop, not resting limit/TP/OCO exit fills.

---

## 1.4 Live Operations, Safety Surfaces & Deployment Lifecycle

### 14. Missing Multi-Layer Kills & Risk Policies (Tradespace / Sector / Orb) — **Must-have**
- **Backend ground truth:** `host-old/src/trading/kills.ts:80–226` (`standingKills`, `raiseKill`, `liftKill`, scopes, `reduce` vs `flatten`), `host-old/src/trading/door.ts:143–165` (`tradespacePolicy`: `thresholds`, `max_at_risk_usd`), `host-old/src/trading/trading.ts:676–680` (sector `reserve_floor_usd`, `max_out_per_day`, orb policy), `host-old/src/api/server.ts:590–635` (`GET/POST /sectors/:id/kills|kill|lift`, `PUT /tradespace|sectors|orbs/policy`).
- **Mockup location:** `builder-mockup.tsx:109–114` (`Pause` and `Kill` buttons in `TopBar`), `builder-mockup.tsx:119–139` (`RiskStrip`).
- **What is missing:**
  - `Kill` in `TopBar` is a single unconfigured red button with no scope (deployment vs orb vs sector), no `reduce` vs `flatten` choice, no standing-kills banner, and no **Lift Kill** workflow (`POST /sectors/:id/lift` with required `why`).
  - `RiskStrip` only shows per-trade `% of the orb`, completely omitting live policy ceilings (`max_at_risk_usd`, sector `reserve_floor_usd`, `max_out_per_day`, and drawdown kill thresholds).
- **Fix:** Turn `Kill` into a confirmation popover with scope + `reduce`/`flatten` mode, show an active-kills banner with **Lift** action when any kill is standing, and add policy headroom pills (reserve floor, max at risk) to `RiskStrip` in Live mode.

### 15. Missing Reconciliation, Issues, Foreign Position Adopt / Outside Care, and Lost-Stop / Lost-OCO `gone` Re-placement — **Must-have**
- **Backend ground truth:** `host-old/src/api/server.ts:422–460` (`accept_balances`, `accept_position`, `outside_care`, `adopt`), `484–505` (`/issues`, `/issues/:id/chat`, `/issues/:id/dismiss`, `/adjustments/:id/approve|reject`), `536` (`POST /actions/:id/write_off`), `host-old/src/trading/trading.ts:319–330, 398–400` (overview rule 13, 9.4f: resting `stop_loss` / `stop_loss_limit` / `oco` cancelled/failed/not_found emits `gone` so composer re-places sized `"held"`), `494` (`admitStopMove` cancel-then-place).
- **Mockup location:** `builder-mockup.tsx:156–190` (`MissionsList`), `details.tsx:222–287` (`MissionPanel`).
- **What is missing:**
  - Zero surface for **Reconciliation Issues** (balance mismatch, position mismatch, foreign position found on venue with **Adopt** / **Leave outside care** actions, stuck action **Write off**).
  - Zero surface for **Live Door Refusals** (`door.ts:519` `journalRefusal`) or **`gone` events** when a resting stop or OCO disappears on the venue and Agentix automatically re-places it sized `"held"`.
  - `MissionPanel`'s `Move stop` button (`details.tsx:251–253`) is a dead stub; in live trading, moving a stop is a two-phase cancel-then-place (`door rule 27`, `trading.ts:494`) that can fail or be refused if wrong-side/off-tick.
- **Fix:** Add an **Issues / Alerts** indicator in `TopBar`/`RiskStrip` opening an issues drawer (with Adopt / Outside Care / Accept / Dismiss / Adjustment Approve), show `gone` + re-placement events and door refusals in `MissionPanel` timeline & `ActivityTab`, and wire `Move stop` to an inline price/tick-validated popover showing the cancel→re-place state.

### 16. Missing Deployment Lifecycle: Scout Fitting, Approve/Decline, Undeploy, Version Upgrades, and Template Proposals — **Must-have**
- **Backend ground truth:** `host-old/src/reflex/commands.ts:144–220` (`approveDeployment`, `declineDeployment`, `pauseDeployment`, `resumeDeployment`, `undeployDeployment` with `close?`), `477–585` (`createFromAsk`, `proposeDeploy`, `fittingSinceMs`, `stopFittingIfTimedOut`, `refuseFitting`), `671–835` (`proposeTemplateChange`, `approveProposal`, `rejectProposal`, `holdUpgrade`, `approveUpgrade`), `host-old/src/api/server.ts:319–393`.
- **Mockup location:** `builder-mockup.tsx:74` (`v7 · approved`), `builder-mockup.tsx:106–114` (`Ask the agent`, `Pause`, `Kill`), `builder-mockup.tsx:249–321` (`ReviewDialog`).
- **What is missing:**
  - `ReviewDialog` conflates approving a **template proposal** (`v7 → v8`) with **upgrading a live deployment** (`POST /deployments/:id/upgrade` + `upgrade/approve` with `shown` snapshot confirmation). In the backend these are distinct: saving v8 does not silently mutate a running v7 deployment; the user holds and approves the upgrade explicitly.
  - No **Scout Fitting** state (`fitting` progress, timeout, or refusal) when creating a deployment from plain words (`createFromAsk`).
  - No **Undeploy** action (with choice: keep open positions vs close them) or **Decline** action for pending deployments.
- **Fix:** Separate "Approve template v8" from "Upgrade live deployment to v8" (show an `Upgrade available: v8` chip beside `v7 · live` in `TopBar`), add a `Fitting…` status state for agent-drafted deployments, and add `Undeploy` alongside `Pause` / `Kill`.

### 17. Missing Templates as Native Strategy Files (10.1e), `save-group`, `copyGroup`, Check-ins / Mission Answers, and Journal Feedback — **Should-have**
- **Backend ground truth:** `host-old/src/reflex/commands.ts:860–1160` (`listTemplateFiles`, `createTemplateFile`, `copyGroup`, `saveGroupAsTemplate` — 10.1e native strategy files), `host-old/src/api/server.ts:379–387`, `509–530` (`POST/DELETE /missions/:id/checkins`, `POST /missions/:id/answer`, `POST /journal/:id/feedback`).
- **Mockup location:** `details.tsx:141–177` (`ActivityTab`, `ChatTab`), `details.tsx:222–287` (`MissionPanel`), `flow.tsx:169–230` (`FrameNode`).
- **What is missing:**
  - No way to **Save group as reusable template** (`POST /templates/save-group`) or **Copy group from another strategy** (`POST /templates/:id/copy`) on `FrameNode` context menus.
  - No **Pending Answer** prompt on a mission/block when the agent or a check-in is waiting for `POST /missions/:id/answer` (even though the mockup's `news` block explicitly says *"ask me, then sell"*!).
  - No **Journal Feedback** thumbs/note action (`POST /journal/:id/feedback`) on entries in `ActivityTab` or `MissionPanel` timeline.

---

## Part 1 Priority Rollup

| Priority | Count | Key Items |
|---|---|---|
| **Must-have** | 10 | #1 Schema-valid `strategyFile()` & 3-block/3-group model; #2 `each` fan-out; #3 `bound`/`ask`/`active`; #4 `POST /templates/check` refusals & `draft`/`open` values; #7 All 7 spot order types + `oco`/D7 stop rules; #8 `quote_qty`/`held`/`TIF`/`post_only`/tick-lot; #10 `fidelity_gaps` & `cost_sources`; #11 Async Test setup/run/cancel/sweep; #14 Multi-layer kills & policy ceilings; #15 Reconciliation/issues/adopt/`gone` re-placement; #16 Deployment lifecycle (fitting, upgrade vs template approval, undeploy) |
| **Should-have** | 5 | #5 `channel` connections, `wake` rules, `in_test: "block"`, `modifiers.in`; #9 `test: null` modes & D5; #12 Scout comparison (`POST /deployments/:id/compare`); #17 `save-group`/`copyGroup`, mission `/answer` prompt, journal feedback |
| **Nice-to-have** | 2 | #6 Canonical tree numbers (`1.3a`/`1.4·1`), `tags`, selector preview, `explore: "once"`; #13 `pure: true` badge & resting limit/TP fills on chart |

---

# Part 2 — Concrete UI/UX, Motion & Craft Improvements

---

## 2.1 Aesthetic & Spatial Direction (`$frontend-design`)

1. **Color & Brand Cohesion (`builder-mockup.tsx:106, 222` vs `styles.css:25, 75`):**
   - The app's design system in `app/src/styles.css` defines a warm terracotta `--primary: oklch(0.6397 0.172 36.4421)` paired with cool slate dark surfaces (`oklch(0.2598 0.0306 262.6666)`). That's a distinctive, grounded palette for a financial workbench.
   - The mockup breaks this cohesion in two places with generic "AI SaaS" gradients: `Ask the agent` (`bg-gradient-to-r from-violet-500 to-fuchsia-500`, `builder-mockup.tsx:106`) and `InsightCard` (`bg-gradient-to-br from-orange-500 via-rose-500 to-fuchsia-600`, `builder-mockup.tsx:222`). Both clash with terracotta `--primary` and scream template AI widget rather than calm trading instrument.
   - **Upgrade:** Anchor `Ask the agent` on `--primary` (or a subtle surface button with a terracotta/amber spark icon) and restyle `InsightCard` as an elevated `bg-card` surface with a 1px `--primary/35` border, a crisp top accent hairline, and dark/light adaptive contrast instead of a full-bleed neon gradient.
2. **Typography & Font Hygiene (`styles.css:1–10`, `builder-mockup.tsx:72`, `flow.tsx:150`):**
   - `styles.css:1–9` loads **9 Google Font families** (`Inter`, `Roboto Mono`, `Roboto Serif`, `Anton`, `Playfair Display`, `Caveat`, `Cal Sans`, `Bebas Neue`, `Instrument Serif`, `Outfit`), while `--font-mono` is set to `JetBrains Mono` (not even imported!). Meanwhile `builder-mockup` uses `font-outfit font-light` (`300`) for 26–36px financial numbers (`flow.tsx:150`, `details.tsx:241`, `builder-mockup.tsx:360`). Ultralight geometric sans numerals lose legibility on dark surfaces and look fragile for P&L/prices.
   - **Upgrade:** Use `font-outfit font-medium` (500) or `font-semibold` (600) with `tracking-tight tabular-nums` for KPI/price figures, and `font-mono` (with JetBrains Mono or Roboto Mono actually matched to `--font-mono`) for CEL formulas, block numbers (`1.4a`), and JSON.
3. **Viewport-Locked Layout Fragility (`builder-mockup.tsx:24–53`, `flow.tsx:251`):**
   - `MissionsList` and `DetailsPanel` hardcode `h-[880px]` (`builder-mockup.tsx:26, 50`) and the canvas hardcodes `h-[620px]` (`builder-mockup.tsx:31`). On a 1440×900 MacBook, this forces double scrollbars and pushes the Chart and KPI tiles below the fold.
   - `FIT` in `flow.tsx:251` hardcodes `right: "236px"` to dodge `InsightCard`, so even after the user clicks **Later** or **Approve**, a permanent 236px dead zone remains on the right side of the canvas.
   - **Upgrade:** Use `h-[calc(100svh-4rem)]` with `min-h-0 flex-1` flex/grid rows (or a resizable split between Flow and Chart) so the entire workbench fits cleanly on desktop without nested fixed-pixel heights, and tie `FIT.padding.right` to `insight === "open" ? "248px" : "24px"` (re-calling `fit()` on state change).
4. **Chart Callout Collisions (`chart.tsx:124–147`):**
   - The 6 `<Callout>` buttons use hardcoded pixel offsets (`x(DIP_INDEX) - 250`, `y(ENTRY_INDEX) - 52`, `y(stop) + 5`). When the user drags `stopAtr` toward `0.5` or `5.0`, or narrows the window (especially in Live mode when the 208px `MissionsList` shrinks the chart width), `Stop`, `Dip`, and `Skipped` callouts collide and clip outside the `190px` container.
   - **Upgrade:** Clamp callout `x`/`y` within `[pad.l, w - pad.r - calloutWidth]` and `[pad.t, h - pad.b - 24]`, and run a simple vertical repulsion pass between the `Stop`, `Target`, and `Dip` labels whenever `params` or `w` changes.

---

## 2.2 Motion & Interaction Audit (`$design-motion-principles`)

### Context Weighting
- **Domain:** High-frequency financial strategy builder & live trading workbench.
- **Primary:** **Emil Kowalski** (restraint, snappy <200ms transitions, `prefers-reduced-motion`, GPU-only transforms, zero decorative noise on money controls).
- **Secondary:** **Jakub Krehel** (purposeful micro-interactions, crisp enter/exit on panels & dialogs, smooth tab indicators).
- **Selective:** **Jhey Tompkins** (restricted to subtle live-token craft in Live mode or first-run empty states — never on order/risk controls).

### Reconnaissance & Motion Gap Analysis
- **Library installed:** `framer-motion` `^12.23.3` (`app/package.json:52`).
- **Reduced motion check:** **CRITICAL GAP** — `grep` across `app/src/styles.css` and `app/src/components/builder-mockup/*` finds **zero** `prefers-reduced-motion` media queries and **zero** `<MotionConfig reducedMotion="user">` wrappers, despite 4 concurrent infinite animations (`animate-pulse` on `TopBar` Live dot & `MissionsList` exploring dot, `animate-ping` on `StateBadge` & `TokenNode`, infinite `x: [0, 6, 0]` on `FrameNode` race chevrons `flow.tsx:218`, and infinite 9s loop on `TokenNode` `flow.tsx:237–242`).
- **Conditional renders lacking `AnimatePresence` / transitions:**
  1. `builder-mockup.tsx:25–29` — `{mode === "live" ? <aside><MissionsList /></aside> : null}` snaps the entire grid layout instantly with no transition.
  2. `builder-mockup.tsx:34` — `{mode !== "live" ? <SourcesRail /> : null}` pops in/out without exit animation.
  3. `details.tsx:24–26` — Switching between `Overview`, `DetailsPanel`, `SourcePanel`, and `MissionPanel` swaps abruptly with no crossfade.
  4. `details.tsx:77` — Active tab underline `{tab === t.id ? <span ... /> : null}` jumps instead of sliding with a shared `layoutId="details-tab-indicator"` (contrast with `TopBar`'s `layoutId="mode-pill"`).
  5. `details.tsx:83–96` — Tab content panels (`DetailsTab`, `ReadsTab`, `Affects`, `ActivityTab`, `ChatTab`) unmount/mount with zero transition.
  6. `details.tsx:99` — `{search.dev ? <DevJson id={id} /> : null}` pops open abruptly from the bottom instead of animating height/opacity.

### Per-Designer Perspectives
- **Emil Kowalski (Primary):**
  - **Kill `transition-all`:** `builder-mockup.tsx:103` (Developer switch thumb uses `transition-all` + `left-[18px]`, triggering layout every frame) and `flow.tsx:114` (`CardNode` uses `transition-all` across border, shadow, and ring). Replace with `transition-transform` (`translate-x-4`) and explicit `transition-[border-color,box-shadow]`.
  - **Missing `:active` tactile press:** None of the primary buttons (`TopBar` Pause/Kill/Ask, `Stepper` −/+, `ReviewDialog` Approve, `MissionPanel` Close/Move stop/Pause, `MissionsList` rows) have `active:scale-[0.97]` feedback.
  - **Infinite animation restraint:** `flow.tsx:218` (`⇉` bouncing infinitely inside the `ALL` frame) and multiple simultaneous `animate-ping` rings (`ui.tsx:121`, `flow.tsx:243`) create visual noise during calm analysis. Reserve motion for active live events (e.g., only pulse `listening` when `mode === "live"` and remove the bouncing `⇉` loop).
  - **Dialog spring & dismissal (`builder-mockup.tsx:268–318`):** `ReviewDialog` uses Framer Motion's default spring (no explicit `transition`), lacks backdrop click-to-close and `Escape` key handling, and doesn't lock body scroll or trap focus (despite `@radix-ui/react-dialog` already being installed in `app/package.json:24`!).
- **Jakub Krehel (Secondary):**
  - **Consistent shared-element motion:** `TopBar` (`builder-mockup.tsx:85`) uses a crisp `layoutId="mode-pill"` spring (`duration: 0.4, bounce: 0.2` — tighten to `duration: 0.25, bounce: 0.12` for snappy tool feel), yet `DetailsPanel` tabs (`details.tsx:77`) use a static `<span>` that teleports. Adding `layoutId="details-tab"` unifies the interaction language.
  - **Subtle directional crossfade on `DetailsPanel`:** Wrapping the right-panel content swap (`block` / `source` / `mission` / `overview`) in a fast 150ms `opacity` + `y: 4` ease-out transition makes clicking cards on the canvas feel connected to the inspector.
  - **Live stop-drag micro-feedback (`chart.tsx:108–115`):** When `dragging` is true on the stop line, show an inline floating delta badge (`−4.8% · 2.5× ATR`) tracking the pointer and slightly highlight the `Stop` card on the canvas so the cause-and-effect link is unmistakable.
- **Jhey Tompkins (Selective):**
  - **Token path smoothness (`flow.tsx:234–249`):** `TokenNode` interpolates linearly in straight diagonal lines from `buy_full` (`x: 980, y: 62`) straight across empty canvas to `stop` (`x: 24, y: 530`), ignoring the `smoothstep` edge `e4`. Following the actual SVG edge path (or pausing briefly at each node with a crisp ripple on arrival) makes Live mode feel genuinely engineered instead of a floating pill drifting over unrelated cards.

---

## 2.3 Design Engineering Refactors (`$emil-design-eng`)

| Before | After | Why |
|---|---|---|
| `builder-mockup.tsx:103`: `<span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", search.dev ? "left-[18px]" : "left-0.5")} />` | `<span className={cn("absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]", search.dev && "translate-x-4")} />` | Animating `left` triggers layout recalculation every frame, and `transition-all` leaks into unintended properties. `translate-x-4` runs purely on the GPU compositor. |
| `flow.tsx:114`: `className={cn("... shadow-sm transition-all", ...)}` | `className={cn("... shadow-sm transition-[border-color,box-shadow] duration-150 ease-out", ...)}` | ReactFlow transforms nodes via CSS transforms during pan/zoom; `transition-all` on a node wrapper can fight ReactFlow's drag/zoom updates and animate unintended layout changes. |
| `builder-mockup.tsx:106–114` & `ui.tsx:34–40`: Action buttons and `Stepper` `−`/`+` have no `:active` state | Add `transition-[background-color,transform] duration-150 active:scale-[0.97]` (and `active:scale-[0.92]` on the compact 20px `Stepper` buttons) | Tactile press feedback confirms clicks immediately on high-stakes trading controls (`Pause`, `Kill`, `Approve`, `Stepper`). |
| `builder-mockup.tsx:85`: `transition={{ type: "spring", bounce: 0.2, duration: 0.4 }}` | `transition={{ type: "spring", visualDuration: 0.22, bounce: 0.12 }}` | 400ms is sluggish for a frequent top-level mode switcher; Emil's rule caps UI micro-transitions under 250–300ms. |
| `builder-mockup.tsx:218–221, 270–275`: `InsightCard` and `ReviewDialog` omit explicit `transition` and exit timings | Add `transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}` on enter and `0.15` on exit, plus `onClick` backdrop dismiss and `Escape` listener (or use installed `@radix-ui/react-dialog`) | Default Framer Motion springs overshoot on modal dialogs; explicit ease-out curves feel crisp, and modals must dismiss on `Escape` and backdrop click. |
| `builder-mockup.tsx:19` (root): No reduced-motion support anywhere | Wrap `<BuilderMockup>` in `<MotionConfig reducedMotion="user">` and guard `animate-ping`/`animate-pulse` with `motion-safe:animate-ping` / `motion-safe:animate-pulse` | Respects OS `prefers-reduced-motion` across all Framer Motion and Tailwind keyframe animations. |
| `chart.tsx:166`: `hover:-translate-y-0.5` unconditionally | `[@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5` | Prevents sticky hover lift on touch devices. |

---

## 2.4 Full Interface Polish Review (`$make-interfaces-feel-better` — `full` mode)

### Scope & Coverage

| Category | Checked | Files / Elements Audited |
|---|---|---|
| Typography | Yes | `styles.css:1–10, 51–55, 689`, `builder-mockup.tsx:72, 126, 230, 360`, `flow.tsx:150`, `details.tsx:51, 56, 206, 241`, `chart.tsx:69, 96, 112` |
| Surfaces | Yes | `builder-mockup.tsx:26, 31, 37, 50, 106, 123, 222, 275, 354`, `flow.tsx:114, 180`, `details.tsx:108, 129, 182`, `ui.tsx:30, 63, 94` |
| Animations | Yes | `builder-mockup.tsx:85, 87, 103, 177, 216–245, 268–318`, `flow.tsx:114, 218, 234–249`, `details.tsx:77`, `ui.tsx:121`, `chart.tsx:166` |
| Icons | Yes | `builder-mockup.tsx:4`, `flow.tsx:17, 26–38`, `details.tsx:2`, `ui.tsx:2`, `chart.tsx:2` |
| Performance | Yes | `styles.css:1–9`, `flow.tsx:75–105, 234–249`, `chart.tsx:21–27, 43–49`, `builder-mockup.tsx:21–56` |

### Findings

#### Typography & Numbers

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| **Major** | `builder-mockup.tsx:129`, `details.tsx:276–279`, `flow.tsx:151` | Inline dynamic prices (`$${stopPrice(p).toFixed(2)}`) in `RiskStrip` and timestamps (`14:00`) in `ActivityTab`/`MissionPanel` lack `tabular-nums` | Add `tabular-nums` to all dynamic prices, percentages, and timestamps (`builder-mockup.tsx:129`, `details.tsx:147, 276`) | Dragging the stop line on the chart updates `$21.42` in `RiskStrip` live; without `tabular-nums`, the entire risk strip jitters horizontally on every 0.1 ATR tick. |
| **Minor** | `flow.tsx:150`, `details.tsx:241`, `builder-mockup.tsx:230, 360` | `font-outfit text-[30px] font-light` (weight 300) for primary numeric readouts | `font-outfit text-[28px] font-medium tracking-tight tabular-nums` (weight 500) | Weight 300 thin strokes lose contrast on dark slate cards (`--card`) and feel wispy for financial figures. |
| **Minor** | `styles.css:1–9, 54` | Loads 9 Google Font families (`Anton`, `Bebas Neue`, `Caveat`, `Playfair Display`, etc.) and declares `--font-mono: JetBrains Mono` without loading it | Prune unused font imports and import `JetBrains Mono` (or align `--font-mono` with `Roboto Mono`) | Eliminates unnecessary render-blocking stylesheet downloads and ensures `DevJson` renders in the intended monospace face. |

#### Surfaces, Borders & Radius

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| **Major** | `builder-mockup.tsx:26, 31, 50` | Fixed `h-[880px]` on side panels and `h-[620px]` on canvas | Responsive `min-h-0 flex-1` grid inside `h-[calc(100svh-4rem)]` (with `min-h-[420px]` canvas floor) | Hardcoded 880px panels overflow standard 900px laptop viewports, causing awkward page + inner dual scrolling and hiding the Chart/KPIs. |
| **Major** | `builder-mockup.tsx:106, 222` | `from-violet-500 to-fuchsia-500` (`Ask the agent`) and `from-orange-500 via-rose-500 to-fuchsia-600` (`InsightCard`) | Neutral `bg-card` + crisp `border-primary/35` + subtle top accent hairline on `InsightCard`; `--primary` or tinted-surface treatment on `Ask the agent` | Removes clashing neon gradients that fight the terracotta `--primary` and restores calm, high-contrast financial tool aesthetics. |
| **Minor** | `builder-mockup.tsx:275, 325` | `ReviewDialog` (`rounded-2xl`, `16px`) contains `DiffCard` (`rounded-2xl`, `16px`) with `p-5` (`20px`) | Inner `DiffCard` uses `rounded-xl` (`12px`) inside outer `rounded-2xl` (`16px`) (or outer `rounded-[24px]` with `p-5` → inner `rounded-xl`) | Concentric radius rule (`inner = outer - padding`): matching `rounded-2xl` inside `rounded-2xl` creates pinch at corners. |
| **Minor** | `builder-mockup.tsx:314`, `details.tsx:251–256` | Secondary bordered buttons (`Pause`, `Not now`, `Move stop`) have no `hover:` state | Add `hover:bg-muted/80 transition-colors active:scale-[0.97]` | Buttons without hover or active feedback look static/disabled until clicked. |

#### Animations & Motion

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| **Critical** | `builder-mockup.tsx`, `flow.tsx`, `ui.tsx`, `styles.css` | Zero `prefers-reduced-motion` support across 4 infinite animations (`animate-ping`, `animate-pulse`, `flow.tsx:218`, `TokenNode`) | Wrap root in `<MotionConfig reducedMotion="user">` and prefix Tailwind animations with `motion-safe:` | Accessibility violation for motion-sensitive users. |
| **Major** | `builder-mockup.tsx:103`, `flow.tsx:114` | `transition-all` + `left-[18px]` on Developer switch; `transition-all` on `CardNode` | `transition-transform` + `translate-x-4`; `transition-[border-color,box-shadow]` on `CardNode` | Eliminates layout thrashing on the switch and prevents CSS transitions from fighting ReactFlow's transform matrix. |
| **Major** | `builder-mockup.tsx:268–318` | `ReviewDialog` cannot be dismissed with `Escape` or backdrop click and uses default bouncy spring | Use `@radix-ui/react-dialog` (or add `Escape` + backdrop handler + focus trap) with `duration: 0.2, ease: [0.23, 1, 0.32, 1]` | Standard keyboard accessibility and crisp modal motion. |
| **Minor** | `details.tsx:77`, `details.tsx:99` | Active tab underline teleports; `DevJson` snaps open | Add `layoutId="details-tab-bar"` on tab underline and wrap `DevJson` in `AnimatePresence` (`height`/`opacity` or `y`/`opacity`) | Matches the polish of `TopBar`'s `layoutId="mode-pill"`. |
| **Minor** | `flow.tsx:218–220` | Infinite `animate={{ x: [0, 6, 0] }}` on `⇉` in `ALL` frame | Static `⇉` (or animate only on hover / when a mission is actively inside `manage`) | Removes persistent ambient motion distraction during Build and Test modes. |

#### Icons & Hit Targets

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| **Minor** | `ui.tsx:34–40`, `flow.tsx:199–205` | `Stepper` buttons are `size-5` (`20×20px`); `calmPct` `−`/`+` in `FrameNode` are unpadded raw text `px-0.5` (~12px wide) | Upgrade `Stepper` buttons to `size-6` (`24×24px`) with `active:scale-90`, and reuse `<Stepper>` for `calmPct` in `FrameNode` | Prevents misclicks on zoomed-out ReactFlow canvases and unifies stepper chrome. |
| **Minor** | `builder-mockup.tsx:249–320` & `details.tsx:171–174` | `ChatTab` send icon (`details.tsx:173`) is a bare `<Send>` SVG, not a `<button>` | Wrap `<Send>` in `<button type="submit" aria-label="Send message" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">` | Makes the chat composer keyboard-accessible and visually interactive. |

#### Performance

| Severity | Location | Before | After | Why |
|---|---|---|---|---|
| **Minor** | `flow.tsx:100–105` & `details.tsx:20–22` | `useBuilder((s) => s.params)` subscribes every `CardNode` and `DetailsPanel` to the entire `params` object, then calls `useBuilder.getState().params` inside `bigNumber()` | Pass `params` cleanly or select per-card slices (`useBuilder((s) => s.params.stopAtr)`) | Avoids re-rendering all 9 ReactFlow nodes on every 1px pointer move while dragging the stop line on the chart. |

### Considered but Rejected

| Candidate | Why Rejected |
|---|---|
| **Glassmorphism / heavy `backdrop-blur-xl` on all cards** | Cards sit over a clean dot-grid canvas (`bg-card`); heavy blur would hurt readability of dense numeric formulas and add GPU compositing cost during ReactFlow pan/zoom. Keep `backdrop-blur` strictly on the floating `ModeLegend` and `SourcesRail` overlays. |
| **Animated spring counters (rolling digits) on KPI tiles & stop price** | During live stop-line dragging (`chart.tsx:43–49`), rolling digit animations lag behind the pointer and feel imprecise. Instant `tabular-nums` updates are faster and more trustworthy for money values. |
| **Staggered entrance animations on all 9 flow cards on every mode switch** | Switching Build → Test → Live is a frequent productivity action; re-staggering all 9 cards every time would add 300–500ms of latency and feel theatrical rather than responsive. Only animate the `mode-pill` and subtle numeric/badge swaps. |
| **Confetti on `Approve as v8`** | `canvas-confetti` is in `app/package.json:48`, but approving a live trading strategy version is a sober financial commitment, not a gamified reward. A crisp toast + version pill update (`v8 · approved`) is the right tone. |

### Verification & Verdict

- **Static code audit:** Verified against all 10 files in `agentix-builder` (`6e304c22`) and `agentix` (`main`).
- **Browser / 10%-speed motion check:** `Not verified` (read-only static audit; no dev server or browser run performed per task scope).
- **Verdict:** **Strong conceptual foundation, not yet ready to wire directly to the host.** Prior to live integration:
  1. Fix `strategyFile()` and the block/group/order data model to match `strategy.schema.json` and `packages/composer` (Part 1 #1–#4, #7–#8).
  2. Add the missing safety & truth surfaces — `POST /templates/check` refusals, Test `fidelity_gaps`/`cost_sources`, multi-layer Kills/Policies, Reconciliation/Issues, and Upgrade-vs-Template approval (Part 1 #10–#11, #14–#16).
  3. Apply the top craft fixes — `<MotionConfig reducedMotion="user">`, responsive non-880px layout, GPU-only transforms, `tabular-nums` on dynamic prices, and Radix Dialog dismissal on `ReviewDialog` (Part 2).
