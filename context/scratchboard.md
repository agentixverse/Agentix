# Scratchboard

My working board for the whole project: the vision, the rules everything must obey, the gunk still
open, and the bets. Read it before any change. Update it when something is decided or found. The
design itself lives in the docs; where this board disagrees with them, the docs win.

## The vision in one line

**The host is a government: it builds three roads and keeps two laws. Everything else is a thread
or a strategy built on them.**

| Roads (infrastructure) | What it is | Spec |
|---|---|---|
| **The bus and its modules** | modules with a written spec (`agentix:trade`, data, storage, store, secrets, wallet), an impl behind each that the host picks; under them one pub/sub bus, with MCP riding it | `docs/threads/bus.mdx` |
| **The store** | durable space per thread, in whatever format it chooses (a market thread keeps its history here) | `docs/threads/spec.mdx` |
| **The sandbox** | workerd per thread and per strategy, one binding per permission | `docs/threads/spec.mdx` |

| Laws | What it is | Spec |
|---|---|---|
| **The door** | the only way money moves; the kill switch is its one way to stop | `docs/concepts/door.mdx` |
| **The record** | the journal: double entry, append-only, one owner per fact | `docs/concepts/sector.mdx` |

**A strategy is a client of a venue.** The reflex is one WebAssembly program; a strategy is the blocks
handed to it as data, CEL expressions checked when saved. Live, `trade-impl` sends its orders to the
door; in a test, `backtest-impl` is the engine, a venue that fills and judges. Spec:
`docs/concepts/strategies.mdx`.

## One of each: the rules everything must obey

1. One way money moves: the door.
2. One way to stop: the kill switch.
3. One record: the journal, double entry, one owner per fact.
4. One way data moves: the bus. Everything else is a module on top of it.
5. One way to read history: the thread's own read, from its own store.
6. One way code runs: a workerd sandbox. Users never write code; blocks are data.
7. One way to reach the outside: a thread. The host calls into network threads only.
8. One program runs every strategy, the reflex, and one engine judges every run: live, a test and the
   simulator differ only in the impl behind `agentix:trade`.
9. One place for each value: the template states it, the deployment takes it, you approve it.
10. One endpoint for everyone outside: the gateway, MCP riding the bus.
11. **Push first, poll as the fallback, dedupe by id**, everywhere: bars, order reports, statements.
12. One word per thing, the project's own words, plain English.

## Follow the payload (target)

1. A bar closes. The market thread publishes `market.<venue>.<pair>.bar.<interval>` when the venue
   pushes it, or when the host's clock publishes `bar.<interval>` and the thread reads it. It also
   appends the bar to its store.
2. The bus logs it and calls each subscriber's handler: each deployment's reflex, the app's chart.
3. The reflex runs the blocks in their fixed order. A firing is a `signal` entry, and published.
4. The scout, subscribed to its sector's signals, judges and writes `scout.decided`.
5. `trade-impl` sends the order to the door as a request; decide checks everything once and returns
   entries or a refusal. The door calls the thread's `trade` tool.
6. The thread publishes the report (`orders.<orb>.report`); the sweep's status ask is the fallback.
   Apply turns it into entries: the fill, the mission's move, the postings.
7. The manager, subscribed to its mission's subjects, wakes. Reconciliation hears fills and
   statements. The app hears everything it shows.
8. A studio test runs the same reflex in one sandbox, with `backtest-impl` reading the stores in the
   order bars became visible and filling as the venue's `backtest` settings say. It keeps only its
   report.

## Gunk still open

- **Polling where data should flow:** the reflex's 100 ms timer re-reading 300 bars (`reflex.ts`),
  managers' 1 s `seen_seq` poll (`managers.ts`), reconciliation and thresholds on timers, the sweep,
  the app asking again. Build plan 1.3.
- **The studio's own fills and pair-busy check** (`studio.ts`), beside the door. Build plan 1.2.
- **Positions as a sum of fills** beside double entry. Build plan 1.2.
- **The `tape` table** and the state machine's tape segment: today's code, pinned by tests. Build plan
  1.3, then the state machine and permutations pages.
- **Halt and fenced** in the state machine and permutations pages: today's code. Build plan 1.1.
- **The context folder is a museum:** `deep-validation.md`, `hackathon-narrative.md`,
  `agentix-spec.md`, `pi-harness-study.md`, `structure-study.md`, `design-review.md` and the older maps
  hold history beside the docs. It should shrink to this board, the build plan and the house map, with
  decisions moved into the docs pages they decide and history left to git.
- **The house map** (`architecture/agentix-map.html`) predates the bus, the reflex in WebAssembly and
  the engine as a venue. Redraw its Strategies layer and add one for the engine from the docs.

## Bets, and what would prove them wrong

- An embedded router (memory plus a SQLite log) is enough on one machine. Wrong if data volume
  outgrows it; then the router stays and the log moves.
- Strategies act on closes of one-minute-or-longer bars. Wrong if you want sub-second reactions.
- Blocks as expressions cover what strategies need. Wrong if users keep reaching for loops or state;
  then indicators grow, and code (JS only) comes back on the `step` protocol.
- ~~A CEL build compiles to WebAssembly with a type checker~~: proven by S1 (cel-go, 24 MB, a year of 1m bars in about a second).
- ~~A WebAssembly module can be handed to an impl as a scoped binding~~: not as a binding; S2 found the way in (the worker imports it and hands it over on first use).
- ~~The router can push into workers at bar rates~~: proven by S3 (12,600 a second one HTTP call at a time,
  248,000 a second over one WebSocket).
- ~~A year of 1m bars runs in seconds in one sandbox~~: proven by S4 (1.3 s in workerd scanning ahead, 5.5 s
  calling the reflex on every bar).

## Open

The roadmap's Open list (`docs/project/roadmap.mdx`) is the one list of open questions.
