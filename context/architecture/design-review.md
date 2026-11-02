# Design review: names, state, time and the runtime (2026-11-02)

The structure study placed the code. This review asks how it behaves: is it live, where does
state live and how does it stay in sync, what drives time, does Effect fit, and are the names
right. It uses two kinds of permutation table, and they are not the same thing:

- **Inventory tables** take a feature that exists and ask "what is here today?", across every
  dimension that matters, then conclude what the feature really consists of. They describe.
- **Choice tables** take a problem and try each candidate answer against it, say why each one
  fails, and pick the best. They decide.

Inventory comes first, because a choice made without knowing what's there is a guess.

## Part 1. Inventory: what is here today

### 1.1 Live data

| What | How often | Cost | Needed? |
|---|---|---|---|
| Each deployment reads its last 300 bars | every second | a thread call, a hash of 300 bars and a row, per deployment | only when a bar closes: once a minute for 1-minute bars, once an hour for 1-hour bars |
| Each orb's balance is read for reconciliation | every second | a thread call per orb; at Binance, request weight against its limits | after a fill, and now and then |
| Each sector's thresholds run in workerd | every second | a block call per threshold | rules about outcomes: after a fill. Rules about counts: inside the door |
| Managers look for news in the journal | every second | a query per manager | when an entry for their mission is written |
| The sweep asks about unknown and resting actions | every 5 seconds | a thread call per action | yes, but `resting` could be pushed by the thread |
| Halts are worked out | at every check: 18 call sites | reads every halt row the sector ever had | the current set, kept as it changes |

**Conclusion.** It is live, but in the soft sense: bars of a second to a day, fills in seconds,
quotes when someone looks. The volume is small: one user, tens of orbs. The cost isn't the data,
it's **polling**. One timer does everything every second, and much of it reads all of history.
The fix is to let **events and bar closes drive the work**, not a clock.

### 1.2 State: every place it lives

| Place | Holds | Kind | Survives a crash? | Kept in step by |
|---|---|---|---|---|
| `agentix.db` tables (missions, actions, orbs, …) | the business's current state | truth | yes | one transaction with its journal entry |
| `agentix.db` journal | what happened | truth | yes, append-only | — |
| halts, positions, signal outcomes | worked out from the journal each time | derived, recomputed | n/a | recomputing: **O(history)** |
| `jobs.db` (bunqueue) | jobs to run | truth for jobs | yes, durable | **nothing: added after the commit, so a crash between them loses it** |
| `memory.db` (Mastra) | managers' conversations | notes | yes | nothing needed: the journal is the truth |
| thread storage | a thread's own state | the thread's | yes, versioned | the version check |
| release folders | code under its hash | truth for code | yes | the hash |
| the venue | the money | **the real truth about money** | n/a | reconciliation |
| `seen` map in the reflex | newest bar evaluated | in memory | **no**: a restart re-evaluates | the signal dedupe catches it |
| sandbox `live` map, single-flight maps, in-flight sets | running processes and work | in memory | no, and that's right | they describe processes that died too |

**Conclusion.** Four rules keep state in sync. Today two of them are broken.

1. Each fact has one source of truth.
2. **Current state derived from the journal is a projection**, written in the same transaction as the entry that changes it, and rebuildable from the journal. A test rebuilds it and compares. *(Broken: halts are recomputed from all of history at every check.)*
3. **Anything done after a commit goes through an outbox**: written in the same transaction, then carried out, and carried out again at boot if it wasn't. *(Broken: jobs and worker stops are done after the commit.)*
4. In-memory state is only ever a cache of the database or a record of a live process. Losing it must be harmless.

### 1.3 Time

| Timer | Drives |
|---|---|
| the beat, 1 s | the reflex, thresholds, managers, reconciliation |
| the sweep, 5 s | asking about actions, closing, standing orders, fence lifts |
| idle workers, 30 s | stopping unused workers |
| the second-signal guard, 1 s | ignoring a repeated Ctrl-C |

**Conclusion.** One timer runs four unrelated jobs, so the slowest sets the pace for all of them.
That was the hung-tape bug. A bar closing is an event the clock can predict, and a fill is an
event a thread reports. Neither needs a timer to be noticed.

### 1.4 Things done after a commit

| Command | After the commit | If the host dies in between |
|---|---|---|
| Create an orb | queue its connect job | a special boot step requeues it |
| Queue a test | queue its run job | **stuck as `queued` forever. A retry doesn't requeue it, and boot only fails tests that were `running`** |
| Archive an orb, detach a thread | stop its workers | the next boot reaps every worker |
| A signal starts a mission | send the entry | `requested` becomes `failed` at boot (rule 1) |

**Conclusion.** One problem with four answers: a special step, nothing, a reap and a rule. That's
the outbox missing.

### 1.5 Patterns written more than once

| Pattern | Written in |
|---|---|
| "a command id seen before returns what it made; a different body is refused" | 7 files: sectors, orbs, missions, templates, deployments, tests, studio |
| "which thread does this on the orb?" | 3 lookups |
| the in-flight state list | 8 places |
| "what a thread said reaches a model only as a summary" | the scout and managers, separately |
| "a lower part tells a higher one" | callbacks, direct calls and journal entries, all three |
| "you approve this" | four specs, no shared mechanism |

## Part 2. Choices: each open question, tried

### 2.1 What drives the work

| Option | Why it fails or wins |
|---|---|
| One beat for everything (today) | the slowest unit sets the pace; polling all of history every second |
| A timer per unit | isolates units, but still polls: 3,600 reads an hour for an hourly bar |
| **A schedule per deployment at each bar's close, plus pushes from threads that can subscribe, plus events from the journal** | work happens when there's something new. One read per bar. A fill wakes its manager at once, not up to a second later. **Chosen** |
| Push only | not every venue pushes, so a thread without subscriptions would never be read |

NautilusTrader, an open-source trading platform that runs the same code live and in backtests,
is built this way: an event loop with a clock that is just another event source, `LiveClock`
live and `TestClock` in a backtest. Our tape clock is already the second.

### 2.2 How a part learns what happened

| Option | Why it fails or wins |
|---|---|
| Poll the journal (managers today) | late by a beat, and a query per reader per second |
| Call the interested part directly | a lower part would have to know the higher ones: the direction rule breaks |
| An in-process event bus alone | fast, but loses everything on a crash |
| **The journal as a durable log, with a live tail after each commit. Each reader keeps its cursor in the database and catches up from it at boot** | durable, immediate, and direction-safe. One mechanism serves managers, surveillance, notices, the kill switch and the app's stream. **Chosen** |

This is how any durable log with consumers works, Kafka's committed offsets included.
`managers.seen_seq` is already one such cursor.

### 2.3 Current state that comes from history

| Option | Why it fails or wins |
|---|---|
| Recompute from the journal at every check (halts today) | O(history), 18 times per check |
| In-memory caches | lost on a crash, and they can drift from the database |
| **Projection tables written in the same transaction as their entry, rebuildable from the journal** | consistent by construction. A test rebuilds every projection and compares. **Chosen** |

### 2.4 Doing things after a commit

| Option | Why it fails or wins |
|---|---|
| Do it after, and add a recovery step per case (today) | one special case each, and the test one was forgotten |
| Do it inside the transaction | a thread call or a queue write can't be undone by a rollback |
| **An outbox: the intent is written in the same transaction; a dispatcher carries it out after the commit, and again at boot until done** | one mechanism for all four cases. Recovery's special steps go. **Chosen** (the transactional-outbox pattern) |

### 2.5 The order of the modules inside `tradespace`

| Option | Why it fails or wins |
|---|---|
| The kill switch above execution, as NautilusTrader puts its risk engine: a strategy asks risk, risk passes to execution | a freeze must also stop sends that execution starts itself, like retries, sweeps and standing orders. Execution would have to ask the kill switch, which sits above it |
| **Execution above the kill switch: the door lives in `execution` and asks `kill-switch`, "may I?"** | the kill switch is the one feature everything calls, so it sits low enough for every sender to ask it: the door, the sweep, the wallet's port. `policy`'s checks after trades raise kills; the compliance officer proposes entries to the ledger below. **Chosen** |
| Merge them | puts the thing that trades and the thing that stops trading in one module: the Barings mistake |

The order is: `workflows` → `strategy`, `agents` → `trading` → the tradespace's nouns (`accounts`,
`sectors`, `orbs`, `threads`, `provisioning`) → `activity`. Inside `trading`, the door and the sweep
ask the kill switch, and the kill switch asks nothing above it.

### 2.6 Effect

| Option | Why it fails or wins |
|---|---|
| No Effect: plain TypeScript everywhere | the async half stays hand-written. 6 of the 17 permutation bugs lived there: hung units, drain admitting, reads ignoring their timeout, idle workers, crash-stale health, shutdown never bounded |
| Effect everywhere | the money decisions run inside SQLite transactions, which are **synchronous**. Effect adds nothing there except ceremony |
| A home-made kit | `singleFlight`, in-flight sets, `AbortSignal` timeouts and the clock `WeakMap` are already a home-made Effect, without its tests or its design |
| **Functional core, imperative shell: the money core stays plain synchronous TypeScript inside transactions; Effect runs the shell** | the shell is the scheduler, sends, the spawner, reads and subscriptions, agent calls and wiring. That gives fibers that can be interrupted, scopes that always clean up, `Schedule` for bar closes and retries, layers for the ports, and `TestClock` for the simulator, in exactly the half where the bugs were. **Chosen, to be confirmed by a spike** |

The spike: interrupt a hung read, drain within a deadline, and drive a bar schedule with
`TestClock`. If any of the three is awkward, the shell stays plain. It comes after the move,
starting with the scheduler, which 2.1 rewrites anyway.

### 2.7 Secrets

| Option | Why it fails or wins |
|---|---|
| In the database as plain text (thread storage today) | a copied file leaks every API key |
| The OS keychain, one entry per secret | macOS, Linux and Windows each differ, and Bun has no keychain API |
| **An encrypted file in the data folder, whose single key lives in the OS keychain** | one keychain entry per machine, one code path for the rest. **Chosen** |

### 2.8 Outside MCP clients

| Option | Why it fails or wins |
|---|---|
| The one API token (today) | a desktop assistant you connect for reading could also close every trade |
| **Scoped tokens: read, or read and ask the door** | you give an assistant only what it needs. **Chosen** |

### 2.9 Journal entries over years

| Option | Why it fails or wins |
|---|---|
| Change a type's shape freely | entries from last year stop parsing |
| **Shapes only ever grow: new fields are optional. A real break becomes a new type name, such as `fill.v2`** | old entries always parse. **Chosen** |

## Part 3. Names

An earlier draft of this part proposed renaming the project's own words: `threads` to
`attachments`, `thread_registry` to `releases`, `halt` and `force_exit` to new kill entries,
`reconcile` to `break`, `provisioning` to `connect`. That was wrong: those words are the project's,
and new words must prove themselves. They all stay. Only names made up during the rewrite change.

**Kept: the project's words.** tradespace, sector, orb, thread, `threads`, `thread_registry`,
mission, door, reflex, scout, manager, studio, template, deployment, probe, block, signal, fill,
position, portfolio, journal, activity, tape, halt, `force_exit`, fenced, policy, threshold,
reconcile, `blocked`, `refused`, `no_go`, provisioning, execution, strategies, notifications,
workflows, kill switch, harness, sandbox, `capabilities`.

**Changed: names made up during the rewrite, replaced by the project's words.**

| Made up | Becomes | Because |
|---|---|---|
| `front/`, `middle/`, `back/`, then `desk/`, `risk/`, `books/`, `register/`, then one folder per file | a few groups by area, as the old repo has them: `trading/`, `strategy/`, `agents/`, `activity/`, `workflows/`, with the tradespace's own nouns (`sectors.ts`, `orbs.ts`, `threads.ts`) at the package root | the office idea is the order parts may ask each other, not new folder words; and a folder holds several files, never one |
| `sandbox/src/spec/` | `sandbox/src/contract/` | agreed: "spec" reads as test files in JavaScript |
| `reads/router.ts`, `calls/act.ts`, `storage/thread-storage.ts` | `sandbox/src/threads/read.ts`, `act.ts`, `storage.ts` | the three ways of reaching a thread, under the project's word |
| `harness/employ.ts` | `harness/agent.ts` | plain |
| `engine.ts` | `execution/send.ts` and `execution/sweep.ts` | "engine" said nothing; "sweep" is already the code's word |
| `beat` | `schedule` | "beat" was made up in Flow 05 and never proved itself (2.1) |
| `By` kind `policy` | removed | nothing uses it |

**Decided:** `capabilities` means only a thread's declared abilities, as in the thread spec. The
host's report of which of its parts work moved into `/ready`. The kill switch's levels are one
word each, saying what is still allowed: `reduce` (only what takes risk off), `flatten`
(everything in scope closes) and `freeze` (nothing is sent). Today's `halt`, `force_exit` and
`fenced` act like them until step 1.1 builds the levels.

## Part 4. Gaps this review found

| Gap | Fix | Where |
|---|---|---|
| A queued test is lost if the host dies before its job is added | the outbox | `activity/outbox.ts` |
| 300 bars read every second per deployment | read at each bar's close, only bars since the last | `strategy/reflex.ts`, `host/_target/schedule.ts` |
| Every orb's balance read every second | after each fill, then on a slow schedule, inside the thread's rate limit | `trading/reconciliation.ts` |
| Halts recomputed from all history, 18 times per check | a projection table | `trading/kill-switch.ts` |
| Venues limit requests, and nothing knew a thread's limit | `capabilities.rate_limit`, honoured by every read and act | `sandbox/src/contract/capabilities.ts`, `threads/read.ts` |
| Journal shapes will change over years | grow only; breaks get a new type name | `activity/journal.ts` |
| One token can do everything | scoped tokens | `host/_target/access.ts` |
| "A command seen before" is written 7 times | one `once()` | `kernel/src/once.ts` |
| Parts learn what happened in three different ways | the journal's live tail, from a stored cursor | `activity/subscriptions.ts` |

## Part 5. What gets deduplicated

| One mechanism | Replaces |
|---|---|
| `kernel/once.ts` | 7 hand-written idempotency checks |
| `activity/outbox.ts` | the orbs' requeue step, the missing test requeue, worker stops after archive |
| `activity/subscriptions.ts` | managers polling, the app stream, surveillance on a timer, notices, kills reacting to breaks |
| projection tables | halts recomputed, signal outcomes recomputed |
| `activity/approvals.ts` | four separate "you approve" flows |
| `threads.ts` `threadFor` | 3 lookups |
| `harness/evidence.ts` | 2 summary functions |
| `kernel/refusal.ts` | 2 error types |
| `host/_target/schedule.ts` | the beat, the sweep timer and the idle timer |
| each package's `migrations.ts` | one list for every schema |

## Part 6. Mistakes a senior team doesn't make, and where each already bit us

| Mistake | Where it bit us | The rule now |
|---|---|---|
| Two sources of truth for one fact | the API writing policy; three writers for a mission's state | one owner per fact, enforced by a test |
| Doing things after a commit with no outbox | the lost test, the orb requeue special case | the outbox |
| Polling all of history | halts, 300 bars per second | projections, events and bar-close schedules |
| A timer driving business logic | the hung tape starving other sectors | schedules per unit, events from the journal |
| Module-level state | the studio copying a whole world into a scratch database to reuse the trading code | a test is a calculation; the rules are plain functions the studio and live both call |
| Casts at boundaries | 130 `as` casts | decoders, and a ratchet that only goes down |
| States spelled out in many places | the in-flight list in 8 places | named predicates |
| Business logic in the transport layer | the API's policy writes | the API parses, asks and answers |
| A low layer reaching up | the sandbox reading business tables | ports filled in by host |
| One name for two things, or two for one | `threads`, `capabilities`, `Refused` and `Refusal` | the names table above |
| Tests that sleep | flaky gaps, lucky passes | the test clock, then the simulator |
| A big-bang rewrite | — | one step at a time, always green |
| Splitting into services too early | — | one process, a modular monolith |
| Growth with no end | the tape table, journal scans | fingerprints only, indexes, projections |
