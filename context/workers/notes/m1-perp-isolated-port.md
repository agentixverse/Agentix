# Notes: `m1-perp-isolated-port` (Worker 4)

## Now
- **M1 done. M2 done — STOP.** Reported to the Manager (thread `fcafb40f-8959-4db3-88f4-dce0f45bd5d2`). Waiting for the Manager's call on the out-of-scope findings below (triggers.ts side words; min_notional × contract_size).
- Changed: `packages/modes/src/perp-isolated.ts` (new, 177 lines), `packages/modes/src/index.ts:5,9,83,88`, `packages/modes/tests/perp-isolated.test.ts` (new, 351 lines). Nothing committed.
- Evidence (all logged, `echo EXIT $?`):
  - red `bun test packages/modes/` → 3 pass / 24 fail, EXIT 1 — `/tmp/claude-501/w4-modes-red.log`
  - `bun test packages/modes/` → 27 pass / 0 fail, 203 expect(), EXIT 0 — `/tmp/claude-501/w4-modes.log`
  - `bun test packages/tradespace/` → 19 pass / 0 fail, 483 expect(), 4 files, EXIT 0 — `/tmp/claude-501/w4-tradespace.log`
  - `bun test packages/sandbox/` → 6 pass / 0 fail, 63 expect(), 2 files (one is Worker 3's untracked `modal-secret-restore.test.ts`), EXIT 0 — `/tmp/claude-501/w4-sandbox.log`
  - `bun run --filter @agentix/modes check` → EXIT 0 — `/tmp/claude-501/w4-modes-check.log`
  - prove-wrong probe (read-only, scratchpad script) → EXIT 0 — `/tmp/claude-501/w4-probe.log`

## Facts found

### Reference vs this repo
- Reference `agentix-full/host-old/src/modes/perp-isolated.ts` (194 lines) imports `DECIMAL, places, scaled, times, Instrument` from `../threads/market` and `Refused` from `../trading/engine`. Here `spot.ts:1-2` takes `DECIMAL_RE, Money, MoneyWire, places, Refused, scaled, times` from `@agentix/kernel` and `Instrument` from `@agentix/spec`. All exist: `packages/kernel/src/decimals.ts:5-18`, `refusal.ts:14` (`Refused(step, message)`), `money.ts:20,33`.
- `@agentix/spec` `Instrument` (`packages/spec/types/tool.instruments.output.ts:15-91`) has every field the port reads: `display, qty_asset, lot_step, min_qty, tick_size, min_notional?, max_leverage?, settle, contract_size, contract_asset`. `Quote` (`types/room.quote.ts`) has `bid/ask: string | null`.
- This repo's `Mode` type (`packages/modes/src/index.ts:51-71`) has **no `swapAdmission`** field; the reference sets `swapAdmission: false` (legacy EVM swap-limits admission).
- Reference `host-old/src/modes/index.ts:124-135` is the target state: `MODES` = spot + perpIsolated, `SPECCED` without `"perp::isolated"`.
- Spec order shape `packages/spec/types/tool.trade.input.ts:449-520` (`PerpIsolated`) = same fields as the reference zod `Trade` (assets `[tracks, settles]`, side long|short, six types, qty, leverage?, margin?, reduce_only?, price?, trigger_price?, time_in_force?, post_only?, subaccount?). Only difference: spec narrows `time_in_force` to `gtc|ioc|fok`; reference, `spot.ts:20` and `Exit` (`index.ts:24-31`) take any string.
- Docs: `docs/reference/modes/perp-isolated/overview.mdx:6` says **Built (12.9)**; list `[tracks, settles]`; declares `{ order_types, sides, max_leverage }`; "A USD limit measures the whole position". `docs/reference/modes/contracts/overview.mdx`: rule 1 (USD limit = qty × contract_size × contract_asset), rule 4 (close is `reduce_only`). Its banner still says "Settled, not built" — docs inconsistency, not mine to edit.
- `docs/modes/overview.mdx:48-64` table: **built** = `spot`, `perp::isolated`; spec = the other 15 = exactly `SPECCED` minus `perp::isolated`. Reference test `host-old/tests/unit/modes.test.ts:32-36` holds the registry to this table.
- Reference perp cases: `host-old/tests/unit/modes.test.ts:59-66, 80, 86-104, 123-131`.

### Caller audit (packages/ and host/), M1
`MODES`
- `packages/modes/src/index.ts:81` def; `:94` modeOf, `:107` readTrade, `:123` modeProblem, `:131` simulatesOrder — generic by name/kind.
- `packages/modes/tests/spot.test.ts:2,6` — spot only.
- `packages/tradespace/src/strategy/composer/door-bridge.ts:290,494` — `k in MODES` finds the mode key of a raw order: generic, picks up perp once registered. `:288` default hint `use.mode ?? "spot"` (a default, not a break).
- `packages/sandbox/src/spawner/workers.ts:486` — writes paper `paper.json` with `m.test?.fills`; the paper kit already handles perp words: `packages/sandbox/src/threads/paper/paper-core.js:93,213,528-529,788-790` (`bidirectional`, `reduce_only`), liquidation `fill.js:227`.
- `packages/sandbox/src/registry/declared.ts:80` — `MODES[k]?.impliedTools`: perp implies `margin`; `declaredTool` (`:112-118`) shapes `tool.margin.input/output`, which exist in `packages/spec/schemas/`. `host/src/composition.ts:48,1754` consume `impliedTools` via sandbox.

`SPECCED` — only `packages/modes/src/index.ts:83-89`. No outside caller.

`readTrade` (all generic, read through `mode.*`)
- `packages/tradespace/src/trading/trading.ts:128`, `trading/positions.ts:60`, `strategy/thresholds.ts:35`, `strategy/commands.ts:288`, `strategy/studio/studio.ts:92,237`, `strategy/studio/replay.ts:493,1033,1154,1206,1295`, `strategy/composer/door-bridge.ts:320,353`.
- Tests: `packages/tradespace/tests/pnl.test.ts:136`, `limits.test.ts:38`, `replay.test.ts:567` — spot fixtures. `pnl.test.ts:392` "perp mission…" journals **spot** trades, so it doesn't depend on registration.

`modeProblem` — `packages/sandbox/src/threads/manifest.ts:70` (generic; after M2 a manifest may declare `perp::isolated` with `instruments.kinds: ["perp"]`).

`modeOf` — `packages/tradespace/src/trading/instruments.ts:8` (atRisk), `:28` (assetRules). Before: a perp instrument is refused "has no mode that trades it yet"; after: `perpIsolated`. Generic.

`"perp::isolated"`
- `packages/modes/src/index.ts:86` (SPECCED, to remove).
- `packages/tradespace/src/strategy/studio/fill-math.ts:233-245` — `settlePerpIsolated` already keyed: handles perp.
- `packages/spec/types/tool.trade.input.ts:455-457`, `packages/spec/schemas/tool.trade.input.schema.json:962-1106` — spec order shape.
- host/: no direct use (host imports nothing from `@agentix/modes`).

Other mode members callers read (perp-relevant): `test.fills.bidirectional` replay.ts:657,1121,1270 (handles perp); `openProblem` door.ts:337, instruments.ts:53, positions.ts:66, commands.ts:293, studio.ts:238, door-bridge.ts:193,329,355 (reduce_only → exit, generic); `close` door.ts:403, replay.ts:566,1308,1515, trading.ts:920,969,1141; `heldAs` door.ts:445,557,616, trading.ts:909,930; `meets` replay.ts:501; `atRisk` instruments.ts:10. `test.accrues`: no consumer anywhere (declared only).

### Spot-only assumptions that misbehave once `perp::isolated` is registered — NOT edited (outside scope), for the Manager
1. `packages/modes/src/triggers.ts:11-24` — hardcodes `SELL="sell"`/`BUY="buy"`: `exitSideOf` returns `"sell"` for any side but `"sell"` (perp `short` → `"sell"`, should be the buying side); `priceNowFor` reads the bid for `"sell"`; `firesAtOnce` treats only `"sell"` as stop-below/target-above.
2. `packages/tradespace/src/trading/trading.ts:1024-1031` (`placedOf`, TP/OCO exits) — perp **short**: exit side `"sell"`, price = bid, so a correct take-profit **below** price is refused "would fire at once" and a wrong one above passes.
3. `packages/tradespace/src/trading/trading.ts:1484-1488` (move stop) — perp **short**: a correct stop **above** price refused; a wrong one below passes.
4. `packages/tradespace/src/strategy/studio/replay.ts:1042` and `:1198` — stops asked with `testFills.closeSide` = `"short"`: for a perp **long**, a correct stop **below** the bar close is refused "would fire at once".
   - Possible fix (Manager's call, other card): derive the direction from the mode — `mode.meets(closeTicket)` (`"bid"` = sells into the bid → stop below, target above) and the exit side from `mode.close(...).side` (pattern already at trading.ts:1141).
5. Cosmetic spot words only (no behaviour): door.ts:464,469; replay.ts:1528,1780.
6. Gap: a thread's declared settings `sides` and `max_leverage` are validated by `modeProblem` but enforced nowhere (`grep max_leverage|\.sides` in tradespace/sandbox src = empty). Only the instrument's `max_leverage` is enforced, in `fit`.

## Decisions and why
- Imports from `@agentix/kernel` / `@agentix/spec`, like `spot.ts` (reference paths don't exist here).
- Drop `swapAdmission: false`: this repo's `Mode` has no such field and it is a legacy shim (owner: destroy old things). Nothing here reads it.
- Keep the `test` part (bars, bidirectional fills, funding): docs say paper/replay rehearsal is built, and the paper kit + replay already read these words. Fix the reference's stale header ("`test: null`").
- Keep `time_in_force: z.string()`, as spot and `Exit`: `close()` copies `exit.time_in_force`, so narrowing would break the type of a close.
- Keep `close()` mapping an `oco` exit to `market` (reference): perp has no `oco`; live closes call `requireDeclared(type)` first (door.ts:457,571,635), and perp settings can't declare `oco`, so it is refused before `close()`.
- Keep `min_notional` = qty × venue price (reference and spot). Flag: it ignores `contract_size` (right for contract_size `"1"`, e.g. Binance/Hyperliquid linear).
- `export * from "./perp-isolated"` in index.ts, like spot.
- Logs go to `/tmp/claude-501/w4-*.log`, as the brief says.

## Tries
- Red: `bun test packages/modes/` → 3 pass / 24 fail, EXIT 1 (`/tmp/claude-501/w4-modes-red.log`). Every failure is the unbuilt mode: "perp::isolated has a spec, but isn't built", "perp::isolated isn't in MODES", `modeOf("perp")` undefined, registry ≠ docs table. Spot's 3 stay green.
- Port + register → `bun test packages/modes/` 27 pass / 0 fail, 203 expect() calls, EXIT 0.
- Check try 1: `bun run --filter @agentix/modes check` EXIT 2 — only my test: TS2352 at perp-isolated.test.ts:92 (cast of a `Record<string, unknown>` spread to `PerpIsolatedTrade`), TS2769 at :133 (`sol[0]` is `string | undefined` under `noUncheckedIndexedAccess`). Fixed by typing, not casting: fixtures `as const`, received ticket typed `PerpIsolatedTrade` (bun's `toEqual(expected: T)` takes the received type). Check try 2: EXIT 0; modes re-run 27/0, EXIT 0.

## Prove yourself wrong (M2)
1. **An untested caller misreads perp once it is registered** — grep + probe (`/tmp/claude-501/w4-probe.log`). FOUND, outside my files (see "Spot-only assumptions" 1–4):
   - replay (`replay.ts:1042,1198`): a perp long's correct stop at 2900 under price 3000 → "a short stop at 2900 is at or below the price now, 3000: it would fire at once" (spot's equivalent → null).
   - live, perp short (`trading.ts:1024-1031,1484-1488`): `exitSideOf('short')` → `sell` (the mode's own close side is `long`), `priceNowFor` → bid 2999.9 (should be the ask 3000.1); a correct stop at 3100 is refused, a wrong stop at 2900 passes, a correct take-profit at 2800 is refused.
   - Suites stay green because no tradespace/sandbox test drives a perp ticket through these paths.
2. **A narrow read of the rules** — the zod `Trade` vs the spec's JSON schema (`packages/spec/schemas/tool.trade.input.schema.json:1033` leverage `exclusiveMinimum 0`, `:1077` time_in_force enum, `:1088` subaccount 1–100): leverage, subaccount, price patterns and strictness agree. Looser than the spec, same as spot: `time_in_force` any string, `type` defaults to market, `MoneyWire` allows a negative amount. Probe: `min_notional` ignores `contract_size` — 1 contract of 0.01 ETH (~30 USDC) passes a 50 minimum while `atRisk` says 0.01 ETH. FOUND, inherited from the reference; right for `contract_size: "1"`.
3. **An edge state: `close()` turns an `oco` exit into a market close** — could close a position at once. Checked: perp settings can't declare `oco` (test: `modeProblem` refuses `order_types: ["oco"]`); every live close calls `requireDeclared(type)` first (`door.ts:457,571,635`, `lanes.ts:339`), so it is refused before `close()`; `replay.ts:1515` calls `close()` only to size a held exit, inside a try. Not reachable on a live path. Also checked: nothing reads the dropped `swapAdmission` (grep packages/host/app: none); `modeOf("spot")` is still spot (test).

## Proposals for the Manager (not done — outside the card or a change of the reference's behaviour)
- triggers.ts: tell stop/target direction by the mode, not the word `sell` — e.g. `firesAtOnce(kind, meets, …)` with `meets = mode.meets(closeTicket)` (`"bid"` = sells: stop below, target above), the exit side from `mode.close(...).side` (as `trading.ts:1141` already does), and the price from the side of the book it meets. Callers: `trading.ts:1024-1031,1484-1488`, `replay.ts:1042,1198`.
- perp `fit` `min_notional`: value = qty × contract_size × price when `contract_asset ≠ price_asset` (linear), qty × contract_size when equal (inverse). One line in `perp-isolated.ts`; needs your call since it changes the reference.
- Door: enforce a thread's declared `sides` / `max_leverage` settings (validated today, enforced nowhere).
- Docs: `docs/reference/modes/contracts/overview.mdx:6` still says "Settled, not built"; the perp page says built. The perp page also says app UI `perp-isolated` is built, but `app/src` has no "perp" anywhere.

## Helper
- not called

## Lessons
- bun's `toEqual(expected: T)` takes the received value's type: type the received side (`r.ticket as PerpIsolatedTrade`) and give fixtures literal types (`as const`), instead of casting the expectation.
- `bun test <path>` from the repo root works for a package (no bunfig); `tsc` (`check`) also covers `tests/`, so a test must typecheck.
- zsh: quote `--include='*.ts'` in grep, or zsh globs it and fails with "no matches found".
