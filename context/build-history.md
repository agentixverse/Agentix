# Build history

**What has been done, and why it was done that way.** What is ahead is in [the build plan](build-plan.md).

Each done step keeps the number it was built under, because docs, code comments and tests cite it. Steps still ahead were renumbered on 2026-11-10, and where this file points at one it uses the new number; [the old numbers are listed at the end](#the-old-step-numbers). Paths and details are as they were when each step was written: `threads/paper-venue` and the three walls, for example, went in 3.1e.

| Section | Holds |
|---|---|
| [Where the rebuild began](#where-the-rebuild-began) | the eleven root causes found in the old app, and the flows set to close them |
| [Spikes](#spikes) to [Panels](#panels) | every done step: what it was, how it was proved, what was built, and where it differed from its plan |
| [The order of work, and what was rejected](#the-order-of-work-and-what-was-rejected) | why the steps came in this order |
| [Issues, and the step that answered each](#issues-and-the-step-that-answered-each) | the first list of issues, and the ones the 2026-11-07 model change closed |
| [Admitted as not done, then done](#admitted-as-not-done-then-done) | gaps that were named and later closed |
| [Why each open item was placed where it was](#why-each-open-item-was-placed-where-it-was) | the reasoning of 2026-11-06 |

## Where the rebuild began

On 2026-10-19 the 18 folder reviews of the old app, about 150 findings, were read together. Most came from eleven causes.

| # | Root cause | Why it mattered |
|---|---|---|
| RC1 | **Nobody checks "are you allowed to do this?" at the moment it's done.** The checks are scattered across routes, tool wrappers and binding constructors, and the function that actually touches money or data trusts whatever IDs it's given. | Users can move their orb into someone else's sector, a worker can sign with another orb's key, the agent can trade on another user's orb. |
| RC2 | **A trade has no permanent identity and no "we don't know yet" state.** | A trade the venue really executed can be recorded as failed, retried as a second trade, or vanish from holdings. |
| RC3 | **The same strategy code means different things in different places.** Measurement runs Python, the live monitor regex-reads the Python text, gates run in a Node VM, replay feeds different facts. | A tested strategy is not the strategy that runs live. That breaks the core promise of the product. |
| RC4 | **The "one supervisor" agent doesn't exist yet.** There is a model call reached from several entry points, each with different admission, cancellation and failure rules, and a "wake" that only writes a log line. | The agent can act on closed missions, lose track of its own runs, and never actually receive a reflex's ping. |
| RC5 | **Lifecycles are status strings that anyone can overwrite, and multi-step operations aren't durable.** | Pausing doesn't work on a fresh install. Undeploys strand live positions. Orb creation leaves half-made records. |
| RC6 | **Things are identified by names, array positions or hashes that skip parts of the data.** | One orb's worker gets reused for another orb. Settings changes are ignored. Versions flip back and forth. Old trades get attached to new folders. |
| RC7 | **The types say one thing and the runtime hands back another.** | Dates arrive as strings, booleans as `1`, Python `False` reads as true, journal events carry the wrong payload. Code that trusts the types breaks. |
| RC8 | **Numbers have no units and times have no single clock.** | USDC and USDT get added together, a paper balance of 1e18 becomes "equity", daily P&L changes with your timezone, and cost basis is wrong. |
| RC9 | **Startup, background jobs and shutdown happen as side effects of importing files.** | Restarting deletes queued work. Work starts before recovery has run. Shutdown doesn't drain. Workers get orphaned. |
| RC10 | **User code isn't actually sandboxed.** | Python probes can read host files, JS runs inside the host process, the VM leaks a host object, and permissionless workers can reach your private network. |
| RC11 | **Things report success they didn't achieve, and the tests are built so they can't notice.** | Notifications say "sent", the seeder says "seeded", reconciliation says "agrees". Hundreds of tests pass while the real migrated schema rejects a pause. |

None of these is fixed by moving folders. Each needed a written rule about what a thing is, who may change it, and what states it can be in. The work was set out as eight flows, each ending in something you can run:

| Flow | What you can see when it is done | Root causes it closes |
|---|---|---|
| **01 Boot** | `bun run dev` starts: migrations verified, recovery pass, readiness endpoint, clean Ctrl-C | RC9, part of RC11 |
| **02 Paper orb** | Create a paper orb + paper-net + paper-dex. Retry-safe. User context never overwritten | RC5 (provisioning), RC6 |
| **03 Sandbox boundary** | Threads run in workerd with scope baked in. No localhost RPC by ID. No outbound by default. Read ≠ sign | RC1, RC10 |
| **04 Operation ledger** | Open/close via the door with operation ids, unknown state, per-position lane, boot recovery | RC2, RC8 (fold) |
| **05 Block runtime + replay-dex** | One TS sniffer block runs over replay-dex history, then over paper-dex live, **unchanged**; regex/VM paths deleted | RC3 |
| **06 Supervisor** | Sniffer pings → DecisionRequest → one supervisor answers → entry block runs → protection block keeps running meanwhile | RC4 |
| **07 Deploy lifecycle** | Deploy, pause, wind-down, undeploy (keep or close), under the state machine | RC5 |
| **08 Truthful views** | Portfolio, P&L and risk with units, `as_of` and coverage. Live stream and replay match | RC7, RC8, RC11 |

Flow 07 is being finished in phase 7 of the plan, and flow 08 is its step 8.1.

**What was kept from the old code,** because the reviews found it right:

| Keep | Why it's right |
|---|---|
| One trade door for agent and reflex | One execution seam is the foundation of RC2 |
| Pending record *before* the venue call | The start of an operation ledger |
| Holdings derived from fills, never from journal prose | Single source of position truth |
| Realized P&L = host closing fill ⨝ venue grade by orb+provider+ref, with explicit "uncounted" | Venue authorship plus completeness |
| `Measure` = available or unavailable(reason), never fake zero | Honesty pattern (RC11) |
| Pure mission-population functions, separate from queue effects | Testable decisions |
| Intent claim via compare-and-set (armed → fired) | Correct race guard for the normal case |
| Tool authorization: withhold undeclared and execution tools from the agent | A good capability filter |
| Canonical measurement refuses a changed tape hash | Evidence integrity |
| Legacy backtest returns honest 503 | Don't fake availability |
| Branded IDs (RegistryRowId / ProviderSlug / AttachmentId) | Compile-time identity separation |
| Discovery: local first, remote failure doesn't break local | Offline-friendly |
| Deterministic paper tape (seeded, fixed anchor) | Reproducible demos and tests |
| Real esbuild + workerd extension bundling | It works; RC1/RC10 only need it scoped |
| Ownership record written after spawn; PID check before kill | Good starting point for RC9 |

## Spikes

Four small trials, each deciding a shape before anything was built on it.

### S1 · CEL in WebAssembly, with a type checker

*Done 2026-11-03.*

**The step.** Pick the build; check a probe and an entry against their kinds; evaluate a probe over a year of 1m bars in workerd and in Bun

**What was built.** cel-go v0.33.2, Go 1.27.3 (`GOOS=js`, `-ldflags '-s -w'`): 24 MB, 4.6 MB gzipped, no `wasm-opt` yet. The block kinds are declared in Go, so the indicators run inside the module and nothing crosses to JS per call. cel-go's checker gives types and return types; our walk over its tree refuses look-ahead and non-fixed offsets, and reads the warm-up and inputs (the docs' probe: warm-up 21, from `close`, `high`, `volume`); its estimator gives cost bounds. Ten cases gave the same verdicts in Bun 1.4.3 and workerd. A year of 1m bars (525,580 evaluations of the docs' probe): Bun 0.94 s, workerd 1.35 s, the same 7,127 fires and the same hash in both. Checking one block: about 0.5 ms; loading the module: about 0.1 s. Found: CEL refuses `2 * atr(14)` and `close(0) > 3000` (roadmap open question 4). Rejected: cel-rust (no checker, no cost limits), ferricel (no checker, a fresh instance and JSON per call), wasm-cel (our functions would live in JS, no cost limits, no full tree). Go lives in `/Users/kelvx/Dev/external/go`, only to build

### S2 · A WebAssembly module handed to a module's impl

*Done 2026-11-03.*

**The step.** As a scoped binding in workerd

**What was built.** A WebAssembly module **can't** be a scoped binding in workerd (1.20260817): a `wasmModule` binding is refused for modules-based workers, and compiling the bytes at run time is refused ("Wasm code generation disallowed by embedder"). What works: the worker lists `cel_wasm.wasm` among its own modules, which the spawner writes into its capnp, and hands the `WebAssembly.Module` to the impl's binding on first use; the scope still comes from `innerBindings`. The impl is an internal extension module with Go's `wasm_exec.js` inside it. First use 0.17 s (starting the 24 MB module once per isolate), then 5 ms a request. Found: Go sets its functions on the isolate's `globalThis`, so the worker sees `celCheck` too. Harmless for cel_wasm's pure functions; an impl holding anything private must never be a Go module that does this

### S3 · The router pushes into a worker

*Done 2026-11-03.*

**The step.** A handler called per message at bar rates, and request and reply carrying an MCP call

**What was built.** A Bun router and a workerd thread worker (1.20260817), on one machine, with bar-sized messages (the bus page's header and a bar). Delivery as an HTTP request per message: 12,600 a second one at a time (74 µs median, 135 µs p99), 22,900 with 16 in flight, 406,000 in batches of 100. Over one WebSocket the router keeps open to the worker: 40 µs a message there and back, 248,000 a second streamed. An MCP `tools/call` as a request on `mcp.paper-dex`, answered on its reply subject: 85 µs median over HTTP, 42 µs over the WebSocket, all 2,000 answers matched. The worker publishing through its `HOST` binding, one awaited call each: 24,000 a second. Nothing lost: the worker saw all 104,500 messages. Bars need tens a second even for a thousand pairs, so any of these is enough; quotes and order books are where it matters. Choice for 1.3: one WebSocket per sandbox, opened by the router, carries deliveries and MCP calls both ways, with an HTTP request per message as the fallback. Measured over localhost TCP; the sandboxes use Unix sockets

### S4 · A year in one sandbox

*Done 2026-11-03.*

**The step.** A stand-in reflex and fill loop over a year of 1m bars, in lockstep

**What was built.** One workerd sandbox: the router serves a year of 1m bars (525,600, a 25 MB `Float64Array`) as one batch through `HOST`; a spike build of cel_wasm holds them and evaluates by index; a stand-in engine in JS fills at the next open with slippage and fees, money in whole micro-USDC, one mission at a time. The breakout probe and a `close(0) < sma(close, 20, 1)` exit: 4,675 trades. One call into Go per bar (525,580 calls): workerd 5.5 s in all (start 0.15, read 0.06, load 0.05, run 5.2), Bun 3.0 s; the cost is the JS-to-Go call, about 7 µs a bar in workerd. Scanning ahead, where the reflex runs on to the next bar its waiting block fires on, since nothing between can change what the engine holds: 9,351 calls, workerd 1.3 s, Bun 0.9 s, the same 4,675 trades and the same fills hash. workerd and Bun gave identical results both ways. Choice for 2.4: scan ahead. With several pairs it scans to the next firing on any of them; thresholds run on fills, so they wait for the engine

## Phase 0 · Foundations

Types, ids, one writer per table, named states, fail points.

### 0.1 · Money carries its asset

*Done.*

**The step.** One `Money` type whose arithmetic refuses two assets. Asset ids `type:address`. Branded ids for orb, sector, mission and action

**Proved by.** Adding two assets throws; an orb id isn't accepted as a mission id (a type test)

**What was built.** `Money` and `Amounts` in `src/units/money.ts`; one wire shape, `MoneyWire`; asset names `type:address`; a limit in another asset refuses the trade instead of skipping it. Positions stay plain numbers until the books (1.2) give each one its account. Branded ids come module by module as the ratchet replaces casts, since no bug so far came from swapped ids

### 0.2 · Action ids of 32 characters or fewer

*Done.*

**Proved by.** An id is at most 32 characters, from a fixed alphabet

**What was built.** Action ids are `act_` and 28 hex characters

### 0.3 · One writer per table

*Done.*

**The step.** A test that maps each table to the one module allowed to write it. The studio stops writing tables: a test is a calculation that saves only its report

**Proved by.** The ownership test fails on the code as it stands; a test that leaves any row besides its report fails

**What was built.** `host-old/tests/rules.test.ts` reads each table's owner from the write-ups and fails on any other writer; it failed on 13 writes, 8 of them the studio's. The studio is a calculation over the tape that calls the reflex's own decision functions and writes nothing; its reports are the same as before, to the hash, on six templates. Two writers remain, each named in its owner's write-up until its code moves: the door mints actions, and composition writes boots

### 0.4 · Named predicates

*Done 2026-11-03.*

**The step.** `inFlight` and the rest, written once; a spelled-out state list anywhere else fails the ratchet

**Proved by.** The ratchet

**What was built.** The ratchet, in `host-old/tests/rules.test.ts`, failed first on 16 spelled-out sets of states in 9 files. Each set is now named once beside its machine (`host-old/src/lifecycle/machines.ts`): `ACTION_FINAL`, `ACTION_IN_FLIGHT`, `ACTION_UNANSWERED`, `ACTION_ASKED_ABOUT`, `MISSION_HOLDING`, `MISSION_CLOSABLE`, `DEPLOYMENT_WATCHED`, `DEPLOYMENT_WINDABLE`, `TEST_CANCELLABLE`, `SANDBOX_STOPPABLE`, `SANDBOX_ENDING`. Where a set follows from the moves, it is read from them (`final`, `into("closing")`), so it can't drift. The kernel gained `final`, `into`, `isOneOf`, `sqlList` and `stateSchema` on machines, and `row`/`rows`, which parse a query's result by a zod schema. The queries the step touched read through `ActionRow`, `MissionRow` and `DeploymentRow` instead of casts. Casts in code (comments and strings don't count): 143 to 136, the ratchet's ceiling. 407 tests pass

### 0.5 · Fail points

*Done 2026-11-03.*

**The step.** Named spots in the code a test can switch on to crash, delay or error (as TiKV does)

**Proved by.** A crash between a threshold's two halts (the gap left from Flow 05)

**What was built.** Fail points in the kernel (`fail.ts`), as TiKV's: `failPoint("name")` in the code does nothing unless `AGENTIX_FAIL_POINTS` switches it to `crash` (a real SIGKILL), `error(…)` or `delay(ms)`. The first one, `reflex.threshold.between-halts`, sits between a threshold's two halts. Its test kills the host there: neither halt is on the record, and the next boot writes both and closes the mission. Committing the first halt on its own made it fail, so it guards the one transaction. `committedOn` got its own tests: an entry still resting counts its size less what has filled, a finished one only what it holds, another asset never; counting the whole size made them fail. The permutations page no longer says either is untested

## Phase 1 · Mechanisms

The kill switch, the books, the bus, valuation, capabilities.

### 1.1 · The kill switch

*Done 2026-11-03.*

**The step.** A registry of reasons, three levels and six scopes, with the door asking one function. It replaces the nine halt keys

**Proved by.** Each rule on the spec page, and every level against every action

**What was built.** `host-old/src/trading/kills.ts` replaces `halts.ts` and its nine keys: a registry of eight reasons (who raises each, at which scopes and levels, and who lifts it), three levels, six scopes, kills as `kill` and `kill.lifted` journal entries, and `refusal(level, act, by)`, the door's one question, asked by entry, close, part close and stop alike. A `flatten` threshold is one kill now, so the gap from 0.5 is gone; its fail point moved to the gap left, after the kill and before the closes. The API is `GET /sectors/:id/kills`, `POST /sectors/:id/kill` with a scope and level, and `POST /sectors/:id/lift` by id; thresholds say `reduce` or `flatten`. Migration 0009 rewrites stored effects and refuses to run while an old halt is open. `tests/kills.test.ts` holds each rule on the spec page and every level against every action, through the door on real rows; breaking `flatten` or `freeze` fails two of them each. The state machine and permutations pages now speak in kills. 426 tests pass

### 1.2 · The books and the one engine

*Done 2026-11-03.*

**The step.** Double-entry postings per orb, a trading account per coin, and suspense; decide and apply as plain functions, with money in whole numbers, that run in Bun and in workerd. Positions and balances are read from the books. The studio's copy of the fills and the pair-busy check goes

**Proved by.** An entry that doesn't balance is refused; a position read from the books equals the old sum of fills, across the fuzzer; the studio and the door refuse the same trades

**What was built.** First, the books: `host-old/src/trading/books.ts` and the `postings` table (migration 0010, append-only): every fill is one entry, posted in the same transaction as its journal entry, with the position, the orb's coins as the venue says they moved, the fee, and a trading account per coin; an entry that doesn't balance coin by coin is refused, with nothing written. `positionOf` and reconciliation's expected balances read the books. The fuzzer checks that every mission's position in the books equals the sum of its fills. `pnl`, `external`, `platform` and `suspense` have no entries yet. Then the one engine: `host-old/src/trading/engine.ts`, plain functions with no database, clock or I/O. `decideStart`, `decideEntry`, `decideClose` and `decideStop` take views of an orb and a mission and return a refusal or what to send; `settle` gives a mission's next state from its facts; a book in memory with `apply` holds a run's missions. The door reads its views from the database and writes what the engine decides; `settleMission` uses `settle`; the studio keeps a book and asks the same functions, so its own pair-busy check and mission bookkeeping are gone and its report lists what the engine refused. Tests: the engine's own, and a test refusing a busy pair with the door's words, which fails when the studio checks for itself. Live apply still writes through the database, sharing `settle`. 437 tests

### 1.3 · The bus and its modules

*Done 2026-11-05.*

**The step.** The router (publish, request and reply, latest value, a durable log in SQLite); one wrapped binding per permission in place of `HOST`; push into handlers; then each poller becomes a subscriber: the reflex, managers, reconciliation, the sweep, the app stream. Decisions cite a fingerprint, and the `tape` table goes

**Proved by.** A thread can't publish outside its subjects or for another orb; a missed `seq` is said out loud; a decision cites a fingerprint; no bars are stored

**What was built.** No stored bars: the `tape` table is gone and decisions cite a fingerprint. The router (`infrastructure/bus.ts`): subjects, a SQLite log, latest value, gaps said out loud, request and reply, a bounded queue per subscriber. The clock publishes `bar.<interval>` and `schedule.recheck`; the journal's tail publishes `journal.<sector>.<type>`; the reflex, thresholds, managers and reconciliation subscribe, and the beat is gone: one read per close. `env.storage`, `env.fills` and `env.bus` replace `HOST`, as workerd extensions wrapping the way back. A thread can't publish outside its manifest's subjects or for another orb; what it subscribes to reaches its worker; a pushed bar moves the reflex before the clock, and a pushed report settles an action with no reply and no sweep. The app has `GET /sectors/:id/stream`; `GET /bus` shows rates and lag.

- **Not done as first written:** the one WebSocket per sandbox: delivery is one HTTP request per message, which S3 measured at 12,600 a second, and a WebSocket needs a wrapper around every thread's entry; it waits until rates need it. MCP riding the bus moved to 3.1. The sweep keeps its timer, as the fallback the bus page describes. The log is never trimmed. 457 tests pass

### 1.4 · Valuation

*Done 2026-11-05.*

**The step.** Any `Money` to USD as of a time, from your price source, refusing when the price is old

**Proved by.** No price means refusal; a USDC that slips changes the USD value

**What was built.** `host-old/src/trading/valuation.ts`: exact whole-number sums, rounding away from zero so a value never understates a limit. A price is a quote against USD: a thread serves `market://{asset}/fiat:usd/quote`, valued at the middle, and says `quote` in `implements`; you choose it with `PUT /price_source` (`users.price_source`, migration 0013). A paper sector uses the one simulated thread that serves quotes, found from the manifest, so the host names no thread; two of them refuse. Refused: none chosen, source down, wrong shape, zero, older than 60 s, or over 5 s after the time asked about. `POST /sectors/:id/value` shows it. Not done here: chaining through another pair (a source quotes each asset in USD, so ETH/BTC needs no chain in the host), and the door and views using it (2.1)

### 1.4b · Every call to a thread rides the bus

*Done 2026-11-05.*

**What was built.** One flow: `sandboxes.call` is now a request on `mcp.<thread>.<orb>.<release>`, answered by that worker's subscriber over its socket; every caller moved with it, and calls show in `GET /bus`. A request carries a deadline. A subscriber hands a call off rather than awaiting it, so a slow call holds up nothing. Inboxes keep no seq or count. A manifest can't name `mcp` or `_inbox`, or begin a subject with `*`. A quote's shape is written in the spec. Module bindings (`env.storage`, `env.fills`) stay calls, because an impl implies a spec; the door's sweep keeps its timer until threads publish reports

### 1.4c · The spec fits venues beyond spot

*Done 2026-11-05, docs only.*

**What was built.** The spec fits venues beyond spot: a `pair` is one thing you can trade, named by its thread in CCXT's form and described by `instruments://`, so perps, futures, options, pools and outcomes need no new key and spot names don't change. Written: `…/depth`, `…/mark`, `…/funding`, `?size=`, `closed`, `data://{topic}`, `status://action/{id}`. The four things left open are closed in 1.4d

### 1.4d · What real venues changed in the spec

*Done 2026-11-05.*

**What was built.** Valuation accepts a closed quote however old and marks it `closed`. A USD limit measures the most a trade can lose; for an option, the premium when bought and notional when sold. CCXT's manual confirms the option name form. Real responses from Binance, Kraken, Coinbase, Deribit, Uniswap (QuoterV2), Polymarket, Yahoo and Hacker News, translated in `tests/venue-shapes.test.ts` and read by `threads/market.ts`, changed the spec: `price_asset`, `contract_asset`, funding's `interval_ms`, and `as_of` for a venue that gives no time. Still only a translation test, with no running perp, option or pool thread: `agx test` (3.3) and the first such thread will show the rest. A closed market was computed from Yahoo's hours, not seen live

### 1.5 · Capabilities and instruments

*Done 2026-11-05.*

**The step.** The manifest's `capabilities` parsed; `instruments://` read, with each pair's `kind`, `settle`, `qty_asset` and `contract_size`

**Proved by.** An undeclared order type or side is refused; a size off the lot step is rounded or refused; each row of the spec's valid and refused threads, read from the page; each change in "what counts as asking for more"

**What was built.** `capabilities` replaces `implements`, `tape` and `contributes.actions`; `actions:trade` is gone and `permissions` is a closed list. `threads/manifest.ts` holds every rule in the spec's tables, and `tests/capabilities.test.ts` reads the valid threads, refused threads and update table from the page. Releases stored earlier keep their hash and read through `parseStored`. Before each entry the door reads `instruments://{pair}`, added because a venue with thousands of pairs shouldn't send them all: unknown pair, undeclared kind, unshortable pair, wrong asset and below the minimum are refused, sizes round down to the lot step (`trading/instruments.ts`), and undeclared sides and order types are refused. A close is never asked. A stop goes on the tick, on the side that triggers sooner, and still goes if the venue can't answer. `GET /threads` shows `account` and `capabilities`. Not here: `min_notional`, which needs a price (2.1); the app has no install screen yet; `agx test` (3.3). A test still doesn't apply instruments, since it decides in the engine: 2.4

## Phase 2 · Trading

The door's checks, the paper venue, reconciliation, the reflex, the engine, broadcasting.

### 2.1 · The door's checks before a trade, in USD

*Done 2026-11-05.*

**The step.** Limits, instruments, no new entry on a closed quote or past an expiry, each trade measured as the spec's table says, your long-or-short mandate, and threshold blocks evaluated with the reflex binary

**Proved by.** The $100 limit stops a 5 ETH trade; a short is refused without both keys

**What was built.** A limit in `fiat:usd` measures any trade: `atRisk` in `trading/instruments.ts` follows the spec's table, and `tests/limits.test.ts` reads its rows from the page. Prices are read before the door's transaction and quantities inside it, so twenty at once can't pass a limit. An entry is measured 1% high. `allow_short` on the sector is your key. `prepare` in `trading.ts` is the door's whole question, and the reflex's pre-check calls it too. Refused before a trade: a closed market, a past expiry, under `min_notional`, a thread that declares quotes and can't give one. **Thresholds run the block runner the reflex uses today, not the binary: blocks stay JavaScript until 2.3 converts them, and the door moves with it.** They read the facts as if the trade had opened, and the facts are re-confirmed at commit. Not here: a fill's USD value isn't stored, since its price and time can give it when a view needs it (8.1); a test can't price a USD limit, so it refuses: 2.4; tradespace-wide limits and the reserve floor; a limit in another asset is still refused rather than converted; an option's or outcome's price is the venue's own, since no price source has one

### 2.1b · The paper venue

*Done 2026-11-06.*

**The step.** A real thread on a paper orb, its reads real and its execution simulated: `paper-venue` in its own sandbox per orb; `read:orb`; the three walls; `starting` balances; balance checks and holds; market, limit and stop fills, in plain functions (`threads/paper-venue/logic/fill.js`) that 2.4 also uses; waking on a call, a timer or a restart and replaying from `checked_to`, then stopping; `paper-dex` cut to prices; `paper-net` loses its statement. Spot only. Every rule in the page's "what changes" table

**Proved by.** A paper orb on a real-shaped fixture thread never receives a `tools/call`, even with the door's route broken; an order you can't pay for is rejected; a fee in the received coin shows in a close; a stop fires across a restart, and a spike between two wakes still fires it

**What was built.** [The paper venue](../docs/reference/threads/paper-venue.mdx): `threads/paper-venue` (account in its own storage, `fill.js`, wake and replay, `statement://orb`), `threads/paper.ts` (who answers), the second wall in `sandboxes.answer`, `read:orb`, `orbs.paper` (migration 0014), `POST /orbs/:id/deposit`. `paper-dex` and `paper-net` are prices only, and `fault-net` is the fixture network for threads that answer themselves. A fee in the coin bought nets off the position. Each rule's test was seen to fail on its own break. Open: drills and reading the statement (2.2); no real thread can run until outbound and secrets exist, so the walls are proved on a real-shaped fixture; 3.2 must give paper orbs an empty `secrets` and a refusing `wallet`

### 2.2 · The statement and reconciliation's code half

*Done 2026-11-06.*

**The step.** The paper venue and fault threads answer `statement://orb`; drills; match, suspense, freeze; reduce-only closes capped by the venue's position

**Proved by.** An exit on a position the venue already closed sends nothing; a waiting stop no longer blinds the check

**What was built.** `reflex/reconcile.ts` is replaced: `sandboxes.statementOf`, the first statement opens the books, lines without an action post to `external` or `platform`, differences post to `suspense` and raise a kill that lifts when it clears, `position_disputed`, `foreign_position` and `no_statement` kills, `orbs.statement_next` and `outside_care` (migration 0015). A stop waiting at the venue no longer blinds the check. Closes are capped by what the venue holds and floored to the lot; a remainder is `position.dust`. Six drills on the paper venue, journaled. Open: dust in USD and approving by size (2.5); taking a foreign position into a trade; three missed reads before unverified is my number

### 2.2b · When a thread can't answer

*Done 2026-11-06.*

**The step.** The error `kind`s (`rate_limited`, `unauthorized`, `venue_down`, `refused`) and what each does; one gate per thread, with closes first; `failed`, not `unknown`, on a send a thread promises never left; what may stop the host: nothing from outside, and a bug of our own always; a `rate_limit` drill; a fixture thread that answers with every `kind` and with garbage

**Proved by.** A rate limit raises no kill and misses no statement; a close goes while the gate is shut and an entry doesn't; garbage from any thread at any read leaves the host up; a shut gate past 5 minutes goes unverified; a broken rule of our own stops the host

**What was built.** `ThreadSaysNo` and one gate per thread in `sandboxes.call`, with `urgent` reads for what a close needs; a send a thread says never left ends `failed`; `login_refused`; replies parsed before anything reads them; a statement the record can't hold counts as none. `BrokenRule` in the kernel, of which `IllegalMove` is one: every part's catch asks `stopIfBroken`, and the host stops and exits 1. A `rate_limit` drill; `kinds-net` and `garbage-net` fixtures. Its numbers are mine: 5 minutes at most, and 1 second doubling to 60 when the venue gives no wait. Open: an orb with an action stuck `unknown` skips reconciliation, as it did before; `agx test` (3.3) doesn't exist yet

### 2.3 · The reflex

*Done 2026-11-06.*

**The step.** (S2: the strategy's worker imports cel_wasm and hands it to its impl on first use): one Go program, cel-go and the indicators, compiled to WebAssembly (as in S1; seeded in `packages/tradespace/src/strategy/reflex/cel_wasm`), in the strategy's sandbox; whole numbers next to prices handled (roadmap open question 4); blocks as CEL expressions, checked at save against their kind (types, no look-ahead, needs and warm-up read from them, bounded cost); the indicator library; the fixed order probe, condition, entry, auto exit, threshold; a stored marker so every closed bar runs in order; same-bar batches; missions pinned to their version. Today's JS blocks are converted

**Proved by.** A block that reads past the close is refused at save; a late timer skips no bar; two strategies on one bar resolve to the earlier signal; a short signal opens a short where allowed; the old JS blocks and their expressions fire on the same bars

**What was built.** Blocks are CEL expressions, run by `cel_wasm` in its own workerd sandbox (`reflex/blocks.ts`), and checked at save. Go: every kind sees only what it is given; `ema` and `rsi`; a whole number next to anything not whole is rewritten as a decimal before the type check, since overloading CEL's operators fails at run time ("singleton function incompatible"). `deployments.last_bar`: every closed bar runs in order, across a restart. One orb and pair runs one deployment at a time, lowest id first. Entry: side, stop and target read from the bars; `missions.version_id` pins exits (migration 0016). 300 bars are still read to see staleness, and a block is handed exactly its warm-up.

- **Differs from the plan:** one reflex sandbox for all strategies, not one each; JS blocks already stored aren't converted, and run as unknown. Open: an auto exit moving a stop; `needs`, `inputs` and data subjects; a test simulating stops and targets; a threshold's money as plain numbers, which loses precision in wei (roadmap 3)

### 2.4 · The engine as a venue

*Done 2026-11-06.*

**The step.** `agentix:trade` with `trade-impl` (to the door) and `backtest-impl` (fills); a test as the whole deployment, in one sandbox, in lockstep: needs, disarming with `pass` or `block`, recorded model answers, starting balances, the stop first inside one bar, the report's fidelity gaps; sweeps; the reflex scans ahead to the next firing, as in S4. **Costs are the test's own settings:** fee, slippage, delay and volume cap, each one value or a range (the reflex runs once, the fills are priced per combination); a cost left unset takes a default named in the report, from your account's fee rate in the statement, your measured fills, or a fixed default listed as a gap. `backtest` comes out of the thread manifest and out of paper-dex's and fault-dex's `agx.json`

**Proved by.** A test refuses what the door refuses; a disarmed `pass` gate is listed as a gap; the same test gives the same hash; an unset cost is named as a default; a range gives one result per combination, with the same trades in each

**What was built.** `reflex/studio.ts` rewritten. cel_wasm holds a run's bars once and answers a block over all of them (`scan.go`), which is simpler than scanning ahead (S4) and does the same job: the blocks answer once, and the engine runs per combination of costs. Fills use the paper venue's `fill.js`. `backtest` is gone from manifests. Report: `costs`, `cost_sources`, `results`, `stops_guessed`, `sweep`, `fidelity_gaps`. A year of 1m bars with 44,300 fills: about 6.4 s through the bus.

- **Differs from the plan:** `agentix:trade` isn't a module and the engine runs in the host, with only the reflex in the sandbox; a sweep swaps a block's text, since templates have no parameters; slippage and delay from your fills, smaller bars, several pairs and `needs` aren't built; `live_only` on a block stands in for `needs` until they are

### 2.4b · One way of trading, for live and for a test

*Done 2026-11-06.*

**The step.** One bar step (`reflex/step.ts`) with two answerers, `trade-impl` to the door and `backtest-impl` to the engine; one door question over what the host has read; one table of what can be simulated, used by the engine and the paper venue, so a test refuses a short, a perp and a pool; a test in its own sandbox, with no bindings, handed its history in one batch; `needs` read from the blocks (bars of other intervals, `data()`, `quote()`), with one match at deploy and in a test, replacing `live_only`; sweeps over named `values`, replacing `variants`; a USD limit priced from your source's history; slippage and delay measured from live fills; a stop that arrives after a late fill is armed on that fill

**Proved by.** The same table of refusals runs against the door and a test, and each stops at the same step; a test and a paper orb on the same bars give the same trades and prices; a late fill still gets its stop; a block reading what a test can't give is disarmed as its need says, and a need with no `in_test` refuses the test; a test can't hold up the host

**What was built.** `reflex/step.ts` is one bar step for live and a test; `reflex/backtest-impl.ts` runs in a sandbox of its own with no bindings, and the host hands it a batch from `prepareBatch`. `doorQuestion` in `trading/instruments.ts` is the door's question in one order; `tests/parity.test.ts` runs 14 refusals through a real door and a real test, each with the same words. `cantSimulate` in `fill.js` is one table for the engine and the paper venue. `needs` are read from blocks (`reflex/needs.ts`), `live_only` and `variants` are gone, and a sweep ranges over named `values`, which a deployment also fills and approves. A USD limit is priced from your source's history; slippage and delay come from at least 30 live entries.

- **The stop bug:** an entry whose fill came after the door's call returned never got its stop. It is now armed on the fill, and each bar checks.
- **Differs from the plan:** no smaller bars, because a stop inside a bar always comes before an exit at the close, so nothing was a guess; `agentix:data` is a batch, not a binding.
- **Measured:** a year with 44,300 fills 7 to 9 s, up from 6.4 s; the host's longest pause in a year with about 50,000 fills under half a second, and with 350,000 about 3 s, from storing the report. 39 rules were broken on purpose; 6 weren't caught at first, so tests were added until all were. Test runs now remove their own temp folders (`tests/fixtures/tmp.ts`), after about 20 GB of them filled the disk.
- **Moved:** margin to 3.2b; strategy-level thresholds and thread blocks to phase 7; smaller bars to whichever step lets a target rest

### 2.5 · The compliance officer, and what needs you

*Done 2026-11-06.*

**The step.** An issue per kill standing, so anything that blocks trading reaches you with or without an agent; the officer investigates suspense and proposes entries; code verifies; you approve above a size; the daily close

**Proved by.** A proposal that doesn't balance is refused; the agent can't lift a kill

**What was built.** `reflex/adjustments.ts` owns `issues` and `adjustments`; `agents/compliance.ts` is the officer, with a conversation per issue. An issue is a kill standing, so a block reaches you with no model. Code builds each entry from what the agent names and checks it; approving is a button, checked again. `auto_approve_usd` and `dust_usd` are sector policy, unset by default. Fills are screened by code against your source, using the sector's bands. The day's close is written by code.

- **Differs from the plan:** a cited line may already be posted, since that is usually why it can't explain the whole difference: what is refused is citing it twice; the officer writes no note on the day's close.
- **Fixed nearby:** managers' wake list still said `halt`, so a kill never woke them.
- **Moved:** the screen to 9.2, which also holds reminders in the app

### 2.6 · Threads broadcast, agents listen

*Done 2026-11-06.*

**The step.** The spec first, then threads publish what the spec names (`market.*`, `orders.<orb>.report`, `statement.<orb>`, `data.*`): a venue that pushes at once, and any other when it hears the clock. The host publishes `wanted.<thread>`, so a thread knows which pairs to broadcast, and never polls. Reconciliation listens to `statement.<orb>` and compares, as arithmetic in code, and its `reconcile.*` entries wake the compliance officer. The reflex warms up from history once, then consumes bars and data, re-reading only across a sequence gap. Silence past the spec's "expected by" raises `no_statement`. One agent runner with a role definition (what it listens to, its tools, its scope) replaces the separate wake loops; the scout stays a question with a deadline. The officer reviews fills in batches and differences at once, and one model budget per role caps it. **Removed:** `read_statement`, `read_thread`, `read_journal`, `WAKES`, `INVESTIGATES`, the fill and fee bands, `MOST_REFUSED`, `RETRY_FAILED_MS`, host polling and the paper venue's own timer. **Stays:** the door, the books, "can't make up money", the kill rules, the Approve button, issues

**Proved by.** A difference wakes the officer with no code calling it; with no model the block still reaches you; a thread that goes silent is noticed; ten listeners cost one venue read; the officer doesn't wake itself, and a flood stops at its budget

**What was built.** Threads broadcast: a helper (`logic/broadcast.js`) says what a thread would answer, on the clock. The manifest refuses a `statement` or `intervals` that doesn't publish. `reflex/reconcile.ts` listens to `statement.<orb>` and notices silence after three rechecks; a thread that can't answer says why on the same subject. The reflex consumes bars, quotes and data, reading history once to start and across a hole. `wanted.<thread>` tells a thread which pairs. `agents/runner.ts` runs every agent, with one budget per role and one standard `read`; the officer listens, and reviews fills in batches.

- **Removed:** `read_statement`, `read_thread`, `read_journal`, `WAKES`, `INVESTIGATES`, the fill and fee bands, `MOST_REFUSED`, `RETRY_FAILED_MS`, host polling, the paper venue's timer, and `POST`-time reconciling on each fill.
- **Differs from the plan:** a statement read before our newest fill is skipped using `as_of`, which the helper holds to when its read began, so a venue's clock running ahead can't fool it; a thread not using the helper is held to it by `agx test` (3.3); `journal://recent` is one more read the host serves, until 3.1b puts it in the spec.
- **Not here:** the scout has no reads yet (3.1b); live blocks firing on broadcast quotes and data are lightly tested (2.7).
- **Found while building:** a statement repeating its lines would have posted a deposit twice; a wait's end looked like silence

### 2.7 · Prove the broadcast end to end

*Done 2026-11-06.*

**The step.** A live block fires on a broadcast quote and on a broadcast data item, and holds when neither has been heard; two strategies needing the same quote cost one read

**Proved by.** A block that reads a quote fires from the broadcast, with no read of the thread

**What was built.** In `tests/parity.test.ts`, on a new fixture, `quote-dex`: a live block fires on a broadcast quote, and on a data item that only a broadcast carries; with no quote heard it says it can't answer and fires nothing; two strategies don't double the broadcast. A test reads the bus page's subject table and watches each row spoken in a real run, except `orders.<orb>.report`, proven on paper by "a fired stop is broadcast".

- **Found:** nothing publishes or hears `market.<venue>.<pair>.depth`, so its own row now says so: its first listener is a panel, in 13.2. No product code changed, so this step only proved what 2.6 built

## Phase 3 · Threads

Real MCP, the gateway, outside assistants, storage, `agx test`, the first real venue, modes.

### 3.1a · Threads are real MCP servers

*Done 2026-11-06.*

**The step.** `server/discover`, `resources/list`, `resources/read` returning `contents`, the protocol version pinned in one place, and a small helper for authors beside `broadcast.js`; every shipped thread and fixture moves; the host parses one shape

**Proved by.** The official MCP client reads from a thread in a test; a thread answering raw data is refused

**What was built.** `logic/mcp.js` is the author's helper, beside `broadcast.js`: `serve({ name, resources, templates, read, tools, bus })` and `Says`, keeping the transport's header rules. `threads/mcp.ts` is the host's side: one `decode`, called from `sandboxes.call`, so every other caller still sees plain data. All 3 shipped threads and 13 of 14 fixtures moved; only `garbage-net` stays raw, to send rubbish on purpose, now including rubbish in the real shape. `tests/mcp.test.ts` runs the official client, `@modelcontextprotocol/client` 2.4.0 pinned to 2026-07-28, over a thread's real socket.

- **Differs from the plan:** `ping` is gone because 2026-07-28 removed it, so a thread is ready when `server/discover` offers our version; each thread holds its own copy of the helper, since a thread has no bundler, and a test holds them identical; the host's version and the helper's are two parties to one protocol, so a thread on another version doesn't start. 18 rules were broken on purpose; one wasn't caught at first, so a test was added, and one turned out to repeat another, so it was removed.
- **Measured:** the full suite took about 17 minutes on its one run since, up from 12 (10.2).
- **Not here:** the helper declares every tool's input as any object, and `resources/list` isn't compared with what the manifest implies (3.1b, 3.3); the 2025 `initialize` handshake isn't answered, since older clients are 3.1c's, through the gateway

### 3.1b · The gateway, and tools that load themselves

*Done 2026-11-06.*

**The step.** One read function everything calls, moved out of the six files that call threads today; a manifest's `reads` declare extra resource templates, pinned by hash and shown at install; the host generates a typed tool per declared read, by role and orb, and routes each standard read to the thread that declares it; a read nothing declared is refused; the scout gets reads under its deadline, each recorded in what its decision cites; Agentix's own reads, such as the journal, go in the spec; venue text marked as evidence, reply limits and a log of every read move here. `read`, my stopgap, goes. `tools/call` stays money only, and only the door calls it

**Proved by.** A new thread gives an agent a tool with no code; an undeclared read is refused; `tools/call` outside the door's path fails a rules test; a scout's reads appear under its brief hash

**What was built.** `sandboxes.read` is the one read: every caller moved to it, and `call` refuses `resources/read`. `threads/gateway.ts` holds the declared surface, from the spec's table and the manifest's `reads`. `agents/reads.ts` generates one tool per read on the orb with the standard `createTool`, marks answers as evidence, cuts them at 64 KB and writes `agent.read`. `read`, `readTool` and the URL guessing are gone. `balances://orb` is gone too: the statement carries `address` and `simulated`. The scout's tools work with its structured answer, and its brief's hash covers what it read.

- **Differs from the plan:** the check lives in `sandboxes.read`, not a file of its own, since `statementOf` and the binding need it too; one list per orb rather than per role, as you approved; a closed mission's manager keeps its reads and has nothing to act with, where before it had no tools at all. 28 rules were broken on purpose; 3 weren't caught at first, so tests were added until all were.
- **Not here:** the 64 KB is my number (3.4); a tool's input for a thread's own read is plain strings; the `POST /mcp` list (3.1c)

### 3.1c · Outside assistants

*Done 2026-11-06.*

**The step.** The same list over `POST /mcp`, on 2026-07-28, with older clients for reads and tools; `Origin` checked; its own token, which REST refuses; a read budget per thread, spent before the thread is touched; agent rules for what it may raise; `subscriptions/listen` on the bus

**Proved by.** The official client lists and calls through the endpoint; a bad `Origin` gets 403; an agent and a client see the same list for the same role; a client can't use up a venue's rate limit

**What was built.** `POST /mcp` in `api/mcp.ts`, on `createMcpHandler` from the official `@modelcontextprotocol/server` 2.4.0, which runs 2026-07-28, older clients and the listen stream's rules. Ours: `Origin` and `Host`, `mcp.token`, the budget, `raise_kill`, one tool list with `orb` as an argument, resources as `agentix://orb/<n>/<thread>/...`, and what the bus feeds each stream. `readSurface` is the list both an agent and a client wrap. A kill by an assistant is a `finding`, with a new by kind, `assistant`. Listening adds to `wanted.<thread>` and the clock's intervals, and each update carries its body in `_meta`.

- **Differs from the plan:** a slow client is dropped at 1,000 queued updates rather than kept to the newest per URL, since the official server owns the stream and it can reconnect; `Host` is checked as well as `Origin`; any local port counts as this host, which a token still guards.
- **Fixed nearby:** a thread nobody listened to any more kept broadcasting, since `wanted` was only said for threads with listeners. 25 rules were broken on purpose: 20 caught at once, 3 needed tests added, 1 was a repeat of the bus's own and was removed, and flatten has three guards (the tool's arguments, the reason's levels, the rule on agents), so taking away any one still refuses it.
- **Not here:** 60 reads, 8 streams and 1,000 updates are my numbers (3.4); `toolsListChanged`; asking for a trade, closing and arming a stop (phase 7); depth has no subject mapping until it is published (3.4)

### 3.1d · The official MCP server under the thread kit

*Done 2026-11-06, from your question about what we hand-rolled.*

**What was built.** `threads/kit/mcp.ts` puts the official `@modelcontextprotocol/server` under the author's `serve`, so its transport rules are the SDK's, not ours. It and `broadcast.js` are supplied by the sandbox as `agentix:mcp` and `agentix:broadcast`, built once from source, so a release holds only its author's code and the 17 pairs of copies are gone. A thread broadcasts by calling its own read, with no fake request. `api/server.ts` uses `Bun.serve` routes, in place of a hand-built pattern string. `parseStored` no longer rewrites releases from before 1.5, which no real install holds. 15 rules were broken on purpose: 11 caught at once, 2 needed tests added, 1 break had hit the wrong line, and 1, a bad id's 404, only repeats what the lookup already answers.

- **Trade-off:** a release's hash no longer pins the helper, so its bytes move with the host.
- **Spiked, not changed:** workerd's own storage (Durable Objects with SQL): 200 atomic writes in 46 ms, and they survive `kill -9`, but only with workerd's `--experimental` flag, and a read and write with an await between them still lost updates, so it needs its sync transaction. Thread storage stays as it is; decide this before `agentix:store` is built (3.2)

### 3.1e · Paper fakes only the money routes

*Done 2026-11-06, from your question about what paper really needs.*

**The step.** An entry file in front of the real thread answers `trade`, `cancel`, the statement and an action's status, and the paper venue stops being a thread

**Proved by.** A real-shaped thread's order tools are never reached; a thread that broadcasts its statement doesn't reach the record; one account across a network and an extension

**What was built.** On a paper orb each thread's sandbox starts with `threads/kit/paper-entry.js` in front of it: it answers `trade`, `cancel`, the statement and an action's status, refuses every other tool, and passes everything else to the thread, unchanged. The orb has one account, whichever thread is asked, and the network's entry speaks for it. A thread's own broadcast of its statement or orders is dropped, and its other subjects pass. `threads/paper-venue` is gone. In the host, `threads/paper.ts` is one question, `onPaper`, asked at a sandbox's start, by the gateway, by agents' tools, for the door's rules, and to set up an account; the second wall, the door's `paperServed`, `PAPER_VENUE` and the sweep's special case went. 19 rules were broken on purpose; the first run overcounted, as a broken test and two empty filters read as caught, and after fixing them one rule, the sweep's special case, did nothing, so it was removed.

- **Differs from the plan:** the trim was small: only limit orders went, so the code is about the same size, 571 lines to 552, because the entry itself is new; depth pricing stays, as the spec names it. `paper-dex` now declares `trade`, which a simulated extension may on any network. A thread on paper may read itself through `env.orb`.
- **Not here:** a thread starting a real order by itself isn't stopped: with no key the venue refuses it

### 3.2 · Secure storage for a thread

*Done 2026-11-06, by your call: a thread is trusted, and we only store.*

**The step.** An encrypted key-value store, private to one thread on one orb, with the master key in the OS keychain; the app's own field writes one when a `connect` panel asks, and nothing outside the thread can read it back; `storage::isolated` and `storage::network`

**Proved by.** A value never appears in a response, a log or the journal; one thread can't read another's

**What was built.** `sandbox/secrets.ts` is an encrypted key-value store on our own SQLite: AES-256-GCM, each value bound to its thread, orb and name, with the master key in the OS keychain through `Bun.secrets`, one per data folder. `env.secrets.get`, `put`, `delete` and `list`, scoped by the sandbox's socket. `PUT /orbs/:id/secrets/:name` on REST's token only, naming the thread, and `GET /orbs/:id/secrets` lists names. The journal records only the name. Limits are 256 characters, 1 MiB and 16 MiB. `storage` is now `storage::isolated`, the old app's word, and `storage::network` is new, as `env.network_storage`: the network writes, extensions that ask read, on one orb. Paper and dev mode have no rule here. 23 rules were broken on purpose: 21 caught at once, and 2 needed sharper tests.

- **Not here:** a way to delete an orb, which would remove its rows; `connect` (13.4); `agentix:store`

### 3.2a · Outbound network

*Done 2026-11-06, by your call: no address checks in the sandbox.*

**The step.** A thread with `hosts` reaches public addresses through workerd's own rule, and `hosts` is what you see at install

**Proved by.** Your machine and network are unreachable, by address or name; plain `http`, local and raw addresses each warn

**What was built.** A thread with `hosts` gets workerd's `network` service, public addresses only, and plain `fetch`; one with none stays `blocked`; `AGENTIX_DEV_MODE=1` adds your machine and network. `hosts` is a list of origins you can read, and the scan explains each: plain `http`, `http` with a login, local, a raw IP, and an address in the code it doesn't list each make a release wait for you.

- **Differs from the plan as first written:** no gate, no bindings, no wrapper; `hosts` is no longer a wall, and a thread can reach any public address it hides from the scan, which the report says. A local address it lists is refused outside dev mode when called, and warned at install

### 3.2b · Portfolio modes

*Done 2026-11-07.*

**The step.** Specs for every sensible way of holding a position, and spot moved behind a registry, so a new mode is one file and one entry. Perps and margin aren't built, by your call on 2026-11-07

**Proved by.** A test holds the page and the registry to one list, and nothing outside `modes/` decides by a mode's name

**What was built.** [Portfolio modes](../docs/modes/overview.mdx): 17 named, each with the same eight items, and `spot` is the only one built. `modes/index.ts` is the registry and `modes/spot.ts` holds what spot is: its settings, the side it opens on, what can be simulated, and what a limit measures. Its money stays in `fill.js`, under `moneyOf`, since a sandbox runs it. `trade` in a manifest is now one key per mode, so `sides`, `reduce_only` and `shortable` are gone. A release stored in the old shape still reads.

- **What changed in behaviour:** a short and every non-spot trade are refused everywhere, live included, which closes the gap where a live perp could trade without being rehearsed. `cantSimulate` and `SIMULATES` are gone.
- **Left for later:** the rules tying `marks`, `funding` and `sized_quotes` to a kind stay in the manifest, since they're about reads; `allow_short` stays as your key, with nothing to unlock yet; a short's paths in reconciliation and the journal stay, untested by a real thread. See the ledger. step 10.1 of [the plan](build-plan.md#101-the-move) is new, for 10.1

### 3.2c · Revoking a release

*Done 2026-11-07.*

**The step.** As the kill switch page says, `trust_revoked` on each orb, only closes while anything is open, then its sandboxes stop. Before the first small live trade

**Proved by.** A revoked release can close and can't open; its sandbox stops with its last position

**What was built.** `POST /threads/:id/revoke`, optionally with `flatten`, on REST's token. The release moves `installed` or `superseded` to `revoking` to `revoked`, and a `trust_revoked` kill stands in each sector holding an orb that runs it, which you can't lift.

- **The rule:** it finishes once nothing is open on an orb, one orb at a time: an extension is detached and deployments trading through it stop; a network's orb is archived. Once it has left every orb, its workers stop, and `start` refuses it from then on, for orbs, tests and shared data threads alike. It carries on after a restart. A revoked price source is forgotten, and a newer version of the name waits for your trust.
- **Your decisions:** final; a network archives its orb; a price source doesn't block a revoke.
- **Differs from the plan:** with nothing open, the kill is raised and lifted in one step, rather than never raised, so the revoke stays on each sector's record.
- **A test found:** archiving through a revoked network left its extension's worker running. **Revoking an extension stops new trades on its whole orb until that orb is clear**, as a release kill already covers.
- **Known gap:** a strategy reading a detached data extension isn't stopped, the same as detaching one by hand. Its screen is 9.3, and a revoke of a real position is 9.6

### 3.3 · `agx test`

*Done 2026-11-07.*

**The step.** The conformance kit, run on the paper and fault threads: real MCP with the official client, each capability, each error `kind`, garbage, and broadcasting: what it declares it publishes, and a statement's `as_of` is no later than its read began

**Proved by.** Each capability's tests

**What was built.** `bun run agx test <folder>` starts a thread in the real sandbox, in a throwaway world, with the official client and the real bus, and reports what passed, failed, warned, or couldn't be checked. `testThread` in `host-old/src/agx/test.ts` returns the report, so a screen can draw it later (9.1 or 9.2); the command only prints it. `--orders` sends orders only to a simulated thread, or to a real one whose test venue is named with `--testnet`. `--paper` puts the entry in front. `--secrets` loads logins into a temp store, and the report is scrubbed of them. A fixture breaks each check, and must fail it. 12 rules of the kit itself were broken on purpose: all are caught, 3 after tests were added.

- **Found on our own thread:** `paper-dex` served a bar still forming, and called pairs `shortable` while declaring only long, both fixed. `paper-dex` needs `--paper`, since it has no order code of its own.
- **Differs from the spec, which now says so:** it is the author's tool, not an install gate, by your call; `account` and each error `kind` are reported as not checked.
- **Weak:** `as_of` is only compared with when the broadcast was heard, since nothing outside a thread sees when its read began; a run's quantity assumes 18 decimals, to check against Binance at 3.4; a `--testnet` run trusts the origin you name

### 3.4 · The first real venue, on its testnet

*Done 2026-11-07, and it worked on the real testnet.*

**The step.** A Binance Spot testnet thread, written against `agx test`. It proves the statement, order reports, rate limits and fills against a real venue, streams included. Your own testnet key is needed, and slippage and delay measured from fills get their first real data. It is depth's first real publisher. **Before its first order:** an action stuck `unknown` no longer blinds its orb's reconciliation. **Checked against what it measures:** my numbers for the gate (5 minutes, 1 second doubling to 60), for silence (three rechecks), an agent's reply cap (64 KB), and an assistant's budget (60 reads a minute, 8 streams, 1,000 queued updates)

**Proved by.** It passes `agx test`; a kill closes a real testnet position; a difference made on the venue's website reaches the officer; a lost reply doesn't stop other differences being found

**What was built.** `threads/binance-testnet` is the first thread on a real venue: public reads, HMAC signing with its key in `env.secrets`, market and stop orders by our action id, a statement from the account, and order reports on the clock. Live, through the whole host: a key stored, a real open and close, a USD limit refusing a trade, a `flatten` kill closing a real position in 1.8 s, and an order placed outside Agentix found as a difference, raising a kill and an issue. `agx test` passes 18 checks with real orders.

- **Host fixes it needed:** an action stuck `unknown` now blinds only its pair's coins; made-up money is priced by its own orb's or sector's thread, and a thread with a statement prices nothing else; `agx test` sizes from `min_notional`, and an unauthorized read is not checked rather than failed.
- **What the real venue corrected:** the old `/userDataStream` is gone (410), and a bad signature is 400 with `-1022`, not 401.
- **Measured:** an open took 4.8 to 5.7 s and a close 2.4 s, on a first start and a 2.5 MB `exchangeInfo`, for 10.2; about 300 of 6,000 weight a minute in a busy run; fees are zero here, so a fee path has only recorded tests.
- **Not measured, so my numbers stand unproven:** the gate's waits, silence after three rechecks, 64 KB (`instruments://` will be cut for an agent, as it says), an assistant's budget: nothing hit them. Slippage and delay need 30 live entries, and the officer's real review needs a model: this run had 5 fills and none.
- **Not done:** a stop firing live, only resting and cancelled; a user-data stream, so a fill is known up to one recheck late, and the WebSocket route is unconfirmed; an account reset, never seen. **Your testnet key was pasted in chat: regenerate it**

## Phase 4 · Strategies

Only the parts done so far; the rest is phase 7 of the plan.

### 4.1 · A strategy's values and approval

*Started.*

**What was built.** Templates state their values; a deployment fills from you, then its template, refuses a missing value by name, and waits in `awaiting_approval` until you approve its `values_hash`. 2.4 moved fee and slippage into the test's settings, and 2.4b made values, needs and fitting. Still to build: the scout filling values, pause and wind-down, a trade you ask for, and `POST /missions` going

### 4.1a · A strategy's life

*Done 2026-11-07.*

**What was built.** `POST /deployments/:id/pause`, `/resume` and `/undeploy`. Undeploy with something open and no choice answers 409 with `open_missions` and `choices`, from the old app's `undeployStrategy`. `reflex/winding.ts` holds how a deployment ends, and the last close stops it inside the mission's own commit. `wound_down` is on the kill switch, at `reduce`, or `flatten` for close, so the existing standing order keeps closing and a frozen mission waits.

- **Changed from the spec:** its lifter is its stopping, not final, since a kill standing forever on a stopped deployment means nothing, and it opens no issue, since you did it. A signal on its way is refused at the door.
- **Corrected from the plan:** a strategy reads data from an installed thread, not an attached one, so a revoke of the only publisher winds it down; detaching is refused only for an extension publishing what it reads.
- **Known gap:** an exit reading a revoked topic holds, on the ledger for 7.3

## The model change of 2026-11-07

Assets in a list, and a trade as its mode's own JSON.

### M1 · The new model, in the docs

*Done 2026-11-07, docs only.*

**What was built.** The new model is in the docs as the target: [assets in a list](../docs/modes/assets.mdx), with `readAssets` and groups; [funding](../docs/modes/funding.mdx) on the orb, replacing `portfolio::margin`; nine items per mode, with each mode's list; `stock` added as `[share]`; [clusters and lanes](../docs/concepts/strategies.mdx#lanes), a deployment in a sector, `depends`, a test as a unit test and simulation as the full run; `pair` retired to a thread's `display`. The thread spec, bus, state machine, schema, words and others follow, each saying where the code still differs. Code touched only to match: `SPECCED`, and test names and markers

### M2a · Assets in a list

*Done 2026-11-07.*

**What was built.** What a position trades is [a list of asset ids](../docs/modes/assets.mdx), `["binance:ETH", "binance:USDT"]`, everywhere a `pair` was: instruments (`assets` and `display`), reads, orders, reports, statements, bus subjects, missions, actions, deployments, the journal, REST, assistants and `agx test --assets`. `modes/assets.ts` holds the grammar, `readAssets` and the helpers that write a list's address and subject; the thread kit hands threads the same helpers, and bundles them into `agentix:broadcast`, since a supplied module can't import another. Migration 0021 keeps the old name as `display`, and refuses to run while missions are open or deployments run.

- **What it found:** missions and actions were read with casts that skipped their row shapes, now parsed; and `reflex/bars.ts` guessed `USDC` for a missing quote.
- **Changed from the plan:** an agent's read tools take a list as its path, `binance:ETH/binance:USDT`, as the address does; and the migration's guard is a `requires` check in code, since a `CHECK` on a temporary table didn't fire, which a test caught. 16 rules broken on purpose, each caught, three after adding a test for it. `agx test` passes 18 checks on the real testnet with orders; one earlier run timed out on `instruments://`, since the venue took 5 to 7 s to serve `exchangeInfo` against an 8 s check

### M2b · A trade is its mode's own JSON

*Done 2026-11-07.*

**What was built.** A trade is [its mode's own JSON](../docs/modes/overview.mdx#an-order), keyed by the mode's name, `{ spot: { assets, side, qty, order_type, trigger_price? } }`, stored whole on the action and the deployment, and sent to the thread as is. `readTrade` checks it against the mode's zod schema, and the host asks the mode only `openProblem`, `fit`, `atRisk`, `moves`, `close`, `matches`, `heldAs` and `meets`. Spot's lot, tick and minimum-value fitting moved into `modes/spot.ts`. Policy limits are USD only: a limit in a coin is refused when saved, and the per-asset sums went (decided 2026-11-07, after tracing USD back to 2026-11-02). `allow_short` became the sector's `modes`. A template's `entry.side` went: the deployment's trade says what opens. Migration 0022 converts every row in SQL, open missions included.

- **What it found:** the review batch and the garbage fixture still required a side on fills, and a USD limit under twenty concurrent entries refuses more than a coin limit did, never fewer, since a position opened meanwhile can't be priced.
- **Changed from the plan:** a test of a trade its mode can't open with is refused in its report, as the door refuses it, not when it's created; fault-dex quotes every asset at $1 so its policy-limit tests are in USD; the test engine, the paper venue and `agx test` still speak spot, listed in the rules test's shrinking list until 6.10. 955 tests pass; a mode written only in a test, with no side and no qty, is opened and closed by the door; 5 rules broken on purpose, each caught. `agx test` passes 18 checks on the real testnet with orders

## The composer, phase 6

### 6.1a · The strategy's shapes, as zod

*Done 2026-11-12, in about two hours of the worker's time, with one round back from the master.*

**What was built.** One zod source and one JSON Schema each for the strategy file, a connection, a block, a group, and the composer's call values: `CheckResult`, `Rooms`, `Event` (six kinds), `Answer` and `ThresholdResult`, in `packages/spec/shapes/`. The order block's fields are made from `SpotOrder` by `formulaOr`, never typed twice; a spot trade connection takes its `[base, quote]` from `SpotOrder` too, as a union on the mode. Four strategies (trend-trade from the page, fifty coins under `each`, a regime switch, a news exit) and 21 refused cases, checked against the committed schema by ajv and against the source by `strategies.test.ts`.

- **What it found:** the master found a spot trade connection of one or three assets saved, since the list's length was typed again rather than taken from the order. Four rules JSON Schema can't say (two titles alike anywhere in the tree, an `if` with no `else`, `normal` past `limit`) are the source's and `check`'s only.
- **Changed from the plan:** `type` and `side` of an order block stay values, not formulas, so the save checks can read them; a duration is at least `1`; the connection name's pattern has no lookahead, for Rust's `regex`. Decision 1 was answered the same day, and its fifteen changes are on the pages (`context/reports/6.1a.md`), titles unique across the whole tree among them. Rules named rose from 7 to 25

### 6.1b · The bus's shapes, as zod

*Done 2026-11-12, in about two and a half hours of the worker's time.*

**What was built.** One zod source and one JSON Schema each for an item and a message, the error, the manifest, the seven room bodies, the twelve tools' inputs and answers with `Jobs`, and a journal entry with a content shape per type, in `packages/spec/shapes/`. Host-old imports them as `@agentix/spec`: the manifest, the market tools, the report, the statement, the asset list and the journal's writer types moved and were not retyped, and their old names stay as re-exports. `bus-shapes.test.ts` holds the schema files with ajv.

- **What it found:** the cast ratchet counted `import { A as B }` as a cast, and now doesn't, which lowered its limit from 136 to 133. A data item that leaves out `visible_at` was read as having none; two readers now take `time`, as the page says.
- **Changed from the plan:** `order_types` in the spec's manifest is a list of names, since host-old still says `stop` where the page says `stop_loss` until 6.2c; host-old narrows it. Four journal types are still written in their old shape until the step that moves them, and the differences between the page and the writers are listed in `context/reports/6.1b.md`. Rules named rose from 25 to 28

### 6.1c · The docs test themselves

*Done 2026-11-12, in about three hours of the worker's time.*

**What was built.** `closure.test.ts` runs the four checks of "A closed page" a machine can run, the numbering of rules, and that every page with a "Cases" table names the file that runs its cases. Every JSON example in the reference names its schema and is checked by ajv: 79 of them, and "0 code blocks still to convert". Code is shown as `ts` and data as `json` (conventions rule 5). Every shape has a field snippet, and the twelve tool pages show theirs in place of their typed tables, with the tables' words moved into the shapes. One reader of steps, `tests/steps.ts`, serves `plan.test.ts` and `closure.test.ts`, and counts a finished step in the history. `proved()` reads host-old's tests.

- **What it found:** ten pages whose note named a step that never mentioned them, fixed in the step or the note; a journal example and an expectations example that didn't fit their own page's shape; host-old's kill-switch tests proving rules 2 to 10 without naming them, now named, so rules named rose from 32 to 40. Check 1 as first written failed 83 row labels, and the manager made it mechanical; a case file per Cases page would have proved nothing, and the manager decided a page names the file and the step that runs it. Both are written on the conventions page, and their tables are in `context/reports/6.1c.md`.
- **Changed from the plan:** `money.view`'s shape, 8.1a's, was written here, so the valuation page's example is checked. Notes stayed free text: no fixed ending was needed

### 6.1d · The law pages on the new design

*Done 2026-11-13, in about an hour and a half of the worker's time.*

**What was built.** The state machine and permutations pages describe the new design: a mission that is `exploring`, `live`, `closing` and `closed`, holding many trades; a block with the seven states of the blocks page; and a scout that holds no state, its work in its mission's journal. `Signal` and `Manager` are gone, S5 is withdrawn, S11 speaks of asks and L1 of missions, actions and asks, and the failures table covers every row of Failures. The old host is held to frozen copies of both pages in `host-old/tests/spec-as-built/`.

- **What it found:** the state check's executable model encodes the old design, so it is now matched against the frozen copy, the design it models, while every other check reads the new page. Its six problems are gone. Step 6.4b, which builds the Block machine, didn't name the page; it does now.
- **Changed from the plan:** the deployment's `%% not modelled` marks went from the new page, since it is no longer matched to the model

### 6.1e · The composer's crate builds to WebAssembly

*Done 2026-11-13, in about four hours of the worker's time.*

**What was built.** `packages/composer`, a Rust crate that builds to one `wasm32-unknown-unknown` module with `ego-tree`, `selectors`, `cssparser`, `cel` 0.15.0 and `boon` in it: 4.6 MB, 1.1 MB gzipped, importing nothing. `check(file, surface)` refuses a file its schema refuses, each fault with its JSON Pointer, its block's number where it has one, and the reason; the other five calls are stubs. `build.rs` makes structs from six schemas with typify; `Event` and `Answer` are written by hand and held to their schemas by a test. `agx.json` grants `agentix:bus`, `agentix:trade`, `agentix:storage` and `agentix:agent`. `bun run build:composer` gives `dist/composer.wasm`, not committed.

- **Spike 1, the JSON Schema crate:** `boon` 0.6 and `jsonschema` 0.61 (default features off) both build to `wasm32-unknown-unknown` and give all 37 strategy cases their verdict, natively and in the module. Alone with the schema, `boon` is 1.66 MB (0.51 MB gzipped) and `jsonschema` 2.89 MB (0.83 MB gzipped), so `boon` is chosen. Both need getrandom's `custom` source on that target (spike 3), and `boon` needs an absolute name for the schema, since it reads a relative one as a path and WebAssembly has no current folder.
- **Spike 2, the libraries on one target:** `ego-tree`, `selectors` 0.43, `cssparser` 0.38 and `cel` 0.15.0 build together to `wasm32-unknown-unknown`: 3.8 MB. No WASI needed. Homebrew's Rust can't build for WebAssembly on this machine; rustup's stable 1.96.1 does, and `build:composer` uses it.
- **Spike 3, in workerd:** the module listed among the worker's own modules, as S2 found, with a small worker passing JSON text through `composer_alloc` and `composer_check`. workerd 2026-08-17, three fresh starts: the first call about 72 ms, 69 of them compiling the schema once; every call after about 0.9 ms, request included. One composer per deployment's sandbox is cheap. Found: getrandom's `wasm_js` source, turned on by both schema crates through `ahash`, imports wasm-bindgen's JavaScript glue, which a workerd module can't be given. The crate fills getrandom itself with fixed bytes: only hash seeds read them, so the module imports nothing and a replay runs the same.
- **Spike 4, typify on zod's schemas:** unions as `anyOf` came out as untyped values until `build.rs` reads `anyOf` as `oneOf` and `const` as a one-value `enum`; a `not` made typify drop the properties beside it (`asks_scout` and `asks_user`), so `build.rs` leaves `not` out, and `check` enforces it from the real schema. typify 0.6.2 panics on `composer.event` and `composer.answer`, so those two are hand-written `serde` enums, recorded in `src/shapes.rs`'s header.
- **What it found:** a fault inside a union names only the union, "the tree is wrong". `check` goes into the kinds whose `type` matched, so the unknown-field case is refused once, at block `1.1`, for `colour`. The crate's `alloc` and `free` exports replaced the C library's in a native build and overflowed the test binaries' stack; they are `composer_alloc` and `composer_free`.
- **Changed from the plan:** `composer.event` and `composer.answer` are hand-written, as spike 4 allows. The agent channel's binding had no name; it is `agentix:agent`, like the others

### 6.2a · The host routes rooms and tools

*Done 2026-11-13, in about three hours of the worker's time.*

**What was built.** In host-old, beside the old subjects: `infrastructure/rooms.ts`, the router for rooms, which checks each publish against what the thread declared and each body against the room's schema, fills in `{orb}` and keeps those rooms private, keeps only the newest list of each room, hands it to a new listener at once, and tells a room's thread its rooms with listeners and the longest `last` each, up to `max`. `Listener` remembers the last id per room, posts only what is after it, and reports a gap. `infrastructure/tools.ts` is `call`: the input checked, the caller checked against `calls` (and only the door for a tool that moves money), many jobs in order, `timeout` past the deadline, `invalid` for a bad input or output. The gate moved, unchanged, into `infrastructure/gate.ts`, shared by the old calls and `call` (errors rules 7 to 10). The host publishes `clock.<interval>` for each interval listened to, on whole multiples since the epoch, with recent ticks. `bus_log` is dropped by migration 0023, and the bus lost `since`, `trim`, `KEEP_LOGGED` and its per-subject `seq`. Reconciliation hears the statement room through a `Listener`, and the host's rechecks hear `clock.<n>s`. `host-old/tests/bus.test.ts` runs the rooms page's cases and names each rule it proves.

- **Spike 1, long lists on a busy room:** a 1,000-item bar list to 10 listeners each second, and a 200-item quote list to the same 10 ten times a second, one HTTP request per message per listener as the router sends today, for 20 seconds: 3.4 MB a second and 2.1% of one core, the listeners' side counted too. Under 5%, so lists go as they are, and rooms rule 1 is unchanged.
- **What it found:** until 6.2c the shipped threads publish their statement on the old subject, so the host copies each into the `statement.{orb}` room, one item a message, as the statement room's page has it, and reconciliation listens there. The host's own rechecks moved to a clock room, which can't be shorter than `1s` (clock rule 7): tests that set the reflex to 20 ms now recheck once a second. The old call path would have shut the gate a second time after `call` did, so `call` reaches the thread through an ungated `sandboxes.tool`.
- **Changed from the plan:** the host's listeners on `market.*`, `data.*` and `orders.*.report` stay on the old subjects, since the shipped threads publish only there until 6.2c; the statement and the recheck moved. No thread hears its `last` yet: the router computes it, and the kit delivers it in 6.2b

### 6.2b · Threads are written against the kit

*Done 2026-11-13, in about four hours of the worker's time.*

**What was built.** `packages/sandbox/src/kit/thread.js`, supplied to every sandbox as `agentix:thread` beside the old kit: `thread`, `publish`, `subscribe`, `call` and `Says` (kit/overview, kit/thread, kit/publish, kit/subscribe, kit/call, kit/says). The host's side is `host-old/src/sandbox/kit.ts`: one WebSocket on the worker's own socket carries the rooms with listeners, a room's list and a call in, and a publish, a call of its own, a raised `last` and each answer out. A thread's publishes go through the router's checks and its calls through `call`'s; `listens` are joined at start with `last: 1`, including clock rooms (rooms/clock); a thread hears its rooms with listeners and each `last` whenever they change. The manifest (manifest.mdx) has `rooms`, `tools`, `listens` and `calls` in force, with the four refusals, and the rooms and tools a capability implies are made from the capability table (capabilities/overview, rooms/overview). The paper venue's account is one core, `paper-core.js`, behind two entries: `paper-entry.js` for a thread on the old kit, unchanged in what it does, and `paper-kit.js`, which reads prices from the thread's own `serves`. `host-old/tests/sandbox.test.ts` and `capabilities.test.ts` hold it.

- **Spike 1, holding a venue's push connection:** a worker as a Durable Object with `preventEviction`, a WebSocket to a local venue that sent a message every 15 seconds, no host traffic after the first request, workerd 2026-08-17: 10 minutes, 39 messages sent, 39 published, never closed. Push venues run this way, as rooms "Cases" says. Not yet proven: a Durable Object publishing through the kit's socket, which belongs to the worker's request; the first push venue on the kit (6.2c) proves it.
- **Spike 2, one socket both ways:** a thread on the kit in workerd and a host holding one WebSocket over the worker's Unix socket (Bun dials `ws+unix://`): every kind of message both ways, 4,007 in and 4,006 out with nothing lost; a call 0.031 ms one at a time, 0.014 ms each with 2,000 in flight. Rooms "The transport" stands. The thread also sends a raised `last` (`subscribe`) on it, a third kind out.
- **What it found:** a socket path in the scratch folder passed macOS's 104-character limit, as the sandboxes' own comment says. A rate limit said by a kit thread shuts its gate for `call`'s next read too, as errors rule 7 means. The host's own calls to a paper orb (`open_account`, the door's `trade`) went over MCP; for a kit thread they go over its link.
- **Changed from the plan:** `paper-entry.js` wasn't rewritten in place: the account moved to a shared core, the old entry stays for the shipped threads, and the kit's entry is new. Publishing a kit thread's paper statement and fills on the clock is 6.2c's, with the shipped threads. The old rules that a capability must publish named subjects apply only to a manifest that declares none of `rooms`, `tools`, `listens` or `calls`

### 6.2c · The shipped threads serve rooms and tools

*Done 2026-11-13, in about five hours of the worker's time.*

**What was built.** `paper-net`, `paper-dex` and `binance-testnet` written against `agentix:thread`, each with `listens` and no `publishes` or `subscribes`; `paper-dex` and `binance-testnet` ask for `store`, and their `order_types` say `stop_loss`. Each serves its tools by `serves` (tools/bars, tools/quote, tools/depth, tools/instruments, tools/status, tools/statement, tools/trade, tools/cancel) and publishes the rooms its capabilities imply for the rooms somebody joined (rooms/bar, rooms/quote, rooms/statement, rooms/orders-report); `paper-dex` on its clock rooms, `binance-testnet` as Binance's kline stream pushes, held in the thread's Durable Object. Every kit thread now runs in one Durable Object with `preventEviction`, which holds the kit's socket, so a venue's push publishes through it; `host-old/tests/sandbox.test.ts` proves it with a local venue. `store` is a binding of its own (bindings/store, bindings/overview): a thread's keys in `thread_store`, one store per thread, 100 MB, and the market threads keep every bar they publish there and serve `bars` from it, filling gaps from the venue (capabilities/market-data, capabilities/instruments, capabilities/data). The host's readers call tools through `sandboxes.ask` and `sandboxes.instrument`: the door's instruments, quote and status, reconciliation's instruments, valuation's quote, the studio's bars, data and instruments, the reflex's bars and data (tools/overview, tools/items, tools/mark, tools/funding, rooms/depth). The host's listeners hear rooms (rooms/overview): reconciliation the statement rooms, the door the orders rooms, the reflex the bar, quote and data rooms its deployments read. The paper venue in front of a kit thread says its account's statement and fills on the clock.

- **Spike 1, the store:** `storage::isolated` is one versioned blob per orb, rewritten whole on each write: right for an account, wrong for a growing pile of bars. The 3.1d spike's Durable Object storage needs `--experimental` and a sync transaction. So `store` is a binding of its own, keys in the host's database, the quota summed per thread.
- **What it found:** step 6.2c as first written removed the MCP client while keeping `sandboxes.read`, which is an MCP read, for 6.2d's callers, and 16 fixture threads and about 20 test files still speak MCP. The manager split it: the removal is 6.2e, after 6.2d. Until then `sandboxes.ask` asks a thread still on MCP at the address it serves, and the host copies the old subjects into rooms, both labelled to go in 6.2e. On a paper orb, paper-net declares no statement room, so the kit link lets the paper venue speak in `statement.{orb}` and `orders.{orb}.report`, and the kit's `guard` keeps the thread's own words out of them. The old fixtures answer a one-instrument address for lists their full list lacks, so `sandboxes.instrument` asks those at that address.
- **Changed from the plan:** the old kit, MCP, the old subjects and the old manifest fields stay until 6.2e. The host still names spot's stop `stop` inside: a manifest's `stop_loss` reads as it, and the rename, with stored trades, is 6.2e's. The store is read-only in a test only when a test is a replay, 6.10a

### 6.2d · Agents and `agx test` use rooms and tools, and the MCP endpoint goes

*Done 2026-11-13, in about three hours of the worker's time.*

**What was built.** Agents get one tool per read-only tool on their orb and of each installed data thread, from the declared surface (tools/overview "What an agent gets"): what a thread's capabilities imply and its own tools, never one that moves money, called with `call`, each answer marked as evidence and cut at 64 KB, each call written as `agent.read` with its tool and input in the sector's journal (rules 8 and 9). On a paper orb the network thread's `statement` and `status` are the paper venue's, through `call` (paper venue). `agx test` uses the two verbs (conformance "What it checks"): it checks that every declared tool answers and nothing else does, that the thread publishes only rooms it declares, that a room with `history` agrees with that tool and no id's body changes, and that a `pure` tool answers the same twice; a venue that pushes its bars is heard until its next close. `bun run agx test` passes on `paper-net`, `paper-dex --paper` (orders too) and `binance-testnet`. The MCP endpoint is gone, with `mcp.token`, its route, its wiring, `@modelcontextprotocol/client`, `sandboxes.read` and the 6.2c bridge, and `mcp.test.ts` and `mcp-endpoint.test.ts` (decision 46).

- **What it found:** the old kit still imports `@modelcontextprotocol/server` and serves `/mcp`, so the step's rg for `modelcontextprotocol` and `/mcp` couldn't print nothing until 6.2e; the step's rg was narrowed to what it removes, and the full one is 6.2e's. The door's trade isn't in the tool's spec shape (`effect`, `order_type`, `stop`), so an order through `call` is refused as invalid; `agx test` sends orders to the thread as the door does, until 6.2e. A thread error with no kind reaches a caller of `call` as the thread failing, with its words hidden: on the kit a thread says its venue is down with `Says`. The conformance row "a list it doesn't have answering `null`" has no input to ask with on the `instruments` tool, so it isn't checked.
- **Changed from the plan:** the fixture threads' own tests read them at their custom addresses through `sandboxes.readAt` until 6.2e moves them. `agx.test.ts`'s inline thread moved to the kit now; `fault-dex` stays on the old kit, so it fails at "speaks `agentix:thread`" until 6.2e. A model's tool can't hold a dot, so `paper-dex.quote` is `paper_dex_quote`. The listening tool of decision 15 waits for 6.7b

### 6.2e · The old kit and MCP are gone

*Done 2026-11-13, in about five hours of the worker's time.*

**What was built.** Every thread the tests run is written against `agentix:thread` (kit/overview): the 16 fixture threads, each with a small `venue.js` that publishes its rooms on the clock (rooms/bar, rooms/quote, rooms/statement, rooms/data), and the inline test threads, the sandbox test's probe among them. The host reaches a thread only through its kit link: `sandboxes.call`, `ask`, `instrument` and `tool` (tools/overview, kit/call), and the studio's reflex and test workers are threads on the kit too. Gone: the old kit (`agentix:mcp`, `agentix:broadcast`, the old paper entry), `threads/mcp.ts`, `threads/gateway.ts`, the address reads, the `/orb` routes and the `orb` and `bus` bindings, the host's copy of the old subjects, `sayWanted`, the old clock, the bus's request and reply, the manifest's `publishes`, `subscribes` and `reads` (manifest), and `@modelcontextprotocol/server`. The bus carries only the journal's events. The host's spot trade is the spot order's own (modes/spot/overview, tools/trade): `type` and `stop_loss`, with migration `0025-spot-order-words` for stored trades; the door sends it as the tool's input, and `agx test` sends orders through `call` as the door (conformance). host-old's own report and statement fields are on the pages (tools/status, tools/statement).

- **What it found:** the studio's reflex and test workers spoke MCP through the sandbox too, so they moved to the kit and `MCP_VERSION` went entirely, not into `reflex/blocks.ts`. `read:orb` gave a thread reads at an address and bypassed tools rule 5, so its binding went with the `/orb` routes; the permission is still in the spec's list. Several fixtures made up an instrument for any list asked at its address; on the kit `instruments` takes no input, so each lists the lists its tests name, `fault-dex` every pair of its fault words. The journal's subscriptions use a wildcard in the middle, so the bus keeps a private matcher for them.
- **Also found and fixed:** a year's bars into a test, and its report back, are more than one kit message holds, so the kit's transport sends a large message in parts, joined at the other end (`thread.js`, `sandbox/kit.ts`). A thread's statement now comes on `clock.1s` at the soonest, so silence is counted in that, not in the host's faster recheck. A test run that was stopped left its temp folder, and every data folder left an empty socket folder in `/tmp`: the preload now removes a stopped run's folder, and `stopAll` the socket folder.
- **Changed from the plan:** the paper core keeps its own words inside (`effect`, `order_type`), translated where an order enters it. Binance no longer refuses a sell as a short: the order carries no `effect`, and Binance refuses a sell of what isn't held

### 6.4a · The tree, numbered and searchable by selector

**What was built.** The composer reads a strategy into an `ego-tree`, numbers its blocks, groups and branches from their places, and refuses duplicate titles. Servo's selector engine reads each node through an adapter: type, title, tags and properties; page states are always false. `check` refuses selectors in `on_pass` that do not parse or name unknown types, titles, tags or properties, without checking property values. The selector cases, `packages/spec/cases/selectors.json`, run against the strategy-file example, including mission snapshots and tree-order results (composer/selectors rules 1–7 and 9; blocks/overview rule 1; strategy-file rules 5, 8 and 10).

- **What it found:** an `if` branch has no type, but is still a numbered node whose title may be selected. A node with no type keeps the number its parent gives it. Formula selectors remain with 6.5.

### 6.5 · Formulas in CEL, checked at save

*Done 2026-11-13, in about four hours of the worker's time.*

**What was built.** `packages/composer/src/formula.rs`: a formula compiled once with the `cel` crate and run per event (cel rule 6). `$("…")` with a literal selector, one item per block in tree order (rules 1 and 2; selectors rule 8). The five list functions, `sum`, `min`, `max`, `sort` and `flatten`, each written `xs.sum()` or `sum(xs)`, and nothing else added (rule 1). What a formula sees: each connection, `self`, `$()` and `event`. The three checks: every name exists; a dry run on a sample made from each name's schema; the answer's type on every run, can't say when wrong (cel "Our three checks"; rule 7). The cost at save, its size times the lists it nests through, refused over 100,000 with the number (rule 8; decision 44). The names each formula reads, for 6.6a's listeners (runtime rule 14). `check` makes the checks a file can make alone on every formula it holds; the dry run on a connection's schema waits for the surface (6.3). `threshold` answers true, false or can't say. `packages/spec/cases/cel.json` holds every row of cel "Cases", its rules, and the formulas of today's engine moved over with cel-go's answer on the same bars.

- **Spike 3, `references()` in a macro:** it lists the names a macro binds, such as `b` in `map(b, …)`, as variables, so the first check walks the parsed tree itself.
- **Spike 1, the Rust crate against cel-go:** run on 37 formulas of literals through both, and the old checker's formulas on sixty bars. The crate won't mix whole numbers and decimals in arithmetic (`2 * 1.5` is an error; cel-go with today's rewrite gives 3); this changes a trading answer, so it went to the manager. Errors are worded differently, and the old host refused strings and `size()` by its own vocabulary. Every number a formula reads from data is a decimal, so data never meets that refusal.
- **Spike 2, fifty coins on one-minute bars, in workerd:** the trend-trade's four formulas for 50 coins over a day, 288,000 runs, took about 14 seconds: nearly 10 ms a cycle (9,740 µs), over the 5 ms aimed for, so the number went to 10.2.
- **What it found:** `$` isn't a CEL identifier, so the crate can't parse `$("order")`: each `$("…")` is read out before compiling and becomes a name of its own.
- **Decided by the owner:** "A, go with your recommendation". Every number a formula reads is a decimal, and a whole number beside a decimal in arithmetic is refused at save, saying to write `2.0` (cel rule 9, new). The examples' stop is now `sol.latest.body.close - 2.0 * atr14.latest`, in the pages and the strategy cases. The `$(` rewrite was approved as proposed.

### 6.3 · A strategy's connections are typed and checked at save

*Done 2026-11-13, in about three hours of the worker's time.*

**What was built.** `packages/composer/src/connection.rs`: the four kinds read from the file, with `set_by` and `in_test` kept (connections "The four kinds", "Who sets a value", "In a test"); the surface `check(file, surface)` takes, each room pattern's body, each tool's input, output and `pure`, each trading thread's modes, and a room, tool or trading thread it doesn't hold refused by name (rule 11); a room's `{assets}` filled from each list, one room per list (threads/assets); the four names, with can't say for an error, an empty list, a missing or failed answer, and a gap (rules 6 and 7; errors rule 6; runtime rule 12); the three wake rules and an `all` round, a coin that misses its deadline sitting out in `connection.missed` (rule 9); `each` as one call of `{ jobs }`, a job per list with a new item, in the order of `assets`, each copy reading its own answer (rules 8 and 12; tools rule 3); the trade connection's three checks through `each` (spot rule 11; strategy-file "A connection"); and CEL's dry run and answer type on every formula with the surface's schemas, a function's input checked against its tool's (rules 3 and 5). A connection with a field its kind doesn't know is refused once, naming its kind. `packages/spec/cases/connections.json` holds the page's cases that need no host, and the four strategy cases that waited for 6.3, moved there.

- **Spike 1, an indicator thread for 50 coins each closed bar, through 6.2a's router:** 50 calls each to `sma` and `atr` one after another took 20.2 ms a cycle, all at once 17.1 ms, and one call each with 50 jobs 5.8 ms. All are under 100 ms, so nothing goes to 10.2.
- **The type of every name:** a passed `check` now gives back `names`, every name a formula can read by its path, each with its JSON Schema from the surface (connections "The type of every name"; the `composer.check` shape). The owner: "all connection shapes should be known at composer time, ALL, so we can ship a type system of sorts."
- **Decided by the owner:** decisions 8 and 9, "8 yes 9 yes". And a released room's shape never changes, a new shape being a new room name, with every room, topic and tool typed: "we enforce it in the next few rounds, no need to wait for the future; spec it clearly and add that info into the documentation". The rules are on the rooms, manifest, data and connections pages, and step 6.3b enforces them.
- **Changed from the plan:** an empty surface, `{}`, checks the file alone, as the case files call `check`; the host always hands one

### 6.3c · One CEL engine checks and runs every formula

*Done 2026-11-14, in about two hours of the worker's time.*

**What was built.** `cel-core` replaces the `cel` crate for parsing, checking and running every formula (the owner: "yes one engine"). It is vendored at PR 75's revision `c0ae6f9` in `packages/composer/vendor/cel-core`, with one change: `chrono` and `chrono-tz` without their default features, whose `wasmbind` brought seven wasm-bindgen imports. `types.rs` turns each JSON Schema into a CEL type: numbers are doubles, an object with fields is a message type typed as it is read (so a recursive `$ref` works), `allOf` is merged, a union of one type is that type, keys left open with a schema are a map, and anything else is a refused type that refuses the formula reading it, by path. `formula.rs` checks each formula with every name typed; the dry run is gone. Stores are typed in the order they read each other (Tarjan's groups), a cycle settled by one type or refused naming its stores, and selector stores across every block found. The six comparisons take (double, int) and (int, double), compared exactly. `build:composer` fails if the module imports anything.

- **Spike 1:** the 18 `cel.json` cases that run gave their answers on cel-core. One cycle (four formulas, 50 coins) took about 380 µs in workerd, against 9,740 µs on the `cel` crate (6.5); natively it was 416 µs against 11,153 µs.
- **The module:** 4,079,571 bytes, down from 5,069,819, importing nothing.
- **Changed from the plan:** `a || b` where `b` is a number, accepted at save and can't say at run in 6.5, is now refused at save. Text read as a number is refused by the checker, worded "text where a number is expected", where the dry run said "on a sample of what it reads". `sort` takes numbers only.

### 6.3b · A room's shape is fixed once released

*Done 2026-11-14, in about an hour of the worker's time.*

**What was built.** A data topic declares its item's `body` as a JSON Schema (the spec's manifest shape), and a manifest with an untyped one isn't installed. Each data room's items are checked against that schema at publish, in place of `anything` in `declared.ts`, now gone. At install, each room a release declares, its own and its topics', is compared with the same room in every stored release of that thread; a changed body is refused, naming the room and suggesting `.v2`. A new room name and an identical re-install are accepted. A release stored before this step with an untyped topic still reads, its body taken as the empty schema, and its first schema is free.

- **Changed from the plan:** the comparison is with every stored release of the thread, not only the installed one, so a shape released once can't come back changed after an update in between.

### 6.4b · Blocks and groups run, with their seven states

*Done 2026-11-14, in about two and a half hours of the worker's time.*

**What was built.** One pass of one mission over the tree, in the composer: `block/` holds the properties, the seven states and every move of the blocks page's States table, `bound` (`once`, `max`, `ttl`, `cooldown`, none meaning once), the catches (`retry`, `back`, `end_group`, `up`), ask ids hashed from mission, block, event and try, and the three blocks (`logic`, `listen`, `order`); `group/` holds `line`, `if` and `all`, and the commit, where sets apply in tree order, the later winning and both traced, and `no_return` locks every block before it. An order block passes on the door's first answer that the order stands. At save, an `if` must end in an `else`, and an order must name a trade connection, a type its thread declares, and an attachment only with `brackets`. `packages/spec/cases/blocks.json` holds 43 cases, 12 at save and 31 that step a mission through events.

- **Decided by the owner:** decisions 10, 11, 12, 40 and 41, "Yes, all as written" (2026-11-14).
- **Changed from the plan:** the scout's deadline sends its block back to `listening`, as logic rule 4 says, not to `failed`. A block an answer sends back to `listening` or `idle` waits for its next event, and a top that starts again runs on the next event, so a pass always ends; the blocks page says both. Blocks rules 5 (the store) and line rule 2 (copies under `each`) are proven by 6.4c and 6.6a, which build them.

### 6.4c · Stores, `set`, limits, and no dead ends

*Done 2026-11-14, in about an hour of the worker's time.*

**What was built.** A block writes its own store through `keep` when it passes, at most 16 values of 1 KB of JSON each (`instance.rs`). A value that can't say, or is too large, isn't written, and the trace says why. Any block reads a store through `$()` from the next event. `check.rs` refuses, at save, naming the block:
- an order that opens a trade with no sell after it and no stop attached;
- a block that asks with no `ask`, and an `ask` on a block that asks nothing;
- a `back` catch that isn't an earlier block of its line;
- `on_pass` setting anything but `active`, or setting it to anything but true or false;
- a cycle of a block's stores, anchored from outside, where no formula tests a store with `has()`, since none ever gets a first value;
- a tree of more than 500 blocks and groups, or more than 16 deep.

`packages/spec/cases/stores-and-sets.json` holds 21 cases.

- **Decided by the owner:** decision 43, "Yes, as written" (2026-11-14).
- **Changed from the plan:** 16 values in a store and 1,000 lists on one connection were already refused by the file's schema, so `check.rs` doesn't refuse them again. A block with no `bound` passes once (6.4b), so "a block that can pass more than once has a bound" has nothing left to refuse. The scout's pick is no longer written into the asking block's store, which 6.4b did: only a block writes its own store.

### 6.6a · One cycle, end to end

*Completed 2026-11-14; worker time was not recorded.*

**What was built.** The Rust composer runs its mailbox, snapshot, gather, pass and commit-before-send cycle through its six calls. Room data and clock ticks replace each connection's held value; door, agent, edit and mission events queue. Asks have stable ids, gather defaults to two seconds, each mission owns its state and stores, and `each` has a copy per coin. Later blocks in a line see earlier writes; its cases are `packages/spec/cases/runtime-cycle.json`. Commit `9ac05b4`; evidence and spikes are in `context/reports/6.6a.md`.

- **Owner decisions:** decisions 13 and 14: the two-second default and live connection slots.
- **Still owed:** the host connects the composer in 6.7a–6.10b.

### 6.6b · Asks that wait, guards, and checks at every edit

*Closed 2026-11-15 after three master reviews and the owner's direction to fix the final finding without another review; worker time was not recorded.*

**What was built.** Open asks have deadlines; a timed-out entry is not sent again while its outcome is unknown. The composer records door answers and per-coin holdings, matches each entry's stop by coin, and reports unprotected holdings under decision 50. Branch switches close and wait on their own coins. `check` applies the save checks, including the expectation range rule. Sibling sets cross to later siblings in the same pass; states and stores remain isolated. Journal entries are checked against their schema. The `all` round records its last closed time across reloads. Commits `e876364`, `d3d5f3b`, `2b6e6c3`, `83fe064` and `142de8f`; the master's findings and fixes are in `context/reports/6.6b.md`.

- **Owner decisions:** a stop is required at save; deadline lateness of up to 2.5 seconds was accepted; a holding without a resting stop is reported (decision 50). The owner directed that the third-review finding be fixed without another review.
- **Checks:** after review 2, the full run on `83fe064` passed kernel 20, spec 1,325 and host-old 921 tests. After review 3, the clean composer run passed 122 tests; spec passed 1,325, clippy had no warnings, and the wasm imported nothing. The full run on `142de8f` passed kernel 20 and spec 1,325 but host-old had 920 pass and one paper-orb test failure (`context/reports/6.6-full-run-4.txt`). The test race was fixed in `4922a44`: Worker 4 reported ten passing runs and one under load, and the manager independently ran 37 passing tests. The full suite was not rerun after that test-only fix.
- **Still owed:** stale data and the reserved journal reasons wait for 9.6a. Guards for dropped stops and deployment state were tested with synthetic events; their real signals arrive in 6.7d, 6.8a and 6.8b.

### 6.6c · Shapes written in JSON Schema

*Completed 2026-11-14; worker time was not recorded.*

**What was built.** JSON Schema in `packages/spec/schemas/` is the source, with TypeScript generated into `types/`; the handwritten zod shapes are gone. `x-strip` marks nodes stripped at runtime while JSON remains closed. The temporary TypeScript range rule was removed in favour of the composer's check. The generated runtime schema map permits browser bundling; a regression test checks it. Commits `e876364` and `20aeb0e`; evidence is in `context/reports/6.6c.md` and `context/reports/6.6c-verification.md`.

- **What the full run found:** the initial runtime imported Node-only build tools, breaking the backtest browser bundle and causing 30 failures. `20aeb0e` fixed the bundle; the three affected files subsequently passed 96 tests.
- **Still owed:** the room-message work and the `x-strip` behaviour are carried into 6.7e.

### 6.6d · What holds a stopping sandbox open, measured

*Completed 2026-11-14; worker time was not recorded.*

**What was built.** An idle kit link was found to hold workerd open through SIGTERM. Closing the link first was tried and reverted because it could lose replies; the safe stop and run backstop remain. The post-revert host run passed 910 tests with no leftovers. Commit `4dd1d30`; the measurement and explanation are in `context/reports/6.6d.md` and `context/reports/leak.md`.

- **Still owed:** a quiescence/acknowledgement protocol and shutdown speedup are owned by 10.2.

### 6.7a · Every journal entry names its mission

*Completed 2026-11-19; worker time was not recorded.*

**What was built.** The journal stays one record per sector, but each entry carries `mission_id` as its own column. Each mission has its own room (`journal.<sector>.<mission>`), and one route reads one mission's journal. Commit `f7e9705` (with 6.7c, 6.7d and 6.7e's host side); evidence is in `context/reports/6.7a.md`.

### 6.7b · The scout remembers through its journal

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** There is one scout per mission, from exploring to closed, and its only memory is its mission's journal. Mastra and the manager are gone. The harness calls the model itself and journals every turn, and the scout acts on a trade only through its strategy's blocks (decision 51). Commit `9b9804c`; evidence is in `context/reports/6.7b.md`.

- **Owner decisions:** decisions 15, 16, 26 and 29.
- **Still owed:** 9.2a proves exactly one reflection is written on close. On 2026-11-21 the docs were made to agree that the scout has no door call (docs-drift #5).

### 6.7c · A mission's four states, and the caps on its trades

*Completed 2026-11-19; worker time was not recorded.*

**What was built.** A mission keeps one id from exploring to closed and moves through `exploring`, `live`, `closing` and `closed` on its fills. The policy caps trades per mission and per day, and the money out, and the door refuses past a cap. Commit `f7e9705`; evidence is in `context/reports/6.7c.md`.

- **Rulings after the fact:** nobody had recorded D1–D6. Worker 5's as-built report (`context/reports/d1-d6-as-built.md`) went to the Master, who ruled on 2026-11-20.
  - D1, D2, D4 and D5: the docs follow the code (merged as `a1ccc53`).
  - D3: a host close journals `by: "host"`.
  - D6: one `closeExploration`, called on pause, wind-down and a kill.
- **Still owed:** D3 and D6 are being built on `fix/d3-d6`.

### 6.7d · The agent channel, in the composer

*Completed 2026-11-19; worker time was not recorded.*

**What was built.** The composer's half of talking with the scout: the three messages and the four block tools (`select`, `read`, `fill`, `set`) as mailbox events, built and tested with no host. Commit `f7e9705`; evidence is in `context/reports/6.7d.md`.

- **Owner decisions:** decisions 12, 16 and 27.
- **Still owed:** the host sends no `gone` notice yet (`cycle.rs` fills `gone: vec![]`). The Master gave it to 9.4a (docs-drift #2).

### 6.7e · A room's message is its shape

*Completed 2026-11-19; worker time was not recorded.*

**What was built.**
- Every room's message is a list, newest first, and its JSON Schema defines one item. A new message replaces the list whole.
- A listener names how many items it needs (`last`, required); with fewer published, it gets what there is.
- The composer reads three names: `body`, newest first; `as_of`; and `age`.

Commits `0a86948` (composer) and `f7e9705` (host); the table is in `context/reports/6.7e.md`.

- **Owner decisions:** the room model, given directly (2026-11-14, corrected 2026-11-15).

### 6.7f · The data plane, and connection modifiers

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** Every piece of data crossing a strategy's edge goes through a connection, in one shape. A modifier, the author's own code between blocks and a connection, runs on the data passing either way. Commit `862d426`, merged in `bf28ecb`.

- **Owner decisions:** decisions 51 and 52.

### 6.7g · The composer's types: records, optional fields and tagged choices

*Completed 2026-11-19; worker time was not recorded.*

**What was built.**
- Every value a formula reads has a type traced from its sources, and a value passing through keeps its source's schema (decision 53).
- The three shapes the checker couldn't name are now typed: an object a formula builds, an optional field, and a tagged choice.
- Refusing a schema that no shape fits moved to the connection.

Commit `4719cc3`, merged in `2c7bc62`; evidence is in `context/reports/6.7g.md`.

### 6.7h · Every refusal and error carries a code

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** Every refusal at save and every error at run carries a stable code beside its words (decision 54), so tests match on codes, not wording. Commit `caa46c4`, merged in `75c04cc`; evidence is in `context/reports/6.7h.md`.

- **Still owed:** `codes.mdx` said `tree.too_deep` was 12 levels while the code allows 16. It was corrected on 2026-11-21 (docs-drift #9).

### 6.7i · A block's id is given once, and kept in the file

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** Each block and group gets an id when it is added, kept in the file, and everything that remembers a block keys it by that id (decision 52). The numbers stay, for people. Commit `7cb30f0`, merged in `ba068d2`; the spike and the Master's review are in `context/reports/6.7i.md` and `6.7ij-master-review.md`.

### 6.7j · The composer's parts as shells

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** Every connection and block has one shape, a shell (decision 52). One runtime holds the store and walks the groups over them, and no strategy's behaviour changed. Modifiers are one more kind of shell. Commit `a16b41f`, merged in `ba068d2`; the spike is `44a874f`, and evidence is in `context/reports/6.7j.md`.

- **Review:** the 6.7 group's review fixes, covering the composer, the spec and the docs, merged in `0be8d31`.

### 6.8a · The door counts trades, not missions

*Completed 2026-11-20; worker time was not recorded.*

**What was built.** A mission can hold several trades on one coin. The door tells an entry from a close by the fills and the side, and sizes every sell to what is held less what is already leaving. It accepts every spot order type. Commit `54db543`, with the docs in `17a27ab`; evidence is in `context/reports/6.8a.md` and `6.8a-docs.md`.

- **Owner decisions:** decisions 2, 28 and 42.

### 6.8b · The composer runs every live strategy

*Completed 2026-11-20; worker time was not recorded.*

**What was built.**
- One composer program per deployment runs in workerd.
- A small piece of JavaScript carries its talk with the host: rooms, tools, the door, the journal, the scout and the explore schedule.
- A kill is the door's refusal, not the program's stop (spike 1, `2e0bef9`).
- Deploying a strategy file holds its release.
- The gate ratchets, and `tool.answered` is journaled on each open mission.

The commits run from `ce8c06b` to `b4effae`; evidence is in `context/reports/6.8b*.md`.

- **Owner decisions:** decisions 9, 26, 30 and 55.

### 6.8c · Today's deployments on the composer, and the old live engine gone

*Completed 2026-11-20; worker time was not recorded.*

**What was built.**
- The ten faults of 2026-11-07 were checked against the code; faults 3 and 5 were fixed (`07f458c`).
- Every exit goes through the one close path, and a sell owed after a cancel is durable (`307187c`).
- Old deployments convert at boot to a one-`line` strategy file. The live reflex, `judge()` and `scout_on` are gone (migration 0033). With no model, a scout ask is answered no at once (`030e321`).
- A release manifest is parsed once per hash, and a cancelled studio test stops where it runs (`805b03c`).

Merged in `321cc58`; evidence is in `context/reports/6.8c-faults.md`, `6.8c-sells.md` and `6.8c-docs.md`.

- **The Master's review 1 of 3** found four faults, all fixed in `70232f2` and merged in `f06918e`:
  - F1: a conversion issue stays open.
  - F2: a stop keeps its coin.
  - F3: a live program can call a tool.
  - F4: old deployments convert before the host opens.

  The Master then passed the group (with 6.9b) on 2026-11-20.
- **Still owed:** the studio's old test engine (`step.ts`, `backtest-impl.ts`) goes in 6.10a. It fires every stop at the next open (`backtest-impl.ts` passes `stop_loss` while `fill.js` matches only `stop`). The replay fires stops at their trigger.

### 6.9b · An indicators data thread from TA-Lib, and the fill price on the door's answer

*Completed 2026-11-20; worker time was not recorded.*

**What was built.**
- `packages/indicators` wraps the `ta-lib` 0.8.3 crate, and `threads/indicators` serves all 237 functions as `pure` tools.
- Lists are newest first, and too few bars is an error.
- A data thread's tool is reached with no orb (`declared.ts`).
- The door's answer carries the fill's `price`.

Commits `34e23e6` and `08a5234`, merged in `d1aa963`.

- **Still owed:** spike 2 in 6.10a compares the replayed indicators with the old Go CEL; `rsi`, `atr` and `ema` are expected to differ.

### 9.1 · The app's frame runs against the real host

*Completed 2026-11-21; worker time was not recorded.*

**What was built.**
- **The host serves the app's static build** (`app/dist`) on its own port, split by the kind of request (`host-old/src/api/server.ts`):
  - a file inside the resolved `app/dist` is served on GET or HEAD, and a missing `/assets/` path is 404;
  - the app shell goes only to a GET page load: `Sec-Fetch-Dest: document`, or no such header, `Accept: text/html` and no Bearer token;
  - everything else gets the API's bare routes, unchanged, and `/health` and `/ready` always answer JSON;
  - the shell carries `frame-src 'none'` and `no-store`, and files carry `nosniff`.
- The host logs `http://127.0.0.1:<port>/#token=…` at start.
- **The app:**
  - It reads the token once into `sessionStorage`, strips the address's hash, and sends `Authorization: Bearer`. A 401 clears the token and shows `/welcome`.
  - It has the frame (sidebar, sector switcher), the sector screens, the orb list and form, welcome slides in the glossary's words, and the theme setting.

Commit `7f4c18e`, merged in `207dfd0`; the docs followed in `81de603`. The plan and the Master's confirmation are in `context/reports/9.1.md`.

- **Decisions:** the manager decided serving by request kind (not an `/api` prefix, not hash routing), and the Master confirmed it with three guardrails.
- **Checks:**
  - The full host suite on `7f4c18e` passed: 36 files, 0 failures (`/tmp/claude-501/gate-9.1.txt`).
  - Seven app test files passed, each run on its own.
  - The app's check and build passed.
- **Still owed:** the frame's components were written by hand, not taken from the old app's. The owner directed (2026-11-21) that the UI extend `agentix-retarded`'s components. The old kit's packages landed in `5f35582`/`97e5998`, and the port is 9.2a's K1–K3.

### 9.3 · The control screens

*Completed 2026-11-21; worker time was not recorded.*

**What was built.** These screens sit over the existing routes:
- **policy:** the two GETs now carry `policy`;
- **the kill switch:**
  - kills carry their `lifter` from the registry, and the lift button shows only for you;
  - reduce and freeze presses;
  - a flatten that waits for a confirm step worded from `kill-switch.mdx`;
- **attaching and detaching** extension threads on the sector's orbs page;
- **revoking:**
  - `GET /threads` carries a live `waiting` list for a revoking release;
  - "revoke and flatten" and "flatten later" wait for a confirm step;
- **the price source;**
- **`agx test --json <path>`**, which also writes the report to the path, and a page that reads a saved report.

The logic is in `app/src/controls/*.ts`, with tests. Commit `f573ee8`, merged in `b1e8454`; the plan is `context/reports/9.3.md`.

- **Checks:**
  - The full host suite on the merged branch (`8559156`) passed every file but `parity.test.ts` (13/1). Its failing tests passed when re-run alone on the branch, and the threshold tests passed alone on main too. They were load from the workers' runs in parallel.
  - Every touched host test file passed when run whole.
  - The app's control tests passed 23/0.
- **Still owed:** the screens are hand-drawn. 9.1b's port of the old app redraws them inside the old `settings.tsx` and `observatory/threads.tsx`, as `context/reports/ui-map.md` places them.

### 6.9 · A strategy on more than one orb

*Completed 2026-11-21; Master PASSED (Round 2 at `040ccd5`).*

**What was built.** Multi-orb deployments via `deployment_lanes` (migrations `0038-deployment-lanes` and `0039-drop-legacy-orb-columns` dropping `deployments.orb_id`, `missions.orb_id`, `missions.thread_id`), lane resolution and `meetsLane` validation, orb-scoped books/positions/reconcile evidence and shared-position acceptance split refusal, `PendingIntent[]` orb-scoped kills & closes, per-ask `lanesOf` door-bridge routing, `mission.started.lane`, any-open-lane schedule tick, orb archive stopping only its lane (deployment winds down only when its last active lane goes), and `holdUpgrade`/`approveUpgrade` lane validation. Commits `8da46a4`, `13aaf5d`, `0d91e6e`, `61cdfb9`, `a335f56`, `040ccd5`.

### 7.1 · A one-trade deployment

*Completed 2026-11-21; Master PASSED (Round 2 at `91bec3b`).*

**What was built.** `explore: "once"`, `templates/one-trade.json`, `deployment.request.schema.json` (with generated TS/runtime/MDX), `missions.started_by` (`user` vs `composer`), migration `0036-deployment-explore`, deployment `deployed → winding_down → stopped` on one-mission close, `agentix.deploy` (`deployTools`) wired into the template scout, `POST /missions` and `StartMission` deleted from `server.ts` (404 asserted), `startTrade` + `trading-world.ts` in-process door tests (Option b). Commits `52cbab3`, `b09107c`, `f821412`, `91bec3b`.

### 7.2a · The scout fits a deployment

*Completed 2026-11-21; Master PASSED (Round 3 at `a16e257`).*

**What was built.** Scout fitting of `open` values on strategy-file deployments (`fitting` state, `journal.deployment_id`, `ask`/`chat`, 120s timeout, migration `0037-fitting`), materializing fitted `open` values into `{ set_by: "written", is }` in `deploymentProgram`/`deploymentVersions`, and direct `POST /deployments` with `file` + `values`. Commits `5f5527a`, `f1538bc`, `78304a9`, `a16e257`.

### 7.2b · The scout writes a change to a template

*Completed 2026-11-21; Master PASSED (Round 3 at `a16e257`).*

**What was built.** Scout template proposals, approve/reject routes, template chat, upgrade offer & multi-version live reload (`Q6 Option B`), migration `0034-template-file`, and `(sector_id, template_id)`-scoped template scout state. Commits `ba015ce`, `b3040f2`, `78304a9`, `a16e257`.

### 7.3 · Copying part of one strategy into another

*Completed 2026-11-21; Master PASSED (Round 3 at `a16e257`).*

**What was built.** `copyGroup` between templates with clash/rename, `modifiers.in`/`out` preservation, `copied_from` lineage, and `draft` save refusal on deploy (with or without `file`). Commits `5735939`, `b3040f2`, `78304a9`, `a16e257`.

### 8.1a · Money views and the dashboard's figures, each with its unit, time and coverage

*Completed 2026-11-21; Master PASSED (bundled with 9.2 at `4a362ad`).*

**What was built.** `MoneyWire` (`value`, `unit`, `as_of`, `coverage`) across orb balances, portfolio figures, and `figures.ts` USD valuation via `deps.price` + `valueInUsd`.

### 9.1b · The old app, ported

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Full port of the old app.

### 9.2a · Missions in the sidebar, opening as conversations

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Missions in the sidebar, opening as conversations. Its cases run in `app/tests/missions`.

### 9.2b · A mission's four actions, its history, and the dashboard's six figures

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Four mission actions, history, and the dashboard's six figures.

### 9.2c · Pinned issues, the switcher, and decision buttons

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Pinned issues, the switcher, and decision buttons.

### 9.2d · The orb page, thread install, and the archive dialog

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Orb page rewire, thread install and the archive dialog (`02eeac6`).

### 9.2e · The Strategy Studio

*Completed 2026-11-21; Master PASSED (Round 3 at `4a362ad` + `65a77fd`), as one bundle with 7.2b's proposals UI (`65a77fd`).*

**What was built.** Strategy Studio with `@xyflow/react`, side pane, test runner and deployment lifecycle (`dd55e15`).

### 9.4b · Limit orders on paper, and a tie inside a bar settled from smaller bars

*Completed 2026-11-21; Master PASSED (Round 2 at `f3f9665`).*

**What was built.** Paper limit orders with cost+fee holds, `post_only`/`ioc`/`fok`, `ceilLimit`, 1m tape cap (`cf347a9`), plus tie-breaking descent coarsest→finest down to `1m`, exact resting TP fills, fitted `stopTrigger`, and `fidelity_gaps` fallback (`2ece7a6`, `96c38bf`, `f3f9665`).

### 9.4c · Market buys by spend (`quote_qty`): the door, the paper venue and Binance

*Completed 2026-11-21; Master PASSED (Round 2 at `2649251`).*

**What was built.** Tagged `Mode.moves()` `Size` (`size` | `spend`), `spot.fit` `quote_qty` (`>= min_notional` + `quote_decimals` check), `committedByMission` in-flight spend accounting, `apply` cumulative spend bounds with quote fee netting & decimal checks, paper `paper-core.js` depth walk (`unitsForSpend`), Binance `quoteOrderQty`, and `door-bridge.ts` pass-through. Commits `4fc1cbb`, `dbc96ad`, `fb1bd99`, `2649251`.

### 9.5 · Check-ins you schedule, and a block that asks you

*Completed 2026-11-21; Master PASSED (Round 2 at `f3f9665`).*

**What was built.** Scheduled check-ins and `asks_user` block across Rust composer (`packages/composer/`), `packages/spec/`, migration `0035-mission-checkins`, `tickCheckins`, `answerUserQuestion` (deliver-before-journal, closed-mission 409), `expireUserAnswers`, and pinned question banner + sidebar mark in `app/`. Commits `7b61ea6`, `96c38bf`, `f3f9665`.

### 8.1b · The reserve floor and limits across the tradespace

*Completed 2026-11-22; Master PASSED (Round 3 at `1fa0750`, merged `b3cc566`).*

**What was built.** `policy.schema.json` as the one source for sector and orb policy, with `reserve_floor_usd`; the reserve floor in `decide`; the tradespace policy row (`GET/PUT /tradespace/policy`, migration `0040`) with `thresholds` and `max_at_risk_usd`, read as the first layer; and threshold kills folded at the tradespace. Commits `a32b8d3`, `e0d5195`, `1fa0750` (Worker 4).

### 9.4a · Every spot order type, live, moving a stop your way, and taking in a foreign position

*Completed 2026-11-22; Master PASSED (Round 2 at `f11d9ca`, merged `2611386`).*

**What was built.** Binance's seven spot order types with `agx test --orders` coverage; moving a resting stop (door rules 27 and 28); the host's `venue_gone` trigger, so a venue-dropped stop is placed again (overview rule 13); a resting take profit and OCO; and `POST /orbs/:id/adopt`. Commits `4035348` to `31ca2b0`, fixes `f11d9ca` (Worker 6).

### 10.1a · The audit and the clean-up before the move

*Completed 2026-11-22; Master PASSED (Round 2 at `3811e2c`, merged `d1ef6fe`).*

**What was built.** The `host-old` audit report and the destination map in `packages/README.md`, plus non-hot dead code removed. Commits `2782026`, `3811e2c` (Worker 1).

- **Still owed:** the serial run in the audit found 145 tests failing in 22 host files, run one at a time (`paper` 29, `reflex` 23, `errors` 15, `findings` 13, `agents` 11, …). Some predate the audit (`errors.test.ts` was red at `df697e5`). This is not owned by a step yet.

### 8.2a · Every order measured against its expectations

*Completed 2026-11-22; Master PASSED (Round 2 at `d82e139`, merged `52b9c3e`).*

**What was built.** Order expectations, measurement, drift and miss, and daily reports. Commits `f1e308a`, `d82e139` (Worker 2).

### 6.7c follow-ups D3 and D6 · A host close is journaled as the host; one way an exploration closes

*Completed 2026-11-22; Sol reviewed four rounds; the manager's touched-file runs matched main's baseline.*

**What was built.**
- **D3:** `mission.closed.by` gains `host`, and `closedBy` is an exhaustive switch.
- **D6:** one `closeExploration` closes quiet explorations from boot, a composer restart, archive, pause, wind-down and kills, at every level. A kill commits first, and its closes follow, each in its own commit and retried by the next closer if it fails, so a kill never waits on a close (manager's ruling, round 2).
- **Fixes from the reviews:**
  - tradespace kills close across every live sector bound to them;
  - an exploration with no lanes is targeted without its old orb;
  - a paused one-shot deployment finishes;
  - a late fill on a closed mission keeps `fill_for_final`;
  - restart prep runs in a transaction;
  - outbox sends skip closed missions and carry on;
  - `exitScope` catches a failed close per mission.
- **M4:** an orb goes unverified after 60 s without a statement (the Master, docs-drift #1), with a test override on `deps`.

Worker 2's work (`85d8d68`) was carried onto today's main by Worker 6. Commit `3828500`, merged in `932ef89`.

- **Checks:** run one file at a time under a load of 2–5 other test processes: `composer-host` 68/1, `kills` 53/0, `door` 72/7, `reflex` 14/23, `limits` 20/4, `one-trade` 16/0, `errors` 6/11. All of these match or beat the baseline, `context/reports/test-baseline-2026-11-22.txt`.
- **Still owed** (build plan 10.1d):
  - R3-1, a replayed cancel's spurious refusal;
  - R3-2, `enter`'s refusal lost to its rollback;
  - **R4-1, a lifted flatten acting on its stale scope (money path)**;
  - retiring a closed exploration's composer instance;
  - explorations starting without checking kills (`schedule.ts`).

  `reflex.test.ts` also shows a "socket folders outlived their host" error after all its tests have run. It goes to the test rewrite.

### 6.10b · Each mode brings its own test part

*Completed 2026-11-22; Master PASSED (Round 3 at `43ed3c5`); Sol reviewed; merged `5546047`.*

**What was built.**
- A mode's file carries its test part (`fills`, `sampleOpen`); `test: null` is allowed, and such a mode is refused by name ("simulation only") through `createTest` and `prepareBatch`.
- The test engine, the replay, the paper venue (`paper-core.js`, `fill.js`) and `agx test`'s order checks call the mode's part, not spot's fields; the sandbox writes every declared mode into `paper.json` as a `modes` map.
- `adoptPosition` no longer depends on `mode.test`; the paper `fill()` returns `{ refused }` instead of throwing.
- `rules.test.ts` scans `threads/kit/**/*.js` and its spot-only list is empty.
- **Fixes after the reviews:**
  - a foreign wake over a word-less resting order no longer advances the bar cursor (`own(o)`, Master R2);
  - the paper trade route resolves its mode as the declared envelope key, not the first key, since `effect` and `thread` ride the envelope (found by the manager's full gate: `sandbox.test.ts` had gone 48/0 → 44/4).

Commits `c8025e1`, `d6dc55d`, `43ed3c5`, `349602d` (Worker 4).

- **Checks:** full gate (`context/reports/gate-6.10b.txt`) 1,223 pass / 117 fail against the baseline's 1,173 / 125; solo re-runs after the last fix: `sandbox` 48/0, `modes` 28/0, `deployments` 27/0 (its earlier failures were load: they fail on main too).
- **Tooling:** `gate.sh` ran under macOS `/bin/bash` 3.2, which has no `globstar`, so since `d0cdc56` it found no files and wrote only `DONE`; fixed in `205eab1`.

### 8.2b · What the scout changed, as a test you ask for

*Completed 2026-11-22; Master PASSED (Round 2 at `f9d46de`); Sol reviewed; merged `de62a19`.*

**What was built.** `POST /deployments/:id/compare` over a window the deployment ran live: the version that ran is tested twice, once with the scout's recorded answers and once with every block that asks the scout disarmed as `pass`. Both reports are saved, with the difference in USD (`composer/expectations.12`, `.13`).
- The version is the one the window's missions started on (`missions.version_id`), and its own file (`deploymentProgram(db, id, versionId)`). A window that spans a version change is refused, naming where to split it.
- A duplicate request joins the live run and never cancels it; one retry per failure. Compares are per host, drained on stop, and never touch live state.
- `difference_usd` prices each realized asset with its own decimals and price source, and is `null` without a price.
- The deployment journal window is half-open, `[from, to)`.
- `stopAll` removes the socket folder before the data-dir lock is released.
- `expectations.mdx` rule 12: the version that ran, the split-window refusal, and a named-value scout ask recorded as a fidelity gap.

Commits `b2fc9ef`, `ca62b53`, `f76e5d6` (Worker 5); `f9d46de` and the Master's round-2 notes (Manager).

- **Checks:** full gate (`context/reports/gate-8.2b.txt`) 1,245 pass / 117 fail over 63 files; `compare` 19/0. `batch-events` went 6/0 → 4/2 under the half-open window (its test passed `to = Date.now()` for rows written that millisecond); the test was fixed. `deployments`' "the old hash is refused" flakes, and passes 27/0 alone.
- **Still owed** (build plan 10.1d): a retry pairing halves from different attempts (Sol M2); an older version replayed with the current surface and fitted values (the Master's note 4).

### 6.10a · A test is a replay through the composer

*Completed 2026-11-22. Part 1 merged `53df656` (Worker 1); part 2 merged `409f3fa`, Master rounds 1–3 (`d1116c9`, `1fbbe23`), then a Sol review of `7ebc124` objected with 5 blockers, one live; ten more review rounds (the last approved by Gemini 4 Neon) and a Master PASS on the addendum; merged `b9d4031` (Worker 3).*

**What was built.**
- **Part 1:** the batch of recorded events, the replay through the composer in a Bun Worker (spike 1 measured a child process; the worker keeps decision 47 open), and the parity fixtures with spike 2's diff against the old engine (TA-Lib's `rsi`, `atr`, `ema` differ by design, as accepted 2026-11-20).
- **Part 2:** the bridge's `tool.answered`, thresholds through the composer's `threshold` (decision 30), the journal's `deployment_id`, `in_test`, and the deletions: `step.ts`, `blocks.ts`, `backtest-impl.ts`, the studio's sandbox thread, and the Go `cel_wasm` with its build and test scripts.
- **Master rounds:** multi-cost results and the sweep in the replay worker; 9.4b's tie descent and `fidelity_gaps` in the replay; `targetKind` from the venue; the door's refusals asserted in parity.
- **The Sol round (`8c43a48`):**
  - **the live regression:** since `7ebc124`, converted deployments got a sized `take_profit` the door refuses while a stop rests, so they lost their profit exit. They are back on `exit_line`;
  - the pinned release is read by `release_hash`, proved end to end through `prepareBatch`;
  - OCO admitted by `allowed.oco`, both arms fitted atomically, siblings paired by ask, stale arms purged on a solo fill;
  - the price-leg ordinal: an activation latch, a pre-bar snapshot, a coarse-to-fine descent carrying its prefix; a guessed or exact execution tie takes the worse executable fill and is flagged;
  - `decimalText` for every price; parity checks the full `doorSays`.

- **Checks:** full gate (`context/reports/gate-6.10a-sol.txt`) 1,236 pass / 113 fail, no file worse than 6.10b's gate; after merging 8.2b, alone: `replay` 46/0, `tie` 17/0, `compare` 19/0, `batch-events` 6/0, `sandbox` 49/0, `tsc` clean. `cel_wasm/` is gone (its ignored `dist/` was removed by hand).
- **Process:** the Master's Round 3 PASS was not enough on the money path: the real Sol review then found a live regression. Both helpers ran out of quota on the last line, which the manager reviewed.
- **Still owed** (build plan 10.1d): the ordinal when only one leg executes in the finer bars; a plain `take_profit`'s exact-trigger settle against `take-profit.mdx` rule 3.

### The host test rewrite (and the bugs its review found)

*Completed 2026-11-22; Master P3 PASSED (Round 3 at `599307b`); merged `8d5bd5d`.*

**What was built (Worker 7).** `host-old/tests/` split into `unit/` (29 files, no host and no workerd, about 11 s), `integration/` (12) and `e2e/` (25). Shared fixtures (`test-host`, `in-process`, `fake-venue`, `model-server`, `threads-bundle`, `wait`, `tmp`), all under `tests/fixtures/`. `tests/run.ts`: tiered, parallel, with a per-file timeout that kills the process group. `coverage-map.json` maps every old test to its new one (63 files, 1,301 entries, 135 `// proves:` rules) and is guarded by a test that also checks titles. `context/workers/testing.md` and `host-old/tests/README.md`. Four testing-rule ratchets in `rules.test.ts`. No product edits by the rewrite itself.
- **The Master's review fixes:** no silent self-heal of a shared host; an `afterEach` health check; LIFO teardown of dedicated hosts that never touches a newer host in the same dir; shared-state tests isolated; realistic e2e timeouts. Bun's per-test timeout kills a test's child processes, the shared host included, so a test that can time out runs on its own host (`testing.md` rule 2).
- **Bugs the review found and fixed:**
  - **the `start-trade` fixture** (Worker 4, `b466bcb`) bound every trade to the orb's network thread. It now takes the attached thread that declares `trade`, and `quote_qty`. `permutations` went from a timeout to 206/6;
  - **a composer socket leak** (Worker 3, `3e2140e`, product): workerd's stderr was piped and never drained, so a stop could hang and the stop walk left folders behind. It now drains, bounds every stop, and has one owner sweeping processes and folders;
  - **door refusals erased by their rollback** (Worker 4, `72e9f64`, product, money path): `enter()` and its pre-transaction start check now commit the `refused` entry, with the ask as cause, and a replayed refused ask answers from its record (10.1d R3-2);
  - **kills not blocking new explorations** (`72e9f64`): `decideExploration` checks standing kills (10.1d).
- **The Master's rulings:** a door-refused exploration stays `exploring` (missions rule 9); a per-day cap starts no exploration and journals nothing (missions rule 5).

- **Checks:** the final full run (`bun tests/run.ts --jobs=3 --timeout=420`) took **872 s (14.5 min)**, against about 50 min serially before. `permutations` hit the 420 s per-file cap in parallel; alone it takes about 300 s at 206/6. Every other file matches or beats the quiet baseline (`context/reports/test-baseline-quiet.txt`), e.g. `deployments` 28/0, `findings` 14/5, `reflex` 17/19, `door` 76/4, `paper` 31/13, `parity` 14/3. `tsc` is clean.
- **Still owed:**
  - splitting `permutations` so it fits the per-file cap (Worker 7);
  - `paper`'s wrong-coin and wrong-decimals spend tests, which need a direct door call;
  - a strategy-scoped kill not stopping a new exploration (10.1d, money path);
  - triaging the remaining failures by cause.

### 9.4d · A resting exit sized as everything the trade holds (`qty: "held"`)

*Completed 2026-11-23; merged `2ced4fa`; Master PASSED (Round 1), keeping D1–D4.*

**What was built (Worker 4).** A sell order may say `"qty": "held"` on all seven sell types. It's refused at save on a buy (`order.held_buy`) and refused when sent if a modifier turns a sell into a buy. The venue wire schema is unchanged.
- **The door** resolves it inside admission: the minimum of the mission closable, the trade's `closableOfTrade` and the venue cap, floored onto the lot step, and refused at zero, below `min_qty`, or when two trades hold the coin. `spot.ts` splits `strict` into `strictQty` and `strictPrice`, so prices stay strictly on the tick (decision 42).
- **Moves:** a held move credits the resting stop's unfilled part. A partly filled stop's held or unsized replacement is placed at what's left.
- **Replay mirrors the door:** a rule-27 move over the oldest resting stop; a held resting exit over a resting stop is refused; an oco's lock is counted once; a fidelity gap whenever a limit-type sell is sold at market (until 9.4e).
- **`convert.ts`** writes "held" on `t_stop` and `t_sell`, plus a tick-snap `out` modifier fed by the reserved written values `instrument_tick` and `instrument_tick_places`, fitted from the instrument at every start, reload and test. A tick of more than 12 places is refused at fitting. An unfitted version doesn't start. `one-trade.json`'s `ot_stop` is "held".
- **Docs:** order rule 13, spot rule 8, door rules 27 and 29, `codes.mdx`, and the snap-to-the-tick tutorial (the f64 rounding and its 1e-9 epsilon).
- **Manager rulings, on the card:** the snap's tick is a written value filled at fitting, not a run-time call, so there's no unprotected window. The studio's numeric `t_target` stays until 9.4f, **a deviation from the Master's point 3**. Limit-type replay resting is 9.4e.
- **Manager fixes at merge (`3b64da4`):** `strictPrice` treated an undefined `asked` as strict. `errors`' close-during-wait test asserted "every action is an entry", which a now-resting held stop breaks; it now asserts its point: no sell, and the stop cancelled.
- **Checks:**
  - **Reviews:** Sol rounds 1–3 objected, and each finding was fixed; round 4 failed on Sol's quota. Opus medium objected in round 4, which was fixed, then APPROVEd the final review.
  - **Tests run alone:** testnet-96a 35/35, replay 69/69, tie 17/17 (9.4b's numbers unchanged), modes 31/31, fitting 31/31, parity 16/1 and composer-host 71/1 (both 1s also fail on main).
  - **The full run** (at a load of about 14): no file worse than main once the differing files were re-run alone, apart from the errors test fixed above.
- **Owed:** 9.4e (replay rests limit-type sells), 9.4f (an oco as an entry's stop; a lost oco re-placed), and 10.1d (fee netting in `closableOfTrade`; a numeric move over a partly filled stop drops the stop; replay keeps a replaced stop while a close is in flight).

### Test errors · every failing host test traced, classed and fixed where it was ours

*Completed 2026-11-24; merged `c45f71d` (Worker 6, `894c62f`); manager review. Sol 6.2 was retired as a gate by the owner on 2026-11-24, so no Sol verdict; Bundle A r3–r5 had Opus APPROVEs before the Sol-only rule.*

**What was fixed.** Each failure was classed P (product bug), T (outdated test) or E (environment), and each P fix landed with a failing test first.
- **Money path (P):**
  - A trigger on the wrong side of the price now is refused as "it would fire at once" (stop-loss, take-profit and oco "Refused when"). The rule is in `src/modes/triggers.ts`, used by the door's first `armStop` and by the replay before it counts locks.
  - Getting out never waits on a shut rate-limit gate: the instrument, quote and status reads for closes, cancels, stops and moves are urgent, and an entry's instrument is read once.
  - The replay's `unitsOf` writes the composer's exponent-form sizes (1e-12) out in full, as the live door does. Before, every buy in a year test was refused.
  - `paper-kit.js`'s statement read backs off per errors.mdx rule 11.
- **Composer and studio (P):**
  - The converter: `t_levels` passes on `target > 0`, quote reads are guarded, and a gate's `in_test` is mapped.
  - The studio refuses, by name, an interval no thread serves, a quote no need declares (at save), and a 2w deploy.
  - `batchEvents` keys `last` by room and reads bars only from `.bar.<iv>` rooms.
- **Tests and fixtures (T):**
  - Venue fixtures back off per read, timed by the clock tick.
  - Stops in compare, door and errors now rest before they fire.
  - Crash-killed hosts' composer folders are removed.
  - Rust `asks_user` reads the block's stable id; it had been red since f681b4e.
  - `cases.rs` counts strategy files only.
- **Checks:**
  - Main after the merge: tsc 0, unit 570/0. That needed a rebuild of main's composer wasm, which had been stale since 2026-11-22.
  - Rust 180/0, door-stops.workerd 10/0.
  - e2e, one file at a time at load under 8: compare 19/0, deployments 28/0, door 80/0, paper-limit 29/0, errors 17/0, paper 44/0, capabilities 36/0.
  - The report is at `context/reports/test-errors/STOP.md`.
- **Still red:**
  - Two known P reds, both on 10.1d for the Master: parity's host pause (1.5–4.0 s against 1.5 s) and the year test's speed (about 110 s against 100 s, about 0.5 s per simulated day).
  - Twelve e2e reds that also fail on main: agents 4, findings 2, permutations 5, revoke 1. Main's baseline ran on the stale wasm, so whether they were already there is not proven, but they fail on the merged code and are owed now.
- **The 12 reds, closed (`dd84e2a`, 2026-11-24; Worker 6, Opus then Neon; manager review).**
  - **P, money views:** `GET /orbs/:id/balances` with no threads running answers 200, with each asset unpriced and why (valuation rule 2), not 503. `orbBalances` prices inside its try, and only a NoValue makes an asset unpriced.
  - **T:**
    - findings undeploys the strategies it left on the shared host, whose 1 s explorations had piled up about 90 missions.
    - agents cleans the composer dirs of hosts it SIGKILLed (as door's G6 does); a SIGTERM leak still fails.
    - kills' "arm a stop" uses 0.75, valid as a first arm and as a move up.
    - permutations-mission's archive cell uses `x:reject-ok`.
    - revoke asserts `400 connection.missing_trade` and that no mission starts.
  - **Checks, one file at a time:** permutations-core 124/0, -kills 39/0, -mission 49/0, revoke 14/0, findings 19/0, agents 14/0. On main after the merge: tsc 0, unit 570/0. The report is at `context/reports/e2e-reds/STOP.md`.
  - **Left red:** only the two speed P reds on 10.1d.
- **Q list, to the Master:** which refusal names a buying oco on paper (spot "Refused when" has two rows that fit and doesn't rank them); the stale Note at strategies.mdx:178; `in_test` honoured for every strategy; the converter's indicators.

### 10.1e · Old things gone

*Completed 2026-11-24; merged `4868d7ab` (Worker 4, `c57fc448`..`1c4586f1`); manager review.*

- **Ported first (`c57fc448`, `2e122aad`):** every law-proving test ported to native strategy files (`versionFileFor` on current deployment, `openProblem` in `prepareBatch`), and revoking a thread now winds down every strategy reading it across data room, market room, or tool (`864f124b`, Master catch).
- **Boot check (`7e1f753b`):** `stopOldDeployments` replaces boot conversion — stops `awaiting_approval`/`fitting` old rows, winds down active/paused/winding-down old rows at `reduce` with a named issue, leaves stopped/file rows untouched, and is idempotent on restart.
- **Deleted bottom-up:**
  - Step 3 (`7c8e9dc8`): deleted `composer/convert.ts`, `bench/parity-fixtures/generate.ts`, `POST /templates` blocks branch, `convertTemplate` fallback, and Q4 host-fitted tick code.
  - Step 4 (`cd8e42af`): deleted old template/block/needs/defaults shapes (`BlockKind`, `Needs`, `StoredDefaults`, `createTemplate`, `ONE_TRADE_BLOCKS`, legacy branches).
  - Step 5 (`da95bb43`): forward migration `0043-old-template-shape` drops `blocks`, `entry`, `defaults`, `needs` from `template_versions`.
  - Step 6 (`1b6a362f`): removed all 5 Q5 old-data readers (`readSetup` pre-M2b, `withoutOldBus`/`BeforeModes`, flat saves, orb-less dispute keys, word-less paper orders) with forward migration `0044-q5-drop-legacy-data`.
  - Step 7 (`1c4586f1`): deleted old probe, strategy-blocks, and compile-approval app screens (13 files, 4,733 lines removed), extracted live deployment types to `app/src/types/deployment.ts`, and regenerated `routeTree.gen.ts`.
- **Checks:** `bun run check` clean (`@agentix/kernel`, `@agentix/app`, `@agentix/host-old`), host-old unit `573/0`, `packages/spec` `1839/0`.

### 10.1d (known faults F0–F22) · Money-path, replay, composer, and speed fixes

*Completed 2026-11-24; merged `9116a6e3` (Worker 6, `fc1b147e`..`fc1f454f`); manager review. The 6 original move-time items of 10.1d remain in `build-plan.md`.*

- **Load-aware runner (F0):** `host-old/tests/run.ts` waits while 1-min load ≥ 8 (cap override only when `active === 0` so high load never stacks concurrent e2e files).
- **Money path (F1–F9):** `firesAtOnce` on stop moves/second stops; numeric-qty stop move re-placed at remaining qty after partial fill; base-coin fees netted per trade in `heldOfTrade`/`closableOfTrade`; strategy-scoped kills block new explorations; `exitScope` rechecks `killId` inside transaction; `admitClose` `"held"` picks holding trade in group; `stampClosePrices` quote read urgent; `paper-kit.js` statement backoff timed from clock tick; `mission.closed` attributed to closing actor.
- **Replay, composer & Master D-rulings (F10, F12–F22):** replay `closeMission` returns `failed` while close in flight; restart prep strips boot-closed explorations; running composer retires closed exploration instances in place; replayed asks on closed missions answered from record; compare halves reused only from same attempt; ordinal descent keeps `[lo, hi]` whole and flags `guessed`; plain `take_profit` gets bar-open gap + adverse slippage (D4); compare flags `fidelity_gaps` on older versions (D8); mode shape rules checked before thread declarations/paper simulation (D5); `pure: true` tools execute on replay `gather` (D3); `in_test` enforced & disarmed in composer via `unsupplied: string[]` (D2); compact bars + off-main-thread `canonicalHash` + lazy `streamBatchEvents` in worker (D1 p1: parity host pause 2,821 ms → 496 ms, reflex year test 100.5 s → 81.5 s).
- **Full-suite wall time:** **16.1 min** (`965.9 s`, down from 23.1 min at M0 and ~50 min old). Report: `context/reports/10.1d/STOP.md`.

### 9.4e · The replay rests limit-type sells

*Completed 2026-11-24; merged `feat/9.4e` (Worker 6, `bef479bd`) + manager tie-breaker fix; manager review.*

- **Resting limit-type sells:** `replay.ts` rests `limit` (close-side), `stop_loss_limit`, and `take_profit_limit` sells using `paper-core.js`/`fill.js`'s `firedInBar` limit rule (slipped and capped at `>= limit`), latches trigger activation across bars, cancels all resting limit-type sells on whole close, and removes the temporary 9.4d fidelity gap.
- **Declared-type check:** `studio.ts` populates `batch.allowed.orderTypes` from `manifest.capabilities.trade` and `replay.ts` refuses undeclared order types by name.
- **Manager review catch:** Fixed `replay.ts` tie-breaker (`stopEntry`/`targetEntry` pairing) so a resting `stop` + resting `limit` sell only enters the tie-breaker when the `limit` actually fires (not re-evaluating the stop).
- **Cleanup:** Mirrored `paper-core.js:274-277` quote-loop removal of `thread === env.PAPER?.thread` (Master Review 2 non-blocking note).
- **Checks:** `bun run check` clean, `host-old` unit `626/0` (incl. `replay-limit-sells.test.ts` 6/0), `integration/replay.test.ts` `63/0`, `packages/spec` `plan.test.ts` `36/0`.

### 9.2f · Two screens the ledger still owes

*Completed 2026-11-24; merged `feat/9.2f` (Worker 4, `e16a3af5`); manager review.*

- **Tradespace policy screen:** `app/src/controls/policy.ts` + `app/src/routes/controls/policy.tsx` read `GET /tradespace/policy` and save `PUT /tradespace/policy` (`max_at_risk_usd`, `thresholds`) plus sector `reserve_floor_usd`, working even before a sector is selected.
- **Adopt foreign position button:** `app/src/api/hooks/use-issues.ts` + `app/src/routes/_main/issues/$id.tsx` add `Adopt into Agentix` (`POST /orbs/:id/adopt`) beside `Mark outside Agentix's care`, showing the asset pair and formatted amount.
- **Checks:** `app/src/controls/policy.test.ts` `3/3`, live host `GET/PUT/GET /tradespace/policy` 200 OK, `packages/spec` `plan.test.ts` green.

### 9.4f · An oco is an entry's stop, and a lost oco is re-placed

*Completed 2026-11-24; merged `feat/9.4f` (Worker 6, `6b2f97f7`); manager review.*

- **Docs:** Amended `composer/overview.mdx` (rules 12 & 13) and `blocks/order.mdx` (rules 3, 4, 6) per Master D7: a valid spot `oco` sell with a plain `stop_loss` leg (no limit `price`) qualifies as an entry's stop, checked against `oco` (not `brackets`), and is re-placed sized `"held"` on unexpected loss.
- **Composer (`packages/composer` + rebuilt `dist/composer.wasm`):** Shared `is_qualifying_stop_fields` and `stop_trigger_field` across `check.rs`, `shell.rs`, and `cycle.rs`; `order.rs` exempts `oco` from `brackets` and re-places lost `oco` sized `"held"` (`oco_stop.rs` 5/5).
- **Host (`host-old`):** `door.ts` (`stopTriggerOf`, `activeStop` includes `oco`), `trading.ts` (emits `gone` on unexpected loss or partial-fill-then-loss, never on sibling fill or `by_us`), `expectations.ts`, `lanes.ts`, and `replay.ts` (`oco-stop-and-gone.test.ts` 6/6).
- **Checks:** `cargo test` 0 fail, `bun run build:composer` (`imports nothing`), `packages/spec` `1837/0`, `bun run check` 0 errors, `host-old` unit `632/0`, `integration/replay.test.ts` `63/0`.

### 9.7a–9.7f · Mission workspace, mode registry, dashboard rails, Observatory polish & stop/exit guard

**2026-11-27** · Commits `438a4711`, `8674538c`, `aa884786` (Manager + Workers 4 & 5).

- **9.7a (Sidebar, navigation, history & kill labels):** Replaced `reduce / freeze / flatten` UI labels with `Drain / Freeze / Liquidate` + 4-word sublabels in `kills.tsx`; fixed sector-pane double-click bug (`space-carousel.tsx` clearing Embla's latched `preventClick`); added accurate outcome badges (`Won` / `Lost` / `Stopped` / `No entry`) and eliminated right filter bar CLS in `history.tsx`; raised sidebar `z-40` above `<Header />` `z-30`; moved collapsible Pinned above Issues; renamed `"Change icon & theme"`; added inline New Sector + `+` menu, `lastRouteBySector` history, and SSE-driven sidebar PnL (`realizedFromFills`, `unrealized_usd`, `working_up` / `working_down`).
- **9.7b (Widgets & Panes Spec):** Authored `docs/reference/ui/widgets-and-panes.mdx` (12 rules separating dashboard `1x1`/`2x1`/`1x2`/`2x2` widgets from Mission `PanelRight` micro-app panes) and shared TS contracts in `app/src/types/widgets-and-panes.ts`.
- **9.7c (Mission workspace & mode registry):** Built spec-driven `app/src/modes/` registry (`spot`, `perp`, `future`, `option`, `pool`, `outcome`); redesigned Mission view with T3-style floating glass composer & right inspector (`SquareMenu` icon), collapsible per-orb live `Accounts` (spot vs. margin/MT5 keys), `Positions` grouped by `(pair + venue)` with nested legs and MT5 execution breakdown (`Gross`, `Fees`, `ROI`, `Held`, `Notional`, `S/L`), true dockable `PanelRight` drawer (`mission-pane-drawer.tsx` hosting `live-strategy` + thread panes), historical range/multi-asset chart drawer (removed `"Live · SOLUSDT"`), and persisted `"Add / Edit summary"` on concluded missions.
- **9.7d (Observatory audit & fixes):** Audited and fixed `orbs/$orbId.tsx`, `threads/index.tsx`, `threads/$id.tsx`, `agents.tsx`, `policy.tsx`, and `kills.tsx`.
- **9.7e (Dashboard rails & global scrollbars):** Wired left-to-right `rAF` 2-finger flick + drag-pause brake (`ambient-rail.ts`, 9/9 tests) directly into `CardRail` (`marquee={true}`); wired Zune-style vertical bounded widget rails (`ZuneWidgetRail`) natively into `DashboardCanvas` (`layout: "horizontal" | "vertical"`); applied whisper-thin auto-fading scrollbars globally in `styles.css`.
- **9.7f (Strategy canvas, stop/exit guard & multi-orb launch):** Added tldraw-style pan/zoom to `live-flow.tsx`; guarded `sol-pullback.json` `sp_11` (`above stop` → resting `stop_loss`, parallel `<= stop` → immediate `market` exit); gated `stop_resting_seconds` in `expectations.ts` via `venueSupportsStopLoss()`; added consecutive refusal collapsing (`app/src/journal/collapse.ts`) in the mission journal; added 1–2 orb freestyle launch in `live-builder.tsx`.
- **Checks:** `@agentix/app check` 0 errors, `app` unit tests `33/0` (158 assertions), `host-old` `tsc --noEmit` 0 errors, `starter-strategy.test.ts` + `scout-block-tools.test.ts` `7/0`.

### 12.3c · The treasury: wallets, their engines, and the chain list

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3c-wallet-pkg.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** `packages/wallet`, with engines as plugins (`local`, Openfort, ZeroDev), and the chain list in `packages/wallet/src/chains.ts`, which checks a node's health through `eth_chainId` and `eth_simulateV1`. The Treasury screen at `/observatory/treasury` draws its create form only from an engine's `config`.
- **Checks:** `packages/wallet` `40/0`; `host-old/tests/integration/treasury-host.test.ts` creates a wallet on each engine, with Openfort mocked at its HTTP edge, and greps every response for secrets.

### 12.3d · An orb's wallet: made from a treasury wallet when the orb is created

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3cd-host-and-pipeline.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** an orb on a chain gets its own wallet account from the treasury wallet you pick, and a paper orb gets none. A creation retried with the same provisioning id ends with one orb and one account.
- **Checks:** `treasury-host.test.ts`: two orbs from one wallet get two addresses, and a crash and retry ends with one orb.

### 12.3f · The manifest names the contracts a thread calls

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3f-treasury-ui.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** `sign.contracts` in the manifest, a contract on a chain not in `sign.chains` refused by the schema, and a release that adds a contract waits for trust.
- **Checks:** `packages/spec/tests/sign-contracts.test.ts` and `host-old/tests/unit/sign-contracts.test.ts`.

### 12.3j · The door sets a chain swap's limits, and decides when it needs you

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3j-door-and-orb-ui.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** `host-old/src/trading/chain-limits.ts`. The door works out a chain swap's `min_out`, or its `max_in` when the buy is sized in the coin bought, from your price source at 1% slippage. It keeps 1 HSK of gas that it never trades, closes a coin whose price is under 15 minutes old at double the slippage, raises an issue for a close with no price, and sends a buy of a token with no price to you before `sent`.
- **Checks:** `host-old/tests/unit/chain-door-limits.test.ts` `9/0`.

### 12.3a · The first chain wallet: signing only what the door admitted, checked on-chain

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3cd-host-and-pipeline.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** the signing pipeline in `packages/wallet/src/pipeline.ts` and the host's `host-old/src/wallet/sign-handler.ts`. They sign only what the door admitted, every batch carries `AgentixCheck`, and a send's signed bytes are stored before it is broadcast. At boot, a send the node doesn't know is sent again from those bytes; one the node refuses for good is failed and frees its budget; a `reserved` send with no handle is freed. Settling a send is compare-and-set, so its fee is journaled once.
- **Checks:** `packages/spec/cases/wallet.json` runs `threads/bindings/wallet.1` to `.5` on a local Anvil chain (`packages/wallet/tests/pipeline.test.ts`), with `sign-handler.test.ts` and the Anvil end-to-end test `wallet-e2e-anvil.test.ts`.

### 12.3e · The wallet's contract for threads: a standard provider in the sandbox

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3eg-provider-and-hsk-thread.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** `host-old/src/sandbox/wallet-provider.ts`. A thread reaches the wallet as a standard EIP-1193/5792 provider, `env.wallet`, which answers sends only during the door's call. `eth_sign` returns `4200`, and an untrusted release gets `4100`.
- **Checks:** `wallet-binding.test.ts` and `wallet-sandbox.test.ts`.

### 12.3h · Moving money: funding an orb, sweeping it back, and sending out

*Completed 2026-12-03; on `main` as `976a6923` and `d09a9774`, with a follow-up for retries after a revert. Workers 3 and 4 built it (report `context/reports/12.3ih-zerodev-and-transfers.md`), then review fixes by the Manager. 12.3g and 12.3i are built but still owe their proofs on a real chain, so they stay in the plan.*

- **Built:** `host-old/src/wallet/transfers.ts`: fund, sweep, withdraw and orb-to-orb, with a 24-hour wait on a new address, and a paper orb refusing `transfer`. Each transfer posts `transfer` once per orb, and a retry with the same `transferId` never sends twice. A transfer that reverted or failed says `settled`, so the app starts a new transfer on retry, and after a timeout it keeps the same id.
- **One spelling for chain assets:** `native:<caip2>` and `erc20:<caip2>:<checksummed address>`, as the chain thread names them (`docs/reference/threads/assets.mdx`). Transfers refuse the flipped form and another chain's names.
- **Checks:** `treasury-transfers.test.ts` (`threads/tools/transfer.1` to `.8`, on Anvil), and the app's treasury tests `8/0`.

### 12.3k · Wallets in folders: one address per chain type, routed by network

*Completed 2026-12-03; on `main` as `165e1872` to `56b78a74`, plus the 12.3l commit that took the host's last node calls. Workers 3 and 4 built it on cards in `context/workers/tasks/12.3k-*.md` (reports `context/reports/12.3k-*.md`), reviewed and partly fixed by the Master. Design: `context/design/wallet-folders.md`; decisions 65 to 68.*

- **The layout:** a Treasury per sector; in it a folder per orb; in that, one address per chain type, each with the engine connection you picked; each address branching into networks, each with its own gas reserve. No root address, no Fund, no Sweep: money arrives at an orb's own address and leaves by Withdraw to an address on the sector's list (after its 24-hour wait) or by orb-to-orb inside the sector. Migration `0048` moved the old rows; old treasury addresses are kept as `retired_addresses`, and one holding money raises `money_at_retired_address`.
- **Three plug points, each a spec in `packages/wallet`:** the chain type (`chain-types/`, EVM first) builds, guards, simulates, verifies, submits and reads; an engine holds keys, says what it can hold per chain type, answers `covers(chainType, network)` at run time, makes addresses, and only signs what the chain type built (ZeroDev sends its own user operations); a network is a row. One set of calls (`wallet/`: `createOrbAddress`, `addNetwork`, `transfer`, `recover`, `balances`, `depositAddress`) runs against a store and books the host implements. `host-old` only wires; its transfer machine, EVM node calls and `wallet-provider.ts` are gone.
- **Routing:** `env.wallet.request({ scope, request })` (CAIP-27); one check refuses with `4100` a network not on the orb's address or not in the release's `sign.chains`, reads included. The door takes a trade's network from its instrument and holds back that network's gas reserve. A thread asks for a network with `wallet_addEthereumChain`, which raises an issue for you; you can add one yourself.
- **Bugs fixed first:** gas posted as a fee leg on every orb-paid transfer, and burned gas of a reverted send or swap booked once; orb-to-orb refused across sectors; every check before an engine makes an address; each Openfort connection with its own key at call time, and Openfort declaring only what it implements; decision 68 for a buy of an unpriced token.
- **The app:** the Treasury moved under the active sector: folders, addresses with their engines, networks with balance, gas reserve, deposit address and a real QR code (drawn by `uqr`, decoded back in a test), Withdraw and orb-to-orb, installed engines, and an engine picker per chain type when making an orb.
- **Differed from the plan:** Openfort's SDK lists no signing chains, so its `covers` answers from what it declares and says so. One gas formula (the swap path's) now serves swaps and transfers. Found in review: a port that dropped the nonce and gas price, a fake QR, a retired-address check that dropped what it found, and a delegation check lost in the move that cost two nonces per swap; each fixed with a test that fails without it.
- **Checks:** `packages/wallet` 97/0 (engine and chain-type conformance, byte-identical build+sign, transfers, provider); host: migration, sign-handler (two networks on one address, `4100` on reads and sends), chain-door-limits 9/0, treasury-host, treasury-transfers, networks-and-d68, the Anvil end-to-end test, `agx test threads/hsk-chain`, rules 15/15; the app's Treasury and orb-creation tests.

### 12.3l · Solana as a second chain type

*Completed 2026-12-03 on `main`. Worker 4 built the chain type, keys, kit and docs, Worker 3 the host side; spikes in `context/design/solana-spikes.md`; decisions 69 and 70.*

- **Built:** `packages/wallet/src/chain-types/solana/` behind the same spec as EVM: base58 addresses, `native:` and `spl:` names, SOL and SPL transfers creating the receiver's token account, the blockhash as `nextNonce`, fees by compute units, simulation with token balance changes and rent allowed, submit/status/resend while the blockhash is valid. The guard appends Lighthouse's `AssertTokenAccount(out account ≥ before + min_out)` (immutable on mainnet-beta; no audit report found, a known gap). Transactions with address lookup tables are refused. The local engine holds ed25519 keys; Openfort and ZeroDev don't declare Solana. `solana(env.wallet, network)` gives a thread a `TransactionSendingSigner`. The host seeds mainnet-beta and devnet, gives an orb one address per chain type its thread needs, and routes `solana:` scopes through the same `4100` check.
- **Differed from the plan:** the pipeline stopped taking EVM-shaped node calls from the host; it takes only `node(chain)` and asks the chain type, which is what let Solana through without the generic code learning it.
- **Checks:** on a local `solana-test-validator` with Orca Whirlpools' SOL/USDC pool cloned from mainnet-beta: the guard reverts a swap below `min_out` and lets one at or above it land; a thread's swap runs through the pipeline end to end (real simulation, guard, local signature, USDC arrives); plus the P9–P11 and P14 proofs; `chain-type-solana`, `solana-host`, conformance for both chain types.

## Panels

The one panel step done so far; the rest is phase 13 of the plan.

### U0 · Hostile panels on the web

*Done 2026-11-06.*

**The step.** The host's panel check and the hardened script; every hostile row in the [thread UI plan](../docs/project/thread-ui-plan.mdx) run in Chrome, Firefox and WebKit, with a control proving each attack fires when its defence is removed. It can kill the design, so this phase starts here

**Proved by.** No hostile panel reaches a network, the app or a secret

**What was built.** in Chrome and Firefox, against 136 hostile inputs. WebKit was left out by your decision. Open: decisions J and K, before 13.2


## The order of work, and what was rejected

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
| A real venue before real MCP and `agx test` | proves things sooner, but the thread gets rewritten, and it has no kit to be written against. Your priority is the standard behind each claim. **After them** |
| Everything left in one big 3.1 | real MCP, the gateway and outside clients change different things, and would land untested together. **Three slices** |
| The move before the flows | everything moves twice, or stops moving while it is rewritten. **After the flows**, by your call |
| Thread panels sooner | nothing before them needs panels, and their `connect` and buttons need 3.2 and phase 7. **Last**, by your call |

## Issues, and the step that answered each

### The first issues

| Issue | Spec | Step |
|---|---|---|
| Limits in USD | [thread spec](../docs/reference/threads/manifest.mdx) | 1.4, 2.1 |
| A waiting stop blinds the check | [reconciliation](../docs/reference/laws/reconciliation.mdx) | 2.2 |
| Signals on the same bar | [agents](../docs/concepts/agents.mdx) | 2.3 |
| Trades the venue makes without us, and the accidental short | reconciliation, thread spec (reduce-only) | 2.2 |
| A manual trade with no strategy | [a trade you ask for](../docs/concepts/strategies.mdx): it is a one-trade deployment, so it always has an exit | phase 7 |
| Exit rules pinned | — | 2.3 |
| One kill switch | [kill switch](../docs/reference/laws/kill-switch.mdx) | 1.1 |
| Balance changes with no trade | reconciliation | 2.2, 2.5 |
| Long and short | thread spec | 1.5, 2.1, 2.3 |
| Rules checked after the fact | — | 2.1, 2.3 |
| Bars skipped | — | 2.3 |
| Storing tape | [the bus](../docs/reference/threads/rooms/overview.mdx), thread spec | 1.3 |
| Pollers where data should flow | the bus | 1.3 |
| The studio's own trading copy | [one engine](../docs/concepts/strategies.mdx) | 1.2, 2.4 |
| Transfers and signatures | [wallet](../docs/reference/threads/bindings/wallet.mdx) | 12.3 |
| Crash testing | — | 0.5, 11.1 |
| Ids too long for Binance | thread spec | 0.2 |
| Paper with made-up prices and no balance check | [the paper venue](../docs/reference/threads/paper-venue.mdx) | 2.1b, 2.2 |
| Rate limits, venue errors, crashing for no good reason | [thread spec](../docs/reference/threads/manifest.mdx), [when things break](../docs/concepts/failures.mdx) | 2.2b |
| Connecting to a venue | thread spec: secrets, and the install description | 3.2 |
| Thread panels on the web and in a GPUI app, with no author JavaScript | [UI panels](../docs/reference/threads/panels.mdx), [the plan](../docs/project/thread-ui-plan.mdx), [the research](thread-ui-research.md) | U0 to 13.7 |

### Issues from the 2026-11-07 model change, closed

The ones still open were folded into the steps of [the plan](build-plan.md) that answer them.

| # | Issue | Answer | Step |
|---|---|---|---|
| 1 | `trade.sides` sat above every kind of trade, so a thread couldn't say "spot long, perp both" | **done:** one key per mode, each with its own settings | 3.2b |
| 2 | A deployment and a mission are shaped like spot: one `pair`, one `side`, one `qty`, in 279, 138 and 172 lines, and `one_open_mission_per_pair` in the database | **done (M2a, M2b):** lists everywhere, and a trade is its mode's own JSON, stored and sent whole. Nothing above `modes/` reads a side or a size | M2b |
| 3 | A `pair` is parsed above the thread, against the spec. `reflex/bars.ts` guesses `USDC` for a missing quote, and the split or replace is copied into several files | **done (M2a):** nothing above a thread parses a name; one set of helpers writes addresses and subjects | M2a |
| 4 | My modes spec mixed what you hold with how the account is funded. `portfolio::margin` isn't a trade, and `*::cross` is partly the same | **done in the docs:** funding is a setting on the orb, `portfolio` is one of its values, and `*::cross` draws on the pool | M1 |
| 5 | The same list can mean different things | **specced:** a mode owns the inner list, a strategy the outer one | M1 |
| 6 | Nothing stops a wrong list, such as `[x, y, z]` as spot | **done (M2a):** `readAssets`, at the door and in `agx test`. At install it waits for `trade` to carry `mode` | M2a |
| 7 | I proposed a composite spec such as `basis` | **dropped:** a composite is a strategy over more than one orb | 12.4 |
| 10 | My idea of a group of one-pair deployments | **dropped,** for issue 9's answer | — |
| 16 | Blocks a thread contributes may be third-party code | **dropped, 2026-11-07:** a thread supplies data and never adds a block, so no third-party block code runs. Blocks read a thread through a connection ([connections](../docs/reference/composer/connections.mdx)) | — |
| 23 | Retiring `pair` touches your words page, thread URLs and bus subjects. `market://ETH/USDC/ohlc` already reads as a list | **done (M2a):** a thread's `display`, and missions keep it to show | M2a |

## Admitted as not done, then done

Each was named as a gap when its step landed. The gaps still open are in the plan's [ledger](build-plan.md#every-feature-and-what-it-still-owes) and its [open list](build-plan.md#still-open-and-not-tied-to-one-feature).

| What | How | Step |
|---|---|---|
| Quotes and data firing live blocks, lightly tested | **done:** tested end to end | 2.7 |
| Threads aren't real MCP | **done:** real servers, with a helper | 3.1a |
| `read` is a stopgap: no declared-surface check, a crude choice of thread, and the model must know URLs | **done:** generated tools from the manifest | 3.1b |
| A new thread gives agents nothing | **done:** the same | 3.1b |
| The scout can't read | **done:** reads under its deadline, recorded | 3.1b |
| Six files call threads | **done:** one read function | 3.1b |
| `journal://recent` is in no spec | **done:** Agentix's own reads go in the spec | 3.1b |
| An outside assistant has no endpoint, and REST's token does too much | **done:** `POST /mcp`, its own token and budget | 3.1c |
| No thread can reach a network | **done:** public addresses, with `hosts` as what you see; not enforced, by your call | 3.2a |
| Nothing checks a thread against the spec | **done:** `agx test`, for authors | 3.3 |
| The statement and orders never met a real venue | **done:** a Binance testnet thread | 3.4 |
| Older clients' `resources/subscribe` | **not doing it:** it needs the old GET stream, and they still get reads and tools | — |

## Why each open item was placed where it was

Written 2026-11-06. Everything found open was tried in every step that could hold it.

| Open item | Places it could go | Goes in | Why not the others |
|---|---|---|---|
| Steps 2.1b to 2.7 uncommitted (rule 7) | now, as one commit · split by hand per step · at 10.1 | **now, on your word** | The steps overlap in the same files, so splitting by hand invents history. 10.1 would move everything while uncommitted. 3.1a touches every thread, so it is safest committed first. Until you say so, each step keeps a safety copy |
| The test run's hook timing out | now · 10.2 · only if it returns | **closed now** | The one hook left on the 5-second default is the temp cleanup, and it passes with more time. By elimination, not measured |
| Depth has no listener or publisher | a block · 3.3 · 3.4 · 13.2 | **3.4 publishes, 13.2 listens** | No block can read depth. 3.3 only checks what a thread declares |
| The rest of real venues | 3.3 · 3.4 · 12.1 | **3.4, spot only; 12.1 the other kinds** | 3.3 is a kit with no venue. Spot first. Others come as modes |
| A perp, option, pool or outcome thread never run; a closed market never seen live; pool fills in a test | 3.4 · 3.2b · 12.1 | **12.1, new** | 3.4 is spot. 3.2b models margin, with no real thread. Each needs a running thread |
| U0's decisions J and K, and C to I | now · 13.1 · 13.2 | **before 13.2** | Nothing is built on them earlier. 13.1 tests Blitz whichever way J goes |
| An action stuck `unknown` blinds its orb | now · 3.3 · 3.4 · 11.1 | **3.4, before its first order** | Real lost replies start there, and it is host logic, so 3.3 can't catch it. Waiting for 11.1 would run a real venue half blind. It can't be proven honestly on a thread that never loses a reply, but the rule itself gets a fixture test |
| My numbers: gate wait, retry, silence after three rechecks | 10.2 · 3.4 | **3.4** | They are correctness guesses, not speed, and a real venue is the first thing to measure them against |
| Revoking trust has no raiser | 3.1b · 3.2 · 9.2 · 13.4 | **done in 3.2c** | A release can do little harm before it holds a key. The screen for it comes with 9.2 |
| Slippage, delay, the officer's review on real fills | 3.4 · 8.2 | **3.4** | Already there; the shadow reads them later |
| No install screen | 3.1b · 9.2 · 13.4 | **9.2** | 3.1b supplies the facts; 9.2 is the first app screen on them. 13.4 is too late for 3.2's keys to feel safe |
| One pair per test | now · phase 7 · 8.2 | **phase 7** | Pairs per deployment arrive there, and a test is the whole deployment. The shadow reads what phase 7 gives |
| Indicators you write or threads contribute | 2.x · phase 7 · 12.4 | **phase 7** | It belongs with the template folder and thread blocks |
| Reserve floor and tradespace limits unbuilt, though the policy page lists them | now · 3.4 · phase 7 · 8.1 | **8.1** | Testnet money needs no floor, and they read the same USD sums 8.1 builds. Must be done before a small live trade, which comes after 8.1 |
| A paper report doesn't list its gaps; a fill's USD value | 8.1 · 9.2 | **8.1** | It is a view, and 9.2 only draws it |
| The door sends no limit order | 3.4 · phase 7 · 9.4 | **9.4** | Nothing asks for one until a target can rest |
| The scout's batch; check-ins; the scout asks you; its deadline | phase 7 · 9.5 | **9.5, new** | phase 7 is already large, and none of these blocks it. Today the earlier signal wins, which is safe |
| Two owners left, casts and ids, stored JavaScript blocks, the host stopping as a kill | now · 10.1 · 11.1 | **10.1** | The composition pass is where owners change. No behaviour depends on them |
| Suite takes 12 to 17 minutes; one WebSocket per sandbox | now · 10.2 | **10.2** | You set existence before speed |
| Wei in expressions, wallet, transfers, bridges, lending | 3.4 · 12.3 | **12.3, new** | Binance sends no wei. They need a chain, and a threshold's doubles lose only far digits until then |
| Legs on two orbs; notifications | 4.x · 12.4 | **12.4, new** | It needs its own spec, and everything before it works without it |
| Limit in another asset refused, not converted | 8.1 · never | **stays** | Decided (state machine N): a USD limit measures anything, so nothing is lost |
| The sweep's timer | 3.4 · stays | **stays** | The bus page keeps it as the fallback for what has gone quiet |

## The old step numbers

Steps still open were renumbered on 2026-11-10, and docs, code and tests were moved to the new numbers. The history keeps the numbers of its own steps.

| Was | Is | Step |
|---|---|---|
| M3a | 6 | The composer |
| M3a.1 to M3a.8 | 6.1 to 6.8 | its eight parts |
| M3b | 6.9 | A strategy over more than one orb |
| M4 | 6.10 | A test is a replay |
| 4.1 | 7 | Strategies, as a group |
| 4.1b | 7.1 | A trade you ask for |
| 4.1c | 7.2 | The scout fits |
| 4.1d | 7.3 | The template folder |
| 4.2 | 8.1 | Truthful views |
| 4.3 | 8.2 | The shadow |
| U1 | 9.1 | The app shell |
| 4.4 | 9.2 | The app's trade screens |
| 4.4b | 9.3 | The app's control screens |
| 4.5 | 9.4 | Exits that do more |
| 4.6 | 9.5 | What the agents still can't do |
| 4.7 | 9.6 | Before a small live trade |
| R1 | 10.1 | The move |
| R2 | 10.2 | Optimise, with numbers |
| 5.1 | 11.1 | The simulator |
| 5.2 | 11.2 | Decide on Effect |
| 3.6 | 12.1 | A mode when something needs it |
| 3.5 | 12.2 | Wrapping an MCP server |
| C1 | 12.3 | The first chain thread |
| C2 | 12.4 | `together` |
| L1 | 12.5 | The AI review |
| U0b | 13.1 | Blitz inside GPUI |
| U2 | 13.2 | Show a panel |
| U3 | 13.3 | Dashboard cards |
| U4 | 13.4 | Connect |
| U5 | 13.5 | Buttons |
| U6 | 13.6 | Panel logic |
| U7 | 13.7 | The GPUI app |
