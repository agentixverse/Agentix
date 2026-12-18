# Task Card: `m2-arena-server` (owner: Worker 4)

## Objective
Build the self-contained **Propstream Arena Server** under `deploy/propstream/server/` (Bun + SQLite): rolling rounds with cool-offs, authoritative CoinGecko price tape, simulated `perp::isolated` engine on any CoinGecko pair, idempotent Fiber RPC settlement ledger (with `claimable` fallback for offline/paused nodes), and comprehensive unit + failure-drill tests.

## Design rules (locked by owner)
1. **No Hosted LSP, no protocol fees, no emission tokens, no LP/payout queue.** 100% of a round's pre-funded CKB buy-ins pay out to winners.
2. **Rolling rounds with cool-offs:** `cool_off` → `active` → `settling` → `cool_off` (or `cancelled` / `voided`). Entries, exits, and virtual balance resets happen only at cool-off boundaries. No mid-round CKB refunds.
3. **Real `perp::isolated` semantics (Virtual USD only):** Virtual balance (default `$10,000`), `long` / `short`, `leverage`, isolated margin, sim fees/slippage, sim funding rate, `stop_loss` / `take_profit`, `reduce_only` close, and mark-price liquidation. Zero CKB redemption obligation for virtual PnL.
4. **Scoring & edge cases:**
   - `Equity = Starting Balance + Realized PnL + Unrealized PnL - Sim Fees - Sim Funding`; `Return % = (Equity - Starting) / Starting`.
   - Minimum activity rule (`min_trades_to_qualify >= 1`): 0-trade accounts cannot win payouts.
   - Payout split: winner-take-all (2–4 qualified players) or 50%/30%/20% Top 3 (5+ qualified players); ties split combined slot payouts evenly; `< min_players` (2) cancels round & refunds buy-ins.
   - Stale tape guard: reject new orders if last tick age `> max_stale_ms`; void round & refund if outage exceeds `void_outage_ms`.
5. **Idempotent Fiber settlement (integer BigInt shannons, stringified in JSON/SQLite):**
   - `FiberRpcClient` interface matching real `fnn` JSON-RPC (`node_info`, `new_invoice`, `get_invoice`, `send_payment`, `get_payment`), plus an injectable mock for deterministic tests.
   - Every buy-in & payout obligation persists `(obligation_id, payment_hash, status)` *before* calling `send_payment`.
   - RPC timeout / crash leaves status `pending_reconcile`; reconciled via `get_payment(payment_hash)` on retry/restart — never double-pays.
   - Payout send failure (offline node / no inbound liquidity) transitions to `claimable`; `POST /api/claim` lets the winner submit a fresh Fiber invoice to collect owed CKB idempotently.
   - Late buy-in arriving after cool-off closes is credited to `claimable` (never swallowed).

## Allowed files (strictly disjoint from Worker 3 & existing dirty files)
- Create all server files under `deploy/propstream/server/` (`src/`, `tests/`, `tsconfig.json`)
- Notes: `context/workers/notes/m2-arena-server.md`
- **Do NOT touch** `deploy/propstream/fiber-workerd.patch`, `deploy/modal/`, `threads/`, `packages/`, `host/`, `app/`, `package.json`, or `bun.lock`.
- Use only built-in Bun APIs (`bun:sqlite`, `Bun.serve`, `crypto`, `fetch`) so zero `bun install` is needed. (For request auth, use standard WebCrypto Ed25519 or HMAC/signature verification; keep auth pluggable and clean.)

## Milestones

- [x] **M1: SQLite ledger, Round State Machine, & Simulated `perp::isolated` Engine**
  - Create `deploy/propstream/server/src/`:
    - `types.ts` — domain types, integer shannon math helpers (`bigint` <-> decimal string), round config.
    - `db.ts` — SQLite schema (`rounds`, `entries`, `orders`, `positions`, `obligations`, `fiber_payments`) with strict WAL mode and idempotent migrations.
    - `tape.ts` — `PriceTape` interface + authoritative CoinGecko/GeckoTerminal poller (reusing the public GeckoTerminal/CoinGecko endpoint patterns from `threads/coingecko/logic/coingecko-core.js`, read-only reference) + `MockPriceTape` for deterministic tests + stale-tick detection.
    - `perp-engine.ts` — simulated isolated perp engine: open long/short with leverage & isolated margin, next-fresh-tick fill queue, sim fees/slippage, funding accrual, stop_loss/take_profit triggers, mark-price liquidation, marked-to-market equity & `Return %` leaderboard, tie-splitting & min-trade qualification.
  - Write unit tests in `deploy/propstream/server/tests/perp-engine.test.ts` (red test first!) covering: long & short PnL, leverage liquidation, funding accrual, 0-trade disqualification when active traders are red, tie-splitting, and stale-tape rejection.

- [x] **M2: Fiber Settlement Worker, HTTP API, & Failure Drills (STOP)**
  - Create:
    - `fiber-rpc.ts` — real JSON-RPC 2.0 `FiberRpcClient` for `fnn` (`node_info`, `new_invoice`, `get_invoice`, `send_payment`, `get_payment`) + `MockFiberRpc` supporting fault injection (RPC timeout, offline/no-route, delayed settlement).
    - `arena.ts` — orchestrates rolling round lifecycle (`cool_off` → `active` → `settling` → `cool_off`), invoice creation with expiry `cool_off_end - safety_margin`, buy-in confirmation, late-payment credit, settlement payouts, `pending_reconcile` recovery on restart, underfilled/stale-tape refunds, and `claimable` payout flow.
    - `http.ts` & `main.ts` — Bun HTTP server exposing `/health`, `/api/arena/status`, `/api/instruments`, `/api/quote`, `/api/mark`, `/api/funding`, `/api/margin`, `/api/bars`, `/api/rounds/join`, `/api/rounds/confirm`, `/api/trade`, `/api/cancel`, `/api/statement`, `/api/claim`.
  - Write comprehensive failure-drill tests in `deploy/propstream/server/tests/arena-drills.test.ts` (red test first!) proving:
    1. Happy path: 2 players fund via Fiber during cool-off → trade long/short on SOL → settle → winner receives 100% of pool via Fiber; loser gets 0.
    2. Unpaid / insufficient funds player cannot enter round; trade attempt returns clean `rejected` (`not_in_active_round`).
    3. Late buy-in arriving after cool-off cutoff is credited to `claimable` (not swallowed).
    4. `send_payment` RPC timeout + simulated server restart → `reconcilePending()` queries `get_payment(payment_hash)` and completes with **zero double-pays**.
    5. Winner offline / no inbound route → payout transitions to `claimable` → winner calls `/api/claim` with fresh invoice and gets paid once (repeat claim rejected/idempotent).
    6. Underfilled round (`< 2` paid) and prolonged stale tape void round and refund all paid buy-ins.
  - Run all tests logged to `/tmp/claude-501/w4-m2-*.log` (`bun test deploy/propstream/server/tests/` + `bunx tsc --noEmit -p deploy/propstream/server/tsconfig.json`).
  - **Prove yourself wrong** (3 concrete checks in notes), tick M1 & M2, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
