# Task Card: `m3-propstream-thread` (owner: Worker 3)

## Objective
Build the **Propstream Agentix Network Thread** (`threads/propstream/`) — implementing `perp::isolated`, in-thread Fiber wallet & store persistence (`env.secrets` + `env.store`), budget guard (`paused_insufficient_funds`), auto-claim on wake, Arena HTTP client, declarative platform UI panels (`ui/orb.html`, `ui/card.html`), and unit tests — cleanly structured so `logic/fiber_wasm.js` + `logic/fiber_wasm_bg.wasm` drop straight in once Modal compiles them.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix/threads/coingecko/agx.json` and `logic/worker.js`
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/threads/phoenix/agx.json` (reference `perp::isolated` manifest)
- `/Users/kelvx/Dev/projects/hackathons/agentix-full/threads/concordium/ui/main.html` (reference declarative platform UI)
- `/Users/kelvx/Dev/projects/hackathons/agentix/host/src/threads-ui.ts` (exact HTML/CSS allow-list & sanitizer!)
- `/Users/kelvx/Dev/projects/hackathons/agentix/context/workers/tasks/m2-arena-server.md` (exact Arena HTTP API contract being built in parallel by Worker 4)
- `/Users/kelvx/Dev/projects/hackathons/agentix/docs/reference/threads/errors.mdx`

## Allowed files (strictly disjoint from Worker 4's `deploy/propstream/server/` & existing dirty files)
- Create/edit under `threads/propstream/`:
  - `agx.json`, `icon.svg`, `tsconfig.json`, `README.md`
  - `src/` (`worker.ts`, `fiber-adapter.ts`, `wallet.ts`, `arena-client.ts`, `types.ts`)
  - `ui/` (`orb.html`, `card.html`)
  - `tests/propstream.test.ts` (preserve `tests/boot.capnp` and `tests/boot.mjs` untouched!)
- Notes: `context/workers/notes/m3-propstream-thread.md`
- **Do NOT touch** `deploy/propstream/server/`, `packages/`, `host/`, `app/`, `package.json`, or `bun.lock`.
- Use only Web/WinterTC built-ins + `agentix:thread` so zero `bun install` is needed.

## Design Requirements
1. **Manifest (`threads/propstream/agx.json`):**
   - `network: { id: "propstream", custody: "thread" }`, `offline: false`, `permissions: ["store", "secrets"]`.
   - `hosts`: `["https://testnet.ckbapp.dev", "http://127.0.0.1:4949"]` (local dev Arena default; easily overridable via `THREAD_ENV` / config; note `hosts.mdx` allows local address in dev mode, or use configurable origin declared cleanly).
   - `capabilities`:
     - `simulated: true`
     - `instruments: { kinds: ["perp"] }`
     - `market_data: { intervals: ["5m", "15m", "1h", "4h", "1d"], history_days: 90, quotes: true, marks: true, funding: true, margin: true }`
     - `statement: { positions: true, fees: true, lines: true }`
     - `trade: { "perp::isolated": { order_types: ["market", "limit", "stop_loss", "take_profit"], sides: ["long", "short"], max_leverage: 5 } }`
   - `ui`:
     - `orb`: `{ html: "ui/orb.html", title: "Propstream Arena", init: "arena_status" }`
     - `card`: `{ html: "ui/card.html", title: "Propstream", init: "arena_status" }`
   - Custom panel tools declared in `manifest.tools` (all returning the exact same flat view-model JSON matching `ui/orb.html`'s `data-bind`/`data-if`/`data-state` keys):
     - `arena_status` (read-only snapshot; auto-initializes wallet seed if missing; auto-attempts claim if `claimable > 0` and Fiber node is ready)
     - `join_round` (explicitly join current cool-off if budget/channel allows)
     - `toggle_auto_renew` (toggle auto-join on consecutive rolling rounds)
     - `claim_winnings` (create fresh Fiber invoice on in-thread node and call `POST /api/claim`)
     - `pause_participation` (stop renewal; keeps virtual balance/earned rewards safe)
   - `listens`: `clock.5s`, `clock.1m` (to flush dirty Fiber store snapshots, track cool-off auto-join, and auto-claim).

2. **In-Thread Wallet & Fiber Adapter (`src/fiber-adapter.ts`, `src/wallet.ts`):**
   - `FiberNode` interface matching `fiber-wasm`'s exact API (`importSnapshot`, `start`, `nodeInfo`, `newInvoice`, `sendPayment`, `getPayment`, `listChannels`, `exportSnapshot`, `takeDirty`, `stop`).
   - Production loader in `fiber-adapter.ts` dynamically/cleanly binds to `fiber_wasm.js` + `fiber_wasm_bg.wasm` when present, without crashing unit tests when the wasm binary hasn't been compiled yet (injectable `FiberNode` factory for tests; NEVER put fake/mock payment success in production path — if wasm isn't built yet, surface a clear `fiber_not_built` status in the view-model!).
   - Seed management: generates a 32-byte random seed via `crypto.getRandomValues` once, persists hex in `env.secrets.put("fiber_seed", hex)` — NEVER returned in any tool output or panel binding.
   - Store persistence: hydrates `fiber/snapshot` + dirty deltas from `env.store` on boot; flushes `takeDirty()` on writes and compacts periodically.
   - Budget & error states:
     - Tracks `budget_cap_shannons`, `spent_shannons`, `auto_renew`, `wallet_state` (`ready` | `paused_insufficient_funds` | `channel_opening` | `fiber_offline` | `fiber_not_built`).
     - If remaining budget OR Fiber channel `local_balance < buy_in + max_fee_reserve`: NEVER join round; set `wallet_state = "paused_insufficient_funds"`; keep prior winnings untouched.
     - Orders attempted while not in an active round return a clean venue order report `{ state: "rejected", reason: "not_in_active_round" }` (never throw an untyped error).
     - Arena unreachable / stale tape throws `Says(..., { kind: "venue_down" })` per `errors.mdx`.

3. **Declarative Platform UI (`ui/orb.html`, `ui/card.html`):**
   - Must pass `host/src/threads-ui.ts` sanitizer with ZERO errors (one `<style>` block, no JS, no `url()`, no forbidden tags/attributes, theme tokens `--agx-*`).
   - Opening `ui/orb.html` immediately shows:
     - **Last Round Outcome Banner (`data-if="has_last_result"`):** clear Won / Claimable / Finished state + CKB delta + placement.
     - **Active Round Section:** round ID, phase pill (`cool_off` / `active` / `settling`), countdown, rank, virtual equity & `Return %`, qualified badge (`trades >= 1`).
     - **In-Thread Fiber Wallet Card:** derived node pubkey, spendable channel CKB, claimable CKB, auto-renew status, insufficient-funds warning (`data-if="is_insufficient_funds"`), and `data-ask="tool:*"` action buttons (`join_round`, `toggle_auto_renew`, `claim_winnings`, `arena_status`).
     - **Error / Status Banner (`data-if="has_error"`).**

## Milestones

- [x] **M1: Manifest, Wallet/Fiber Adapter, Arena Client, & `src/worker.ts`**
  - Implement `threads/propstream/agx.json`, `icon.svg`, `tsconfig.json`, and `src/{types,fiber-adapter,wallet,arena-client,worker}.ts`.
  - Verify `bun host/src/agx/cli.ts build threads/propstream` succeeds with **0 blocking flags** (note: `http://127.0.0.1:4949` in `hosts` triggers only the non-blocking local-dev warning, 0 blocking flags!).

- [x] **M2: Declarative Platform UI Panels + Full Unit & Sanitizer Tests (STOP)**
  - Implement `threads/propstream/ui/orb.html` and `ui/card.html`.
  - Write `threads/propstream/tests/propstream.test.ts` (red test first!) testing:
    1. Manifest validates cleanly via `@agentix/sandbox` `Manifest.parse` and `agx build` produces 0 blocking flags.
    2. Both `ui/orb.html` and `ui/card.html` pass `host/src/threads-ui.ts` sanitizer (`preparePanel` / panel checker) with 0 errors, and every `data-bind`/`data-if`/`data-state` key exists in `arena_status`'s output schema!
    3. Seed is generated once, saved in `env.secrets`, reused on restart, and **never leaked** in `arena_status` or any tool output.
    4. Insufficient channel balance or budget cap triggers `paused_insufficient_funds`, skips joining cool-off, and returns `{ state: "rejected", reason: "not_in_active_round" }` on trade attempts.
    5. Happy-path round join via Fiber `send_payment`, `perp::isolated` trade forwarding, and wake-up auto-claim when `claimable > 0` (populates win banner cleanly).
    6. Stale tape / unreachable Arena maps to `Says` `{ kind: "venue_down" }`.
  - Run tests & build logged to `/tmp/claude-501/w3-m3-*.log` (`bun test threads/propstream/tests/propstream.test.ts`, `bun host/src/agx/cli.ts build threads/propstream`, `bunx tsc --noEmit -p threads/propstream/tsconfig.json`).
  - **Prove yourself wrong** (3 checks in notes), tick M1 & M2, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
