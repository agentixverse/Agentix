# Task Card: `m4a-server-contract` (owner: Worker 4)

## Objective
Align `deploy/propstream/server/src/{arena,http}.ts` with the exact Agentix thread contract (`threads/propstream/src/{types,arena-client,worker}.ts`, read-only reference) so the real thread talks to the real Arena server over HTTP with zero contract drift.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix/threads/propstream/src/types.ts` (`ArenaStatus` shape)
- `/Users/kelvx/Dev/projects/hackathons/agentix/threads/propstream/src/arena-client.ts` (exact HTTP routes, bodies, and 4xx `{ status: "rejected", reason }` handling)
- `/Users/kelvx/Dev/projects/hackathons/agentix/threads/propstream/src/worker.ts` (exact spec inputs/outputs expected)
- `/Users/kelvx/Dev/projects/hackathons/agentix/packages/spec/schemas/tool.trade.input.schema.json`
- `/Users/kelvx/Dev/projects/hackathons/agentix/packages/spec/schemas/tool.statement.output.schema.json`

## Allowed files (strictly disjoint from Worker 3)
- `deploy/propstream/server/src/`
- `deploy/propstream/server/tests/`
- Notes: `context/workers/notes/m4a-server-contract.md`
- **Do NOT touch** `threads/`, `host/`, `packages/`, `app/`, `deploy/modal/`, or `deploy/propstream/fiber-workerd.patch`.

## Shared Contract to Implement
1. **`GET /api/arena/status?player=<auth_pubkey>`** (public):
   Must return the exact `ArenaStatus` shape in `threads/propstream/src/types.ts`:
   ```json
   {
     "round": { "id": "...", "phase": "cool_off|active|settling", "phase_ends_at": 123, "buy_in_shannons": "60000000", "players": 2 },
     "player": { "joined": true, "rank": 1, "equity": "10150.00", "return_pct": "1.50", "trades": 1, "qualified": true } | null,
     "last_result": { "round_id": "...", "outcome": "won|claimable|lost|refunded", "delta_shannons": "60000000", "placement": 1 } | null,
     "claimable_shannons": "0",
     "tape_age_ms": 1500,
     "max_stale_ms": 60000
   }
   ```
   - `tape_age_ms`: `now - newest_tick_at` (or `max_stale_ms + 1` if no ticks yet so stale-tape guard works accurately).
   - `last_result`: most recent settled/cancelled/voided round that `player` participated in (with `outcome`, `delta_shannons` = payout - buy_in or refund = 0, and `placement`).
2. **Signed player routes (Ed25519Auth — `player` comes from verified `x-agx-key`):**
   - `POST /api/rounds/join` body `{ node_pubkey }` → `{ round_id, invoice, amount_shannons }`.
   - `POST /api/rounds/confirm` body `{ round_id?, payment_hash? }` → `{ joined: boolean }`.
   - `POST /api/claim` body `{ invoice }` → `{ paid_shannons, payment_hash, round_id }`.
   - `POST /api/trade` body `{ action_id, "perp::isolated": { assets, side, qty, type, leverage?, reduce_only?, price?, trigger_price? } }` (also keep clean support if flat `OrderAsk` is passed in unit tests if helpful, or update tests to spec shape) → returns spec trade report `{ action_id, state: "filled" | "resting" | "rejected", ... }` and stores order by `action_id` so `POST /api/status` and `POST /api/cancel` can look it up!
   - `POST /api/cancel` body `{ action_id, target }` → spec cancel report.
   - `POST /api/status` body `{ action_id }` → spec order status report (for `status` serve).
   - `POST /api/statement` body `{ after? }` (keep `GET /api/statement` working too) → spec statement shape.
3. **Market read routes (public — support `POST` with Agentix spec input `{ assets?, interval?, from?, to? }`, while keeping `GET` working):**
   - `POST /api/instruments`, `POST /api/quote`, `POST /api/bars`, `POST /api/mark`, `POST /api/funding`, `POST /api/margin` returning shapes matching `packages/spec/schemas/tool.*.output.schema.json`.
4. **Error status codes:**
   - Business rejections (`Rejected`) MUST return HTTP `409` (or `400` for bad input) with `{ status: "rejected", reason }` so `ArenaClient` cleanly distinguishes rejections from `200` OK responses.

## Milestones

- [x] **M1: Align Arena status, spec trade/status/cancel/statement & POST market routes (STOP)**
  - Read `threads/propstream/src/{types,arena-client,worker}.ts` to verify every field name & type.
  - Write red tests first in `deploy/propstream/server/tests/` covering `GET /api/arena/status?player=...` (`ArenaStatus` fields including `tape_age_ms`, `max_stale_ms`, `last_result`, `claimable_shannons`), `POST /api/trade` with `{ action_id, "perp::isolated": ... }`, `POST /api/status`, `POST /api/cancel`, `POST /api/statement`, `POST /api/{instruments,quote,bars,mark,funding,margin}`, and HTTP 409 on `Rejected`.
  - Implement cleanly in `deploy/propstream/server/src/`.
  - Run `bun test deploy/propstream/server/tests/` and `bun run --cwd deploy/propstream/server check` logged to `/tmp/claude-501/w4-m4a-*.log`.
  - **Prove yourself wrong** (3 checks in notes), tick M1, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
