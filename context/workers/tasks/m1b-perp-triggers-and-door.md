# Task Card: `m1b-perp-triggers-and-door` (owner: Worker 4)

## Objective
Fix the three real money-path gaps your M1/M2 prove-wrong audit surfaced so `perp::isolated` stops, take-profits, `min_notional`, `sides`, and `max_leverage` are enforced accurately in both replay and live paths.

## Allowed files (strictly disjoint from Worker 3 & existing dirty files)
- `packages/modes/src/triggers.ts`
- `packages/modes/src/perp-isolated.ts`
- `packages/modes/tests/perp-isolated.test.ts`
- `packages/modes/tests/triggers.test.ts` (new)
- `packages/tradespace/src/strategy/studio/replay.ts` (trigger call sites only)
- `packages/tradespace/src/trading/trading.ts` (trigger call sites only)
- `packages/tradespace/src/door/door.ts` (`sides` and `max_leverage` enforcement)
- `packages/tradespace/tests/` (new focused tests for perp triggers + door `sides`/`max_leverage`)
- Notes: `context/workers/notes/m1b-perp-triggers-and-door.md`
- **Do NOT touch** `packages/sandbox/`, `app/`, `host/`, `deploy/`, `package.json`, or `bun.lock`.

## Milestones

- [x] **M1: Make `triggers.ts` and its callers mode-aware**
  - Grep every caller of `exitSideOf`, `priceNowFor`, `firesAtOnce`, and `ticketFiresAtOnce` across `packages/` and `host/`.
  - Write red tests first proving:
    1. Perp long (close side `"short"`, meets `"bid"`): stop at 2900 under price 3000 is VALID (`null`); stop at 3050 is REFUSED ("would fire at once"); TP at 3200 is VALID (`null`); TP at 2950 is REFUSED.
    2. Perp short (close side `"long"`, meets `"ask"`): stop at 3100 above price 3000 is VALID (`null`); stop at 2900 is REFUSED; TP at 2800 is VALID (`null`); TP at 3050 is REFUSED.
    3. `exitSideOf("short")` → `"long"`, `exitSideOf("long")` → `"short"`, `exitSideOf("buy")` → `"sell"`, `exitSideOf("sell")` → `"buy"`; `priceNowFor` reads `ask` for `"buy"`/`"long"` and `bid` for `"sell"`/`"short"`.
    4. Replay (`replay.ts`) and live (`trading.ts`) call sites accept valid perp long/short stops and TPs and reject inverted ones.
  - Fix `packages/modes/src/triggers.ts` and update its callers in `replay.ts` and `trading.ts` cleanly.

- [x] **M2: Fix `min_notional` with `contract_size` + enforce `sides` and `max_leverage` in `door.ts` (STOP)**
  - **Red test first for `min_notional`:** in `packages/modes/src/perp-isolated.ts`, compute notional using `qty × contract_size × price` for linear contracts (`contract_asset !== i.price_asset`), and `qty × contract_size` when `contract_asset === i.price_asset` (inverse), so 1 contract of `0.01 ETH` at `$3,000` (`$30`) is refused against `min_notional: "50"` (matching `atRisk` / contracts rule 1), while `contract_size = "1"` behaves identically to before.
  - **Red test first for `door.ts`:** inspect how `door.ts` checks `trade[modeName]` settings (`order_types`, `brackets`). Add enforcement of declared `sides` (refuse opening a `short` if thread only declared `sides: ["long"]`, and respect policy shorting rule if present) and `max_leverage` (refuse order when `leverage > threadSettings.max_leverage`).
  - Run (logged to `/tmp/claude-501/w4-m1b-*.log`):
    - `bun test packages/modes/`
    - `bun test packages/tradespace/`
    - `bun run --filter @agentix/modes --filter @agentix/tradespace check`
  - **Prove yourself wrong** (3 checks in notes), tick M1 & M2, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
