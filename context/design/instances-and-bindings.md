# One Address per Thread: Instances, Bindings, and Concurrency

**The goal.** Every running copy of a thread in a sector gets one stable address — its **instance** — and every path into and out of a thread preserves that address: reads, gathers, effects, rooms, the Door, the Scout, secrets, private storage, and the worker itself. Strategy templates stay portable across tests, paper sectors, and live sectors; deployments record and hash the exact instances you approve.

Written 2026-12-05 as the combined specification and final sign-off checklist from the Master thread (runs 509–540), unifying the owner's direction (*"one id, a clean connections API"*, greenfield shape without papering over skeletons) and the converged reviews of Opus, Neon, and Astra.

**Build plan link:** [Step 12.6 (`12.6a`–`12.6e`)](../build-plan.md#126-one-address-per-thread-instances-and-bindings), Decisions **71** and **72**.

---

## 0. The Experience We Are Building

What the product feels like when this work is done:

1. **Install software in a sector first, even with zero accounts.** You install `binance-testnet`, `hsk-chain`, or `reactive` into a sector. A network thread can sit installed with zero orbs; later you create one, two, or more orbs on it.
2. **Write portable strategies.** A strategy declares abstract handles in `uses` (`"main": { "orb": "hsk-chain" }`, `"hedge": { "orb": "hsk-chain" }`, `"feed": { "thread": "reactive" }`) — zero database orb IDs, zero release hashes, zero worker IDs. The same file runs in a test, a paper sector, and a live sector.
3. **Pick concrete instances at deploy, and approve those picks.** Deploying the strategy, you pick two matching orbs from the sector for `main` and `hedge`, and bind `feed` to the sector's `reactive` instance. The approval screen shows and hashes those exact picks.
4. **Every path honors the binding — there and back.**
   - `hedge.statement` reads the second account, never the first.
   - Rooms declared `from: "main"` and `from: "hedge"` deliver each orb's own messages under the room keys the strategy named (`acct_main`, `acct_hedge`), never overwriting each other.
   - Four deployments bound to `feed` share one live worker; removing one leaves it running for the other three; stopping the last lets it idle out.
   - Two sectors running `reactive` (e.g., Lasna testnet vs mainnet) have completely isolated secrets, private storage, and rooms.
   - Later, creating a second separately configured `reactive` instance in the same sector fits the exact same address model without changing how strategies call tools or subscribe to rooms.
5. **Real-money writes and public market data never silently drop data or stall kills.** Concurrent orders, cancels, restarts mid-swap, and concurrent bar writes are safe by explicit atomic guarantees — with no worker-wide queue stalling a kill-switch behind a slow poll.

---

## 1. Domain Model & Vocabulary

We keep the project's own words and do not overload them:

| Concept | Table / Key | Meaning |
|---|---|---|
| **Release** | `thread_registry(hash)` | Immutable signed code bundle in the tradespace. |
| **Installed** | `sector_threads(sector_id, name, state, installed_at)` | The sector's catalog of enabled thread names. Unchanged. You can install a network thread with zero orbs, then create orbs on it ([orbs.ts:106](../../host-old/src/tradespace/orbs.ts)). |
| **Instance** | `instances(id, sector_id, thread, release_hash, state)` | One addressable running copy of a thread in a sector, with a stable `instance_id` even while its worker sleeps. An orb owns one instance (`orbs.instance_id`). Installing a data thread in a sector creates its instance (1 per sector today; leaves room for N separately named/configured feeds later). |
| **Public worker** | `(release_hash)` — no `instance_id` | One shared worker per release with no secrets and no private storage; reads and writes only the shared public `env.store`. Used by Studio (pre-replay data fetch) and Valuation / price source. |
| **Binding** | `deployment_bindings(deployment_id, handle, instance_id, stopped_at)` | Maps each handle in a deployed strategy's `uses` to the exact `instance_id` approved at deploy. Replaces `deployment_lanes`; `stopped_at` stays so one orb lane can still stop alone. |
| **Account / Money** | `orbs(id, ..., instance_id)` + money tables | `actions`, `trades`, `positions`, `fills`, money journal entries, and wallet tables remain keyed by `orb_id`. Only `actions.thread_id` re-points its FK from `threads(id)` to `instances(id)` (`missions.thread_id` was already dropped in `0039`). |

### What Changes From Today

| Today | After Step 12.6 |
|---|---|
| Strategy templates store DB orb IDs (`{ orb: 12 }`), then `bindOrbs` (`orb-ref.ts:45`) rewrites them back into thread names (`{ orb: "hsk-chain" }`) before execution. | Templates name the network thread (`{ orb: "hsk-chain" }`). Deployments record concrete `instance_id` bindings in `deployment_bindings`. `orb-ref.ts` is deleted. |
| Every path outside the Door guesses the orb differently (`manager.ts` first lane, `resolveThreadFromUses`, `deliverTool` `orb_id: 0`, `rooms.ts` bare room string). | One resolver `targetOf(deployment, handle) → instance` serves Manager, Gather, Effects (`deliverTool`), Rooms, Door, and Scout. |
| Data threads have no clean owner for secrets/storage/rooms (prototype `0050-sector-thread-bindings` duplicated tables). | One unified `instance_id` owns `instance_secrets`, `instance_storage`, rooms, and the worker for both orbs and data threads. Uncommitted `0050` is discarded. |
| `roomsChanged` only pings already-running workers; a cold data thread never wakes from a subscription. | `onWanted(instance_id, rooms)` cold-starts the worker on first subscriber; stopping the last listener lets it idle out. |
| Composer maps concrete room string → one alias (`cycle.rs:174`), and `runtime.ts:777` deduplicates by bare room string, so two orbs on one venue collide. | Composer returns `{ key, from, room, last }` and accepts `DataEvent.key`; `runtime.ts` subscribes once per `(instance_id, room)` and fans out by declared `key`. |
| Room names embed `{orb}` (`statement.{thread}.{orb}`), leaking account IDs into room patterns. | `{orb}` is removed from room patterns; publishing `instance_id` carries scope; `paperRoom` (`kit.ts:70`), `HOST_ROOMS`, and `@agentix/spec` update to match. |
| `hsk-chain` stores all orbs' orders in one unversioned `env.store` key (`hsk-chain:orders:v1`), writes orders only *after* `wallet_sendCalls`, and awaits RPC inside `clock.5s`. | `hsk-chain` stores orders in per-instance `env.storage` via atomic conditional-CAS `record()`, claims `"sending"` with an EIP-5792 `request_id` *before* calling the wallet, recovers after restart from `wallet_sends.request_id`, and answers `clock.5s` immediately. |
| Three copy-pasted `market.js` files do unversioned read-modify-write on 500-bar chunks in `env.store`, losing concurrent bars. | `thread_store` gains per-key `version` (`read`/`put` CAS), and one shared kit candle helper puts source in keys and retries on version clash. |
| `Caller.calls` / manifest `calls` / kit `call()` allow unused thread-to-thread calls. | Deleted completely; combining threads is a strategy's job. Threads listen only to `clock.*`. |

---

## 2. Portable Templates, Bindings & The One Resolver (Decision 71)

- **Template contract (`uses`):**
  - `"main": { "orb": "<network-thread>" }` declares a requirement for an orb whose network thread is `<network-thread>`.
  - `"feed": { "thread": "<data-thread>" }` declares a requirement for an installed instance of `<data-thread>`.
  - No database IDs (`orb: 12`) appear in template files.
- **Deployment bindings & approval:**
  - Deploying asks for one orb from the sector per `orb` handle (filtered to orbs whose network thread matches) and binds each `thread` handle to the sector's instance of that data thread.
  - Approval displays and hashes the concrete `deployment_bindings` (so the user still explicitly approves the exact account — preserving the 2026-11-30 intent while keeping templates portable).
  - *Fallback note if Decision 71 is declined:* `12.6b`–`12.6d` still stand unchanged; deployment simply copies the template's orb id into `deployment_bindings` instead of prompting at deploy, and only `12.6e`'s deploy UI changes.
- **The one resolver (`targetOf(deployment, handle) → instance`):**
  - Lives beside the Door's lane lookup (which becomes its first user).
  - Used by Manager, Pure Gather, Effects (`deliverTool`), Room Subscriptions, Door, and Scout.
  - Refuses clearly, naming the handle:
    - handle has no binding;
    - orb lane is stopped (`stopped_at IS NOT NULL`);
    - bound instance is in another sector or has the wrong network thread;
    - bound instance is no longer active/installed.
- **Callers & `deliverTool`:**
  - `Caller` is strictly `door | host | agent`, each carrying a resolved target (`instance` or `public worker`). A thread is never a caller.
  - `deliverTool` hands calls to the target worker in one branch (no `orb_id: 0, sector_id: 0` fallbacks).
  - Scout reads a data thread through its sector's instance and an orb's thread through the orb's instance.
  - Public worker refuses any tool requiring a secret with `"this needs an instance"`, never reading sector 0.
- **Upgrading a release:**
  - `followInstalled` updates `instances.release_hash` in place. `instance_id`, `deployment_bindings`, `instance_secrets`, and `instance_storage` do not change.

---

## 3. Rooms, Composer Round-Trip & Worker Lifecycle (`12.6c`)

### Full Round-Trip Through Composer

Both directions — subscribing *and* delivering — must preserve the binding:

1. **Router keying:** The host room router keeps the newest message per `(publishing_instance_id, room)`. Two sectors publishing `data.reactive.events` never collide or leak across sectors.
2. **Composer `load` / `load_version` (`packages/composer`):**
   - Return `{ key, from, room, last }` for every declared room, where `key` is the strategy's room key in `strategy.rooms` (e.g. `acct_main`, `acct_hedge`).
3. **Composer `DataEvent` & `apply_event` (`packages/composer/src/shapes.rs:30`, `cycle.rs:174,302`):**
   - `DataEvent` accepts optional `key: Option<String>` (preserving `#[serde(deny_unknown_fields)]` and backward compatibility with Studio/replay concrete-room events).
   - When `d.key` is present, `apply_event` delivers directly to `d.key`.
   - `room_aliases` changes from `BTreeMap<String, String>` to `BTreeMap<String, Vec<String>>` so concrete-room fallback events in Studio/replay update *every* strategy room key mapped to that concrete room instead of overwriting earlier keys.
4. **Host runtime (`host-old/src/composer/runtime.ts:773`):**
   - Resolves `r.from` via `targetOf(deployment, r.from)` to `instance_id`.
   - Deduplicates host subscriptions by `(instance_id, r.room)` — never by bare `r.room`.
   - On each incoming message for `(instance_id, r.room)`, fans out and delivers `{ kind: "data", key: r.key, room: r.room, ... }` to *every* declared `key` bound to that `(instance_id, r.room)`.
   - Handles both: (a) two orbs publishing `statement.{thread}` (`acct_main` and `acct_hedge`), and (b) one feed deliberately bound under two room keys.

### Dropping `{orb}` From Room Patterns

- `{orb}` is removed from room patterns because the publishing `instance_id` scopes the room.
- Host statement and order-report watches identify the orb from the publishing instance.
- **Paper-venue guard (`host-old/src/sandbox/kit.ts:70`):** Update `paperRoom` (`statement.${thread}` and `orders.${thread}.report`) along with `HOST_ROOMS` (`infrastructure/declared.ts`) and `@agentix/spec` room schemas, so a paper orb's underlying thread can never overwrite paper account statements or order reports.
- Threads listen only to the host's `clock.*` rooms.

### Worker Lifecycle & Demand

- **Identity:** One live worker per `instance_id` (plus one public worker per `release_hash` when needed by Studio or Valuation).
- **Demand without a ref-count:** Demand is the union of active room listeners, in-flight tool calls, and (for orbs) the orb's own `listens` and open orders needing reconciliation (`listening(orb)`).
  - `onWanted(instance_id, rooms)` **cold-starts** a stopped/sleeping worker when the first listener joins (today `roomsChanged` only notifies already-live workers).
  - Four deployments on one feed share one worker; stopping one leaves it running for the remaining three; stopping the last lets it idle out.
- **Upgrade drain:** When `instances.release_hash` changes, the host stops delivering new calls to the old worker, waits for its in-flight calls to finish (up to their deadline), stops the old worker, and *only then* starts the new release's worker. Two code versions never write the same `instance_storage` concurrently.
- **Concurrency:** `thread.js` stays concurrent — no worker-wide FIFO queue (Decision 72).

---

## 4. Concurrency, Storage, Store & Order Safety (Decision 72, `12.6a`, `12.6d`)

### Why Explicit Versioned Guarantees Beat a Worker-Wide Queue

- `docs/concepts/rooms-and-tools.mdx:26` requires a thread to answer a `clock.*` message immediately and do its reading afterwards — work that runs *outside* any message queue anyway.
- Putting room messages and non-`pure` tools onto one FIFO queue would stall urgent `cancel` or kill-switch `flatten` calls behind slow RPC/HTTP polls (and still wouldn't protect cross-worker writes or upgrade overlaps).
- Therefore **`thread.js` stays concurrent**, and every shared write path gets an explicit atomic guarantee:
  1. Private state (`env.storage`) → atomic conditional CAS via kit `record()`.
  2. Public store (`env.store`) → per-key optimistic versioning (`read`/`put`) + kit candle helper with conflict retry.
  3. Tools replacing a caller-read snapshot → carry the version read in their input (`If-Match` style) and refuse stale replacements.

### `12.6a` — The `hsk-chain` Order Book & Crash-Proof Wallet Recovery

Ships **first** (does not depend on instances or Decision 71).

1. **Move order state from `env.store` to `env.storage`:**
   - Delete `readOrders` / `saveOrders` and the shared `hsk-chain:orders:v1` key.
   - `hsk-chain` already declares `storage::isolated` (per orb today, per instance after `12.6b`).
2. **Shared conditional-CAS kit helper:**
   - Extract the retry loop duplicated in `binance-testnet/logic/worker.js:208` and `truemarkets-uat` into the kit as `record(env.storage, change, empty)` and `recorded(env.storage, empty)`.
   - All three threads (`hsk-chain`, `binance-testnet`, `truemarkets-uat`) use it.
   - `change(cur)` can refuse/abort inside the CAS callback so checking `burned` and writing the claim happen in **one atomic versioned step** (closing the check-then-record TOCTOU gap in all three threads).
3. **Stable EIP-5792 `request_id` & single source of truth in `wallet_sends`:**
   - One action can have multiple sends; `trade` derives a deterministic `request_id` from `(action_id, attempt)`.
   - `trade` atomically checks `!burned[action_id]` and writes `orders[action_id] = { state: "sending", request_id, ... }` **before** calling `wallet_sendCalls`. If `burned[action_id]` is set, it refuses with **zero wallet calls**.
   - `trade` passes `id: request_id` in `wallet_sendCalls` (allowed by EIP-5792).
   - `packages/wallet/src/chain-types/evm/provider.ts:520` accepts caller-supplied `id` instead of overwriting with a random UUID.
   - Host stores `request_id` on `wallet_sends` (unique when non-null). A second `wallet_sendCalls` with the same `request_id` returns the existing send and **submits nothing**.
   - `host-old/src/wallet/sign-handler.ts:770` `getCallsStatus(orbId, batchId)` adds `OR ws.request_id = ?` (still scoped by `oa.orb_id = ?`) so recovery works across host restarts without relying on `provider.ts:318`'s in-memory map.
   - After `wallet_sendCalls` returns, `trade` updates `orders[action_id]` via CAS.
4. **Atomic `cancel` & safe `status` on `"sending"`:**
   - `cancel(target)` inside `record()`: if `orders[target]` exists, **never burn** — return the order's current state; only if absent, set `burned[target] = true` and return `"cancelled"`.
   - `status(action_id)` when `orders[action_id]` is in `"sending"`:
     - If `trade` for `action_id` is currently **in flight** in this worker (`inFlight.has(action_id)`), return `{ state: "resting" }` — never report `not_found` in the window before `wallet_sendCalls` inserts `wallet_sends`.
     - Otherwise query `wallet_getCallsStatus(request_id)`. Return whatever the wallet reports; burn and return `not_found` **only** on EIP-5792 error **`5730`** (`Unknown batch id`, when not in flight and the door's signing window has closed). Any other RPC/transport error throws `venue_down` so the door keeps retrying.
5. **Fix `hsk-chain`'s clock handler (`threads/hsk-chain/logic/worker.js:417`):**
   - Answer `on("clock.5s")` immediately and run statement/quote polling afterwards, per `docs/concepts/rooms-and-tools.mdx:26`.
6. **Migrate existing `hsk-chain:orders:v1` data:**
   - Split the saved JSON by action ID against `actions(id)` (`TEXT PRIMARY KEY`) → `actions.orb_id`. Move each order and burned mark into that orb's `thread_storage`; log and drop any ID with no action; delete `hsk-chain:orders:v1`.

### `12.6d` — Versioned `env.store` & Shared Kit Candle Helper

- **Platform neutrality preserved:** `env.store` (`thread_store`) stays a plain thread-shaped store for **public data only**; the host never defines a candle or tape schema (honoring the owner's 2026-11-02 rule).
- **Per-key optimistic versioning:**
  - `thread_store` gains a `version` column (`INTEGER NOT NULL DEFAULT 1`).
  - Mirror `env.storage`'s `etag` / `if-match` (`412` → `false`) contract in `host-old/src/sandbox/bindings.ts:34-44` and `storeRoute` (`sandboxes.ts:127`): `read(key) → { value: string | null, version: string }` (e.g. `"0"` on miss) + `put(key, value, version) → boolean` (returns `false` on stale version, still enforces the 100 MiB per-thread limit with `507`).
- **One kit candle helper:**
  - Consolidate the three copies of `keep` / `keptBars` (`threads/{paper-net,binance-testnet,truemarkets-uat}/logic/market.js`) into one kit helper.
  - Keys include the actual source (venue or chain, interval, assets, contract) so testnet and mainnet bars of the same pair never share a key.
  - On version clash (`put` returns `false`), re-read, merge bars by timestamp, and retry — zero lost bars under concurrent writers.
- **Studio vs Replay write rules (Astra):**
  - The public worker **can** write public data to `env.store` while Studio prepares a test (`bars` fetching missing history from the venue).
  - Once replay runs (6.10a), `env.store` is strictly **read-only** with zero venue calls.

---

## 5. Database Migration, Secrets Reseal & Spec (`12.6b`)

### Tables

- **Kept:**
  - `sector_threads` (unchanged — installed software catalog per sector).
  - `thread_store` (gains `version` in `12.6d`).
  - `wallet_sends` (gains `request_id` in `12.6a`).
- **Added:**
  - `instances(id INTEGER PRIMARY KEY, sector_id INTEGER NOT NULL REFERENCES sectors(id), thread TEXT NOT NULL, release_hash TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL)`
  - `orbs.instance_id INTEGER REFERENCES instances(id)`
  - `deployment_bindings(deployment_id INTEGER NOT NULL REFERENCES deployments(id), handle TEXT NOT NULL, instance_id INTEGER NOT NULL REFERENCES instances(id), stopped_at INTEGER, PRIMARY KEY (deployment_id, handle))`
  - `instance_secrets(instance_id INTEGER NOT NULL REFERENCES instances(id), name TEXT NOT NULL, value BLOB NOT NULL, size INTEGER NOT NULL, legacy_aad TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (instance_id, name))`
  - `instance_storage(instance_id INTEGER NOT NULL REFERENCES instances(id), kind TEXT NOT NULL DEFAULT 'thread' CHECK (kind IN ('thread', 'paper')), data TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (instance_id, kind))` (separates thread private storage from a paper orb's host-owned `/account` ledger)
- **Rebuilt:**
  - `actions` rebuilt under `PRAGMA defer_foreign_keys = ON` so `actions.thread_id INTEGER NOT NULL REFERENCES instances(id)`, preserving `action_final_stays` trigger and `actions_by_mission` / `actions_by_state` indexes.
  - Attached network rows from `threads` keep their exact `threads.id` as `instances.id` so `actions.thread_id` requires zero ID remapping. Data-thread instances number above `MAX(threads.id)`.
  - (`missions.thread_id` was already dropped in migration `0039` — no `missions` rebuild needed.)
- **Dropped:**
  - `threads`, `deployment_lanes`, `secrets`, `thread_storage`.
  - Discard uncommitted `0050-sector-thread-bindings` (`sector_secrets`, `sector_thread_storage`, `/sectors/:id/threads/:sub/secrets`, and the temporary `Owns:` edits in `packages/sandbox/src/bindings/{secrets,storage}.ts`).

### Host Queries Off `FROM threads`

Every remaining host query reading `FROM threads` migrates to `instances` (+ `orbs.instance_id`):
- `host-old/src/trading/door.ts`
- `host-old/src/trading/trading.ts`
- `host-old/src/trading/expectations.ts`
- `host-old/src/trading/chain-limits.ts`
- `host-old/src/trading/revoking.ts`
- `host-old/src/trading/kills.ts`
- `host-old/src/trading/valuation.ts`
- `host-old/src/reflex/reconcile.ts`
- `host-old/src/tradespace/orbs.ts`
- `host-old/src/threads/releases.ts`
- `host-old/src/reflex/lanes.ts`, `reflex/commands.ts`, `agents/reads.ts`, `api/server.ts`, `infrastructure/declared.ts`, `sandbox/sandboxes.ts`

### Secrets AES-256-GCM AAD Resealing (`host-old/src/sandbox/secrets.ts:43`)

- Today's `secrets` rows are encrypted with AES-256-GCM authenticated by `AAD = JSON.stringify([thread, orb_id, name])`.
- Copying ciphertext blobs to `instance_secrets` under a new AAD (`JSON.stringify(["instance", instance_id, name])`) breaks decryption of every migrated secret.
- Because `migrations.ts` is synchronous and cannot unlock the OS keychain master key:
  1. The SQL migration copies each row into `instance_secrets` with `legacy_aad = JSON.stringify([thread, orb_id, name])`.
  2. At host startup, once the keychain master key opens, an async reseal pass decrypts every row with `legacy_aad IS NOT NULL`, re-encrypts it under `JSON.stringify(["instance", instance_id, name])`, and sets `legacy_aad = NULL`.
  3. If `secrets.get()` hits a row with `legacy_aad IS NOT NULL` before startup finishes, it decrypts with `legacy_aad`, reseals in place, and clears `legacy_aad`.

### Saved Template Version Migration

- Any saved template version whose JSON names an orb by integer id is rewritten to that orb's network thread name and its hash recomputed.
- Already-running deployments keep running and are not offered a false upgrade prompt.

### `@agentix/spec` Updates

- `packages/spec/schemas/journal.secret-stored.schema.json`: carry `instance_id` (required integer) and make `orb_id` optional/nullable, so storing a data-thread secret validates cleanly without `orb_id: 0`.
- Room schemas: drop `{orb}` pattern holes.
- Manifest schema: drop `calls`.
- Rebuild `@agentix/spec`.

---

## 6. REST API, App & Docs (`12.6b` + `12.6e`)

### REST API

- **`GET /instances/:id/secrets`**, **`PUT /instances/:id/secrets/:name`**, **`DELETE /instances/:id/secrets/:name`** serve both orbs and data threads.
  - `PUT` and `DELETE` refuse when:
    - the instance does not exist or its state is not active/installed;
    - the instance's sector is archived;
    - the instance belongs to an orb whose state is archived.
- **`GET /sectors/:id/threads`** returns each thread's `installed` boolean AND its `instance_id` (for data threads). Orb responses expose `instance_id`.
- Delete `/orbs/:id/secrets` (and never commit `/sectors/:id/threads/:sub/secrets`).

### App (`12.6e`)

- **Deploy screen:** Prompts for an orb from the current sector per `orb` handle (filtered to orbs with matching network thread). Approval view displays all bound instances.
- **Strategy builder:** Stops writing orb IDs into strategy files; remove `bindDocOrbs` and `orbIdsOfDoc`.
- **Credentials UI (both surfaces):**
  - Retarget the uncommitted data-thread credentials form (`app/src/api/hooks/use-thread-registry.ts`, `app/src/routes/_main/observatory/threads/$id.tsx`) to `/instances/:id/secrets`, always editing the instance's current release (never a historical release being viewed).
  - Migrate existing orb credential callers (`app/src/api/hooks/use-orbs.ts:386`–`:401`, `app/src/routes/_main/observatory/orbs/$orbId.tsx:155,372`, `app/src/api/wiring.test.ts:30`) to `/instances/:id/secrets`.

### Docs (`12.6e`)

- `docs/reference/composer/uses-inputs-rooms.mdx`: orb handle names a network thread; deployment picks the orb.
- `docs/concepts/strategies.mdx`: bindings chosen and approved at deploy.
- `docs/reference/threads/rooms/overview.mdx`: scoped by instance, no `{orb}` hole, threads listen to `clock.*` only.
- `docs/reference/threads/bindings/overview.mdx` & `secrets.mdx`: scoped by instance.
- `docs/reference/threads/bindings/store.mdx`: public data only, per-key versioned writes, thread's own format.
- `docs/concepts/sector.mdx` & `orb.mdx`: installed threads (`sector_threads`) vs running instances (`instances`).
- Glossary: add **instance**.
- Delete `docs/reference/threads/kit/call.mdx`.

---

## 7. Explicitly Rejected Ideas (Do Not Re-Introduce)

1. **Keeping `{ orb: 12 }` inside strategy templates + `bindOrbs`** — breaks template portability across paper/live/sectors and caused every non-Door path to guess the orb.
2. **Duplicate `sector_secrets` / `sector_thread_storage` tables (`0050-sector-thread-bindings`)** — splits ownership across two parallel systems instead of one `instance_id`.
3. **Worker-wide FIFO queue in `thread.js`** (early Decision 72 draft) — head-of-line blocks urgent `cancel`/`flatten` behind `clock.5s` RPCs, cannot protect post-ack clock reads (`rooms-and-tools.mdx:26`), and does not guard cross-worker writes.
4. **Platform-owned `env.history` / `thread_history` candle table** — violates the owner's 2026-11-02 rule ("no market-data record in the platform"); per-key versioned `env.store` + one kit candle helper solves the same race without imposing a platform schema.
5. **Deleting `sector_threads` or renaming "installed" to "sector enablement"** — breaks installing a network thread with zero orbs and violates house naming rules.
6. **Direct thread-to-thread `calls` (`Caller.calls`, kit `call()`)** — unused dead surface; strategy files compose threads.
7. **Manual worker reference counting** — room listeners + in-flight calls + orb obligations already are demand.
8. **Blindly copying encrypted `secrets.value` rows without AAD resealing** — silently bricks every existing secret under AES-256-GCM.
9. **Fixing `trading/valuation.ts` cross-orb last-price fallback inside 12.6** — real issue noted by Astra (2026-12-04), but separate from identity; stays tracked in `build-plan.md`'s "Still open" table.

---

## 8. Permutations & Failure Matrix

Every scenario below must behave exactly as specified:

| # | Scenario | Required Behavior |
|---|---|---|
| P1 | Strategy binds `main` → Orb A (`hsk-chain`) and `hedge` → Orb B (`hsk-chain`) in one sector; calls `main.statement`, `hedge.statement`, and places an effect/trade on `hedge`. | `main` hits A's worker and balance; `hedge` hits B's worker and balance; Door admits `hedge`'s trade against Orb B. |
| P2 | Same two-orb strategy subscribes to `acct_main` (`from: "main"`, `statement.{thread}`) and `acct_hedge` (`from: "hedge"`, `statement.{thread}`). | Host subscribes once per `(instance_id, room)` and delivers with `key: "acct_main"` / `"acct_hedge"`; neither overwrites the other. |
| P3 | One data feed bound under two room keys in the same strategy. | Host subscribes once to `(instance_id, room)` and delivers each message to both keys. |
| P4 | `threads/reactive` installed in Sector 1 (Lasna) and Sector 2 (mainnet) with different secrets/configs. | Separate `instance_id`s, separate `instance_secrets`/`instance_storage`, separate workers, and room messages never cross sectors. |
| P5 | Network thread installed in a sector with 0 orbs, followed by host restart, then creating Orb 1 and Orb 2. | `sector_threads` persists installed state across restart; `GET /sectors/:id/threads` shows installed; Orb 1 and Orb 2 each get their own `instance_id`. |
| P6 | Cold start & sharing: host restarts with 4 deployments subscribed to a data feed; 1 stops; then remaining 3 stop. | First listener wakes the cold worker via `onWanted`; all 4 share 1 worker; stopping 1 keeps it alive; stopping the 4th lets it idle out. |
| P7 | Upgrade a release while a call is in flight on an instance. | Old worker finishes in-flight call (up to deadline) and stops **before** the new worker starts and answers; `instance_id`, bindings, secrets, and storage stay intact. |
| P8 | `hsk-chain` swap accepted by wallet; worker crashes before saving `batch_id`; host restarts; Door calls `status`. | `status` queries `wallet_getCallsStatus(request_id)`; host finds the `wallet_sends` row by `request_id`; recovers that exact send with **1** total wallet submission. |
| P9 | `hsk-chain` `cancel` races with `trade` before `wallet_sendCalls`. | If `cancel` wins CAS claim → `burned[id] = true`, `trade` refuses, wallet sees **0** sends. If `trade` wins CAS claim → `cancel` never reports `"cancelled"`. |
| P10 | `hsk-chain` `status` called while `trade` is still in flight vs after timeout/crash when wallet never received `request_id` (`5730`) vs when RPC is down. | While in flight → `resting` (never burns). After timeout/crash + `5730` → burns and returns `not_found`. Any other RPC/network error → throws `venue_down`. |
| P11 | Slow `clock.5s` poll running on `hsk-chain` when urgent `trade` or `cancel` arrives. | Clock handler answers immediately and reads afterwards; concurrent `trade`/`cancel` is never delayed behind the poll. |
| P12 | Two workers concurrently write bars with different timestamps into the same 500-bar `env.store` chunk. | Second `put(key, val, version)` gets `false` (`412`), kit helper re-reads, merges, and retries; every bar is preserved. |
| P13 | Existing orb secret migrated from `secrets` (legacy `[thread, orb_id, name]` AAD) to `instance_secrets`. | Startup reseal (or lazy `get`) decrypts under `legacy_aad`, re-seals under `["instance", instance_id, name]`, clears `legacy_aad`; secret remains readable with zero data loss. |
| P14 | Data-thread secret stored via `PUT /instances/:id/secrets/:name`; and writes attempted on archived sector, archived orb, or uninstalled instance; and public worker asked for a secret-needing tool. | Data-thread secret writes a valid `journal.secret-stored` entry with `instance_id` (no `orb_id: 0`); archived/uninstalled writes are refused; public worker refuses with `"this needs an instance"`. |

---

## 9. Spikes & Master Sign-Off Verification Checklist

Before declaring Step 12.6 complete, verify **every single box** below.

### Pre-Flight Spikes
- [x] **Spike 1:** Count saved template versions in a dev DB copy that name an orb by id → confirms whether migration rehash needs its own step (`context/reports/12.6-spikes12-and-inventory.md`: 2 of 3 versions numeric).
- [x] **Spike 2:** Run startup AAD reseal against a copy of a dev DB with real keychain secrets → confirms every row decrypts and reseals cleanly (`context/reports/12.6-spikes12-and-inventory.md`: 0 dev rows, so reseal proven with synthetic rows in 12.6b).
- [x] **Spike 3:** Inspect `sendCalls` in local, Openfort, and ZeroDev engines → confirms whether `request_id` passes straight through or maps beside the engine's own handle on `wallet_sends` (`context/reports/12.6-spike3-wallet-and-record.md`: stored beside `handle_id` on `wallet_sends`).

### Sub-Step 12.6a — `hsk-chain` Order Book & Crash-Proof Send Recovery (ships before Decision 71)
- [x] Kit exports shared conditional-CAS `record(env.storage, change, empty)` and `recorded(env.storage, empty)` used by `hsk-chain`, `binance-testnet`, and `truemarkets-uat`.
- [x] `hsk-chain` stores orders/burned marks in `env.storage`; `readOrders` and `saveOrders` deleted; migration splits `hsk-chain:orders:v1` by `actions.id` → `actions.orb_id` and deletes old key.
- [x] `hsk-chain` `trade` atomically claims `"sending"` with deterministic `request_id` before `wallet_sendCalls`; `cancel` refuses to burn recorded orders; `status` handles `inFlight` → `resting`, `5730` → burn + `not_found`, other errors → `venue_down`.
- [x] `provider.ts:520` accepts caller-supplied EIP-5792 `id`; `wallet_sends.request_id` deduplicates repeat sends; `sign-handler.ts:770` `getCallsStatus` looks up by `request_id` (scoped by `orb_id`) across restarts.
- [x] `hsk-chain` `on("clock.5s")` answers immediately and polls afterwards (`rooms-and-tools.mdx:26`).
- [x] Failing-first proof tests pass and logged under `context/reports/12.6a-*.log`:
  - [x] Two concurrent trades on one orb → both found by `status`.
  - [x] **Deciding test (Astra):** wallet accepts swap, worker killed before saving reply, host restarts → `status` recovers exact send with **1** total wallet submission.
  - [x] Cancel wins before send → wallet receives **0** sends, `trade` refuses.
  - [x] Trade wins claim → `cancel` never answers `"cancelled"`.
  - [x] Orb B `status` for Orb A's action → `not_found`.
  - [x] Migration splits saved `hsk-chain:orders:v1` into per-orb `thread_storage`.

### Sub-Step 12.6b — Instances, Bindings, One Resolver, Secrets Reseal & Spec (waits on Decision 71)
- [x] Migration creates `instances`, `orbs.instance_id`, `deployment_bindings`, `instance_secrets` (with `legacy_aad`), `instance_storage`; keeps `sector_threads`; rebuilds `actions` FK to `instances(id)` preserving `threads.id` and triggers/indexes; rewrites template orb IDs and hashes; drops `threads`, `deployment_lanes`, `secrets`, `thread_storage`.
- [x] Uncommitted `0050-sector-thread-bindings` prototype (`sector_secrets`, `sector_thread_storage`, `/sectors/:id/threads/:sub/secrets`) completely discarded.
- [x] All `FROM threads` queries updated to `instances`; `followInstalled` moves `instances.release_hash`; creating orbs / installing data threads creates instances.
- [x] `targetOf(deployment, handle) → instance` serves Manager, Gather, Effects (`deliverTool` one branch), Door, and Scout; `Caller` drops thread form; public worker serves Studio and Valuation.
- [x] Startup + lazy AES-256-GCM AAD reseal migrates legacy secrets cleanly.
- [x] `/instances/:id/secrets[/:name]` live with archived-sector, archived-orb, and uninstalled-instance refusals; `/orbs/:id/secrets` removed.
- [x] `packages/spec/schemas/journal.secret-stored.schema.json` carries `instance_id` + optional `orb_id`; `@agentix/spec` rebuilt.
- [x] Proof tests pass and logged under `context/reports/12.6b-*.log`:
  - [x] Two `hsk-chain` orbs in one sector: `main.statement`, `hedge.statement`, `hedge` effect, and Door admission each hit the right orb.
  - [x] Network thread installed with 0 orbs survives restart, shows in `GET /sectors/:id/threads`, and allows creating Orb 1 and Orb 2.
  - [x] Same data thread in two sectors reads only its own secrets and storage.
  - [x] Legacy orb secret decrypts and reseals; data-thread secret validates `journal.secret-stored` without `orb_id: 0`; archived/uninstalled secret writes refused.
  - [x] Refusals in their own words: missing orb binding, wrong sector/network orb, public worker calling secret tool.
  - [x] Upgrade keeps `instance_id`, bindings, secrets, and storage.

### Sub-Step 12.6c — Rooms, Composer Round-Trip & Workers
- [x] `packages/composer`: `load`/`load_version` return `{ key, from, room, last }`; `DataEvent` accepts optional `key`; `room_aliases` is `BTreeMap<String, Vec<String>>`.
- [x] `host-old/src/composer/runtime.ts` subscribes once per `(instance_id, room)` and fans out messages by declared `key`.
- [x] Room router scopes messages by `(publishing_instance_id, room)`; `{orb}` removed from room patterns, `paperRoom` (`kit.ts:70`), `HOST_ROOMS`, and `@agentix/spec` room schemas.
- [x] Workers keyed by `instance_id`; `onWanted` cold-starts sleeping workers; upgrade drains old worker before starting new worker.
- [x] Proof tests pass and logged under `context/reports/12.6c-*.log`:
  - [x] Two orbs same venue (`acct_main`, `acct_hedge` on `statement.{thread}`) each receive their own orb's statements without collision; one feed bound under two keys delivers to both.
  - [x] Two sectors' rooms never cross.
  - [x] Cold start after restart, 4 deployments sharing 1 worker, stopping 1 keeps it running, stopping 4th lets it idle out.
  - [x] Old worker stops before new worker answers on upgrade.
  - [x] Slow `clock.5s` read does not delay concurrent `trade` or `cancel`.

### Sub-Step 12.6d — Versioned `env.store` & Shared Kit Candle Helper
- [x] `thread_store.version` + `storeRoute` + `bindings.ts` implement versioned `read(key) → { value, version }` / `put(key, value, version) → boolean` (`412` → `false`).
- [x] One kit candle helper replaces the 3 copies of `market.js` (`paper-net`, `binance-testnet`, `truemarkets-uat`), puts source in keys, and retries merges on conflict.
- [x] `call()` removed from kit; `calls` removed from manifest schema; `docs/reference/threads/kit/call.mdx` deleted.
- [x] Proof tests pass and logged under `context/reports/12.6d-*.log`:
  - [x] Two concurrent workers writing bars with different times into the same chunk preserve every bar.
  - [x] Stale `put` is refused.
  - [x] Testnet and mainnet bars of the same pair never share a key.
  - [x] Studio prep fetches via public worker; replay cannot write `env.store`.

### Sub-Step 12.6e — App & Docs
- [x] Deploy screen offers only matching orbs from the sector; approval shows and hashes chosen bindings.
- [x] Strategy builder writes no orb IDs; `bindDocOrbs` and `orbIdsOfDoc` deleted.
- [x] Orb credential screens (`use-orbs.ts`, `orbs/$orbId.tsx`, `wiring.test.ts`) AND data-thread credentials form (`use-thread-registry.ts`, `threads/$id.tsx`, editing current release only) all use `/instances/:id/secrets`.
- [x] All docs updated (`uses-inputs-rooms`, `strategies`, `rooms/overview`, `bindings/overview`, `secrets`, `store`, `concepts/sector`, `concepts/orb`, glossary).

### Final Gate (Run After 12.6e)
- [x] **Grep check:** `host-old/src` has zero remaining `bindOrbs`, `resolveThreadFromUses`, `deployment_lanes`, `thread_storage`, `orb_id: 0`, `sector_id: 0`, or `calls:`; manifest schema has no `calls`.
- [ ] Full host e2e test suite passes end-to-end — **partial (honest accounting):** full `app` suite (292/292), Step 12.6 host unit/integration suites (`instances-and-bindings-126b`, `rooms-and-workers-126c`, `store-versioned-126d`, `data-only-deployment-126.workerd`, `sandbox.workerd` 49/49, `composer-deploy` 19/19, `copy` 20/20, `migrate`, `one-trade` 16/16), and `secrets`/`paper-limit` e2e pass; pre-existing v1-fixture e2e tests (`agentix: 2` fixture drift in older suites) and `coverage-map.test.ts` remain outside Step 12.6.
- [x] `agx test` passes for every thread in `threads/`.
- [x] `host-old/tests/unit/rules.test.ts` passes.
- [x] `bunx tsc --noEmit` passes for host, app, and every package.
- [x] `cargo test` passes in `packages/composer`.

### Post-Audit Hardening (Astra Audit Findings)
- [x] Effect & pure-gather handle resolution preserves declared strategy handle (`call.connection`, e.g. `tg` → `telegram.send`) via `targetOf(db, depId, handle)` instead of slicing the rewritten thread name (`host-old/src/composer/manager.ts`, `host-old/src/composer/runtime.ts`).
- [x] Data-only strategies (`uses` with zero `orb` handles) deploy cleanly in 0-orb sectors without synthesizing a phantom orb lane in 1-orb sectors, pass `templateState` (`ready` when declaring at least one action `call`), pass `meetsRooms` for custom `manifest.rooms`, and start zero-orb explorations (`host-old/src/reflex/lanes.ts`, `host-old/src/reflex/commands.ts`, `host-old/src/composer/schedule.ts`, `app/src/components/strategy-builder/live-overlays.tsx`).
- [x] `deploymentView.bindings`, `valuesHash`, and `holdUpgrade` include all concrete `deployment_bindings` (both orb handles and data-thread handles); mutating/deleting a data-thread binding invalidates `values_hash` (`409` on stale approve) and the app approval screen renders all bindings (`host-old/src/reflex/lanes.ts`, `host-old/src/reflex/commands.ts`, `app/src/api/hooks/use-deployments.ts`, `app/src/components/strategy-builder/live-overlays.tsx`).
- [x] `clock.*`-polling data threads idle out cleanly when `rooms.wanted(instanceId)` is empty and no calls are in flight (removed stale `hearing` / `orb_id !== 0` check; stateless public workers skip `clock.*` subscriptions) (`host-old/src/sandbox/sandboxes.ts`, `host-old/src/sandbox/kit.ts`).
- [x] Zero-orb acceptance test (`host-old/tests/integration/data-only-deployment-126.workerd.test.ts`) + polling idle-out proof (`rooms-and-workers-126c.test.ts` P6b) + unit proofs (`instances-and-bindings-126b.test.ts`) pass against real workerd and Composer WASM.
