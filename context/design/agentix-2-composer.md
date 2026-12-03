# Agentix 2 — Composer & Execution Harness Specification (Settled, 2026-11-28)

This document is the authoritative, implementation-ready specification for the **`agentix: 2`** strategy language, Composer WASM runtime, Cap'n Web pure-call pipelining protocol, Door logical order handles, standardized tool output contracts, and protection posture analyzer.

**Clean Cutover Policy (Non-Negotiable):**
- **`agentix: 1` is retired.** It lives in git history only. New code replaces old code directly — **zero compatibility shims, zero `v1` desugaring layers, zero legacy `connections`/`logic`/`listen`/`order`/`no_return`/`keep` skeletons.**
- **Everything is a thread.** Indicators (`indicators`), channels (`telegram`), agents (`scout`), market venues (`binance`, `paper-net`), and data sources are all threads. **Never hardcode `ta.*` or venue logic inside `composer.wasm`.**
- **Two verbs forever:** `subscribe(room)` and `call(tool)`.
- **Pairs with [`context/design/fork-mode.md`](./fork-mode.md):** flat top-level `offline: boolean`, `capabilities.simulated: true`, `capabilities.fork: true`, zero host funding chrome.

---

## 1. The 4 Irreducible Fundamentals

1. **Capabilities (`uses`) — Object-Capability Scoping**
   - Holding a handle in `uses` IS both the scope and the authorization to talk to that capability.
   - Exactly **two** capability kinds exist:
     - **`{ "orb": "<network>" }`** — an authenticated account/login scope (`orb_id = N`). Carries that orb's credentials, its private/public rooms (auto-resolving `{orb}`), and its tools (including attached extensions on that orb).
     - **`{ "thread": "<name>" }`** — a global/stateless thread scope (`orb_id = 0`), e.g. `indicators`, `scout`, `telegram`, `news`. Non-trading thread credentials (such as Telegram `bot_token`/`chat_id`) live in thread/tradespace secrets, never pretending to be a trading orb.
   - **Zero ambient capabilities:** `scout`, `indicators`, `tg`, and every venue must be explicitly listed in `uses`.

2. **Rooms (`rooms`) — Continuous State (`subscribe`)**
   - Every room delivers a newest-first list replaced whole, exposed in CEL with the fixed 3-field envelope:
     ```jsonc
     { "body": [/* newest first; body[0] is latest */], "as_of": 1764370000000, "age": 1200 }
     ```
   - Room names are written **relative to their `from` capability** in `uses` (never repeating the thread name inside the room pattern):
     - `"from": "main", "room": "market.{assets}.bar.5m"` (host resolves `main` → `market.<thread>.{assets}.bar.5m` and binds `orb_id` when `main` is an orb, supporting private/login-gated rooms identically to public ones!).
   - Wake rules: `"each"` (default), `{ "every": "5s" }`, or `{ "all": "30s" }`.

3. **Tools (`call`) — Three Host-Enforced Safety Classes**
   Every thread tool belongs to one of **3 classes** declared in `agx.json` and enforced by the Host (never guessed by Composer):
   - **`pure: true` (Compute):** deterministic, zero side effects (`indicators.ema`, `indicators.atr`, 3rd-party quant threads). Callable directly inside CEL expressions; resolved via Cap'n Web pipelined pure-gather plans before commit; returns its raw JSON output directly (no `{ body, as_of, age }` envelope).
   - **`effect` (`pure: false`, non-money):** outbound channels, agent prompts, external stateful reads (`tg.send`, `tg.ask`, `scout.ask`, `scout.notify`, `ml.score`). **Refused in CEL at `check()`.** Invoked only via a `call` leaf in the tree; journaled before dispatch; `in_test` policy respected in backtests.
   - **`money` (`trade`, `amend`, `cancel`, `close`, `transfer`):** **Refused in CEL at `check()`.** Invoked only via a `call` leaf on an `orb` capability; routed exclusively through the **Door** (policy, kill switches, tick/lot fitting from `instruments()`, reconciliation); **passing a `money` call automatically commits the mission.**

4. **Fractal Tree (`tree`) — 9 Primitives Total**
   - **5 Combinators:** `line`, `if`, `all`, `race`, `watch`
   - **4 Leaves:** `wait`, `let`, `set`, `call`
   - **Deleted from the language:** `connections`, `logic`, `listen`, `order`, `keep`, `$("...")` variable lookups, `no_return`, `catch`, `pass`, `call.update`, `on_miss`, `asks_scout`, `asks_user`, `notify`, `via`, `pick`, `modifiers` on connections, ambient `scout`/`elapsed`, `"qty": "all"`.

---

## 2. Exact Strategy File Schema (`agentix: 2`)

### 2.1 Top-Level Keys

| Key | Required | Meaning |
|---|---|---|
| `agentix` | Yes | Const `2`. |
| `name` | Yes | Lowercase slug `^[a-z0-9-]+$`. |
| `directions` | No | Plain-English strategy intent read by the Scout and shown in Studio UI. |
| `explore` | No | `{ "every": "<duration>" }` or `"once"`. Governs mission exploration cadence. |
| `uses` | Yes | Map of local handle → `{ "orb": "<network>", "in_test"?: "pass"\|"block"\|"skip" }` or `{ "thread": "<name>", "in_test"?: "pass"\|"block"\|"skip" }`. |
| `inputs` | No | Map of input name → uniform descriptor `{ "schema": <JSON Schema>, "by": "fixed" \| "deploy", "default"?: <value> }`. Strictly read-only during execution. |
| `rooms` | No | Map of room name → `{ "from": "<uses-key>", "room": "<relative-pattern>", "assets"?: [<input-or-list>, ...], "last": <int >= 1>, "wake"?: "each" \| { "every": "<dur>" } \| { "all": "<dur>" }, "in_test"?: "pass" \| "block" }`. |
| `tree` | Yes | Root node of the strategy tree (must be a combinator or leaf with stable `id`). |

### 2.2 Uniform Node Envelope

Every node in `tree` has:
- `id`: **required** unique string across the tree (`^[a-z][a-z0-9_-]*$`).
- `kind`: one of the 9 primitives (`line`, `if`, `all`, `race`, `watch`, `wait`, `let`, `set`, `call`).
- `title`: optional human-readable label for Studio canvas.
- `tags`: optional `string[]` for UI grouping and Scout/operator inspection.

### 2.3 The 5 Combinators

Any combinator may optionally declare:
- `each`: name of a multi-asset room in `rooms` (runs one isolated copy of the combinator per asset list).
- `state`: map of `{ "<name>": "<cel-init-expr>" }` declaring explicit cross-cycle mutable accumulators, initialized once when the combinator activates and read via `state.<name>`.

| `kind` | Required fields | Optional fields | Semantics |
|---|---|---|---|
| `line` | `children: Node[]` | `each`, `state` | Runs `children` in strict sequence (`0 → N-1`). Earlier steps never re-run once passed. Lexically scopes `let` and `as` bindings to subsequent siblings and their descendants. |
| `if` | `if: "<cel>"`, `then: Node[]` | `else: Node[]`, `each`, `state` | Evaluates `"if"` once when entered. Runs `then` (implicit `line`) if true, or `else` (implicit `line`, which may contain another `if` for `else if`) if false; completes immediately if false and `else` is absent. |
| `all` | `children: Node[]` | `each`, `state` | Runs all `children` concurrently; completes when every child completes. |
| `race` | `children: Node[]` | `each`, `state` | Runs all `children` concurrently; the **first child to complete** cancels all remaining children immediately and completes the `race`. |
| `watch` | `on: "<room-name>"`, `children: Node[]` | `if: "<cel>"`, `each`, `state` | Reactive loop: on every new message arriving on room `on`, if optional `"if"` is true (or omitted), runs `children` (implicit `line`). Never completes on its own — runs until cancelled by an enclosing `race` or mission end. |

### 2.4 The 4 Leaves

| `kind` | Required fields | Optional fields | Semantics |
|---|---|---|---|
| `wait` | `if: "<cel>"` | `commit: true` | Pauses until `"if"` evaluates to `true`. Wakes automatically whenever any room referenced in `"if"` updates (or on the runtime clock when `"if"` references `now`). Refused at `check()` if `"if"` references zero rooms, zero live order handles, zero mutable `state`, and no `now` (prevents guaranteed infinite waits!). |
| `let` | `values: Record<string, "<cel>">` | — | Evaluates each CEL expression in declaration order and binds immutable lexical variables into the enclosing `line` scope. (This is the **only** place `let` exists in the language.) |
| `set` | `values: Record<string, "<cel>">` | — | Mutates keys previously declared in an enclosing combinator's `state`. Refused at `check()` if any key is undeclared or type-mismatched. |
| `call` | `tool: "<uses-key>.<tool>"`, `input: <JSON with { "cel": "..." } leaves>` | `try: true`, `deadline: "<dur>"`, `retries: <int>`, `as: "<name>"`, `commit: true` | Invokes any non-pure tool (`effect` or `money`). Strictly request → reply. **Fail-fast by default** (unhandled failure/timeout aborts the mission cleanly and guarantees `as` is unwrapped `<T>`). With **`"try": true`**, never aborts; binds `as` to `TryResult<T>` (`{ ok, value, error }`). |

### 2.5 The 3 Strict Syntax Laws (Zero Drift)

1. **One condition key:** Always `"if"` (on `wait`, `if`, and `watch`). Never `"expr"`, never `"when"`.
2. **One expression rule:** Formula-only slots (`if`, `let.values`, `set.values`, `state`) are **always bare CEL strings**. `{ "cel": "..." }` exists **exclusively inside JSON data payloads (`call.input`)** where static JSON literals and dynamic formulas mix.
3. **One trigger rule:** `"on"` exists **exclusively on `watch`**. `wait` derives its wakeup subscriptions statically from the rooms, live order handles, and `now` referenced in its `"if"`.

### 2.6 Built-In Cycle Clock (`now`) & Auto-Commit (`no_return` Removed)

- **`now`**: the single built-in cycle timestamp (UTC epoch milliseconds, deterministic in replay). There is no ambient `elapsed` — compute elapsed duration explicitly (`now - entry.at >= max_hold_ms`).
- **Auto-Commit (replaces `no_return`):**
  - `no_return` is **removed completely**.
  - Passing any **`money` call** (`<orb>.trade`, `<orb>.transfer`) **automatically commits** the mission (transitions exploration → live trade and locks all prior steps so live edits cannot rewind before money moved).
  - Optional **`"commit": true`** may be placed on a `wait` or non-money `call` ONLY when a strategy wants an explicit lock barrier *before* money moves.

---

## 3. Cap'n Web Pure-Call Pipelining & Deduplication

External `pure: true` thread tools (e.g. `indicators.ema`, `indicators.atr`, `indicators.min`, or any 3rd-party pure quant thread) are callable directly inside CEL expressions **without** embedding them into `composer.wasm` and **without** mid-pass state rollbacks.

### 3.1 Two-Phase Deterministic Cycle

Every runtime cycle executes in two strictly separated phases:

1. **Phase 1 — Pure Gather Plan (Zero State Mutation, Zero Outbox):**
   - Composer inspects active formulas (`wait.if`, `let.values`, `if.if`, `watch.if`, `set.values`, `call.input`) against the current immutable snapshot.
   - Pure tool invocations record into a **content-addressed Call Plan DAG**:
     ```jsonc
     {
       "p0": { "scope": "indicators", "tool": "rsi", "input": { "real": [142.1, ...], "time_period": 14 } },
       "p1": { "scope": "indicators", "tool": "ema", "input": { "real": { "$ref": "p0" }, "time_period": 9 } }
     }
     ```
   - **Automatic CSE Deduplication:** Every node is keyed by `canonical_hash(scope, tool, canonical_input)`. If 5 blocks read `indicators.atr(bars, 14)` on the same bar, it appears **once** in the plan and executes **once**.
   - **Promise Pipelining (1 Round-Trip):** `$ref` edges let the Host resolve dependent chains (`ema(rsi(...))`) in topological order inside the Host without bouncing back to WASM.
   - **Symbolic `.map()` Vectorization:** Evaluating `majors.map(c, indicators.ema(...))` batches all coin jobs into one `{ jobs: [...] }` call per thread.
   - **Bounded Pure Waves (max 4 waves, max 256 calls/cycle):** When a pure CEL branch sits between two pure calls (e.g. `period = atr > 3 ? 10 : 50; ema(bars, period)`), Phase 1 runs Wave 1 (`atr`), evaluates `period` purely in WASM (zero state committed), and runs Wave 2 (`ema`). Exceeding the wave or call cap fails the formula cleanly (`can't say` / cycle limit).
   - **Static Refusal:** Calling any tool with `pure !== true` inside CEL is **refused at `check()`**.

2. **Phase 2 — Synchronous Tree Step, Commit & Outbox:**
   - With all pure results resolved in the cycle memo table, the tree runs synchronously once over the snapshot, commits new mission state to SQLite, and emits effectful `call` requests (`effect` → Journal/Outbox, `money` → Door).

---

## 4. Standardized Tool Output Contracts

Every standard tool class has a **closed, versioned output schema** known to both Composer `check()` (for static typing of `as` bindings) and the Host runtime. **Strategies never parse raw exchange JSON.**

### 4.1 `TryResult<T>` (Returned When `"try": true`)

```jsonc
// Success
{ "ok": true, "value": /* T */, "error": null }

// Failure / Timeout / Test Skip
{
  "ok": false,
  "value": null,
  "error": {
    "kind": "refused" | "timeout" | "rate_limited" | "unauthorized" | "venue_down" | "skipped_in_test" | "failed",
    "message": "string"
  }
}
```
- When `"in_test": "skip"` is set on a non-money capability (`scout`, `tg`), backtest invocations immediately return `{ "ok": false, "value": null, "error": { "kind": "skipped_in_test", "message": "skipped in test" } }` — unifying backtest behavior with live failure handling under `"try": true`.
- When `"try"` is omitted (`false`), any failure aborts the mission cleanly and `as` is statically typed as unwrapped `T`.

### 4.2 Door-Owned Money Outputs (`<orb>.trade`, `amend`, `cancel`, `close`)

All money calls route through the **Door**. The Door fits quantities/prices to the venue's `instruments()` tick/lot steps before submission (eliminating manual tick-rounding modifiers in strategy files) and returns normalized numeric values:

#### `<orb>.trade` → `OrderHandle` (Live Handle!)
```jsonc
{
  "handle":        "ord_01J...",           // string — Door logical order handle (stable across cancel+replace!)
  "trade_id":      "trd_01J...",           // string — mission trade id
  "state":         "filled" | "resting" | "cancelled" | "rejected",
  "price":         142.35,                 // number | null — average fill price (null while resting)
  "qty":           0.999,                  // number — net filled base qty (after fee-in-base if applicable; 0 while resting)
  "trigger_price": 136.10,                 // number | null — active resting stop/tp trigger (null for market)
  "slippage":      0.0012,                 // number | null — fractional adverse slippage vs signal ref price
  "fee_usd":       0.14,                   // number | null — fee valued in USD (null if unpriced)
  "at":            1764370000000           // integer — epoch ms of fill or venue acceptance
}
```
**Live-Handle Invariant:** An `OrderHandle` bound via `as` (e.g. `stop_ord`) is a **live Door reference**, not a frozen snapshot. Whenever `orders.<thread>.{orb}.report` updates that order OR `<orb>.amend` performs an atomic cancel+replace (e.g. on Binance Spot, which has no native amend endpoint), the Door updates `stop_ord.state`, `stop_ord.price`, `stop_ord.qty`, and `stop_ord.trigger_price` automatically and wakes any `wait` reading `stop_ord.*`.

#### `<orb>.amend` → `AmendResult`
- **Input:** `{ "handle": "<ord_handle>", "trigger_price"?: number, "price"?: number, "qty"?: number }`
- **Behavior:** Door executes native venue amend if supported, or **atomic cancel-and-replace** keeping `handle` stable and preserving offline protection.
- **Output:**
```jsonc
{
  "handle":        "ord_01J...",
  "state":         "resting" | "filled",
  "trigger_price": 144.50,                 // number | null
  "price":         null,                   // number | null
  "at":            1764370300000
}
```

#### `<orb>.cancel` → `CancelResult`
- **Input:** `{ "handle": "<ord_handle>" }`
- **Behavior:** Serializes behind any in-flight `amend` on `handle` and cancels the active venue order (idempotent if already filled/cancelled).
- **Output:**
```jsonc
{
  "handle":     "ord_01J...",
  "state":      "cancelled" | "filled",
  "filled_qty": 0.0,                       // number
  "at":         1764370600000
}
```

#### `<orb>.close` → `CloseResult`
- **Input:** `{ "spot": { "assets": ["binance:SOL", "binance:USDT"], "fraction": 1.0 } }` *(numeric `0 < fraction <= 1.0`, or explicit `qty` — never magic `"all"`! Door computes exact sellable net qty from mission position so fee dust never fails closes.)*
- **Output:**
```jsonc
{
  "trade_id": "trd_01J...",
  "state":    "filled",
  "price":    148.90,                      // number
  "qty":      0.999,                       // number
  "pnl_usd":  6.40,                        // number | null
  "slippage": 0.0008,                      // number | null
  "at":       1764370601000
}
```

### 4.3 Channel & Agent Outputs (`telegram`, `scout`)

- **`<channel>.send` / `scout.notify` → `ChannelSendResult`:**
  ```jsonc
  { "message_id": "msg_01J...", "sent_at": 1764370001000 }
  ```
- **`<channel>.ask` → `ChannelAskResult`:**
  - Without `output_schema`: `{ "text": "yes", "from": "user", "replied_at": 1764370045000 }`
  - With `output_schema`: `{ "text": "...", "from": "user", "replied_at": 1764370045000, "value": /* validated against output_schema */ }`
- **`scout.ask` → `ScoutAskResult`:**
  - Takes `{ "prompt": string, "output_schema": <JSON Schema> }`.
  - Host validates the Scout's structured response against `input.output_schema` before replying; Composer `check()` types `as` directly from `input.output_schema` (guaranteed sound at save time!).

### 4.4 Pure & Custom Thread Tools
- Input and output types come directly from `agx.json` (`surface.tools["<thread>.<tool>"].input` & `.output`).

### 4.5 Scout Tool Exposure (Derived Automatically from `uses`)
- Host builds the Scout's read/effect tool list strictly from the deployment's approved `uses`:
  - `rooms` & `pure` tools → exposed read-only (evidence-wrapped).
  - `channel` tools (`tg.send`) → exposed with pinned credentials, rate cap, journal-first, no-op in replay.
  - `money` tools (`main.trade`, `amend`, `cancel`, `close`, `transfer`) → **NEVER exposed to the Scout.**

---

## 5. All 3 Protection Postures (+ `none`) in `agentix: 2`

`check()` statically analyzes every entry `call` (`<orb>.trade` opening a position) and emits a `ProtectionSummary` (`posture`, `survives_offline`, `venue_stop_block`, `venue_stop_updates_on`, `harness_exit_blocks`, `warnings`):

| Posture | `survives_offline` | How `agentix: 2` expresses it | Warning emitted? |
|---|---|---|---|
| **`venue`** | **`true`** | Entry `call` is immediately followed by a venue-resting `stop_loss` / `oco` `call` (or bracket attachment on entry), and the exit `race` waits ONLY on `stop_ord.state == 'filled'` (plus optional `watch` calling `<orb>.amend` to trail). | None |
| **`venue_and_harness`** | **`true`** | Entry `call` is immediately followed by a venue-resting `stop_loss` / `oco` `call`, **AND** the exit `race` also contains harness-managed `wait` exit branches (target, timeout, indicator cross, quote shock) followed by `cancel` + `close`. | None (info note if trailing/harness exits pause offline while resting stop survives) |
| **`harness_only`** | **`false`** | Entry `call` has **no** venue-resting `stop_loss` / `oco` / bracket, only harness `wait` exit branches (`bars.body[0].close <= stop`, timeout, etc.) followed by `<orb>.close`. | **Warning:** requires Agentix online to trigger exits |
| **`none`** | **`false`** | Entry `call` has neither a venue-resting stop nor a reachable harness exit path. | **Strong warning:** unprotected entry |

### Concrete Patterns for All 3 Active Postures

1. **`venue` only (`survives_offline: true`):**
   ```jsonc
   { "id": "place_stop", "kind": "call", "tool": "main.trade", "input": { "spot": { "assets": { "cel": "pair" }, "side": "sell", "type": "stop_loss", "qty": { "cel": "entry.qty" }, "trigger_price": { "cel": "stop" } } }, "as": "stop_ord" },
   {
     "id": "exits",
     "kind": "race",
     "children": [
       { "id": "stop_filled", "kind": "wait", "if": "stop_ord.state == 'filled'" },
       { "id": "trail_stop",  "kind": "watch", "on": "bars", "if": "bars.body[0].close >= entry.price + risk", "children": [ /* set high_water + main.amend */ ] }
     ]
   }
   ```
2. **`venue_and_harness` (`survives_offline: true`):** See Section 6 (`sol-smc-sweep`) below — venue stop + `watch` trail + harness target/timeout/quote-shock exits + explicit `cancel` + `close`.
3. **`harness_only` (`survives_offline: false`):**
   ```jsonc
   {
     "id": "exits",
     "kind": "race",
     "children": [
       { "id": "hard_stop",         "kind": "wait", "if": "bars.body[0].close <= stop" },
       { "id": "target_or_timeout", "kind": "wait", "if": "bars.body[0].close >= target || (now - entry.at) >= max_hold_ms" }
     ]
   },
   { "id": "close_pos", "kind": "call", "tool": "main.close", "retries": 3, "input": { "spot": { "assets": { "cel": "pair" }, "fraction": 1.0 } } }
   ```

### Static Derivation Algorithm (`check.rs`)
For each entry `call` node `E` (`tool` ends in `.trade` with an opening order):
1. Check if `E` itself carries a venue bracket (`stop_loss` / `oco`) OR if the immediately following sibling path before entering an exit `race`/`wait` contains a non-`try` venue resting stop `call` (`S`, `type` in `["stop_loss", "stop_loss_limit", "oco"]`) whose `as` handle `H` is awaited via `H.state == 'filled'` (and check if the orb's manifest actually declares that order type!).
2. Scan downstream `race` / `wait` branches for harness exit conditions leading to `<orb>.close` (or closing `<orb>.trade`) → `harness_exit_blocks`.
3. Check if any `watch` branch calls `<orb>.amend` on `H.handle` → record `venue_stop_updates_on = watch.on`.
4. Classify:
   - `has_venue_stop && harness_exit_blocks.is_empty()` → `"venue"` (`survives_offline: true`)
   - `has_venue_stop && !harness_exit_blocks.is_empty()` → `"venue_and_harness"` (`survives_offline: true`)
   - `!has_venue_stop && !harness_exit_blocks.is_empty()` → `"harness_only"` (`survives_offline: false`, warning)
   - Otherwise → `"none"` (`survives_offline: false`, warning)

*(Cross-run execution degradation — e.g. 3 consecutive runs exceeding slippage limits — is enforced by Sector/Deployment **Policy & Compliance**, while per-trade slippage checks live naturally as an `if` node on `entry.slippage`.)*

---

## 6. Canonical Reference Strategy (`sol-smc-sweep`, `agentix: 2`)

This is the fully polished, zero-inconsistency reference strategy (flat `if`/`then`, flat `watch`/`if`/`children`, zero `no_return`, zero `catch`/`pass`, zero ambient tools, standardized tool outputs, `venue_and_harness` protection):

```jsonc
{
  "agentix": 2,
  "name": "sol-smc-sweep",
  "directions": "Buy 5m SOL/USDT sell-side liquidity sweeps with bullish OB reclaim. Trail venue stop after +1R; exit on 2.8R, 4h timeout, or quote shock.",
  "explore": { "every": "5m" },

  "uses": {
    "main":       { "orb": "binance-testnet" },
    "indicators": { "thread": "indicators" },
    "scout":      { "thread": "scout",    "in_test": "skip" },
    "tg":         { "thread": "telegram", "in_test": "skip" }
  },

  "inputs": {
    "pair":        { "schema": { "type": "assets", "mode": "spot" },        "by": "fixed",  "default": ["binance:SOL", "binance:USDT"] },
    "risk_atr":    { "schema": { "type": "number", "exclusiveMinimum": 0 }, "by": "fixed",  "default": 2.2 },
    "trail_atr":   { "schema": { "type": "number", "exclusiveMinimum": 0 }, "by": "fixed",  "default": 1.6 },
    "tp_r":        { "schema": { "type": "number", "exclusiveMinimum": 0 }, "by": "fixed",  "default": 2.8 },
    "max_hold_ms": { "schema": { "type": "integer", "minimum": 60000 },     "by": "deploy", "default": 14400000 }
  },

  "rooms": {
    "bars":   { "from": "main", "room": "market.{assets}.bar.5m", "assets": ["pair"], "last": 100, "wake": "each" },
    "quotes": { "from": "main", "room": "market.{assets}.quote",  "assets": ["pair"], "last": 5,   "wake": "each", "in_test": "block" }
  },

  "tree": {
    "id": "root",
    "kind": "line",
    "title": "SOL SMC Sweep",
    "children": [
      {
        "id": "sweep",
        "kind": "wait",
        "title": "5m SSL sweep + OB reclaim",
        "if": "bars.body[0].low < indicators.min({'real': bars.body.map(b, b.low), 'time_period': 9})[2] && bars.body[0].close > bars.body[0].open"
      },
      {
        "id": "capture_sweep",
        "kind": "let",
        "values": {
          "sweep_low": "min(bars.body[0].low, bars.body[1].low)",
          "atr":       "indicators.atr({'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14})[0]"
        }
      },
      {
        "id": "scout_check",
        "kind": "call",
        "title": "Scout confirmation & sizing",
        "tool": "scout.ask",
        "try": true,
        "deadline": "60s",
        "input": {
          "prompt": "Confirm 5m sweep structure and pick size",
          "output_schema": {
            "type": "object",
            "properties": {
              "go":  { "type": "boolean" },
              "qty": { "type": "number", "minimum": 0.01, "maximum": 20 }
            },
            "required": ["go", "qty"]
          }
        },
        "as": "scout_res"
      },
      {
        "id": "resolve_verdict",
        "kind": "let",
        "values": {
          "verdict": "scout_res.ok ? scout_res.value : {'go': true, 'qty': 1.0}"
        }
      },
      {
        "id": "enter_if_go",
        "kind": "if",
        "if": "verdict.go",
        "then": [
          {
            "id": "entry_buy",
            "kind": "call",
            "title": "Buy SOL",
            "tags": ["entry"],
            "tool": "main.trade",
            "input": {
              "spot": {
                "assets": { "cel": "pair" },
                "side": "buy",
                "type": "market",
                "qty": { "cel": "verdict.qty" }
              }
            },
            "as": "entry"
          },
          {
            "id": "slippage_check",
            "kind": "if",
            "if": "entry.slippage > 0.015",
            "then": [
              {
                "id": "warn_slippage",
                "kind": "call",
                "tool": "scout.notify",
                "try": true,
                "input": { "text": { "cel": "'High entry slippage: ' + string(entry.slippage)" } }
              }
            ]
          },
          {
            "id": "manage",
            "kind": "line",
            "title": "Manage position",
            "state": {
              "high_water": "entry.price"
            },
            "children": [
              {
                "id": "levels",
                "kind": "let",
                "values": {
                  "risk":   "max(entry.price - sweep_low, risk_atr * atr)",
                  "stop":   "entry.price - risk",
                  "target": "entry.price + tp_r * risk"
                }
              },
              {
                "id": "notify_entry",
                "kind": "call",
                "tool": "tg.send",
                "try": true,
                "input": { "text": { "cel": "'Entered SOL @ ' + string(entry.price)" }, "severity": "info" }
              },
              {
                "id": "place_stop",
                "kind": "call",
                "title": "Place venue stop",
                "tool": "main.trade",
                "input": {
                  "spot": {
                    "assets": { "cel": "pair" },
                    "side": "sell",
                    "type": "stop_loss",
                    "qty": { "cel": "entry.qty" },
                    "trigger_price": { "cel": "stop" }
                  }
                },
                "as": "stop_ord"
              },
              {
                "id": "exits",
                "kind": "race",
                "title": "Protection & exits",
                "children": [
                  {
                    "id": "stop_filled",
                    "kind": "wait",
                    "title": "Venue stop filled",
                    "if": "stop_ord.state == 'filled'"
                  },
                  {
                    "id": "target_or_timeout",
                    "kind": "wait",
                    "title": "Target or 4h timeout",
                    "if": "bars.body[0].close >= target || (now - entry.at) >= max_hold_ms"
                  },
                  {
                    "id": "shock_exit",
                    "kind": "wait",
                    "title": "Quote shock",
                    "if": "quotes.body[0].bid <= stop * 0.99"
                  },
                  {
                    "id": "trail_stop",
                    "kind": "watch",
                    "title": "Trail stop after +1R",
                    "on": "bars",
                    "if": "bars.body[0].close >= entry.price + risk",
                    "children": [
                      {
                        "id": "bump_hw",
                        "kind": "set",
                        "values": { "high_water": "max(state.high_water, bars.body[0].close)" }
                      },
                      {
                        "id": "amend_stop",
                        "kind": "call",
                        "tool": "main.amend",
                        "try": true,
                        "input": {
                          "handle": { "cel": "stop_ord.handle" },
                          "trigger_price": { "cel": "max(stop, state.high_water - trail_atr * atr)" }
                        }
                      }
                    ]
                  }
                ]
              },
              {
                "id": "exit_cleanup",
                "kind": "if",
                "if": "stop_ord.state != 'filled'",
                "then": [
                  {
                    "id": "cancel_stop",
                    "kind": "call",
                    "tool": "main.cancel",
                    "try": true,
                    "input": { "handle": { "cel": "stop_ord.handle" } }
                  },
                  {
                    "id": "close_pos",
                    "kind": "call",
                    "tool": "main.close",
                    "retries": 3,
                    "input": { "spot": { "assets": { "cel": "pair" }, "fraction": 1.0 } }
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  }
}
```

---

## 7. Agent-Executable Build Roadmap (Zero `v1` Skeletons)

An agent implementing `agentix: 2` executes these 6 phases strictly in order, **deleting `v1` code rather than wrapping it**:

1. **Phase 1 — `@agentix/spec` Schemas:**
   - Replace `packages/spec/schemas/strategy.schema.json` with the `agentix: 2` schema (`uses`, `inputs`, `rooms`, 5 combinators + 4 leaves).
   - Add canonical output schemas: `composer.order-handle.schema.json`, `composer.amend-result.schema.json`, `composer.cancel-result.schema.json`, `composer.close-result.schema.json`, `composer.try-result.schema.json`, `composer.channel-result.schema.json`, `composer.gather-plan.schema.json`.
   - Rebuild `@agentix/spec` and replace `cases/strategy-*.json` fixtures with `agentix: 2` fixtures.
2. **Phase 2 — `packages/composer` (Rust/WASM):**
   - Replace `connection.rs` → `uses.rs` + `inputs.rs` + `rooms.rs`; replace `block/` + `group/` with the 5 combinators (`line`, `if`, `all`, `race`, `watch`) and 4 leaves (`wait`, `let`, `set`, `call`).
   - Implement lexical scoping (`inputs` → `let`/`as` → `state`), `now` clock dependency extraction, `wait` liveness check, and static `TryResult<T>` / tool schema typing in `formula.rs` + `check.rs`.
   - Implement Phase 1 Cap'n Web Pure Gather Plan (`$ref` pipelining + content-addressed CSE dedup + `.map()` batching + bounded 4-wave cap) and Phase 2 synchronous step/commit/outbox in `cycle.rs`.
   - Update `check.rs` `ProtectionSummary` derivation for `venue`, `venue_and_harness`, `harness_only`, and `none`.
   - Rebuild `composer.wasm`.
3. **Phase 3 — Host Runtime & Door (`host-old/`):**
   - Implement topological Cap'n Web Pure Plan Runner in `host-old/src/reflex/` (resolving `$ref` chains in memory and batching `{ jobs }` per thread).
   - Implement Door Logical Order Handles (`main.trade`, `main.amend` with atomic `cancel+replace` fallback, `main.cancel`, `main.close`) and live-handle updates from `orders.<thread>.{orb}.report`.
   - Implement orb-scoped relative room resolution (`from: "main"` → `orb_id` + thread name) and non-orb thread secrets (`telegram`).
   - Derive Scout's tool surface strictly from `uses` (read/channel only; zero money tools) and validate `scout.ask` replies against `input.output_schema`.
4. **Phase 4 — Templates & Replay/Backtest:**
   - Rewrite `templates/sol-pullback.json`, `templates/sol-mtf-reclaim.json`, and `templates/sol-smc-sweep.json` directly into `agentix: 2` (delete `v1` format completely).
   - Verify Studio backtesting (`in_test: "skip"` → `skipped_in_test` `TryResult`, `in_test: "block"` on live-only quotes) and replay determinism.
5. **Phase 5 — Strategy Studio UI (`app/`):**
   - Update `app/src/components/strategy-builder/` to render the 9 fractal primitives (`uses`/`inputs`/`rooms` inspector + `line`/`if`/`all`/`race`/`watch` + `wait`/`let`/`set`/`call` canvas nodes) driven directly by tool JSON Schemas.
6. **Phase 6 — End-to-End Proof:**
   - Full `packages/spec`, `packages/composer` (`cargo test`), `host-old` (`check` + unit + e2e), and `app` (`check` + unit + `build`) suites green with zero `v1` code remaining.
