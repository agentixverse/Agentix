# Agentix: deep validation

Written 2026-10-19. Sources: all 18 folder reviews in `agentix-retarded/context/folder-reviews/`, the spec and permutation docs in `agentix-retarded/context/architecture/`, and the full Codex design thread (session `01a0f249…`, Sep 30 – Oct 15).

**What this document is:** the reviews found about 150 separate problems, folder by folder. Read one folder at a time, they look like 150 small bugs. Read together, most of them come from about 11 underlying causes. This document names those causes, shows the chain of evidence for each across the reviews, challenges the current rebuild plan, and turns the result into an order of work.

**Path note:** the reviews link to `/agentix/host/...`. That code now lives in `/agentix-retarded/host/...`. Codes like "06 F01" mean "review 06, finding F01".

---

## 0. The short version

| # | Root cause, in plain words | Why it matters for beta | Seen in reviews |
|---|---|---|---|
| RC1 | **Nobody checks "are you allowed to do this?" at the moment it's done.** The checks are scattered across routes, tool wrappers and binding constructors, and the function that actually touches money or data trusts whatever IDs it's given. | Users can move their orb into someone else's sector, a worker can sign with another orb's key, the agent can trade on another user's orb. | 04, 05, 06, 07, 10, 13, 14, 16, 17, 18 |
| RC2 | **A trade has no permanent identity and no "we don't know yet" state.** | A trade the venue really executed can be recorded as failed, retried as a second trade, or vanish from holdings. | 04, 06, 07, 11, 13, 14 |
| RC3 | **The same strategy code means different things in different places.** Measurement runs Python, the live monitor regex-reads the Python text, gates run in a Node VM, replay feeds different facts. | A tested strategy is not the strategy that runs live. That breaks the core promise of the product. | 03, 04, 11, 12, 13, 17 |
| RC4 | **The "one supervisor" agent doesn't exist yet.** There is a model call reached from several entry points, each with different admission, cancellation and failure rules, and a "wake" that only writes a log line. | The agent can act on closed missions, lose track of its own runs, and never actually receive a reflex's ping. | 04, 05, 06, 14 |
| RC5 | **Lifecycles are status strings that anyone can overwrite, and multi-step operations aren't durable.** | Pausing doesn't work on a fresh install. Undeploys strand live positions. Orb creation leaves half-made records. | 01, 02, 05, 09, 10, 11, 12, 13 |
| RC6 | **Things are identified by names, array positions or hashes that skip parts of the data.** | One orb's worker gets reused for another orb. Settings changes are ignored. Versions flip back and forth. Old trades get attached to new folders. | 02, 06, 09, 10, 12, 13, 16, 18 |
| RC7 | **The types say one thing and the runtime hands back another.** | Dates arrive as strings, booleans as `1`, Python `False` reads as true, journal events carry the wrong payload. Code that trusts the types breaks. | 02, 06, 07, 08, 12, 13, 14, 17, 18 |
| RC8 | **Numbers have no units and times have no single clock.** | USDC and USDT get added together, a paper balance of 1e18 becomes "equity", daily P&L changes with your timezone, and cost basis is wrong. | 09, 10, 11, 12, 13, 14 |
| RC9 | **Startup, background jobs and shutdown happen as side effects of importing files.** | Restarting deletes queued work. Work starts before recovery has run. Shutdown doesn't drain. Workers get orphaned. | 01, 02, 03, 04, 06, 11, 16 |
| RC10 | **User code isn't actually sandboxed.** | Python probes can read host files, JS runs inside the host process, the VM leaks a host object, and permissionless workers can reach your private network. | 03, 04, 13, 16 |
| RC11 | **Things report success they didn't achieve, and the tests are built so they can't notice.** | Notifications say "sent", the seeder says "seeded", reconciliation says "agrees". Hundreds of tests pass while the real migrated schema rejects a pause. | 02, 03, 09, 11, 12, 14, 15, 16 |

**The single most important takeaway:** almost none of these are fixed by moving folders around. Each one needs a **contract**: a small, explicit rule about what a thing is, who may change it and what states it can be in. Section 5 lists the seven contracts that cover all eleven causes. The folder layout should come *from* those contracts, not before them. Most of the thread's Oct 10–13 churn came from deciding folders first.

---

## 1. What Agentix is (settled in the thread)

These are your decisions, collected so nothing gets re-argued:

- **Threads** are how liquidity and financial facilities come into Agentix: a DEX, a network/wallet, and later bridges, lending and so on. A thread performs the financial action and reports its own result. *"The agent thinks, the tools route, the thread acts."*
- **Strategies** are user-authored files and blocks. **Reflex blocks** are deterministic code (sniff a candle, size a trade, watch an exit).
- **The agent** is one **supervisor**: an admin at a dashboard. Blocks ping it for approval and it routes the result on to another block. Every ping reaches the *same* agent with the *same* context. On the UI it may look like a node, but it isn't one.
- **Testing rule:** reflex blocks can be backtested. Agent + reflex together is **forward-only**, because the model may remember what happened historically.
- **No neural-off live mode.** Live always keeps the agent present. Pass-through behaviour is written as instructions to the agent.
- **Shape:** UI + SDK (harness + tradespace sandbox) is user land. Agentix is a powerful local API, like VS Code, and the UI is one client. Hostverse (safe distribution, hosted wrappers) is parked.
- **Structure so far:** the spawner lives under sandbox. Accounts, activity and notifications live inside tradespaces. Threads and strategies both run in the sandbox, but there is a thread spec and they aren't "neatly blocked" under it. Pi is a reference only. Bun is the runtime.

---

## 2. The root causes, one by one

Each section follows the same pattern: **what's going on**, **the evidence chain** (the same problem showing up in different folders), **what to build instead** and **how you'll know it's fixed**.

### RC1: Nobody checks "are you allowed to do this?" at the point of action

**What's going on.** Today, permission is checked by whoever happens to be the caller. An HTTP route checks the user owns the sector. A tool wrapper checks the orb is in the sector. A workerd binding constructor checks a permission string. The function that *actually* does the thing (writes the row, signs, calls the venue) trusts the IDs it's handed. So any second path to that function skips the check.

**Evidence chain:**

| Where | What happened |
|---|---|
| 05 F01 | The validator runs Zod and **throws away the cleaned result**. The raw body goes to the DB, so an orb update with `sector_id` moved the orb into another user's sector, a sector update changed `user_id`, and a profile update overwrote `password_hash` directly. |
| 08 F01 | The update types (`UserUpdate`, `SectorUpdate`, …) are raw database row shapes. They *allow* `id`, `user_id` and `password_hash`, so the compiler can't catch 05 F01. |
| 06 F01 | `executeTrade` takes an `orbId` from the model and never compares it with the locked orb. A fill was recorded on **another user's orb** under this user's mission. |
| 11 F05 | The trade door never checks that mission, sector and orb belong together, or that the mission is open. |
| 06 F02 | Closed missions can still think and trade. Mission stays `closed` while a fill is written. |
| 07 F01 | The RPC router's only gate is "is the caller on localhost". Any local process can read, replace or delete any user's provider storage by choosing IDs. |
| 07 F02 | A request naming orb 2 got a real signature from orb 2's (synthetic) key, with the wrong sector/chain and no permission check. |
| 16 F03 | A **real workerd worker** with only `wallet::read` reached the host's signing method. A worker with **no permissions** fetched a private local endpoint. Worker sockets bind to `*:port`, not loopback. |
| 14 F04 | The wallet router uses a network attachment without checking it's on the same orb. It used another user's attachment. |
| 13 F05 | `armExitIntents` accepts an attachment from another sector. |
| 04 F08 | The analysis job checks that the user and the sector exist, but not that the user **owns** the sector. |
| 17 F01 / 18 F02 | Context IDs are `z.number()` (accepts `-1.5`, `Infinity`). Permission parse, classify and validate disagree: `trade::execute::extra` fails validation but still grants trade execution through `grantsTradeExecute`. |
| 05 F02 / 18 F01 | Sector detail returns raw orb rows, including `privy_wallet_id`, which holds **local private keys** in local mode. The orb route strips it; the nested route doesn't. |

**The joined picture:** this is one bug, not thirteen. There's no object that represents "this caller, acting in this scope, allowed to do these actions". So every layer re-derives it from loose IDs, and some layers forget.

**What to build instead: a Scope that the host mints and every effectful function requires.**

```text
Scope = { actor (user | agent invocation | reflex | system),
          user_id, sector_id, orb_id?, attachment_id?, mission_id?,
          allowed: ["read", "trade.open", "trade.close", "wallet.sign", ...] }
```

- The host builds a Scope **once**, at the entry point (HTTP auth, a queue job, an agent invocation, a worker binding). It verifies the relationships while building it: orb is in sector, attachment is on orb, mission is in sector, mission state allows the action.
- Every function that writes, signs or calls a venue takes a Scope, not a pile of IDs. Nothing accepts a bare `orbId` from outside.
- **For workers:** bake the scope into the worker's binding config so the worker never sends IDs at all. Delete the "pick any orb by ID over localhost HTTP" RPC. Set no `globalOutbound`, or an allowlist, and bind worker sockets to loopback.
- Inputs are parsed into **command types** (`RenameOrb { name }`), not database row types. Public responses use explicit **projections**, never `selectAll` plus a delete.

**Fixed when:** a test suite runs against the *real migrated DB* and *real workerd*, and every row of the table above becomes a refusal.

---

### RC2: A trade has no permanent identity and no "we don't know yet" state

**What's going on.** When the host calls a venue, there are four possible truths: it didn't go, it went, it was rejected, or **we don't know** (the reply was lost). The code only has pending, filled and failed. So "we don't know" gets squashed into "failed", and a retry creates a *new* trade instead of checking on the old one.

**Evidence chain:**

| Where | What happened |
|---|---|
| 11 F01 | The venue executed and the reply was lost, so the host marked the fill **failed** and holdings omit it. The boot pass skips it because it's no longer pending. A retry created a **second** receipt with a new `fill_ref`. |
| 11 F01 | The venue confirmed, then a journal insert failed, so the confirmed fill was **demoted to failed**. A logging error rewrote financial truth. |
| 11 F01 | `finalizeFill` has no "only from pending" guard: filled → failed → filled worked. |
| 11 F02 | Requested close 1, venue filled 0.5. The mission was marked **closed** while 0.5 was still held. |
| 11 F02 | Two concurrent closes both read "long 1", both crossed, and the host ended **short 1 with a closed mission**. |
| 13 F04 | Intent reclaim re-arms after 3 minutes when there's no fill link. A slow first crossing plus the reclaim gave **two crossings**, the late one overwrote the first one's link, and a cancelled intent still received a fill. |
| 11 F04 | Boot recovery fixes the fill row but not the mission (no manager restarted). It rewrites the execution time to boot time. It matches on ref alone and accepted an `OTHER/DAI sell` receipt for an `ETH/USDC buy`. A missing `simulated` flag flips the trade to *real*. |
| 06 F07 | A cycle that executed a fill then threw wrote "No trade was attempted". The summary also counts lifetime fills as "this cycle". |
| 04 F07 | Queue retries re-run the whole analysis (3×) after a partial tool effect. |
| 11 F07 | Reconciliation says `agrees=true` when the venue has **no record at all**, and it matches on pair/side/qty while ignoring ref and price. |
| 07 F03 | Any local caller can overwrite the venue's grade book. Realized P&L went from 5 to **999** with no fill changed. |
| 14 F05 | Wallet send has no operation ID (`Date.now`) and no unknown/confirmed states. |

**The joined picture:** the trade door's best idea, *record intent before calling the venue*, is right. But the record is a fill row that anyone can finalize, not an **operation** with a lifecycle. Retries, recovery, the reflex reclaim and the agent's retry all invent their own idea of "did it happen?".

**What to build instead: an Operation ledger.**

```text
Operation { id (minted before dispatch), scope, kind (open|close|reduce|...),
            requested {pair, side, qty}, attempt_count,
            state: requested → submitted → confirmed | rejected | unknown,
            receipt? {executed_qty, price, fee, venue_ref, at} }
```

- **Terminal states never change.** `unknown` can only move to `confirmed` or `rejected`, and only by asking the thread **about that same operation id**.
- **Retries reuse the id.** Threads must be idempotent on it (paper-dex already keys trades by `fill_ref`, so keep that).
- **One position, one lane.** Operations touching the same orb+pair are serialized (a lock, or a per-position queue). Effect (open/close) is computed *inside* that lane from **confirmed** quantities.
- **Journals, events and mission status are downstream.** They read the ledger and can never write it. A journal failure can't touch money.
- Recovery at boot resolves every `submitted`/`unknown` operation *before* any new work is admitted.

**Fixed when:** the lost-reply, partial-fill, concurrent-close, journal-failure and reclaim scenarios each end with exactly one correct position and an honest state.

---

### RC3: The same strategy means different things in different places

**What's going on.** This is the core of the whole thread (your "two modes" conversation). Each piece of the system has its own way of *reading* strategy code. Nothing *runs* the same artifact everywhere.

**Evidence chain:**

| Where | How "the strategy" is interpreted |
|---|---|
| 03 / 13 | **Measurement:** runs `def probe(df)` in a Python child over full candle history. |
| 03 / 04 F02 | **Live monitor:** does *not* run Python. It regex-scans the source for `price > 100`. A **comment** fired it, and `if False: return True` fired it. |
| 04 F03 | **Live monitor, JS:** `new Function()` inside the host process, with no deadline. |
| 13 F07 | **Invariant gates:** Node VM. Its wrapping changes meaning: `({pass:false, reason:"Blocked"})` *passes*. The VM context leaked a host global. The header says 250 ms, the code uses 100 ms. |
| 11 F06 / 12 F10 | **Door gates:** get only pair/side/amount/holdings. **Replay** gets price/account/probes too, so `account.equity > 0` passes in replay and fails live. There's no entry/exit phase, so the entry condition "no position held" **vetoed the exit**. `force_exit` is just a veto. |
| 13 F01 | Auto-exit planner: not called by any production path, and it expects a pin that authoring forbids. `probe_refs: [999999]` compiles cleanly. |
| 13 F12 | Measurement probe **sees future bars** (`Close.shift(-1)` → 100% hit rate) and can **mutate** the prices it's measured on. |
| 13 F09/F10 | One mark-price observation flips an unmeasured probe to "calibrated". The variance formula is wrong. Two observations at once lose one. |
| 12 | Legacy Python backtest: broken in six independent ways (no data, wrong import path, bad RestrictedPython guard, TA-Lib missing, plot API mismatch, Pythonia proxies make `False` truthy). Revision is an array index. |
| 17 F05 | Authoring silently strips an unknown `code` key, so a guard the user wrote disappears and nothing warns them. |
| 13 F02 | Compile says `mechanical=true`, deployment status says "advisory", and the notes say "not enforced". All for the same artifact. |

**The joined picture:** there is no **block contract** and no **runtime**. Compilation produces a snapshot of text plus some predicates. Every consumer then guesses what it means. This is exactly why "harmonize backtest and live" kept failing in the thread: there's nothing to harmonize *yet*.

**What to build instead:**

1. **A block contract.** Declared inputs, outputs, state, triggers (which events wake it), required capabilities, and runtime (TS first). A block is *executed*, never pattern-matched.
2. **One runtime that executes blocks.** It takes events in order, wakes the subscribed blocks, collects their commands, and sends commands through the operation ledger (RC2).
3. **A causal data cursor.** A block only ever sees data available at the current event time. It gets a frozen copy, so it can't mutate prices.
4. **Phase-aware rules.** Every rule says whether it applies to `entry`, `exit` or both. `veto`, `halt` and `force_exit` are three different effects, and `force_exit` actually issues a close.
5. **Probes become blocks** whose output is a signal. Measurement is "run this block over history and record what came next", which uses the *same* execution path.

**The big move (section 3.3): make the historical simulator a thread.** Then "test vs live" is one runtime with a different thread and a different clock, not two runtimes.

**Fixed when:** one block, unchanged, gives the same signals on the same candles in historical mode and in live mode, and the regex path is deleted.

---

### RC4: The "one supervisor" agent doesn't exist yet

**What's going on.** You described one admin that every block can ping, keeping context across pings. Today there's one `Agent` object (good) with per-mission memory (good). But there are several ways in (scheduled cycle, manual cycle, user reply), each with different rules. And there is **no object for "a block is asking you something"**.

**Evidence chain:**

| Where | What happened |
|---|---|
| 04 F01 | The scheduler puts `missionId` on manager jobs; the processor **drops it**, so every manager runs as a *scout*. |
| 04 F04 | Reflex "wake the agent" = `job.log(...)`. Nothing is delivered, stored or resumed. It repeats every beat. |
| 06 F04 | Two overlapping cycles: the first finishing deletes the second's cancel handle. `interruptAnalysis` then returns false while the second is running. User replies aren't cancellable at all. |
| 06 F05 | Setup failures (holdings read, worker start, MCP client) happen *before* the try block, so nothing is recorded and a stale "running" marker remains. |
| 05 F07 | Interrupt writes `FAILED` *then* asks the agent, gets "not running", and returns 404. The response says refused, the DB says failed. |
| 06 F03 | After redeploy, an existing mission's prompt **loses its strategy** (the folder now points to compilation 2), while the door still enforces compilation 1's gates. The agent is told "no strategy" while being governed by one. |
| 06 F08 | Memory resource is keyed by **sector name**: rename the sector and the memory guard rejects its own thread. |
| 06 F09 | MCP server keys come from orb names, so `Alpha Orb` and `alpha_orb` collide and one is silently dropped. |
| 06 F06 | The prompt tells the agent to log checklist receipts with `logAIThought`, but that tool **isn't registered**. |
| 06 F10 | A second "monitoring agent" exists with no tools and a placeholder method. |
| 14 F01 | The notification "approval" path logs and says `sent successfully`. Nothing is delivered and there's no approval record. |

**The joined picture:** to make "one supervisor" real you need three objects the code doesn't have: **Supervisor** (who), **Invocation** (one occasion to think) and **DecisionRequest** (a block's ping with a continuation).

**What to build instead:**

```text
Supervisor     { id, scope (sector), memory_thread_id (stable id, not a name) }
Invocation     { id, supervisor_id, trigger (schedule|user|decision), state: admitted→running→done|failed|cancelled,
                 operation_ids[] }          // links to RC2 ledger
DecisionRequest{ id, origin_block_instance, deployment_artifact_id, state_version,
                 choices[], expires_at, status: open→answered|expired|superseded,
                 answer?, continuation (which block/route resumes) }
```

- **One admission function** for every entry point. It refuses closed or paused missions for entry actions, takes a per-supervisor lock or queue, and registers the cancel handle *by invocation id*.
- When a block pings, a DecisionRequest is **persisted**. The supervisor is invoked with it. The answer resumes *that* continuation, after re-checking the request hasn't gone stale. Protective reflexes keep running meanwhile.
- The artifact for a mission is **the one it was opened under**, always. Redeploy doesn't rewrite running missions.

**Fixed when:** a reflex pings, the agent answers, the right block runs, and an overlapping user message is queued, not lost. Killing the host mid-decision resumes cleanly.

---

### RC5: Lifecycles are status strings, and multi-step operations aren't durable

**What's going on.** Missions, deployments, strategy folders, orbs and revisions each have a status column. Any code path can write any value to it. And work that spans several steps (create orb → attach → make wallet → link) has no record of how far it got.

**Evidence chain:**

| Where | What happened |
|---|---|
| 02 F01 / 11 F05 | **Pause is broken on every fresh install.** The code writes `PAUSED`; the original migration's CHECK forbids it, and no later migration widened it. |
| 05 F04 | Generic `PATCH status: "draft"` on a deployed folder with a live mission: 200, and the mission is orphaned from scheduling. `DELETE` removed the deployed folder while its mission kept the dead IDs. |
| 13 F02 | Re-approving a `winding_down` folder sets it to `compiled`, so its live missions drop out of management. Two deploys at once both succeeded in **one sector**. |
| 13 F03 | Undeploy `close_now` armed closes for **every live mission in the sector**, including an unrelated manual one. It picked a `network_infra` attachment as the "close route". A partial failure left armed closes on a still-"deployed" folder. |
| 11 F05 | A scout opening into an already-held pair stays `scouting` forever. Two concurrent `resumeOrOpenScout` calls made **two scouts**. |
| 10 F02 | Wallet creation failed twice and left **two half-built orbs**. Retrying creates another. |
| 10 F04 | Attaching or toggling a thread **overwrites the user's own orb context text**. A failure after commit returns an error for a change that actually happened. |
| 10 F05 | Deleting a sector with an open holding **succeeds** and cascades away mission and fill history. No close is attempted. |
| 01 F1/F2 | Boot wipes all queue states. Orphan reflex schedules survive because only one of two queues is reconciled. |
| 12 F02 | Legacy revisions are identified by **array index**. Prepending a revision makes a queued job run *different code* and attach results to the wrong revision. |
| 09 F03 | The dev seeder deletes the old dataset *first*, then a failure leaves a partial one. |

**The joined picture:** these aren't separate bugs. There's no **state machine** per entity, and no **durable job** for multi-step work. Status changes are generic `UPDATE`s, so every new endpoint can bypass the rules.

**What to build instead:**

- **One transition function per entity**, e.g. `deployment.transition(from, to, reason)`. It lists the allowed edges and runs inside a transaction with a state predicate (`WHERE status = :from`). Generic update endpoints **cannot** touch status.
- **SQL CHECKs generated from the same enum** the code uses, so PAUSED-style drift is impossible.
- **Durable jobs for multi-step work.** Provision orb, undeploy, adopt release: each is a row with steps and progress, safe to resume, keyed by a command id so a retry continues instead of duplicating.
- **Deleting anything with money attached is a refusal or an explicit archive**, never a cascade.
- Questions you need to decide (section 7): can a sector run two deployments? Is a mission really separate from a position? (See 3.6.)

---

### RC6: Things are identified by names, positions or incomplete hashes

**Evidence chain:**

| Where | What happened |
|---|---|
| 16 F01 | Worker cache key = registry row + config hash, which **omits orb, sector and chain**. Orb 2 reused orb 1's worker, *with orb 1's storage and wallet bindings baked in*. The config isn't even passed to the worker. |
| 18 F03 / 16 F01 | The config hash uses `JSON.stringify(obj, sortedTopLevelKeys)`. The key list filters **nested** keys, so `{nested:{threshold:1}}` and `{nested:{threshold:2}}` hash the same. |
| 16 F04 | The manifest hash has the same bug, and it hashes metadata only, **not the code bytes**. A URL can serve new code under the same "pinned" ID. Slugs `A_B` and `A-B` collide. |
| 16 F05 | Adoption removes the current pin before picking "newest", so attachments flip **old → new → old → new** on each sweep. It also auto-adopted from `dex/paper` to `network_infra/icp`. |
| 02 F2 | The folder-table rebuild reset AUTOINCREMENT, so a **deleted folder's ID was reused** while old trades still reference it. |
| 06 F08/F09 | Memory keyed by sector name; MCP servers keyed by orb name. |
| 09 F04 | The seeder deletes anything named `[DEV FIXTURE]…`, including a real user's live sector with that name. |
| 10 F03 | "Registry id OR slug" lookup ordered by time picked a newer row whose *slug* equalled the requested *id*. |
| 13 F11 | A "canonical ETH/USDC" measurement accepted a BTC/DAI 8-bar response and stored it as canonical ETH/USDC. |

**What to build instead:**

- **One `canonicalHash(value)` utility**: recursive key sort, rejecting NaN, undefined, cycles and BigInt. Use it for every hash.
- **Release identity = hash of the code bytes + manifest.** The worker loads by that hash and checks it.
- **Workload identity = (release hash, scope, config hash).** Different scope means a different worker, always.
- **IDs for everything, names for display.** Never key memory, servers or storage by a name.
- **Adoption is monotonic and capability-checked**: it never changes type or network, and it never removes a close capability while a position is open.

---

### RC7: The types say one thing and the runtime hands back another

**Evidence chain:** dates arrive as strings and booleans as `1` (02 F3, 08 F03). `getOrbContext` fails its own boolean schema (06 F11). Selecting a JSON column under an alias returns a string; a text column named `content` gets parsed as JSON (02 F4). Upserts with raw JSON objects fail (02 F5). Journal `type` and `content` aren't linked, so a `POSITION_EXITED` row stored `{rawData:…}` (17 F02), and five event types have no content shape at all. `ThreadRegistryConfig = Dexconfig | {}` accepts `42` (17 F06). `ThreadProvider` lacks the `providerSlug` the generator requires (17 F08). The RPC returns `publicKey = address` and drops `simulated` (07 F06). `signTransaction` is actually a message signature over JSON text (14 F03). Pythonia proxies make Python `False` truthy and numbers `NaN` (12 F04). The Python child prints `Infinity`, which JS can't parse (13 F13). `ZOrbData` validates a shape the app no longer uses (17 F08).

**The joined picture:** TypeScript types are being used as if they were runtime checks. Wherever data crosses a boundary (DB read, RPC, thread reply, Python stdout, model tool output), nothing validates it.

**What to build instead:**

- **Parse at every boundary, with one schema per boundary.** DB rows go through a decoder (Bun's SQLite plus explicit row decoders instead of the AST-rewriting JSON plugin). Thread replies, Python output and RPC payloads are all `schema.parse`'d.
- **Journal events are a discriminated union** (`{type:"POSITION_EXITED", content: ExitContent}`), validated on write.
- **Name operations for what they do**: `signMessage`, `simulateSend`, `broadcast`. Every result carries `simulated: boolean`.

---

### RC8: Numbers have no units and times have no single clock

**Evidence chain:**

| Kind | What happened |
|---|---|
| Units | USDC P&L + USDT P&L reported as one "20" (10 F06). A single grade with no currency is accepted as available (10 F08, 11 F10). A paper balance string of `1000000000000000000` stored as **total_value 1e18** (14 F06). Wallet 1 + wallet 100 on different chains = equity 101 (11 F08). backtesting.py `size=0.1` means 10% of equity, paper-dex `amount` means units (03). |
| Bad values | Negative mark price accepted (10 F06), negative fill price accepted (11 F02, 09 F06). |
| Meaning | "Open risk" was computed from a **take-profit wake alert** parsed out of probe text (10 F07). |
| Time | Two timestamp formats (ISO with `T…Z` vs SQLite `YYYY-MM-DD HH:MM:SS`) are compared as text (07 F05, 11 F09). Daily P&L differs between UTC and Africa/Lagos for the same trade (10 F09). Intent expiry depends on process timezone (13 F05). Seconds vs milliseconds produced **year 51969** (12 F07). A future snapshot is shown as "current equity" (10 F09). |
| Accounting | Buy 1 @100, sell 0.5 @200, buy 0.5 @300 reports an average of **166.67**; the right answer is 200 (11 F03). A 30-day return label was computed from one day of data (10 F10). |

**What to build instead:**

- **A `Money`/`Quantity` value**: `{ amount (decimal string or bigint), asset, decimals }`. Adding different assets is a type error at runtime. Converting needs an explicit price with a source and a time.
- **One time format everywhere**: integer epoch milliseconds, UTC. Convert at the edges only. Every read response carries one `as_of`.
- **A lot-based position fold** with a declared method (average cost, adjusted correctly on reduce). One function, one test table.
- **The `Measure` pattern already in analytics** (`available | unavailable(reason)`) is good. Use it everywhere, and add `unit` and `coverage` to it.

---

### RC9: Startup, background work and shutdown happen by import

**Evidence chain:** importing a queue file opens Redis and starts consumers (04 F06). Three separate signal handlers each call `process.exit` (01 F3, 04 F06). Boot wipes the trading queue (01 F1). Cron startup isn't awaited or caught (01 F3). The Python env check uses `spawnSync` inside the HTTP listen callback, which freezes the event loop (03 F1). Model config throws at import (06 F12). Migrations run only through `dev.sh`; `npm run dev:host` skips them (02 F7). The listener accepts traffic before boot recovery finishes (11 F04). Three simultaneous cold starts spawn three workerd processes and shutdown kills one (16 F02). Idle cleanup sends SIGTERM and forgets without waiting (16 F02). The reaper deletes a worker's record even when it **declined** to kill it (16 F09). Discovery re-initializes every unchanged provider every 5 minutes, with no fetch timeouts (01 F5, 16 F08).

**What to build instead:**

```text
every module with background work exports:  create(deps) → start() → ready → stop()
one composition root (host/src/composition) does:
  load config → open DB → migrate (verify postconditions) → recover operations (RC2)
  → reconcile schedules → start sandbox → start supervisors → open API → ready
shutdown: stop admitting → stop schedules → drain or record in-flight → stop workers (wait, then escalate) → close DB
```

- **Single-flight spawns**: one in-flight promise per workload identity.
- **No Redis for beta.** Bun ships SQLite; a durable job table with `run_at`, `lease_until` and `attempt` covers a local single-user app. That removes a whole install dependency (see 3.5).
- **Python is optional**, with readiness checked per capability, not per host.

---

### RC10: User code isn't actually sandboxed

**Evidence chain:** a Python probe read a host CSV via `pd.read_csv` despite RestrictedPython (03 F4). Python children inherit the host env, cwd and permissions. JS probes run via `new Function` **in the host** (04 F3). The Node VM context leaked a host global through the prototype chain (13 F7). A permissionless workerd worker fetched a private local endpoint (16 F3). The workerd sockets bind to all interfaces (16 F3). The legacy validator is regex-based and accepted commented-out code and invalid syntax (12 F6).

**The joined picture:** there are three different "sandboxes" (RestrictedPython, Node VM, workerd) and only workerd is a real isolation boundary. Even workerd is undone by open network egress and the unscoped localhost RPC (RC1).

**What to build instead:**

- **Workerd is the only place user and thread code runs**, for blocks, gates and probes alike. Delete `new Function`, the Node VM and the regex interpreter.
- Workers get **no network by default**. Threads that need the internet declare it and get an allowlisted outbound service.
- **Strategy workers and thread workers are isolated from each other.** A strategy reaches a thread only through the operation ledger (RC2), never directly, because threads hold signing authority.
- Python: keep it out of the core path. If you want Python blocks, spike **workerd's Python Workers** (Pyodide) before building a separate process sandbox. Pandas support there is limited, so test before committing.

---

### RC11: Things report success they didn't achieve, and the tests can't notice

**Evidence chain:** `sendTradeProposal` returns `sent successfully` without sending (14 F01). Email and the three payment files are empty (14, 15). The seeder exits 0 while realized P&L and win rate stay unavailable and the open positions it claims don't exist (09 F01/F02). Reconciliation reports agreement with no witness (11 F07). Python readiness = "import backtesting succeeded" (03 F2). The threads guide describes a different system (16 F11). Many file headers describe old behaviour (04 F10).

And the tests: **63 database tests passed while pause was broken**, because the tests build permissive tables by hand instead of running the real migrations (02 F9). Hundreds more trading, strategy and API tests passed alongside the reproduced defects. The worker concurrency test passes only because the cache is already warm (16 F02).

**What to build instead:**

- **Every DB test builds its database from the real migrations.** No hand-written `CREATE TABLE` in tests.
- **Every sandbox test uses real workerd.** Mocks are allowed for venues, never for the security boundary.
- **A capability report endpoint** (`GET /capabilities`): what's ready, degraded or absent (Python, threads, wallet modes, notifications). The UI reads it, so nothing pretends.
- **Delete placeholders** (email, payment, monitoring agent, daily reports) instead of keeping empty files that look like features.

---

## 3. Going against the grain: challenges to the current plan

### 3.1 Port, don't rewrite

The old repo has about 24k host lines, 25k app lines and 354 commits, including a working paper trade lifecycle. The reviews' own "keep" lists are long (section 4). Of the root causes above, **none requires throwing code away**. Each requires introducing a contract and routing existing code through it.

The fresh folder is fine as a *clean destination*. But treat each flow as "build the contract, then lift the old code that fits it", with the review findings as the acceptance checklist. Paper-dex and paper-net (682 lines) should come over almost unchanged.

Risk if you don't: a second-system rewrite that re-learns the same lessons. Nineteen days have passed with zero product code, and the folder layout has changed about seven times.

### 3.2 Variant 8 makes tradespaces a god package and splits features in two

The permutation table only permuted three easy choices (accounts, activity, thread split). The spec then *assumed* the big one: missions, execution, positions, portfolio, wallets, provisioning and persistence all go under tradespaces. That's roughly 70% of the app, which is the old `host/src/services` with a new name.

Worse, "use + execution" gives you `tradespaces/src/threads` **and** `sandbox/src/threads`, and `tradespaces/src/strategies` **and** `sandbox/src/strategies`. Every feature change touches two packages. That's the exact "similar things should be together" problem you opened the whole thread with.

**The boundary that actually pays for itself** in one Bun process with one DB is a *dependency rule*, not containment:

> The deterministic path (blocks + runtime + operation ledger + threads) must run **without importing the harness**.

That one rule makes backtests honest (the agent can't sneak in) and fast. The RC list above suggests modules grouped by contract (scope, operations, lifecycle, blocks, decisions), not by noun.

### 3.3 Make the backtester a thread

Today's plan is a `backtesting.py` adapter behind an SDK, with per-bar commands from JS to Python. Problems:

- **Two fill engines.** backtesting.py's fill rules ≠ paper-dex's fill rules. You'd reconcile them forever (03, 12).
- **Per-bar IPC.** backtesting.py calls `next()` on every bar, and each call becomes a Python → workerd round trip times the number of blocks.
- **Python becomes mandatory** for testing, which breaks "one install, one command".
- The prototype proved the call mechanism works, not that it's fast or that the two engines agree.

**Alternative:** you already have a simulated venue (paper-dex, with deterministic prices, its own fills and its own P&L). Build `replay-dex`: the **same thread spec**, serving candles only up to a host-controlled cursor, with a declared fill model (e.g. next-bar open, stop/target checked on bar high/low).

| What you get | Why |
|---|---|
| "Two runtimes" becomes one runtime + a different thread + a different clock | The strategy calls the same operations either way (Barter's design, in your vocabulary) |
| "Supported subset" = the thread's declared capabilities | The validator checks the strategy's operations against the attached thread's AGX.json. You need that check for live venues anyway |
| Lookahead is enforced in one place | The replay thread's cursor (fixes 13 F12 structurally) |
| Paper-dex's missing limit/stop/cancel becomes a declared gap | Not a hidden difference |
| backtesting.py becomes optional | "Import my existing Python backtest", outside the core |

Costs to accept: one hop per event to workerd (batch candles per step), and the replay thread must never read the wall clock.

### 3.4 Forward-only agent testing is right, but iteration time is unsolved

If agent + reflex only runs forward, a 30-day test takes 30 days. Two honest middle tiers:

- **Post-cutoff replay:** the model can't remember data from after its training cutoff. Replaying periods after the cutoff is valid **if the agent's tools are time-gated too** (no live search or news). The window is short and cutoffs are fuzzy, so label results clearly.
- **Recorded-decision replay:** log every supervisor decision in forward runs. When you change a reflex, replay history with those recorded decisions plugged in at the decision points. That's more honest than "approve every signal".

Also missing: your "admin at a dashboard" acts **proactively** (the old manager cycles), not only when pinged. The spec models the supervisor almost purely as an approval responder. Keep scheduled invocations as a first-class trigger (RC4's `trigger: schedule`).

**Supervisor scope:** Codex withdrew "one per sector", but your own metaphor (one admin, one dashboard) says sector. Make it the default.

### 3.5 Drop Redis for beta

Redis/BullMQ brings: an extra install, the queue wipe on boot (01), workers starting on import (04), and two queues that drift apart (01 F2). A local, single-user app on Bun can use a SQLite job table with leases. That's one less moving part and one less thing to break "install and run".

### 3.6 Is "mission" a real thing, or a shadow of the position?

11 F05 shows missions disagreeing with holdings (a scout stays scouting after an increase, a mission closes with 0.5 held, duplicate scouts). The scheduler trusts mission status, but the truth is in fills.

Challenge: **derive** "open mission" from position + deployment + supervisor instead of storing it as a separate status. If you keep missions, make them follow the operation ledger. A mission can only close when the *confirmed* position is flat.

### 3.7 Should threads author P&L unchecked?

You decided the thread records its own P&L and the host aggregates it. That's fine for your own paper threads. But 07 F03 already shows the grade book can be overwritten (5 → 999), and once third-party threads arrive (Hostverse), "trust the venue's self-reported score" is a trust hole.

Suggestion: the host **also** computes P&L from confirmed receipts (it has price, qty and fees from RC2), and **flags any mismatch** with the thread's number. The thread's number stays the authority for display; the host's number is the check.

### 3.8 Too many nouns for a beta

The spec uses about 22 core terms: sector, orb, thread, attachment, release, artifact, deployment, workload, mission, supervisor, invocation, intent, operation, attempt, receipt, fill, position, probe, reflex, block, instance, continuation. For "anyone can use it", cut where the reviews show overlap:

- **probe → block** (a probe is a block that emits a signal)
- **intent → a block's armed state** (an intent is a reflex waiting on a trigger)
- **fill → operation receipt**
- **mission → derived** (3.6)

### 3.9 The new repo's empty folders already encode undecided things

`harness/src` has 11 empty folders, including `research/`, `supervisors/` and `connections/`, which no decision in the thread mentions. Empty folders aren't harmless; the next session will fill them. Keep them empty until a flow needs them, or remove them.

---

## 4. What to keep from the old code (from the reviews' "keep" lists)

These are good, and should be lifted, not rewritten:

| Keep | Why it's right | Source |
|---|---|---|
| One trade door for agent and reflex | One execution seam is the foundation of RC2 | 04, 06, 11 |
| Pending record *before* the venue call | The start of an operation ledger | 02, 11 |
| Holdings derived from fills, never from journal prose | Single source of position truth | 09, 10, 11 |
| Realized P&L = host closing fill ⨝ venue grade by orb+provider+ref, with explicit "uncounted" | Venue authorship plus completeness | 10, 11 |
| `Measure` = available or unavailable(reason), never fake zero | Honesty pattern (RC11) | 10, 11 |
| Pure mission-population functions, separate from queue effects | Testable decisions | 01, 11 |
| Intent claim via compare-and-set (armed → fired) | Correct race guard for the normal case | 04, 13 |
| Tool authorization: withhold undeclared and execution tools from the agent | A good capability filter | 06 |
| Canonical measurement refuses a changed tape hash | Evidence integrity | 03, 13 |
| Legacy backtest returns honest 503 | Don't fake availability | 03, 05, 12 |
| Branded IDs (RegistryRowId / ProviderSlug / AttachmentId) | Compile-time identity separation | 17, 18 |
| Discovery: local first, remote failure doesn't break local | Offline-friendly | 01, 16 |
| Deterministic paper tape (seeded, fixed anchor) | Reproducible demos and tests | 13 |
| Real esbuild + workerd extension bundling | It works; RC1/RC10 only need it scoped | 07, 16 |
| Ownership record written after spawn; PID check before kill | Good starting point for RC9 | 16 |

---

## 5. The seven contracts (write these before filling folders)

Each is about one page. Together they cover all 11 root causes.

| Contract | Defines | Covers |
|---|---|---|
| **C1 Scope & capability** | Who acts, in what scope, with which allowed actions; how workers get a scope baked in; public projections | RC1, RC10 |
| **C2 Operation** | Operation id, states, idempotency rule for threads, per-position serialization, recovery | RC2 |
| **C3 Thread** | Capabilities (incl. order types), operation schemas, idempotency on operation id, receipts, storage, clock rule (replay must not read wall time) | RC2, RC3, RC6 |
| **C4 Block & event** | Block definition/instance, triggers, inputs/outputs/state, event envelope (event time, available time, sequence), causal cursor, phases and rule effects | RC3 |
| **C5 Supervisor & decision** | Supervisor scope, Invocation, DecisionRequest, continuation, staleness rule, admission and cancellation | RC4 |
| **C6 Lifecycle** | Allowed transitions per entity, durable multi-step jobs, deletion and archive policy | RC5, RC9 |
| **C7 Values** | Money/Quantity with asset and decimals, epoch-ms UTC time, `as_of`, Measure with unit/coverage, canonical hashing, boundary parsing | RC6, RC7, RC8 |

---

## 6. Order of work: flows that each finish something real

Each flow ends with something you can run and see. They're ordered so each one stands on the previous one.

| Flow | Outcome you can see | Contracts | Root causes closed | Proof |
|---|---|---|---|---|
| **01 Boot** | `bun run dev` starts: migrations verified, recovery pass, readiness endpoint, clean Ctrl-C | C6, C7 | RC9, part of RC11 | Kill mid-start, restart, nothing lost. Capabilities endpoint shows Python as absent when it is |
| **02 Paper orb** | Create a paper orb + paper-net + paper-dex. Retry-safe. User context never overwritten | C1, C6, C7 | RC5 (provisioning), RC6 | Inject a wallet failure, retry, one orb |
| **03 Sandbox boundary** | Threads run in workerd with scope baked in. No localhost RPC by ID. No outbound by default. Read ≠ sign | C1, C3 | RC1, RC10 | Real-workerd tests: every 07/16 counterexample becomes a refusal |
| **04 Operation ledger** | Open/close via the door with operation ids, unknown state, per-position lane, boot recovery | C2, C3, C7 | RC2, RC8 (fold) | Lost reply, partial fill, concurrent close, journal failure: each gives one correct position |
| **05 Block runtime + replay-dex** | One TS sniffer block runs over replay-dex history, then over paper-dex live, **unchanged**; regex/VM paths deleted | C3, C4 | RC3 | Same candles give same signals in both modes. Lookahead attempt is refused |
| **06 Supervisor** | Sniffer pings → DecisionRequest → one supervisor answers → entry block runs → protection block keeps running meanwhile | C5 | RC4 | Overlapping ping + user message. Kill host mid-decision, resume |
| **07 Deploy lifecycle** | Deploy, pause, wind-down, undeploy (keep or close), under the state machine | C6 | RC5 | Pause works on a fresh DB. PATCH can't change status. Undeploy touches only its own positions |
| **08 Truthful views** | Portfolio, P&L and risk with units, `as_of` and coverage. Live stream and replay match | C7 | RC7, RC8, RC11 | USDC+USDT refused as one total. Lagos and UTC agree. No lost events at reconnect |

**The beta "it works" test (flows 01–07 together):** a candle sniffer pings the supervisor, enters, arms a stop, survives a restart and closes with a reconciled receipt. It runs once against replay-dex and once against paper-dex, **with no strategy code changed**. If that passes, the architecture is right. If it doesn't, no folder layout would have saved it.

Deferred until after beta: Hostverse, live venues, non-TS block languages, thread-contributed UI, notifications and email, billing, bridges and lending threads.

---

## 7. Decisions only you can make

1. **Rewrite or port?** Recommendation: port behind contracts (3.1).
2. **Package rule:** variant 8 (tradespaces/sandbox/harness containment), or "core + sandbox machinery + harness, core never imports harness" (3.2)? Recommendation: the latter.
3. **Historical engine:** backtesting.py adapter, or replay-dex thread (3.3)? Recommendation: replay-dex.
4. **Supervisor scope:** per sector (recommended; matches your dashboard metaphor), per deployment, or per mission?
5. **Concurrent deployments in one sector:** allowed (needs arbitration) or one at a time for beta (simpler)?
6. **Mission:** keep it as a stored entity, or derive it from position + deployment (3.6)?
7. **P&L trust:** thread-only, or thread + host cross-check (3.7)?
8. **Redis:** drop for beta (3.5)?
9. **Python:** out of the core for beta, with a Pyodide-in-workerd spike later?
10. **Middle-tier agent evaluation:** post-cutoff replay and recorded-decision replay, yes or no (3.4)?

---

## Appendix A: every review finding mapped to its root cause

Use this to check nothing was dropped. A finding can map to more than one cause.

| Review | Findings → root cause |
|---|---|
| 01 cron | F1 queue wipe → RC9 · F2 orphan reflex schedules → RC5 · F3 no lifecycle → RC9 · F4 one big catch → RC9/RC11 · F5 discovery re-init, no timeouts → RC9/RC11 · F6 cycler does too much → RC9 · F7 empty daily reports → RC11 |
| 02 database | F1 PAUSED rejected → RC5 · F2 folder ID reuse → RC6 · F3 dates/booleans → RC7 · F4 JSON alias parsing → RC7 · F5 upsert JSON → RC7 · F6 migrations swallow errors → RC11 · F7 migrate not on every launch → RC9 · F8 SQL vs code vocab → RC5/RC7 · F9 tests skip real migrations → RC11 |
| 03 python | F1 spawnSync at startup → RC9 · F2 readiness = one import → RC11 · F3 wrong interpreter / shared exit → RC9 · F4 probe reads host files → RC10 · F5 legacy backtest blockers → RC3 · F6 path assumptions → RC9 · follow-ups: two modes, regex vs Python → RC3 |
| 04 queues | F1 missionId dropped → RC4 · F2 regex probes → RC3 · F3 JS in host → RC10 · F4 wake only logs → RC4 · F5 entry intents routed to close → RC3 · F6 start on import → RC9 · F7 no serialization/idempotency → RC2 · F8 no payload validation/ownership → RC1/RC7 · F9 revision by index → RC6 · F10 stale comments → RC11 |
| 05 api | F01 parsed body discarded → RC1 · F02 private key in sector detail → RC1 · F03 internal events live → RC1/RC11 · F04 status/delete bypass → RC5 · F05 full profile broken → RC7 · F06 provider update column → RC7 · F07 mission commands lack admission → RC4/RC5 · F08 inputs silently ignored → RC7 · F09 auth/secret mismatches → RC9 · F10 long work in HTTP → RC4/RC9 · F11 wallet RPC = localhost trust → RC1 · F12 stored HTML trust → RC10 · F13 responsibilities cross folders → (structure) |
| 06 neural | F01 foreign orb execution → RC1 · F02 closed missions act → RC1/RC5 · F03 artifact pinning disagrees → RC4/RC6 · F04 cancellation corrupt → RC4 · F05 setup failures unrecorded → RC4/RC9 · F06 journal tool missing → RC4/RC11 · F07 results disagree with effects → RC2 · F08 memory by sector name → RC6 · F09 MCP keys by name → RC6 · F10 monitoring agent placeholder → RC11 · F11 stale prompt/tool contracts → RC7 · F12 import side effects → RC9 |
| 07 rpc | F01 localhost = authority → RC1 · F02 read grant signs → RC1 · F03 grade book overwritable → RC1/RC2 · F04 journal writes unvalidated → RC1/RC7 · F05 two timestamp formats, no live event → RC8/RC11 · F06 wallet fields fabricated/lost → RC7 · F07 whole-blob last-writer-wins → RC2 · F08 protocol contracts → RC7 · F09 transport owns domain → (structure) |
| 08 models | F01 update types too broad → RC1 · F02 journal type/content → RC7 · F03 Date/boolean → RC7 · F04 legacy Strategy duplicate → RC6 · F05 rows ≠ responses → RC1 · F06 ownership of vocab → (structure) |
| 09 scripts | F01 seeder data unrecognized → RC11 · F02 open positions only narrative → RC11 · F03 purge then fail → RC5 · F04 name-prefix ownership → RC6 · F05 env checked late → RC9 · F06 negative prices → RC8 · F07 unknown flags ignored → RC7 · F08 success unverified → RC11 |
| 10 user | F01 profile contract/broken query → RC1/RC7 · F02 partial orbs → RC5 · F03 attach doesn't check capability → RC6 · F04 context overwritten → RC5 · F05 delete cascades money → RC5 · F06 paper pricing, mixed units → RC8 · F07 risk from probe text → RC3/RC8 · F08 coverage/unit gaps → RC8 · F09 timezone/order → RC8 · F10 interval/equity basis → RC8 · F11 repeated scans → (efficiency) |
| 11 trading | F01 unknown → failed, retries duplicate → RC2 · F02 partial/concurrent → RC2 · F03 cost basis → RC8 · F04 boot recovery partial → RC2/RC9 · F05 mission projection trusted → RC5 · F06 gates lack phases, paper hardcoded → RC3 · F07 reconciliation false agree → RC2/RC11 · F08 snapshots raw totals → RC8 · F09 old projections → RC8 · F10 grades lose units → RC8 · F11 journals/streams lose events → RC2/RC11 · F12 research adapter → RC9 |
| 12 backtest | F01 two unrelated things named backtest → RC3 · F02 index identity → RC6 · F03 queue admission → RC5 · F04 Pythonia proxies → RC7 · F05 runner can't load → RC3 · F06 regex validation → RC10/RC11 · F07 no tape contract → RC3/RC8 · F08 report/metrics fabricate → RC11 · F09 replay ≠ composition → RC3 · F10 shared predicate ≠ equivalence → RC3 |
| 13 strategy | F01 artifacts don't form runtime → RC3 · F02 deploy races/status → RC5 · F03 close-now scope → RC1/RC5 · F04 reclaim double-cross → RC2 · F05 intent parsing/expiry → RC7/RC8 · F06 plates partial → RC3 · F07 VM meaning + leak → RC3/RC10 · F08 probe publication → RC5 · F09 calibration conflated → RC3 · F10 wrong variance, lost samples → RC2/RC8 · F11 tape identity unchecked → RC6 · F12 lookahead + mutation → RC3 · F13 unstructured outputs → RC7 |
| 14 system | F01 notification fake success → RC11 · F02 local wallet unscoped → RC1 · F03 sign/send names lie → RC7 · F04 foreign attachment → RC1 · F05 forwarding contracts → RC2/RC7 · F06 balances unitless → RC8 · F07 wallet identity/generation → RC5/RC6 |
| 15 payment | F01/F02 empty placeholders → RC11 |
| 16 threads | F01 cache omits scope, config lost → RC6/RC1 · F02 cold-start races, orphans → RC9 · F03 permissions don't bound authority → RC1/RC10 · F04 manifest hash nested/code → RC6 · F05 adoption oscillates → RC6 · F06 discovery admission weak → RC7/RC9 · F07 conformance = declared only → RC11 · F08 init swallows failure → RC11 · F09 reaper deletes evidence → RC9 · F10 extension interfaces partial → RC7 · F11 guide describes another system → RC11 |
| 17 types | F01 loose runtime context → RC1 · F02 journal uncorrelated → RC7 · F03 permission vocab mismatch → RC1 · F04 descriptors omit constraints → RC7 · F05 block metadata overstates → RC3/RC11 · F06 config `{}` accepts anything → RC7 · F07 dormant legacy models → RC6 · F08 provider/wallet shapes → RC7 · F09 type coupling across layers → (structure) |
| 18 utils | F01 shallow projection, nested leak → RC1 · F02 permission parse/validate disagree → RC1 · F03 hash drops nested keys → RC6 · F04 policy in utils → (structure) |

**Coverage limits the reviews themselves state:** `host/src/server.ts`, the frontend `app/`, the root `threads/` provider code, and build/release config had no dedicated review. Bun compatibility and single-binary release are unproven.
