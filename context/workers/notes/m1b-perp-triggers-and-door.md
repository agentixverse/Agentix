# Notes: `m1b-perp-triggers-and-door` (Worker 4)

## Now
- **M1 + M2 done — STOP.** Reported to Manager. Nothing committed.

## Facts found
- Trigger helper callers (packages/host/app): only `trading.ts:1024-1031,1484-1488` (exitSideOf/priceNowFor/ticketFiresAtOnce/firesAtOnce) and `replay.ts:1042,1198` (ticketFiresAtOnce). host/app: none.
- Card path `packages/tradespace/src/door/door.ts` doesn't exist; the door is `packages/tradespace/src/trading/door.ts` (used that).
- Policy shorting rule is mode-level (`policy.schema.json:106`, "Shorting is a mode of its own"), already applied by `decideEntry`; no separate side rule in policy.

## Decisions and why
- triggers.ts knows both word pairs (buy/sell, long/short); selling = {sell, short} meets the bid. One rule, no caller-side branching. `exitSideOf(undefined)` stays "sell" (old default).
- trading.ts: no change needed — its calls go through `exitSideOf(first.ticket.side)`, now right for perp.
- replay.ts: the stop it builds and the fires-at-once check use `exitSideOf(openSide)` (the replay's tracked open side) instead of the fixed `testFills.closeSide`, so a replayed short gets a buying stop. For spot openSide is "buy" → "sell" = old closeSide.
- min_notional: value = qty × contract_size, × price unless contract_asset == price_asset (inverse). contract_size "1" linear unchanged.
- door: enforced in `requireDeclared` (where `trade[mode]` settings are already read), with `side`/`leverage` passed only by `admitEntry` (opens). Closes never carry them, so a long-only thread can still close.

## Tries
- Red triggers: 1 pass / 4 fail EXIT 1 (`/tmp/claude-501/w4-m1b-triggers-red.log`). Red min_notional: fail, "Received value: undefined" (not refused) (`w4-m1b-notional-red.log`). Red door: 1 pass / 2 fail EXIT 1 (`w4-m1b-door-red.log`).
- Green: modes 33/0 EXIT 0 (`w4-m1b-modes.log`); tradespace 22/0, 5 files, EXIT 0 (`w4-m1b-tradespace.log`); check modes+tradespace EXIT 0 (`w4-m1b-check.log`); probe EXIT 0 (`w4-m1b-probe.log`).

## Prove yourself wrong
1. Spot regressed? triggers test "spot is unchanged" + existing replay/limits suites green; replay openSide starts at testFills.openSide so spot's built stop side is still "sell".
2. Door blocks closes on a long-only thread? side/leverage only passed from admitEntry; admitClose/admitStop/admitStopMove call requireDeclared with `{ type }` only (door.ts grep) → unaffected.
3. Replay/live call sites really get the new verdicts? Probe re-run on real code: perp long stop 2900@3000 → null; perp short stop 3100 → null, 2900 → refused, TP 2800 → null; priceNowFor short-exit → ask. Gap: no end-to-end replay/trading test drives a perp mission through these sites (needs a perp replay fixture); verified at the helper + probe level.

## Helper
- not called
