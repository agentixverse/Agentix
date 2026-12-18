# Task Card: `m5a-live-http-e2e` (owner: Worker 3)

## Objective
Write a permanent **live-HTTP end-to-end integration test** (`threads/propstream/tests/e2e-live-arena.test.ts`) driving real `threads/propstream` instances over real localhost HTTP (`Bun.serve({ port: 0 })`) against the real `deploy/propstream/server` (`Arena`, `Ed25519Auth`, `createHandler`) with zero mocked `fetch`.

## Allowed files (strictly disjoint from Worker 4)
- `threads/propstream/tests/e2e-live-arena.test.ts` (new)
- `threads/propstream/src/` (ONLY if the live-HTTP E2E uncovers a real client/server contract mismatch; fix cleanly and log in notes)
- Notes: `context/workers/notes/m5a-live-http-e2e.md`
- **Do NOT touch** `deploy/propstream/modal_app.py`, `deploy/propstream/server/`, `packages/`, `host/`, or `app/`. (If a server bug is found, STOP and report exact `file:line` to Manager.)

## Milestones

- [x] **M1: Live-HTTP 3-player rolling-round E2E test (STOP)**
  - Start the real Arena server (`Arena` + `Ed25519Auth` + `createHandler` + `MockPriceTape` + `MockFiberRpc`) on `Bun.serve({ hostname: "127.0.0.1", port: 0 })` and tear it down in `afterEach`.
  - Wire a shared `MockFiberRpc`-backed `FiberNode` adapter for 3 independent `threads/propstream` instances (each with its own `env.secrets` and `env.store`), pointing their `ArenaClient` at `http://127.0.0.1:${server.port}` with real `fetch`:
    1. **Player A & Player B** join during cool-off (real Ed25519 signed `POST /api/rounds/join` → Fiber invoice payment → signed `POST /api/rounds/confirm`).
    2. **Player C** has insufficient channel balance → `wallet_state === "paused_insufficient_funds"`, never joins, and a `trade` serve returns `{ state: "rejected", reason: "not_in_active_round" }`.
    3. Round enters `active`: Player A opens **long** `perp::isolated` 3x on SOL; Player B opens **short** `perp::isolated` 3x on SOL; tape ticks to fill; price rises; `statement` and `status` serves return valid spec responses over real HTTP.
    4. Round settles: Player A wins 100% of pool (recorded `claimable`).
    5. **Offline pause → wake auto-claim:** Tear down Player A's in-memory thread instance and create a brand-new instance with the **same** `env.secrets` + `env.store` (simulating Modal pause → resume). Call `arena_status`: verify it derives the exact same Ed25519 pubkey, auto-creates a fresh Fiber invoice, calls `POST /api/claim` over real HTTP, receives the full pool once, and returns the `"Won · claimed"` banner + positive CKB delta! Repeat `arena_status` pays nothing more.
    6. Player B's `arena_status` shows lost + `claimable_shannons === "0"`.
  - Run `bun test threads/propstream/tests/e2e-live-arena.test.ts` and `bun test threads/propstream/tests/propstream.test.ts` logged to `/tmp/claude-501/w3-m5a-*.log`.
  - **Prove yourself wrong** (3 checks in notes), tick M1, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
