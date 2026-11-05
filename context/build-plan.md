# Build plan: bring the code to the specs (from 2026-11-02)

This replaces `open-issues.md`. The answers to those issues now live in the specs. This file is
only the order of work and its status, and it is deleted once every line is done.

## How each step is done

1. **Failing tests first.** Each rule the step adds gets a test that fails on the code before it.
2. **Prove the test guards it.** Remove the rule, and its test must fail.
3. **Change behind the existing seam.** The old functions keep their names while their insides
   change, so the 403 tests keep guarding everything else (Fowler's "branch by abstraction").
4. **Ratchet the old style down.** A test counts `as` casts and spelled-out state lists, and the
   count may never rise. Each step replaces the casts in the code it touches.
5. **Everything green:** tests, `tsc`, `state:check`, `docs:check`.
6. **Flip the docs:** the spec's "not built" note becomes "built".
7. **One commit per step.**
8. **It lands in the new layout.** The files a step rebuilds move from `host-old/` into `packages/` and
   `host/`, as `packages/README.md` lays out. `host-old/` is deleted when it is empty.

## The order, from the root up

```
S   spikes      CEL in WebAssembly · a WebAssembly binding · the router's push · a year in one sandbox
L0  ground      units and ids · one writer per table · named predicates · fail points
L1  mechanisms  kill switch · books and the one engine · the bus and its modules · valuation · capabilities
L2  processes   the door's checks · statement and reconciliation · the reflex · the engine as a venue · compliance officer
L3  edges       MCP gateway · secrets · agx test
L4  flows       07 deployments · 08 truthful views · the shadow
L5  proof       the deterministic simulator, then the Effect decision
```

### Orders considered, and why this one

| Option | What it costs |
|---|---|
| Spikes last | the reflex, the bus and the engine get built on four guesses: a CEL build, a binding, push into a worker, the speed of a test. **Rejected**: each spike is small and decides a shape |
| Books after valuation | the USD limits get written on today's position maths, then rewritten when the books land. **Rejected** |
| Kills after books | the suspense freeze gets raised through today's halts, then moved. **Rejected** |
| Statement before books | there is nothing to reconcile the statement against. **Rejected** |
| The reflex before the bus | the reflex is fed by timers, then rewired to subscriptions. **Rejected** |
| The engine before decide and apply are shared | the studio's copy of the fills and the pair-busy check gets ported, then deleted. **Rejected** |
| Kills before types | fine: types reach only 20 money sites, so redoing them is cheap. But putting types first means every new mechanism starts typed. **Types first** |
| Simulator first | mechanisms are still changing shape, so it would churn. **After L2**, when their shapes are fixed |
| Big rewrite | everything breaks at once, with no tests guarding it. **Rejected**: one step at a time, always green |

## Steps

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| S1 | **CEL in WebAssembly, with a type checker**: pick the build; check a probe and an entry against their kinds; evaluate a probe over a year of 1m bars in workerd and in Bun | scratch only | — | one build chosen, with its checker, its speed and the same answers in both runtimes written down; the roadmap's open question 4 closed |
| S2 | **A WebAssembly module handed to a module's impl** as a scoped binding in workerd | scratch only | — | it works, or the other way in is written down; open question 5 closed |
| S3 | **The router pushes into a worker**: a handler called per message at bar rates, and request and reply carrying an MCP call | scratch only | — | the rate and the cost per message written down |
| S4 | **A year in one sandbox**: a stand-in reflex and fill loop over a year of 1m bars, in lockstep | scratch only | — | the time written down; the docs' "seconds" proven or corrected |
| 0.1 | **Money carries its asset**: one `Money` type whose arithmetic refuses two assets. Asset ids `type:address`. Branded ids for orb, sector, mission and action | the 20 money sites; `journal`, `door`, `positions`, `trading` | adding two assets throws; an orb id isn't accepted as a mission id (a type test) | every amount in the host is a `Money` |
| 0.2 | **Action ids of 32 characters or fewer** | `door.mint` | an id is at most 32 characters, from a fixed alphabet | — |
| 0.3 | **One writer per table**: a test that maps each table to the one module allowed to write it. The studio stops writing tables: a test is a calculation that saves only its report | `studio.ts` and other cross-writers | the ownership test fails on the code as it stands; a test that leaves any row besides its report fails | the test passes, and the studio opens no second database |
| 0.4 | **Named predicates**: `inFlight` and the rest, written once; a spelled-out state list anywhere else fails the ratchet | 8 places | the ratchet | — |
| 0.5 | **Fail points**: named spots in the code a test can switch on to crash, delay or error (as TiKV does) | infrastructure | a crash between a threshold's two halts (the gap left from Flow 05) | the two changes untested so far get tests |
| 1.1 | **The kill switch**: a registry of reasons, three levels and six scopes, with the door asking one function. It replaces the nine halt keys | 7 source files, about 20 test assertions | each rule on the spec page, and every level against every action | the kill switch page reads "built" |
| 1.2 | **The books and the one engine**: double-entry postings per orb, a trading account per coin, and suspense; decide and apply as plain functions, with money in whole numbers, that run in Bun and in workerd. Positions and balances are read from the books. The studio's copy of the fills and the pair-busy check goes | `positions`, `trading`, `door`, `reflex`, `scout`, `studio` | an entry that doesn't balance is refused; a position read from the books equals the old sum of fills, across the fuzzer; the studio and the door refuse the same trades | the fuzzer's S1–S13 still hold |
| 1.3 | **The bus and its modules**: the router (publish, request and reply, latest value, a durable log in SQLite; one WebSocket per sandbox, from S3); one wrapped binding per permission in place of `HOST`; push into handlers; then each poller becomes a subscriber: the reflex, managers, reconciliation, the sweep, the app stream. Decisions cite a fingerprint, and the `tape` table goes | `sandbox/bindings`, `host.ts` readBars, `tape.ts`, `reflex.ts`, `managers.ts`, the sweep | a thread can't publish outside its subjects or for another orb; a missed `seq` is said out loud; a decision cites a fingerprint; no bars are stored | the bus page reads "built"; no timer re-reads bars |
| 1.4 | **Valuation**: any `Money` to USD as of a time, from your price source, refusing when the price is old | new; used by the door and views | no price means refusal; a USDC that slips changes the USD value | — |
| 1.5 | **Capabilities and instruments**: the manifest's `capabilities` parsed; `instruments://` read | `manifest.ts`, paper threads, fault threads | an undeclared order type or side is refused; a size off the lot step is rounded or refused | the install view shows the `account` sentence |
| 2.1 | **The door's checks before a trade, in USD**: limits, instruments, your long-or-short mandate, and threshold blocks evaluated with the reflex binary | `door.ts` | the $100 limit stops a 5 ETH trade; a short is refused without both keys | fix 2 closed |
| 2.2 | **The statement and reconciliation's code half**: paper threads answer `statement://orb`; match, suspense, freeze; reduce-only closes capped by the venue's position | `reconcile.ts` replaced; paper and fault threads | an exit on a position the venue already closed sends nothing; a waiting stop no longer blinds the check | fixes 1 and 5 closed |
| 2.3 | **The reflex** (S2: the strategy's worker imports cel_wasm and hands it to its impl on first use): one Go program, cel-go and the indicators, compiled to WebAssembly (as in S1; seeded in `packages/tradespace/src/strategy/reflex/cel_wasm`), in the strategy's sandbox; whole numbers next to prices handled (roadmap open question 4); blocks as CEL expressions, checked at save against their kind (types, no look-ahead, needs and warm-up read from them, bounded cost); the indicator library; the fixed order probe, condition, entry, auto exit, threshold; a stored marker so every closed bar runs in order; same-bar batches; missions pinned to their version. Today's JS blocks are converted | a new Rust crate; `blocks/`, `reflex.ts`, `studio.ts`, migrations | a block that reads past the close is refused at save; a late timer skips no bar; two strategies on one bar resolve to the earlier signal; a short signal opens a short where allowed; the old JS blocks and their expressions fire on the same bars | fixes 4, 6, 7, 8 and 9 closed |
| 2.4 | **The engine as a venue**: `agentix:trade` with `trade-impl` (to the door) and `backtest-impl` (fills); a test as the whole deployment, in one sandbox, in lockstep: needs, disarming with `pass` or `block`, recorded model answers, starting balances, the stop first inside one bar, the report's fidelity gaps; sweeps; the reflex scans ahead to the next firing, as in S4. **Costs are the test's own settings:** fee, slippage, delay and volume cap, each one value or a range (the reflex runs once, the fills are priced per combination); a cost left unset takes a default named in the report, from your account's fee rate in the statement, your measured fills, or a fixed default listed as a gap. `backtest` comes out of the thread manifest and out of paper-dex's and fault-dex's `agx.json` | `strategy/studio`, `strategy/deployments`, `threads/manifest`, `threads/paper-dex/agx.json`, the fault threads | a test refuses what the door refuses; a disarmed `pass` gate is listed as a gap; the same test gives the same hash; an unset cost is named as a default; a range gives one result per combination, with the same trades in each | the strategies page's "not built" note shrinks to the shadow |
| 2.5 | **The compliance officer**: investigates suspense, proposes entries; code verifies; you approve above a size; the daily close | `agents/` | a proposal that doesn't balance is refused; the agent can't lift a kill | the reconciliation page reads "built" |
| 3.1 | **The MCP gateway**: one endpoint for the tradespace, MCP riding the bus, and the door's commands; `read:orb` for extensions | `api/` | an outside MCP client reads but can't trade except through the door | — |
| 3.2 | **Secrets**: an encrypted store; a panel can write one, nothing can read it back | `sandbox/` | a secret never appears in a response, a log or the journal | — |
| 3.3 | **`agx test`**: the conformance kit, run on the paper and fault threads | new package | each capability's tests | paper threads pass |
| 4.1 | **Flow 07**: deployments with their needs matched, values fitted and approved, paused and wound down, as a strategy scope on the kill switch; a template states its own values and fitting fills only what it leaves out, from the scout when on and from you otherwise; a trade you ask for is a one-trade deployment, and `POST /missions` goes | `api/`, `scout.ts`, `commands.ts`; the 18 tests that start missions through `POST /missions` | a trade without a deployment is refused; a need nothing meets is refused by name; a one-trade deployment winds down when its mission closes | roadmap |
| 4.2 | **Flow 08**: views in USD, with units, `as_of` and coverage, from the books | | | roadmap |
| 4.3 | **The shadow**: each live deployment's test over the bars live saw, compared trade by trade, each difference named from the journal | `strategy/` | a kill, a no-go and a refusal each show as a named difference | the strategies page reads "built" |
| 5.1 | **The simulator**: the whole host on a fake clock and fake venues, driven by a seed | | | thousands of seeds checking S1–S13 |
| 5.2 | **Decide on Effect** from what the simulator finds | | | |

The wallet and transfers wait for the first chain thread.

## Where each open issue went

| Issue | Spec | Step |
|---|---|---|
| Limits in USD | [thread spec](../docs/threads/spec.mdx) | 1.4, 2.1 |
| A waiting stop blinds the check | [reconciliation](../docs/threads/reconciliation.mdx) | 2.2 |
| Signals on the same bar | [agents](../docs/concepts/agents.mdx) | 2.3 |
| Trades the venue makes without us, and the accidental short | reconciliation, thread spec (reduce-only) | 2.2 |
| A manual trade with no strategy | [a trade you ask for](../docs/concepts/strategies.mdx): it is a one-trade deployment, so it always has an exit | 4.1 |
| Exit rules pinned | — | 2.3 |
| One kill switch | [kill switch](../docs/threads/kill-switch.mdx) | 1.1 |
| Balance changes with no trade | reconciliation | 2.2, 2.5 |
| Long and short | thread spec | 1.5, 2.1, 2.3 |
| Rules checked after the fact | — | 2.1, 2.3 |
| Bars skipped | — | 2.3 |
| Storing tape | [the bus](../docs/threads/bus.mdx), thread spec | 1.3 |
| Pollers where data should flow | the bus | 1.3 |
| The studio's own trading copy | [one engine](../docs/concepts/strategies.mdx) | 1.2, 2.4 |
| Transfers and signatures | [wallet](../docs/threads/wallet.mdx) | with the first chain thread |
| Crash testing | — | 0.5, 5.1 |
| Ids too long for Binance | thread spec | 0.2 |
| Connecting to a venue | thread spec: secrets, and the install description | 3.2 |

## Status

| # | State |
|---|---|
| 0.1 | **done.** `Money` and `Amounts` in `src/units/money.ts`; one wire shape, `MoneyWire`; asset names `type:address`; a limit in another asset refuses the trade instead of skipping it. Positions stay plain numbers until the books (1.2) give each one its account. Branded ids come module by module as the ratchet replaces casts, since no bug so far came from swapped ids |
| 0.2 | **done.** Action ids are `act_` and 28 hex characters |
| 0.3 | **done.** `host-old/tests/rules.test.ts` reads each table's owner from the write-ups and fails on any other writer; it failed on 13 writes, 8 of them the studio's. The studio is a calculation over the tape that calls the reflex's own decision functions and writes nothing; its reports are the same as before, to the hash, on six templates. Two writers remain, each named in its owner's write-up until its code moves: the door mints actions, and composition writes boots |
| S1 | **done (2026-11-03).** cel-go v0.33.2, Go 1.27.3 (`GOOS=js`, `-ldflags '-s -w'`): 24 MB, 4.6 MB gzipped, no `wasm-opt` yet. The block kinds are declared in Go, so the indicators run inside the module and nothing crosses to JS per call. cel-go's checker gives types and return types; our walk over its tree refuses look-ahead and non-fixed offsets, and reads the warm-up and inputs (the docs' probe: warm-up 21, from `close`, `high`, `volume`); its estimator gives cost bounds. Ten cases gave the same verdicts in Bun 1.4.3 and workerd. A year of 1m bars (525,580 evaluations of the docs' probe): Bun 0.94 s, workerd 1.35 s, the same 7,127 fires and the same hash in both. Checking one block: about 0.5 ms; loading the module: about 0.1 s. Found: CEL refuses `2 * atr(14)` and `close(0) > 3000` (roadmap open question 4). Rejected: cel-rust (no checker, no cost limits), ferricel (no checker, a fresh instance and JSON per call), wasm-cel (our functions would live in JS, no cost limits, no full tree). Go lives in `/Users/kelvx/Dev/external/go`, only to build |
| S2 | **done (2026-11-03).** A WebAssembly module **can't** be a scoped binding in workerd (1.20260817): a `wasmModule` binding is refused for modules-based workers, and compiling the bytes at run time is refused ("Wasm code generation disallowed by embedder"). What works: the worker lists `cel_wasm.wasm` among its own modules, which the spawner writes into its capnp, and hands the `WebAssembly.Module` to the impl's binding on first use; the scope still comes from `innerBindings`. The impl is an internal extension module with Go's `wasm_exec.js` inside it. First use 0.17 s (starting the 24 MB module once per isolate), then 5 ms a request. Found: Go sets its functions on the isolate's `globalThis`, so the worker sees `celCheck` too. Harmless for cel_wasm's pure functions; an impl holding anything private must never be a Go module that does this |
| S3 | **done (2026-11-03).** A Bun router and a workerd thread worker (1.20260817), on one machine, with bar-sized messages (the bus page's header and a bar). Delivery as an HTTP request per message: 12,600 a second one at a time (74 µs median, 135 µs p99), 22,900 with 16 in flight, 406,000 in batches of 100. Over one WebSocket the router keeps open to the worker: 40 µs a message there and back, 248,000 a second streamed. An MCP `tools/call` as a request on `mcp.paper-dex`, answered on its reply subject: 85 µs median over HTTP, 42 µs over the WebSocket, all 2,000 answers matched. The worker publishing through its `HOST` binding, one awaited call each: 24,000 a second. Nothing lost: the worker saw all 104,500 messages. Bars need tens a second even for a thousand pairs, so any of these is enough; quotes and order books are where it matters. Choice for 1.3: one WebSocket per sandbox, opened by the router, carries deliveries and MCP calls both ways, with an HTTP request per message as the fallback. Measured over localhost TCP; the sandboxes use Unix sockets |
| S4 | **done (2026-11-03).** One workerd sandbox: the router serves a year of 1m bars (525,600, a 25 MB `Float64Array`) as one batch through `HOST`; a spike build of cel_wasm holds them and evaluates by index; a stand-in engine in JS fills at the next open with slippage and fees, money in whole micro-USDC, one mission at a time. The breakout probe and a `close(0) < sma(close, 20, 1)` exit: 4,675 trades. One call into Go per bar (525,580 calls): workerd 5.5 s in all (start 0.15, read 0.06, load 0.05, run 5.2), Bun 3.0 s; the cost is the JS-to-Go call, about 7 µs a bar in workerd. Scanning ahead, where the reflex runs on to the next bar its waiting block fires on, since nothing between can change what the engine holds: 9,351 calls, workerd 1.3 s, Bun 0.9 s, the same 4,675 trades and the same fills hash. workerd and Bun gave identical results both ways. Choice for 2.4: scan ahead. With several pairs it scans to the next firing on any of them; thresholds run on fills, so they wait for the engine |
| 0.4 | **done (2026-11-03).** The ratchet, in `host-old/tests/rules.test.ts`, failed first on 16 spelled-out sets of states in 9 files. Each set is now named once beside its machine (`host-old/src/lifecycle/machines.ts`): `ACTION_FINAL`, `ACTION_IN_FLIGHT`, `ACTION_UNANSWERED`, `ACTION_ASKED_ABOUT`, `MISSION_HOLDING`, `MISSION_CLOSABLE`, `DEPLOYMENT_WATCHED`, `DEPLOYMENT_WINDABLE`, `TEST_CANCELLABLE`, `SANDBOX_STOPPABLE`, `SANDBOX_ENDING`. Where a set follows from the moves, it is read from them (`final`, `into("closing")`), so it can't drift. The kernel gained `final`, `into`, `isOneOf`, `sqlList` and `stateSchema` on machines, and `row`/`rows`, which parse a query's result by a zod schema. The queries the step touched read through `ActionRow`, `MissionRow` and `DeploymentRow` instead of casts. Casts in code (comments and strings don't count): 143 to 136, the ratchet's ceiling. 407 tests pass |
| 0.5 | **done (2026-11-03).** Fail points in the kernel (`fail.ts`), as TiKV's: `failPoint("name")` in the code does nothing unless `AGENTIX_FAIL_POINTS` switches it to `crash` (a real SIGKILL), `error(…)` or `delay(ms)`. The first one, `reflex.threshold.between-halts`, sits between a threshold's two halts. Its test kills the host there: neither halt is on the record, and the next boot writes both and closes the mission. Committing the first halt on its own made it fail, so it guards the one transaction. `committedOn` got its own tests: an entry still resting counts its size less what has filled, a finished one only what it holds, another asset never; counting the whole size made them fail. The permutations page no longer says either is untested |
| 1.1 | **done (2026-11-03).** `host-old/src/trading/kills.ts` replaces `halts.ts` and its nine keys: a registry of eight reasons (who raises each, at which scopes and levels, and who lifts it), three levels, six scopes, kills as `kill` and `kill.lifted` journal entries, and `refusal(level, act, by)`, the door's one question, asked by entry, close, part close and stop alike. A `flatten` threshold is one kill now, so the gap from 0.5 is gone; its fail point moved to the gap left, after the kill and before the closes. The API is `GET /sectors/:id/kills`, `POST /sectors/:id/kill` with a scope and level, and `POST /sectors/:id/lift` by id; thresholds say `reduce` or `flatten`. Migration 0009 rewrites stored effects and refuses to run while an old halt is open. `tests/kills.test.ts` holds each rule on the spec page and every level against every action, through the door on real rows; breaking `flatten` or `freeze` fails two of them each. The state machine and permutations pages now speak in kills. 426 tests pass |
| 1.2 | **done (2026-11-03).** First, the books: `host-old/src/trading/books.ts` and the `postings` table (migration 0010, append-only): every fill is one entry, posted in the same transaction as its journal entry, with the position, the orb's coins as the venue says they moved, the fee, and a trading account per coin; an entry that doesn't balance coin by coin is refused, with nothing written. `positionOf` and reconciliation's expected balances read the books. The fuzzer checks that every mission's position in the books equals the sum of its fills. `pnl`, `external`, `platform` and `suspense` have no entries yet. Then the one engine: `host-old/src/trading/engine.ts`, plain functions with no database, clock or I/O. `decideStart`, `decideEntry`, `decideClose` and `decideStop` take views of an orb and a mission and return a refusal or what to send; `settle` gives a mission's next state from its facts; a book in memory with `apply` holds a run's missions. The door reads its views from the database and writes what the engine decides; `settleMission` uses `settle`; the studio keeps a book and asks the same functions, so its own pair-busy check and mission bookkeeping are gone and its report lists what the engine refused. Tests: the engine's own, and a test refusing a busy pair with the door's words, which fails when the studio checks for itself. Live apply still writes through the database, sharing `settle`. 437 tests |
| 1.3 | **started (2026-11-05).** No stored bars: the `tape` table is gone and decisions cite a fingerprint. The router, with subjects, a SQLite log, latest value, gaps said out loud, request and reply, a bounded queue per subscriber. The clock publishes `bar.<interval>` and `schedule.recheck`; the journal's tail publishes `journal.<sector>.<type>`; the reflex, thresholds, managers and reconciliation subscribe, and the beat is gone: one read per close. The app has `GET /sectors/:id/stream`, and `GET /bus` shows rates and lag. The door's sweep stays on its timer until threads publish order reports. Still to do: one binding per permission, threads publishing under their manifest's subjects, delivery into workers |
| 1.4–5.2 | not started, except 4.1 |
| 4.1 | **started.** Templates state their values; a deployment fills from you, then its template, refuses a missing value by name, and waits in `awaiting_approval` until you approve its `values_hash`. The studio reads its fee and slippage from a `backtest` section in the thread's manifest for now; step 2.4 moves them into the test's settings. Still to build: the scout filling values, pause and wind-down, a trade you ask for, and `POST /missions` going |
