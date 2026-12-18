# Notes: `m4a-server-contract` (Worker 4)

## Now
- **M1 done — STOP.** Reported to the Manager. Nothing committed. Only `deploy/propstream/server/{src,tests}` changed.

## Facts found
- The contract is the thread's live code, which Worker 3 changed during this card (m4b). At the start, `threads/propstream/src/arena-client.ts` sent `{ player }` unsigned in every body. At 16:07 it was rewritten: every player route (rounds/join, rounds/confirm, claim, trade, cancel, status, statement) is signed with Ed25519 (`x-agx-key`, `x-agx-timestamp`, `x-agx-signature` over `${METHOD}\n${pathname+search}\n${ts}\n${body}`), identical to my `Ed25519Auth`. The player is the key (`wallet.ts authKeyOf(seed)`), never a body field.
- Bodies: join `{ node_pubkey }` (the Fiber node), confirm `{ round_id, payment_hash }`, claim `{ invoice }`, serves pass the spec input through unchanged (`{ action_id, "perp::isolated": … }`, `{ action_id, target }`, `{ action_id }`, `{ after? }`). Market reads POST the spec input.
- `ArenaStatus` (threads/propstream/src/types.ts): `return_pct` is a fraction ("0.0123" = 1.23%); the card's example "1.50" disagrees, and the type wins. outcome also allows "finished".
- Spec shapes from packages/spec/types/tool.*.ts: trade/status/cancel reports (tool.trade.output), statement, quote, bars (`items[{ time, body: { open…volume } }]`), mark (`{ mark, index, as_of }`), funding (`{ next: { rate, at, interval_ms }, past }`), margin (`{ unit: "notional", tiers[{ up_to, maintenance_rate, deduction, max_leverage }] }`), instruments (AnInstrument list; an unknown list is `null`).

## Decisions and why
- Pairs are named `[coingecko:<id>, arena:vusd]`: [tracks, settles], settled in the arena's virtual USD (`arena:vusd`, never redeemable). qty counts `contract:coingecko:<id>` at 8 decimals; vUSD money is exact at 18 decimals. This lives in one module: `src/contract.ts`.
- Orders are keyed by `(player, action_id)` (db migration v2, which also adds the `results` table for placements). The same action_id again answers the same order; every rejected placement is kept, so status finds it.
- Placing an order: market orders (and reduce_only closes) rest until the next fresh tick (`state: resting`), then fill. `stop_loss` and `take_profit` arm on the held position and close the whole position (qty must equal it, otherwise rejected `trigger_qty_must_equal_position`). Limit and stop-limit orders are rejected `unsupported_order_type`.
- What a venue can't place is a spec report `{ state: "rejected", reason }` with HTTP 200 (errors rule 4). Other business rejections (claims, joins) are 409 `{ status: "rejected", reason }`, bad input is 400, and a missing or invalid signature is 401.
- Removed the unsigned body-player auth I had first built for the old client: once the thread signed, it was only an insecure mode left behind. Auth is Ed25519 only, and still an interface.
- Default port is 4949, the thread's DEFAULT_ARENA.
- `last_result`: the newest finished round the player paid into. A payout reads `won` once sent and `claimable` before that, with delta = payout − buy-in. A refund reads `refunded` with delta 0. Otherwise `lost` with delta −buy-in. placement comes from `results` (1 + how many did strictly better).
- `tape_age_ms` = now − the newest tick across pairs, or `max_stale_ms + 1` with no tick yet (card rule).

## Tries
- Red: `bun test …/contract.test.ts` → module export missing, EXIT 1 (`/tmp/claude-501/w4-m4a-red.log`).
- Green: all server tests 37 pass / 0 fail, 285 expect(), 4 files, EXIT 0 (`w4-m4a-tests.log`); `bun run --cwd deploy/propstream/server check` EXIT 0 (`w4-m4a-check.log`).
- Fixed along the way:
  - tsc on a union narrowing in the claim route (now discriminated by `"reason" in c`), and two test typings.
  - The idempotency test resent a byte-identical signed request in the same millisecond. The replay guard rightly refused it, so the test now resends at a new timestamp.

## Prove yourself wrong
1. **Does the real thread client drift from the server?** A scratchpad probe (read-only; imports `threads/propstream/src/arena-client.ts` and `wallet.ts authKeyOf`; the thread tsconfig resolves `agentix:thread`) drove the thread's own signing `ArenaClient` against the real handler. It covered status, join(node), confirm, trade (spec), status, cancel, quote, statement, settle, claim, the repeat claim coming back as `Rejected`, and the stale tape becoming venue_down. 19 expect(), EXIT 0 (`/tmp/claude-501/w4-m4a-thread-client.log`). Its first failure was my probe's clock (rank null during cool-off is correct).
2. **Can a replayed or unsigned request act?** Tests: a byte-identical confirm is refused (401); an unsigned GET statement is refused (401); a trade for a player who isn't in the round is a rejected report and leaves no order row.
3. **Can a resent action_id place twice, or a sibling trigger outlive its position?** Tests: the same action_id resent answers the first order. After the stop fires, the take-profit that had been cancelled stays cancelled. The onTick sweep marks any queued order that is no longer live as `cancelled (position_closed)`. A cancel after the fill answers the `filled` report.

## Open
- I couldn't run `bun test threads/propstream/` honestly: it is Worker 3's area and mid-edit. My probe is evidence only, not a committed test.
- `funding.past` is always `[]`: accruals aren't journaled per interval yet.
- The statement's `margin_free_usd` and `buying_power_usd` both equal free cash.
