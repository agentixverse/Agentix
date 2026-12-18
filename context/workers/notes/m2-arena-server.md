# Notes: `m2-arena-server` (Worker 4)

## m2b follow-up (Manager review: fnn wire) — DONE, STOP
- Read fiber-json-types myself at nervosnetwork/fiber@1705ddcb (info.rs, invoice.rs, payment.rs). Confirmed: `node_info` → `pubkey` (no 0x); `SendPaymentCommandParams` has no caller preimage (keysend makes its own). Also confirmed as I had them: `new_invoice` (`amount` U128Hex, `currency`, `description`, `payment_preimage` Option, `expiry` U64Hex, `hash_algorithm`) → `invoice.data.payment_hash`; `get_invoice` status PascalCase; `CkbInvoice.amount` Option U128Hex; `get_payment` status Created/Inflight/Success/Failed. New: payee is `invoice.data.attrs[{ payee_public_key }]` → claims check it.
- Design now: settlement / cancel / void write payouts and refunds as `claimable` in the same transaction as the phase; nothing is pushed. A claim checks amount + payee, stores hash + invoice and moves claimable → pending_reconcile conditionally BEFORE `send_payment({ invoice, max_fee_amount })`; reconcile = `get_payment(hash)`, re-send the same stored invoice only on PaymentNotFound; Failed → claimable again.
- `max_fee_shannons` (default 1 CKB) added to RoundConfig: the arena node's routing-fee cap per claim, paid on top of what is owed.
- package.json: start/test/check. `check` points at the workspace tsc (`../../../packages/modes/node_modules/.bin/tsc`), like tsconfig's typeRoots — a standalone deploy needs its own typescript/@types/bun devDeps.
- Evidence: red `bun test deploy/propstream/server/tests/` 12 fail EXIT 1 (`/tmp/claude-501/w4-m2b-red.log`); green 28/0, 177 expect(), EXIT 0 (`w4-m2b-tests.log`); tsc EXIT 0 (`w4-m2b-tsc.log`); `bun run test` EXIT 0, `bun run check` EXIT 0 (`w4-m2b-pkg-*.log`). One retry: drill loop stopped at 602 000 < active_end (test bug), fixed bound.
- Prove-wrong: (1) double claim → Promise.all test: one paid, one rejected, credited once. (2) claim to another node's invoice → payee_mismatch, nothing sent; wrong amount → amount_mismatch. (3) timeout-delivered / inflight / dropped-before-node → after restart each ends `sent`, node credited once; dropped case re-sends the same invoice exactly once (sendCalls = [inv, inv]).
- Residual: db CHECK still lists unused 'owed'/'sending' statuses (harmless; schema v1 kept so no migration churn). main.ts not run against a live fnn.

## Now (m2)
- **M1 + M2 done — STOP.** Reported to the Manager. Nothing committed; only `deploy/propstream/server/` + these notes + card ticks.
- Evidence (`/tmp/claude-501/`):
  - red engine: 0 pass / 1 fail (module missing), EXIT 1 — `w4-m2-engine-red.log`; green 11/0 EXIT 0 — `w4-m2-engine.log` (one source fix: splitPool now ranks its input itself)
  - red drills: module missing, EXIT 1 — `w4-m2-drills-red.log`; green 21/0 EXIT 0 — `w4-m2-drills.log`
  - all server tests: 27 pass / 0 fail, 166 expect(), 3 files, EXIT 0 — `w4-m2-tests.log`
  - tsc: `packages/modes/node_modules/.bin/tsc --noEmit -p deploy/propstream/server/tsconfig.json` EXIT 0 — `w4-m2-tsc.log`
- NOT run: `main.ts` against a live fnn / live CoinGecko (no node here).

## Prove yourself wrong
1. **Two claims at once pay twice?** Test `wire-and-races`: `Promise.all` of two claims → one paid, one rejected; node credited once. Guard is the conditional `UPDATE … WHERE status = 'claimable'`. (First run failed on my test, not the server: both orders filled at 110 → a tie → pool split 100/100, which is correct tie behaviour.)
2. **A restart mid-round loses the buy-ins?** Test: restart while active → round `voided`, both buy-ins refunded, next round in cool_off. (Engine state is memory-only by design; void + refund is the safe rule.)
3. **The real clients send the wrong wire?** Tests with an injected fetch: `new_invoice`/`send_payment` params (hex amount `0x2540be400` = 100 CKB, hex expiry, keysend + preimage), fnn "not found" → `PaymentNotFound`, abort → `RpcTimeout`; CoinGecko URL, demo-key header, exponent price `1.2e-7` → `0.00000012`, ms timestamps, stale guard. Remaining risk: field names are from memory of fnn, not checked against a node.

## Open items for the Manager
- fnn wire to verify on the real node: `new_invoice` with `payment_preimage`; keysend `send_payment` with a caller `payment_preimage` (so the hash is stored before the send). If fnn won't take a caller preimage for keysend, auto payouts must move to invoices (the claim flow already pays by invoice).
- `typeRoots` points at `packages/modes/node_modules/@types` for bun types (no install allowed); a real deploy should give the server its own package.json/devDeps.
- Limit orders aren't built (not in rule 3). Funding is charged per `funding_interval_ms` of tick time at the fixed config rate (no live funding feed).
- Qualified < min_players at settlement → round cancelled and refunded (my reading of rule 4).
- Stored `fills` JSON keeps raw e18 integers (statement positions/equity are decimal strings).

## Facts found
- `deploy/propstream/` exists (Worker 3's `fiber-workerd.patch` lives there); I only add `deploy/propstream/server/`.
- No fnn RPC reference in the repo. Client written from fnn's JSON-RPC as I know it (amounts/expiry as `0x` hex u128, `node_info`, `new_invoice`, `get_invoice`, `send_payment`, `get_payment`, plus `parse_invoice` for claims). MUST be checked against the deployed fnn version.
- CoinGecko patterns from `threads/coingecko/logic/coingecko-core.js:7-9,173-196`: public base `https://api.coingecko.com/api/v3`, pro base `https://pro-api.coingecko.com/api/v3`, key headers `x-cg-demo-api-key` / `x-cg-pro-api-key`.
- No root `node_modules/.bin/tsc`; `bunx tsc` would download. Using the workspace's installed tsc: `packages/modes/node_modules/.bin/tsc` (no install).

## Decisions and why
- Fixed-point: every USD/price value is a bigint at 1e18 ("e18"), decimal strings at the edges; CKB in bigint shannons (1 CKB = 1e8), strings in JSON/SQLite.
- Engine is pure (state in, events out) with an injected clock; arena persists. One net isolated position per (player, pair); same-side adds average in; opposite side only as reduce_only. Orders: market (+ attached stop_loss/take_profit) and reduce_only close; limit orders not built (not in the owner's rule 3 list).
- Funding is paid from/to the position's isolated margin (so it moves liquidation), and counted in `funding`.
- Liquidation: position equity (margin + uPnL) ≤ notional(mark) × maintenance_rate → position and its margin are gone.
- Trigger order per tick: stop/target first, then liquidation.
