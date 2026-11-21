# Task card: revise the 9.4a and 9.4c plans for the Master's findings

**Owner:** Worker 5 · **Where:** read-only, in the main checkout (edit only `context/reports/9.4a.md`, `context/reports/9.4c.md` and your notes) · **Notes:** `context/workers/notes/plan-9.4-revise.md` · **Written by the manager, 2026-11-21.** The manager checked each finding's file:line in today's code; they hold.

## What it is

The Master read both plans (money path) and found 7 things to fix before they can be built. For each finding: **find it, check it, then revise the plan** (handbook, "When your task is a review's findings"). Write a verdict per finding: confirmed, confirmed with a different fix, or disputed. A disputed one is a STOP. Add a "Revised 2026-11-21" section at the end of each plan listing what changed, and change the plan's own sections (Decisions, Finished shape, Tests) so a builder reading top to bottom never meets the old answer.

## 9.4a (4 findings)

- [ ] **A1 (high): Q5 must not turn an attached `take_profit`/`stop_loss` into a host-owed second order when the thread lacks `brackets`.** That breaks order rule 6 (`docs/reference/composer/blocks/order.mdx:36`), spot rule 7 (`docs/reference/modes/spot/overview.mdx:70`, "Without it, the order is refused") and 6.8a's Done-when. Keep the refusal (`host-old/src/trading/door.ts:233`, `requireDeclared` with `brackets`). On a thread with no `brackets`, a resting take profit is its own order placed after the entry fills, never an attachment.
- [ ] **A2 (high): Q6, adopt.** Writing only `mission.started` and `mission.live` leaves `postings` at zero and the mission with no opening action, so `foreign_position` never lifts and every later `close`/`armStop` refuses "no trade to close". Specify the one transaction: check against the latest statement; record the adopted opening trade action as `done`; double-entry postings (`position:<missionId>` balanced without double-counting `asset:<coin>`); journal `mission.started`, the adoption fill and `mission.live` (`{ fill: seq }`); lift `foreign_position`. Read how a normal fill posts (grep `postings` in `host-old/src/trading`) and name the function it reuses.
- [ ] **A3 (high): Q2.** `instrumentOf` returns an `Instrument`, not a price. The current price is `venueQuote` (grep it in `host-old/src/trading/trading.ts`). Compare triggers with exact decimal math (`scaled`/`places`), never JS floats. Say exactly what happens when the new trigger equals the resting one, and when it crosses the current price.
- [ ] **A4 (medium): Q1, the owed stop.** An owed stop (`actions.ask_stop`) fires only when the cancel is `done`, the old stop is no longer `resting`/in flight, and the mission still holds. If the cancel fails, or the old stop filled while being cancelled, the owed stop is failed/cleared: never two resting stops (`laws/door` rule 27; quote it).

## 9.4c (3 findings)

- [ ] **C1 (high): units.** `askedOf` (`host-old/src/trading/positions.ts:59`) returning `BigInt(spend.amount)` (quote units) breaks `committedByMission` (`door.ts:105-114`, `heldOfTrade + (askedOf - filledOf)`), which mixes base and quote units. Specify: `askedOf` stays base-only (null or excluded for spend-sized trades); `committedByMission` and `measureUsd` (`trading.ts`, grep `measureUsd`) keep base holdings and in-flight quote spend as separate commitments, each valued in its own asset.
- [ ] **C2 (high): `apply` is in `trading.ts:153-183`, not `books.ts`.** Anchor Q4 there. Keep the base check (`trading.ts:166`). With `r.moved`: cumulative `quoteSpent = -moved[quote] - (fee in quote ? fee : 0)`, `0 <= quoteSpent <= spend`. Without `moved` and `total > 0`: bound `times(total, r.filled.decimals, r.price)` against spend, exact integer math at common decimals.
- [ ] **C3 (high): the bridge and both venues.**
  - `host-old/src/composer/door-bridge.ts:138` throws on `quote_qty`. Deleting it isn't enough: `:145` converts only `order.qty`, `:163` always builds `qty`, `:170` throws "the order names no qty". Specify converting `quote_qty` with `unitsOf(order.quote_qty, i.quote_decimals, i.quote)`, building `{ quote_qty }` with no `qty`, and refusing both-or-neither.
  - Binance: `threads/binance-testnet/logic/binance.js:89-93` (`reportFrom`) reads `qty.decimals`/`qty.asset` from the placed order; a `quoteOrderQty` order has none. Record the base `{ asset, decimals }` with the order so `filled` is in base units.
  - Paper: `host-old/src/threads/kit/paper-core.js:76-96` reads `order.qty`. Compute base units from `quote_qty` at the fill price, floored to `lot_step`, in `qty_asset`/`qty_decimals`, and check `freeOf(blob, instrument.quote)` including fees.

## Done when

Both plans revised, each finding with a verdict and the plan section it changed. Use your helper for any finding you doubt (money path). Report. **STOP.**
