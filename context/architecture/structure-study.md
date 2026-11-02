# Where the code should live: a study from the code up (2026-11-02)

**Written out as files in `packages/` and `host/src/_target/`. Names and the office order were revised by `design-review.md`: `front`, `middle` and `back` became `desk`, `execution` and `risk`, and `books`, with execution above risk.** Each file says what it will hold. The gaps found by writing it out and walking every journey through it are in `packages/README.md`, and as `Gap:` lines in the files that own them.

The question: `packages/` holds 44 empty folders, and all 4,673 lines are in `host/src`. Where
should each part live, and what rule keeps it there? This starts from what the code does today,
not from boxes. The old reasoning, `agentix-retarded/context/architecture/arrangement-permutations.md`,
is the starting point. It was written after a five-package draft was rejected, and its rule stands:
**a package needs a real reason, such as an independent consumer, an independent build, or keeping
a dependency out. A feature folder doesn't become a package by default.**

## 1. What the code does today

### Who writes each table

| Table | Written by | Read by |
|---|---|---|
| `missions` | `door`, `positions`, `trading`: **three writers** | managers, scout, reflex, studio, orbs |
| `actions` | `door`, `trading` | managers, reconcile, **sandboxes**, orbs, positions |
| `orbs` | `orbs`, `connect`, **`studio`** | 8 files, including **sandboxes** |
| `sectors` | `sectors`, **`studio`**, and **the API** (policy) | scout, reflex, door, trading |
| `threads` | `orbs`, **`studio`** | **sandboxes**, connect, door, trading |
| `thread_registry` | `releases`, **`studio`** | door |
| `templates`, `template_versions`, `deployments`, `tests` | `commands`, **`studio`**, and **`orbs`** (deployments, at archive) | reflex, host |
| `journal` | only `journal.append`, but **20 entry types filed from 7 files**, the API among them | 7 files |

### What the imports show

- **Two cycles.** `agents` ⇄ `reflex`: the managers borrow `singleFlight` from the reflex, and the reflex borrows the scout's `Judge` type. `threads` ⇄ `tradespace`: threads need the `Refusal` error, which happens to live in `tradespace/errors.ts`.
- **The bottom reaches up.** `sandboxes.ts` runs workerd, yet it reads `orbs`, `threads`, `actions` and `journal` with SQL. It needs to know whether an orb is archived, which thread is the network thread, and what fills moved.
- **The top writes data.** The API's policy route writes `sectors` and `orbs` with raw SQL and files a journal entry itself.
- **The wiring does business.** `host.ts` holds the price-reading closure, the backtest runner and the beat.

## 2. Each journey, traced through the code

| Journey | Path today | What goes wrong |
|---|---|---|
| A signal becomes a trade | host's beat → `reflex.tick` → host's `readBars` closure → **`door.threadFor`** → `tape.readSegment` → `sandboxes.call` → blocks → `door.checkStart` → scout → `trading.startMission` → `door.admitEntry` → `trading.send` → `apply` → `journal` → **`positions.settleMission`** → managers wake | finding the trading thread is a question about the orb's attachments, answered by the door; the mission's state moves in three files |
| Reconciliation | host's beat → **`reflex/reconcile`** → `sandboxes.balancesOf` (**SQL for the network thread**) → journal → `halts` | back-office work living in the reflex folder |
| A backtest | API → `commands.createTest` → queue → **host's runner** → `studio.runTest`, which **builds a fake world with 7 raw INSERTs** and runs the real trading and reflex | the setup path is not the live path: the very thing RC3 was about, one level down |
| Archiving an orb | API → `orbs.archiveOrb`, which **checks missions and actions and stops deployments** itself → `sandboxes.stopFor` | the account register reaching into trading and strategy tables |
| Setting policy | **API writes the row and the journal entry** | business logic in the HTTP layer |
| Talking to a manager | API → `managers.chat` → journal; beat → wake → Mastra → tools → `trading.close` | sound; but how a manager calls a model is mixed into what a manager is |

## 3. The root

Every finding above is one thing: **nothing says which part owns a fact, so every part reaches
for the facts it needs.** The fix is not more folders. It is two rules, enforced by a test:

1. **One owner per fact.** Each table, each entry type and each state machine has one owner.
   Everyone else asks the owner, through its exported commands.
2. **Asks point one way.** A lower part never asks a higher one. When it must tell a higher part
   something, it files it in the journal, and the higher part reads the journal. This is how the
   back office reports a break to risk in a real firm, and how halts already work.

The test is the mechanism, the way Shopify keeps its modular monolith honest with Packwerk.
Folders alone are only a suggestion.

## 4. Structures tried against the facts

| Structure | Cuts both cycles | One owner per fact | Real reason for each package | Verdict |
|---|---|---|---|---|
| Everything in `host/src` (today) | no | no | — | the tangle |
| One `core` package with modules | yes, by rule | yes, by rule | one | loses the thread authors' kit, and puts Mastra's 465 MB into the core |
| A package per department (my first answer) | yes | yes | **none**: no department has an outside consumer | the rejected five-package mistake again |
| **The old plan's three, plus a shared kernel** | yes | yes | see below | **chosen** |

Why each package earns its place:

| Package | Its reason |
|---|---|
| `kernel` | everything needs money, ids, machines, the clock and one refusal type, and these must depend on nothing. This is DDD's *shared kernel*, kept small on purpose |
| `sandbox` | **an outside consumer:** thread authors use its spec types and `agx test`. **An independent build:** workerd |
| `harness` | **keeps a dependency out:** Mastra and model clients stay out of the money code |
| `tradespace` | the domain itself. **An outside consumer:** the app uses its command shapes |
| `host` | the process: wiring, the API, the database, the queue |

## 5. Inside `tradespace`: a trading firm's offices

The modules keep the old plan's names. What it lacked is the rule for **who may ask whom**. A real
firm already has that rule: **segregation of duties**. The front office never keeps its own books or
lifts its own limits. That's the control Barings Bank lacked in 1995, when Nick Leeson both traded
and booked his own trades. Grouping the modules by office makes our rules the firm's.

```
front office    strategies (templates, deployments, the reflex, backtests) · the scout · managers
     ↓ asks
middle office   execution (the door, missions, actions) · the kill switch · surveillance · compliance
     ↓ asks
back office     positions (the books) · reconciliation · portfolio (views, USD values)
     ↓ asks
register        accounts · sectors · orbs · threads (attachments) · provisioning · policy
     ↓ asks
activity        the journal: every office files its own entry types here
```

`workflows/` sits on top, for the few commands that must cross several offices in one
transaction: archiving an orb, revoking trust, starting a mission from chat. The old plan already
had an empty `workflows/` folder for exactly this.

## 6. Where every file goes

| Today | Goes to | Why |
|---|---|---|
| `units/money.ts`, `lifecycle/machine.ts`, `infrastructure/canonical.ts`, `tradespace/errors.ts`, `singleFlight` | `kernel` | used everywhere, depends on nothing. Moving `singleFlight` and `Refusal` here cuts both cycles |
| `sandbox/*`, `threads/manifest.ts`, `releases.ts`, `scan.ts` | `sandbox/threads`, `sandbox/runtime` | admitting and running code |
| `reflex/blocks.ts` | `sandbox/blocks` | running a block is running code |
| `reflex/tape.ts` | `sandbox/reads` | reading from a thread and keeping its fingerprint: the router the gateway will sit on |
| `agents/model.ts`, the Mastra calls in `scout.ts` and `managers.ts` | `harness` | how any office employs an agent: model, memory, deadline, tools |
| `scout.ts` (brief, judgement), `managers.ts` (wake, cursor, events) | `tradespace/front/agents` | what those agents are, and the office they work in |
| `reflex/reflex.ts`: signals and exits | `tradespace/front/strategies` | front office |
| `reflex/reflex.ts`: thresholds | `tradespace/middle/surveillance` | watching after trades is risk's job |
| `reflex/commands.ts`, `studio.ts` | `tradespace/front/strategies` | front office |
| `trading/door.ts`, `trading.ts` | `tradespace/middle/execution` | admitting and sending |
| `positions.settleMission`, the mission parts of `door` and `trading` | `tradespace/middle/execution/missions` | **one writer for a mission's state** |
| `trading/halts.ts` | `tradespace/middle/kills` | becomes the kill switch |
| `trading/positions.ts` (the sums) | `tradespace/back/positions` | becomes the books |
| `reflex/reconcile.ts` | `tradespace/back/reconciliation` | back office |
| `tradespace/sectors.ts`, `orbs.ts`, `connect.ts` | `tradespace/register` | the account register |
| `door.threadFor`, the network-thread SQL in `sandboxes`, the price reader's lookup | `tradespace/register/threads`: **one** `threadFor(orb, capability)` | three lookups doing the same job become one |
| the API's policy writes | `tradespace/register/policy` | the API only parses, asks and answers |
| `trading/journal.ts` | `tradespace/activity` | the record every office files to |
| each domain's machines in `lifecycle/machines.ts` | beside their owner | one owner per machine. Host collects them for the boot check |
| `infrastructure/migrations.ts` (one 308-line list) | each owner's own migrations, run in order by host | one owner per table, schema included |
| `composition/host.ts` business closures | their owners | host only wires |
| `api/server.ts`, `capabilities/`, `infrastructure/`, `main.ts` | `host` | the process |
| `host/src/rpc/`, `host/src/workflows/` | removed | empty |

**What the sandbox stops doing:** reading business tables. The host hands it three things when it
wires everything together. Is this orb archived? Which thread is its network thread? What did its
fills move? The register and the books answer them. The sandbox goes back to running code.

**The backtest stops being a special world.** It builds its scratch world with the register's own
commands, on a scratch database, with a simulated venue and the tape clock. Then a backtest is
simply a tradespace that happens to run on history: the same setup path, not only the same
trading path.

## 7. Other things found while looking

1. **Two error types for one idea.** `Refused` (the door, with a step) and `Refusal` (an HTTP status). There should be one refusal with a reason, which the API maps to a status.
2. **One word, two meanings.** `capabilities` means both the host's readiness report and a thread's declared abilities. The host's should become something like `parts`.
3. **The door's word for a mission's thread** and the register's word for an orb's attachments are the same fact under two names. The register keeps it.
4. **The folder is named `tradespaces`; the word is `tradespace`.** It gets renamed in the move.

## 8. How the move goes

1. **The rules first, as a test**: the five packages, the office order inside `tradespace`, imports only through `index.ts`, and one writer per table. It fails today, listing every crossing found above.
2. **`kernel`**: this cuts both cycles at once.
3. **`sandbox`**, with its business-table reads replaced by the three answers the host hands it.
4. **`harness`**, splitting how an agent runs from what each agent is.
5. **`tradespace`**, one office at a time from the bottom: activity, register, back, middle, front, then workflows.
6. **`host`** keeps only the wiring, the API, the database, the queue and `main`.

Each step is a pure move, plus the changes needed to stop a part reaching where it shouldn't.
The 412 tests stay green, and the rule test shrinks its list of crossings each time until it's
empty. Then the build plan resumes at 0.3, which is now simply "the rule test passes".
