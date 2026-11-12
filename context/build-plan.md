# Build plan

**Everything left to build, in the order to build it.** One file. The design is in [the docs](../docs/concepts/how-it-fits.mdx). What is already built is in [the build history](build-history.md).

## How to read this plan

Work is split into **phases**, and each phase into **steps**. A step is one piece of work that ends with something you can run.

Every step says the same six things:

| Part | Means |
|---|---|
| What it is | the step in one or two plain sentences |
| Size | a guess at the work: **small** is up to a day, **medium** is two to four days, **large** is a week or more |
| Read first | the spec pages the step builds |
| Do | the jobs, each with a box to tick |
| Waits on you | questions only you can answer. The docs already assume an answer, so work goes on with that answer until you say otherwise |
| Done when | a check anyone can run to see the step is finished |

### How we know a step is done

1. **Every box under "Do" is ticked.**
2. **Its "Done when" check passes.** Each one is a test or a command, never an opinion.
3. **The spec says "built".** The note at the top of each spec page changes from "not built" to "built", with the step's number.
4. **It is written into the history,** with the date it finished and how long it took. The step is then removed from this file.
5. **The spec tests count it.** `bun test` in `packages/spec` prints how many of the spec's rules are named by a test. On 2026-11-11 that is 7 of 460. It should only go up.

### How long things take

The sizes are guesses. When a step finishes, the history records how long it really took, and the guesses for the steps after it are corrected from that.

## Where we are

| | |
|---|---|
| Built | sectors, orbs, threads in sandboxes, the door, the kill switch, reconciliation, the paper venue, tests in the studio, and strategies as flat blocks. `spot` is the one built mode, and it has traded on the Binance test network |
| Written but not built | everything in phase 6: the composer, rooms and tools, the order block, missions with a journal, one scout per mission |
| Next | step 6.1, your answers to the open questions, then 6.2 |

| Phase | Is | Steps | Size |
|---|---|---|---|
| 6 | [The composer, and everything it needs](#6-the-composer-and-everything-it-needs) | 6.1 to 6.10 | very large |
| 7 | [Finish strategies](#7-finish-strategies) | 7.1 to 7.3 | medium |
| 8 | [Views that tell the truth](#8-views-that-tell-the-truth) | 8.1, 8.2 | medium |
| 9 | [The app, and the first small real trade](#9-the-app-and-the-first-small-real-trade) | 9.1 to 9.6 | very large |
| 10 | [Move the code to its final home](#10-move-the-code-to-its-final-home) | 10.1, 10.2 | large |
| 11 | [Proof](#11-proof) | 11.1, 11.2 | large |
| 12 | [Built when something needs them](#12-built-when-something-needs-them) | 12.1 to 12.5 | each large |
| 13 | [Panels, last by your choice](#13-panels-last-by-your-choice) | 13.1 to 13.7 | large |

## How every step is done

1. **Write the failing test first.** Each rule a step adds gets a test that fails before the code exists.
2. **Prove the test guards the rule.** Take the rule out, and the test must fail.
3. **Name the rule the test proves.** Each test says which spec rule it proves, in a comment such as `// proves: composer/runtime.7`. [How to read the spec](../docs/reference/conventions.mdx) explains this.
4. **New things are built in their final place.** The composer goes in `packages/composer`, schemas in `packages/spec`, the thread kit in `packages/sandbox`. Changes to code that already runs stay in `host-old/` until step 10.1 moves it.
5. **Keep old code working while its insides change.** Old functions keep their names until what replaces them passes the same tests.
6. **Everything passes before a step ends:** the tests, the type check, the state machine check, and the docs check.
7. **Change the spec page's note** from "not built" to "built".
8. **One commit per step.**
9. **Add the step to [the list of features](#every-feature-and-what-it-still-owes):** what was built, how you reach it today, and what it still owes with the step that pays it. Nothing is owed "later". It names a step.
10. **Write the step into the history** with its date and how long it took, and remove it from this file.

## Decisions waiting on you

The docs are already written on the answer shown, so nothing is blocked. Say so if an answer is wrong.

| # | Question | The docs assume | Blocks |
|---|---|---|---|
| 1 | Is the shape of the strategy file right? | the shape on [the strategy file](../docs/reference/composer/strategy-file.mdx) page | 6.1 |
| 2 | Is the shape of the spot order right: one shape, seven types, and a stop or take profit attached to an entry? | [the spot order](../docs/reference/modes/spot/overview.mdx#the-order) | 6.1 |
| 3 | Are the composer's files and its five calls right? | [the composer's shape](#the-composers-shape), below | 6.1 |
| 4 | How long may a room's list get? | as long as the longest ask among its listeners, up to the room's own maximum | 6.2 |
| 5 | Must every room have a tool that serves its past? Without one a gap can't be filled | not required | 6.2 |
| 6 | Each item says when the thread could first know it. Keep that? | yes, so a replay can't see the future | 6.2 |
| 7 | A tool is named for its thread, such as `binance.bars`. Keep that? | yes | 6.2 |
| 8 | Where are the coins written, and what runs once per coin? | on the connection; a group marked `each` runs one copy per coin | 6.3 |
| 9 | A thread update changes the shape of a room a running strategy reads. What happens? | nothing is written yet | 6.3 |
| 10 | Two blocks set the same property in one cycle. Which wins? A block is switched off while it waits. What then? A switches B and B switches A. What then? | nothing is written yet | 6.4 |
| 11 | "No return" and "drain" both mean "when this passes, switch those off". Do they become plain `set`? | they are separate fields today | 6.4 |
| 12 | May the scout change a running strategy? | only a value you bound to a range | 6.4 |
| 13 | How long does the runtime wait for a tool before going on without it? | 2 seconds | 6.6 |
| 14 | Events arrive faster than they are handled. What is dropped? | waiting messages of one room merge into the newest. Nothing from the door, the scout or you is ever dropped | 6.6 |
| 15 | Which data tools does the scout get? | every tool that only reads, under its thread's name, plus one tool to listen to a room | 6.7 |
| 16 | The scout is down while a block sends it a note. Kept or lost? | kept: the note is a journal entry | 6.7 |
| 17 | What is in the first version and what waits? | the "In v1" table on each composer page | 6.1 |
| 18 | Once `POST /missions` is gone, how do tests start a trade? 35 calls in 12 test files use it | a route that only the test setup adds | 7.1 |
| 19 | Does wrapping another person's MCP server wait? | yes, until phase 12 | 12.2 |
| 20 | How alike must a test and live be? | the same money sums and the same refusals from the door, and no more | 6.10 |
| 21 | Panels: a host name per panel, WebKit, and the seven smaller choices | "not at first" for each | 13.2 |
| 22 | A long position can only sell at the bid. Should limits be checked against the ask, not the middle of the quote? | the middle, with a 1% margin | 9.6 |
| 23 | Your price source must quote against US dollars itself. A thread that only knows ETH/USDC is refused, not chained through USDC/USD. Keep that? | yes | 8.1 |
| 24 | Should a test network thread ship to everyone, or move to the store? | it ships | 9.6 |
| 25 | May the scout move money between orbs, as the old app's notes said, or only you? | only you | 12.3 |
| 26 | The old app said a live strategy always has an agent. The new design lets a strategy with no question for the scout run with no model. Keep the new rule? | yes | 6.7 |
| 27 | How many notes may one deployment send its scouts in a minute? A question to the scout is never counted or dropped | 10 | 6.7 |
| 28 | A plain number given as an order's quantity: is it in the coin you buy, or in the money you spend? | in the coin you buy. To spend a set amount, a market buy has its own field | 6.4 |
| 29 | Keep Mastra, now that its memory is gone? Without memory it only runs the tool loop and picks the model, and the AI SDK it is built on does both | drop it, and call models through the AI SDK directly | 6.7 |

## The composer's shape

The composer never talks to the outside by itself. It is handed an event, and it hands back either "I need these answers" or "save this, then send that". The host does the talking. This is how protocol libraries are built, and it means a test needs no host: it feeds events in and compares what comes out.

There is also a hard reason. WebAssembly can't wait on a JavaScript promise in the middle of a call, so the composer can't call a tool and wait for it.

### Where the files go

```text
packages/
  spec/                       what the docs show and the code imports
    schemas/                  one JSON Schema file per shape
    cases/                    one file per set of cases: an input, and what is expected of it
    tests/                    the tests that hold the docs to the schemas and the rules

  composer/                   the Rust program, built to WebAssembly
    agx.json                  what it is allowed to use
    src/
      lib.rs                  the five calls below
      file.rs                 reads a strategy file and checks it against its schema
      tree.rs                 numbers each block and makes the tree searchable
      select.rs               selectors
      connection.rs           value, room and function connections
      formula.rs              CEL: compile, the `$()` function, the three checks, the cost count
      check.rs                the checks made at every edit
      mailbox.rs              the queue of waiting events
      cycle.rs                the seven steps of one cycle
      instance.rs             one mission's block states and stores
      block/                  logic · listen · order        one file each
      group/                  line · if · all               one file each
      channel.rs              the three messages and the four tools
      trace.rs                one line per block per cycle
    tests/cases.rs            runs every case file

  sandbox/src/
    kit/thread.js             the module a thread is written against
    bindings/composer.js      does the composer's talking: rooms, tools, storage, the door
```

One file per block and per group, so a new block is one new file and nothing else moves.

### The five calls

| Call | Takes | Gives back |
|---|---|---|
| `check(file)` | a strategy file | passed, or each refusal with its block's number and the reason |
| `load(file, saved)` | a strategy file, and what was last saved | the rooms to join |
| `take(event)` | one event | nothing: it joins the queue |
| `next()` | nothing | one of the three answers below |
| `answer(answers)` | the tool answers that were asked for | one of the three answers below |

| Answer | Means | The host then |
|---|---|---|
| idle | nothing is waiting | waits for the next event |
| gather | "I need these tool answers" | calls the tools, then calls `answer` |
| commit | "save this, then send that" | saves, sends, then calls `next` |

## The steps

### 6. The composer, and everything it needs

Steps 6.2 to 6.6 build the composer itself, and can be tested with no host. Steps 6.7 to 6.10 join it to the host.

#### 6.1 Settle the shapes

**What it is.** The spec is written. Three shapes need your yes before code is written against them: the strategy file, the spot order, and the composer's files and calls.

**Size.** small

**Read first.** [The strategy file](../docs/reference/composer/strategy-file.mdx) · [the spot order](../docs/reference/modes/spot/overview.mdx#the-order) · [the composer's shape](#the-composers-shape)

**Do.**
- [ ] Write three or four real strategies as strategy files. If one can't be written, the shape is wrong.
- [ ] Write a JSON Schema file for each shape the docs name: an item, a message, an error, a thread's manifest, a strategy. The spot order's is done.
- [ ] Check every JSON example on those pages against its schema, as the spot order's examples already are.
- [ ] Choose the JSON Schema library the composer uses, and show it builds to WebAssembly.
- [ ] Redraw the sample page, `context/samples/composer/index.html`, with the order block and one cycle that gathers first.
- [ ] Bring two law pages up to the new design: [the state machine](../docs/reference/laws/state-machine.mdx) and [permutations](../docs/reference/laws/permutations.mdx). They still describe a mission as one trade, a manager, and signals. The old host's tests read them, so give those tests a frozen copy first, as was done for the thread spec in `host-old/tests/spec-as-built/`.
- [ ] Bring the two sections of [Failures](../docs/concepts/failures.mdx) that explain the state machine up with it: "Why the twelve state rules exist" and "New words". They name `asleep` and `thinking`, which were a manager's states.

**Waits on you.** Decisions 1, 2, 3 and 17.

**Done when.** Each strategy file passes its schema in a test, and the two law pages and Failures no longer name a manager, a signal or `opening`.

#### 6.2 Rooms and tools

**What it is.** How data moves. Anyone can join a room and get lists of recent items, or call a tool and get one answer. Threads stop being small web servers with addresses, and are written against one small module.

**Size.** large

**Read first.** [Rooms](../docs/reference/threads/rooms/overview.mdx) · [tools](../docs/reference/threads/tools/overview.mdx) · [the kit](../docs/reference/threads/kit/overview.mdx) · [the manifest](../docs/reference/threads/manifest.mdx) · [errors](../docs/reference/threads/errors.mdx) · [the gateway](../docs/reference/threads/gateway.mdx)

**Do.**
- [ ] The two verbs in the host: `subscribe` to a room, `call` a tool.
- [ ] A room's message is a list of recent items. The host keeps the newest message per room and hands it to anyone who joins.
- [ ] The host checks every published item against the room's schema, and every tool's input and output against the tool's schemas.
- [ ] The manifest gains `rooms`, `tools`, `listens` and `calls`, with the checks made at install.
- [ ] The kit, `agentix:thread`: a thread declares its rooms and tools and gets two handlers, one told which rooms have listeners, one handed each list it listens for.
- [ ] The clock rooms, such as `clock.5s`, published by the host for every interval someone listens to.
- [ ] Turn each thing the host reads from a thread today into a tool: the statement, instruments, an order's status, bars, quotes.
- [ ] Rewrite the three threads we ship on the kit: `paper-net`, `paper-dex`, `binance-testnet`.
- [ ] One call may carry many jobs, answered in the same order.
- [ ] One error shape everywhere, with the host's own two kinds: the input or output didn't fit, and no answer in time.
- [ ] The gateway becomes the only MCP server. It turns an outside assistant's requests into the two verbs.
- [ ] `agx test` checks: a room's lists agree with the tool that serves its past, and a tool marked `pure` gives the same answer twice.
- [ ] The market thread keeps every bar it publishes in its own store, in a format of its choosing. The host keeps no price history.
- [ ] Clear leftover sandbox folders when the host starts, so a thread from an earlier run can't linger.
- [ ] Write the first tutorial, "Build your first thread", from what this step produced.

**Waits on you.** Decisions 4, 5, 6 and 7.

**Check along the way.**
- A thread that must stay awake to hold a venue's live connection. workerd allows it; nobody has tried it.
- How many bytes long lists cost on busy rooms.

**Done when.** A reader that misses items is told it has a gap. A publish to a room the thread never declared is refused. No thread has an address or speaks MCP. The three shipped threads pass `agx test`.

#### 6.3 Connections

**What it is.** How a strategy plugs into a thread. A connection is a name the blocks read: a value, a room, a tool to call, or a trading thread to send orders to.

**Size.** medium

**Read first.** [Connections](../docs/reference/composer/connections.mdx)

**Do.**
- [ ] The four kinds of connection, each with a JSON Schema: a value, a room, a function, a trade.
- [ ] A value connection says who sets it: written in the file, left open for you, or picked by the scout inside your bounds.
- [ ] What a room or function gives a block: the newest item, the whole list, when it was true, and how old it is.
- [ ] When a connection wakes a block: on each new item, on a clock, or when every coin has reported.
- [ ] A group marked `each` runs one copy per coin, each with its own state.
- [ ] A block may read any connection, so one coin can gate another. This answers the old question of a block reading a second asset.

**Waits on you.** Decisions 8 and 9.

**Check along the way.** That one call to an indicator thread for every bar is affordable. Measure it with a toy thread.

**Done when.** A connection whose shape doesn't fit what it feeds is refused when the strategy is saved. A list that is too short makes the block answer "can't say".

#### 6.4 Blocks

**What it is.** What a strategy is made of. Three kinds of block: `logic` decides, `listen` reacts, `order` asks the door to place an order. Three kinds of group: `line` runs in order, `if` picks a branch, `all` watches several things at once.

**Size.** large

**Read first.** [Blocks](../docs/reference/composer/blocks/overview.mdx) · [logic](../docs/reference/composer/blocks/logic.mdx) · [listen](../docs/reference/composer/blocks/listen.mdx) · [order](../docs/reference/composer/blocks/order.mdx) · [the strategy file](../docs/reference/composer/strategy-file.mdx)

**Do.**
- [ ] Read a strategy file, check it against its schema, and number every block from its place in the tree.
- [ ] Selectors that find blocks by type, title, tag, state and place.
- [ ] The `logic` and `listen` blocks, and the three groups.
- [ ] The `order` block. Its fields are exactly the mode's order. It offers only the order types the connected thread declares. Any field may be a value or a formula.
- [ ] Each block's properties and its seven states.
- [ ] A block's own small store, which only that block writes.
- [ ] `set`: change a property on every block a selector finds. A block may do it when it passes.
- [ ] Everything that can grow says its maximum: how often a block may pass, how big a store may get.
- [ ] Refuse a strategy that can reach a state with no way forward.

**Waits on you.** Decisions 10, 11 and 12.

**Check along the way.** Fifty copies of a group's state under `each`.

**Done when.** A strategy that opens a trade with no way out is refused. A store is written only by its own block. `set(".buys", "active", false)` switches off every block tagged `buys`.

#### 6.5 CEL

**What it is.** The small formula language that decides what may pass. It can't loop, reach the network or write, so nothing a person or an agent types ever runs as a program.

**Size.** medium

**Read first.** [CEL](../docs/reference/composer/cel.mdx)

**Do.**
- [ ] Use the Rust `cel` library.
- [ ] Add one function, `$("selector")`, which reads other blocks. It takes only a plain string, so we know what every formula reads before anything runs.
- [ ] Add the list functions CEL lacks: sum, smallest, largest, sort and flatten.
- [ ] Three checks when a strategy is saved: every name exists with the right type, a trial run gives the right kind of answer, and the answer's type is checked on every run.
- [ ] Count each formula's cost when it is saved, and refuse one over the limit.

**Check along the way.**
- That it is fast enough for fifty coins on one-minute bars.
- Where the Rust library differs from Google's. No list exists, so test every formula that moves over.

**Done when.** A guard that answers with a number is refused when saved. A formula over its cost is refused, with the number.

#### 6.6 The runtime

**What it is.** The part that runs the tree. It takes one event, gathers every answer the blocks need, runs the tree once, saves, then sends. One cycle at a time.

**Size.** large

**Read first.** [The runtime](../docs/reference/composer/runtime.mdx) · [the composer's shape](#the-composers-shape)

**Do.**
- [ ] The queue of waiting events, where waiting messages of one room merge into the newest.
- [ ] The seven steps of a cycle: take, store, gather, route, run, commit, send.
- [ ] Gather: ask for every tool answer the blocks need, and wait for each up to its time limit.
- [ ] Commit before send, so a crash can never hide something that already left.
- [ ] Every order's id is worked out from the mission, the block and the event, so the same event replayed makes the same order and the door drops the copy.
- [ ] The table of asks still waiting on the door or the scout, each with a time limit checked on every clock message.
- [ ] One set of block states and stores per mission, all sharing one queue.
- [ ] The checks made at every edit, each refusal naming the block and the reason.
- [ ] One trace line per block per cycle.
- [ ] The guards: data that is too old blocks an entry and lets exits run; a formula that can't give an answer holds an exit and blocks an entry; no entry goes out without a stop whose price can be worked out; a stop that has gone missing is put back; a paused or winding-down deployment runs exits only. These are rules 10 to 14 of [the composer's rules](../docs/reference/composer/overview.mdx).
- [ ] When an ask fails, the block's catch decides: try again up to a limit, go back to an earlier block, kill its group, or pass the error up. Errors climb from the block to its group, the strategy, the scout and then you. A close is tried again and never dropped, and after 3 failed tries an issue opens.
- [ ] The five calls, as the WebAssembly program's only way in.

**Waits on you.** Decisions 13 and 14.

**Done when.** The same events fed in twice give the same orders. A replayed event sends nothing twice. A crash between saving and sending still sends after a restart. All of this is shown by case files, with no host running.

#### 6.7 Missions, the journal and the scout

**What it is.** What you see and talk to. A mission is one pass of a strategy, from looking to out of the market. It has one journal, shared by you, the scout, the tools and the composer, and one scout from start to finish.

**Size.** large

**Read first.** [Agents and missions](../docs/concepts/agents.mdx) · [the journal room](../docs/reference/threads/rooms/journal.mdx) · [the agent channel](../docs/reference/composer/agent-channel.mdx) · [the scout's tools](../docs/reference/composer/scout-tools/select.mdx) · [missions](../docs/reference/composer/missions.mdx) · [screens](../docs/reference/app/screens.mdx) · [policy](../docs/concepts/policy.mdx)

**Do: missions.**
- [ ] A mission has four states on one id: exploring, live, closing, closed. It can hold several trades. Today a mission is one trade.
- [ ] A strategy has one mission exploring at a time. Once that one goes live, the next may start.
- [ ] Policy rules for how many trades may open in one mission and in one day, and how much money may go out. The door refuses past a limit, and no new mission starts.

**Do: the journal.**
- [ ] Put the mission on every journal entry as a column of its own. Today it is buried inside each entry.
- [ ] The new entry types for the story of a mission: it went live; a block told, asked or failed; the scout said or answered; you gave feedback.
- [ ] The two kinds of journal room: one per mission, and one for entries that belong to no mission.
- [ ] A route to read one mission's journal.
- [ ] The journal is the scout's only memory. Remove Mastra's memory and its database, `memory.db`. On every call, hand the model the mission's latest entries that fit a window, oldest first.
- [ ] Give the scout the `agentix.journal` tool, so it can read entries older than its window when it needs them.
- [ ] The agent harness writes every turn itself: the model's words, each tool it called, each result. The scout has no tool for writing to the journal.

**Do: the scout.**
- [ ] One scout per mission. The agent that explored stays once the mission is live. Remove the manager.
- [ ] The three messages a block can send the scout: a note, a question with a time limit, an error. Each carries the block's `directions` and the values it read, marked as evidence.
- [ ] At most 10 notes a minute for one deployment. Past that, notes are counted and not sent. A question is never counted or dropped. A block's older notes are replaced by its newest, with a count.
- [ ] The scout's four tools: find blocks, read them, fill a value, set a property. Each call waits its turn in the queue like any event.
- [ ] A late answer is a no. A value outside your bounds is refused, never trimmed to fit.
- [ ] Once its mission is live, the scout can close all or part of it, or set a stop, through the door. It can never open a trade.
- [ ] The scout speaks only when a block asks. Remove the switch that sends every opening past it.

**Do: what you see.**
- [ ] The sidebar lists missions. Each shows a chart mark while it works, an up arrow when it closed with a profit, a down arrow when it closed with a loss.
- [ ] Opening a mission shows its journal as a conversation. A closed mission's journal can be read but not added to, apart from your chat and feedback.
- [ ] When a mission closes, the scout writes one reflection on it into the journal.

**Waits on you.** Decisions 15, 16 and 29.

**Check along the way.**
- How many entries fit the window before the model gets slow or costly. Start with the last 200, and measure.

**Done when.** A mission's whole story can be read from its journal alone. A restart loses nothing the scout said. The schedule starts nothing while a mission is still exploring. A trade past a limit is refused by the door.

#### 6.8 Join the composer to the host

**What it is.** The host stops running strategies itself. The composer runs them, and the host keeps only the door and the record.

**Size.** large

**Read first.** [The composer](../docs/concepts/composer.mdx) · [the door](../docs/concepts/door.mdx) · [reconciliation](../docs/reference/laws/reconciliation.mdx)

**Do.**
- [ ] The small piece of JavaScript that does the composer's talking: rooms, tools, storage and the door.
- [ ] More than one trade on a coin. Remove the rule that allows one, and the door's check for it.
- [ ] Reconciliation adds up every trade on a coin before comparing with the venue. Today it would see a second trade as a stranger's position and raise a false alarm.
- [ ] An order never takes more than is held, less what is already on its way out. Several stops on one coin never lock more than is held.
- [ ] No order is marked open, close or stop. The door works out from the fills and the order's side whether it adds to what is held.
- [ ] The door accepts every order type of the spot order, and attachments where the thread says its venue places them.
- [ ] Turn a plain number into the mode's own quantity just before the door.
- [ ] Move each strategy that runs today onto the composer as one `line`, so today's deployments run on it before anything new does.
- [ ] Then remove the old engine: the bar step, the host's own loop, and the Go build of CEL.
- [ ] Check the ten faults found on 2026-11-07. Nobody has confirmed which are still there. They are listed below.

| # | Fault | Where |
|---|---|---|
| 1 | The newest bars are shared between deployments, so the scout can see another deployment's bars | `reflex/reflex.ts:263, 299, 239` |
| 2 | Exits are judged on the deployment's coins, not the trade's | `reflex/reflex.ts:189, 307` |
| 3 | Stopping deployments doesn't raise the "wound down" kill | `reflex/commands.ts:69-72`, `reflex/winding.ts:31` |
| 4 | A resting stop the venue rejects tries a move the state machine forbids | `lifecycle/machines.ts:53`, `trading/trading.ts:161` |
| 5 | Two identical commands at once give a raw database error | `trading/trading.ts:612-628` |
| 6 | What a strategy wants to hear ignores the reads it was fitted with | `reflex/reflex.ts:447` |
| 7 | Recovery scans every signal ever recorded | `reflex/reflex.ts:483` |
| 8 | The `fitting` state is never entered | `reflex/commands.ts:261` |
| 9 | The CEL loader and its notes lag the Go source | |
| 10 | The scout's judgement says yes when no scout exists | `reflex/reflex.ts:238` |

**Done when.** Three entries on one coin are three trades, and reconciliation raises no false alarm. A deployment made before this step runs on the composer unchanged. The host holds no strategy logic.

#### 6.9 A strategy on more than one account

**What it is.** One strategy trading on two or more orbs, with one approval. Today a deployment sits under one orb.

**Size.** medium

**Read first.** [Strategies, "Lanes"](../docs/concepts/strategies.mdx#lanes)

**Do.**
- [ ] A deployment belongs to its sector. Each `order` block trades on the orb its connection names.
- [ ] One approval covers every orb the strategy trades on.
- [ ] At deploy, each orb is checked: its trading thread serves the mode and the order types the strategy uses.
- [ ] A kill on one orb stops only what trades there. A kill on the strategy stops it everywhere. The kill's target already carries both; it needs a test across two orbs.
- [ ] Archiving an orb with trades open stays refused.

**Done when.** A strategy runs on two orbs. A kill on one orb leaves the other trading. A kill on the strategy stops both.

#### 6.10 A test is a replay

**What it is.** A test feeds recorded events to the same composer that runs live, and gets the same trades. A simulation is the whole strategy running on the clock in a paper sector.

**Size.** large

**Read first.** [Strategies, "Three ways to try a strategy"](../docs/concepts/strategies.mdx#three-ways-to-try-a-strategy) · [the runtime, "Cases"](../docs/reference/composer/runtime.mdx#cases)

**Do.**
- [ ] Write this step's own plan first: where a long replay runs, since the composer is WebAssembly inside a sandbox.
- [ ] A replay reads a room's past from the thread's own tool, in the order each item became known.
- [ ] A tool marked `pure` is computed again. Any other tool's answer is read from the journal.
- [ ] A replay never runs on the host's main thread, so a slow test can't delay a kill.
- [ ] Each mode brings what a test needs to know about it: what it reads, how it fills, and what builds up while it is held. A mode that can't be tested honestly says so and goes to simulation only.
- [ ] The test engine, the paper venue and the shared pricing still assume spot. Each becomes its mode's own part.
- [ ] Keep two things the same between a test and live, and no more: the money sums and the door's refusals.
- [ ] A test lists what it couldn't make the same as live. It never fakes it.

**Waits on you.** Decision 20.

**Done when.** A slow test can't delay a kill on the same host. Today's test reports come out the same as before.

### 7. Finish strategies

#### 7.1 A trade you ask for

**What it is.** You tell the scout "buy 1 ETH, stop 5% below". It writes a one-trade strategy with an exit, you approve it, and it goes through the door like any other.

**Size.** medium

**Read first.** [Strategies, "A trade you ask for"](../docs/concepts/strategies.mdx#a-trade-you-ask-for)

**Do.**
- [ ] Rewrite this step's plan on the composer.
- [ ] A strategy that runs for one trade and then stops.
- [ ] Your order ticket in the app, for when no model is set.
- [ ] An outside assistant can ask for a trade, which you approve.
- [ ] Remove `POST /missions`, the old way to start a trade with no strategy.

**Waits on you.** Decision 18.

**Done when.** A request with no exit is refused. A request you decline sends nothing. When its one mission closes, the strategy stops.

#### 7.2 The scout fills in what is missing

**What it is.** When you deploy a strategy with values left open, the scout proposes them, picks the orbs, and tells you every choice it made. You approve before anything runs.

**Size.** medium

**Do.**
- [ ] Write this step's plan first.
- [ ] The scout fills every value left open and picks the orbs.
- [ ] Every value the scout chose says so on the approval screen.
- [ ] You can ask for it in words.
- [ ] In the studio, you describe a block in words and the scout writes it. Nothing is saved until you approve it. The old app planned this and never connected it.

**Done when.** A value from the scout is marked as the scout's. A strategy with no question for the scout uses no model.

#### 7.3 Reusing part of a strategy

**What it is.** Save a group of blocks and copy it into another strategy.

**Size.** small

**Do.**
- [ ] Write this step's plan first.
- [ ] Save a subtree. Copy it into another strategy.

**Done when.** Its plan says.

### 8. Views that tell the truth

#### 8.1 Money views

**What it is.** Every number you see says its unit, when it was true, and how much of the picture it covers. The same sums also guard your money at the door.

**Size.** medium

**Do.**
- [ ] Views in US dollars from the books, each with its time and its coverage.
- [ ] A fill's dollar value, read from its price and time.
- [ ] A view with a missing price says so. It never guesses.
- [ ] A paper orb's report lists [what it can't show](../docs/reference/threads/paper-venue.mdx#what-it-cant-show).
- [ ] The sector's reserve floor, and limits across the whole tradespace, checked by the door.
- [ ] Decide whether the tradespace's policy stands alone or sectors copy it.
- [ ] A test's dollar limits count the quote coin as exactly one dollar today. Price it properly.
- [ ] The dashboard's own cards, from the old app: your result against inflation with the working shown, win rate with the number of trades it is counted over, the deepest loss from a peak, results per coin, money at risk from the stops that are set, and what is deployed.

**Waits on you.** Decision 23.

**Done when.** A trade that would break the reserve floor is refused, in a test and live alike.

#### 8.2 The shadow

**What it is.** Every live strategy is also run as a test over the same bars. The two are compared trade by trade, and each difference names its cause from the journal.

**Size.** medium

**Do.**
- [ ] Rerun each live deployment's test as bars arrive.
- [ ] Name each difference: the scout said no, a kill, a refusal from the door, the host or venue was down, a partial or late fill, slippage.
- [ ] From those differences, suggest a change to the strategy, with the evidence. You accept it, test it or dismiss it. This is the old app's learning loop.
- [ ] A report on how each strategy did over a period, written as a journal entry.

**Done when.** A kill, a no from the scout and a refusal each show as a named difference.

### 9. The app, and the first small real trade

#### 9.1 Bring the app over

**What it is.** The old app's frame, running against the new host.

**Size.** large

**Do.**
- [ ] Port the app's frame: sign in, the sidebar, the sector switcher, the routes.
- [ ] The first-run slides that explain the tradespace, sectors and orbs.
- [ ] Settings: the theme, your profile, and which notifications you want.
- [ ] No page may load an outside frame.

**Done when.** The app runs against the real host.

#### 9.2 The trading screens

**What it is.** The screens you trade from, taken from the old app.

**Size.** large

**Read first.** [Screens](../docs/reference/app/screens.mdx) · [app UI notes](../docs/project/app-ui.mdx)

**Do.**
- [ ] The missions list, with open issues pinned above trades and never folded away.
- [ ] A mark on the collapsed sidebar and on the sector switcher when an issue is open in another sector.
- [ ] A mission's screen: its journal as a conversation, with a frozen mark when it is frozen.
- [ ] One-click actions on a mission's screen, from the old app: close all or part, tighten the stop, stop new entries for this mission, and ask the scout to look now.
- [ ] On each journal entry: who or what wrote it, the scout's confidence where it gave one, and a way for you to rate it.
- [ ] A closed mission says what closed it: a block, the venue's stop, you, or a kill.
- [ ] The history page: every mission across sectors, filtered by state and date, each opening its journal.
- [ ] Clicking a block opens its side pane: its fields, properties, store, directions and last trace lines.
- [ ] An orb's page: its name, its network thread, what it holds, and what it can't do yet and why.
- [ ] An issue's screen, with Approve and Reject. Typing in the chat approves nothing.
- [ ] Each issue says how long it has been open, and grows more prominent after a set time.
- [ ] The compliance officer's card and settings.
- [ ] The install screen: the sentence saying what a thread does with your account, what it reads, the addresses it talks to, what the scan flagged, and updates that wait for you.
- [ ] Archiving an orb with trades open lists those trades and the strategies running there, and offers to close them first.
- [ ] The studio: draw a strategy as a tree, see each block's state, run a test.

**Done when.** An issue in another sector shows on the switcher. A resolved issue leaves the top and stays in history.

#### 9.3 The control screens

**What it is.** Everything you can only reach through the API today.

**Size.** large

**Do.**
- [ ] The kill switch: press it, see what stands and why, lift it.
- [ ] Policy: limits, thresholds, dust, auto-approve.
- [ ] Attaching extensions to an orb.
- [ ] Revoking a thread, showing what it is waiting on.
- [ ] Your price source, and a message when a revoke cleared it.
- [ ] Outside assistants: the token, what each read and raised.
- [ ] The report from `agx test`.

**Done when.** Each button does what its route does and shows what the journal then says. No row in the list of features still names 9.3.

#### 9.4 Orders and exits that do more

**What it is.** The rest of what an order can do.

**Size.** large

**Do.**
- [ ] Move a resting stop, only ever in your favour.
- [ ] A take profit resting at the venue, attached to its entry where the thread says its venue supports it.
- [ ] The Binance thread places every type of the spot order: `limit`, `stop_loss_limit`, `take_profit`, `take_profit_limit` and `oco`. Each passes `agx test` on the Binance Spot testnet, and the paper venue fills each one.
- [ ] Limit orders on a paper orb.
- [ ] A test reads smaller bars when two resting orders could both fire inside one bar. Today the stop is always assumed to go first.
- [ ] Take a position Agentix never opened into a mission, with your approval.

**Done when.** A stop only moves your way. A tie inside a bar is settled from smaller bars, and only counted as a guess when none exist.

#### 9.5 What the scout still can't do

**Size.** medium

**Do.**
- [ ] Check-ins you schedule with a mission's scout.
- [ ] A block can ask you, not the scout, with a time limit. Silence is a no. Say where the question appears.

**Done when.** Silence on a question is a no.

#### 9.6 Before a small real trade

**What it is.** Everything that has to be seen on a real test network first, in one place.

**Size.** large

**Do.**
- [ ] Thirty real fills, so slippage and delay are measured from your own trades.
- [ ] The compliance officer's real review, with a model.
- [ ] A stop firing at the venue.
- [ ] Revoking a thread that holds a real position.
- [ ] A reply lost on the way back from the venue.
- [ ] A venue reset, if one comes.
- [ ] The waits and silences of a rate limit against what the venue really does.
- [ ] A market that is closed, seen live.
- [ ] Decide on a live stream of account changes from the venue.

**Waits on you.** Decisions 22 and 24.

**Done when.** Each is measured, with its number written down. Until then the small real trade waits.

### 10. Move the code to its final home

#### 10.1 The move

**What it is.** The old host's code moves into `packages/` and `host/`, and `host-old/` is deleted. Nothing changes in what the code does.

**Size.** large

**Do: before the first file moves.**
- [ ] Find copied code with a real copy detector. Merge each copy, or write down why it stays.
- [ ] Find dead code: exports, files and dependencies nothing uses. Delete them.
- [ ] Find rules written in more than one place. Give each one owner.
- [ ] Find every hidden state machine: a column or a flag that moves through states with no single owner. Give each one owner.
- [ ] Find every rule the code relies on but never checks. Check it, or write it down.
- [ ] Draw what imports what, and mark every loop.
- [ ] Give every file in `host-old/src` a destination, or mark it for deletion. Update the tree in `packages/README.md` first.
- [ ] Measure the starting point: the number of tests, how long they take, the number of type casts.

**Do: the move.**
- [ ] Move, then change, never both in one commit.
- [ ] Move from the bottom up: what depends on nothing goes first.
- [ ] Tests move with their code.
- [ ] One commit per move, with every test passing and the same number of tests.
- [ ] Every file keeps its header saying where it came from and which spec page it answers.

**Do: what must hold afterwards.**
- [ ] Adding a mode, a thread, a kill reason, an agent, a block, a journal entry type or a database step is one new file and one line in a list.
- [ ] No code outside a variant's own file branches on its name.
- [ ] Packages never import each other. `kernel` sits under them all, and `host` joins them.
- [ ] Sums are plain functions with no storage and no clock, so a test and a paper orb run the same ones.
- [ ] Modes get a home of their own, since both the sandbox and the tradespace need them.
- [ ] Database steps become one file each.

**Do: known things to fix on the way.**
- [ ] The file named `reflex.ts` and the word "engine" each mean one thing.
- [ ] Two tables have two owners. Give each one.
- [ ] The host stopping becomes a kill, or the spec stops saying so.
- [ ] Remove support for old JavaScript blocks. No stored data needs it.
- [ ] Remove the readers that upgrade old stored rows, once no stored data needs them.
- [ ] `agx test` allows 8 seconds per check, which is close to what a large venue needs. Measure, and give it its own limit.

**Done when.** `host-old/` is gone and nothing refers to it. The tests are at least as many and no slower. A new mode has been added as a trial, touching only its own file and one list.

#### 10.2 Make it fast, with numbers

**What it is.** Speed work, done only against a measurement.

**Size.** medium

**Do.**
- [ ] The whole test suite, which takes about 14 minutes.
- [ ] A year's test, against its 6.4 seconds.
- [ ] Calls that wait on each other in a row when they could run together.
- [ ] Bars parsed twice.
- [ ] The pause while a large report is stored and read.
- [ ] Sandboxes that stay awake only to hear the clock.
- [ ] One live connection per sandbox, if the streams need it.
- [ ] The 64 KB limit on a reply, which is a guess.

**Done when.** Each has a target set from a measurement, and meets it.

### 11. Proof

#### 11.1 The simulator

**What it is.** The whole host running on a pretend clock against pretend venues, driven by a random seed, so thousands of unlucky days can be tried in minutes.

**Size.** large

**Done when.** Thousands of seeds run, and the thirteen safety rules of [the state machine](../docs/reference/laws/state-machine.mdx) hold in every one.

#### 11.2 Decide on Effect

**What it is.** Effect is a library for managing work that waits. Decide whether to use it, from what the simulator finds.

**Size.** small

### 12. Built when something needs them

No order is set inside this phase. Each waits for a need.

#### 12.1 A new mode

**What it is.** One mode at a time, such as borrowing to short, or a perpetual contract.

**Do.**
- [ ] Finish the mode's spec from a real venue.
- [ ] Its order, as a section of its reference page, with a page per order type, like [the spot order](../docs/reference/modes/spot/overview.mdx#the-order).
- [ ] A running thread, the mode's one file, its money sums, and its part of a test, or a plain "this can't be tested".
- [ ] `agx test`, then a real test network.
- [ ] Funding on an orb, built with the first mode that needs it.
- [ ] Before staking is built: a kill that closes everything assumes a position can close at once. Staking can't.

**Done when.** The mode's row on [the modes page](../docs/modes/overview.mdx) says built, and adding it touched only what that page says it should.

#### 12.2 Wrapping another person's MCP server

**What it is.** A data thread that reads through an MCP server someone else wrote.

**Do.**
- [ ] Each room and tool is declared by hand. The other server's own description isn't trusted.
- [ ] A small bridge for assistants that can only talk over standard input and output.

**Waits on you.** Decision 19.

**Done when.** A tool on the wrapped server that wasn't declared can't be reached.

#### 12.3 The first chain thread

**What it is.** Trading on a blockchain: the wallet, signing, and moving money out.

**Do.**
- [ ] The wallet, which signs only what the door admitted.
- [ ] Moving money out, through the door, only to places you allowed.
- [ ] Money in formulas. CEL has no number big enough for the smallest unit of ether.
- [ ] Then bridges and lending.

**Done when.** [The wallet page](../docs/reference/threads/bindings/wallet.mdx) says built.

#### 12.4 Trades that move together

**What it is.** Positions on two orbs that open and close as one, such as an arbitrage.

**Do.**
- [ ] Write its spec first: what happens when one side fills and the other doesn't.
- [ ] Blocks for ladders and for adding to a position in steps.
- [ ] Notifications outside the app.

#### 12.5 A review of threads by a model

**What it is.** Before a thread reaches the store, and on every update, a model reads its code. Today's scan is a handful of pattern checks. To decide when it is planned: what "continuously" means, what happens when it is wrong, and who runs it.

### 13. Panels, last by your choice

A panel is a small screen a thread adds to the app. [The plan](../docs/project/thread-ui-plan.mdx) has the detail.

| Step | What it is | Done when |
|---|---|---|
| 13.1 | Try the panel engine inside a native window, with one real click | it works, or the fallback in the plan is chosen |
| 13.2 | Show one panel: live prices from `paper-dex` on an orb's page, with no logic | a panel hears the order book room |
| 13.3 | Cards on the dashboard, in three sizes | the cards sit beside the app's own |
| 13.4 | Connect: a panel asks for a key, you type it into the app's own field | the key never comes back out |
| 13.5 | Buttons: Buy becomes a request to the scout, which you approve | a click only asks. No click, no trade |
| 13.6 | A panel's own logic, in its own worker | a hostile panel hits each limit and fails alone |
| 13.7 | The native app, showing the same panels unchanged | the same panels pass the same tests |

13.2 waits on decision 21.

## Not in the first version

Kept so they aren't lost. None has a step yet.

| What | From |
|---|---|
| A strategy offers its own tools to the scout | you, 2026-11-10 |
| Hooks before and after the scout's input | you, 2026-11-10 |
| Take another project's CEL type checker if the Rust library's own doesn't arrive | you, 2026-11-10 |
| Edit a strategy as text | 2026-11-11 |
| A private room per deployment | held off on 2026-11-10 |
| Handing a trade from one branch of a strategy to another | the 2026-11-08 plan |
| Splitting one deployment's queue if hundreds of coins make it slow | the 2026-11-08 plan |
| A better agent harness than a window and a read tool: durable turns that survive a crash midway, and memory that is summarized rather than cut off. Look at pi for ideas | you, 2026-11-12 |

## Every feature, and what it still owes

What is built, how you reach it today, and which step finishes it. A row leaves when it owes nothing. Most of this works only through the API today: **step 9.1 brings the app over, and 9.2 and 9.3 give the screens.** A test fails if a route of the API is missing from this table.

| Feature | How you reach it today | Still owes | Step |
|---|---|---|---|
| Sectors | `GET /sectors`, `POST /sectors`, `GET /sectors/:id`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`, `GET /sectors/:id/orbs` | a screen | 9.1 |
| Orbs | `POST /orbs`, `GET /orbs/:id`, `PATCH /orbs/:id`, `POST /orbs/:id/connect`, `POST /orbs/:id/archive`, `POST /orbs/:id/deposit` | a screen. Archiving an orb with trades open is refused today; the screen must list those trades and the strategies running there, and offer to close them, through the door's close or a `flatten` on the orb, before you archive. Archiving with no trades open still stops the strategies there: decide whether it should ask first | 9.1, 9.2 |
| Attaching extensions | `POST /orbs/:id/threads`, `DELETE /orbs/:id/threads/:sub` | a screen | 9.3 |
| Trades, each its mode's own JSON | `POST /missions`, `GET /missions/:id`, `POST /missions/:id/close`, `POST /missions/:id/stop`, `POST /missions/:id/chat`, `GET /missions/:id/chat` | a mission as one pass of a strategy, with one scout and its own journal at `GET /missions/:id/journal`. A screen, with a frozen mark. `POST /missions` goes | 6.7, 9.2, 7.1 |
| Issues and corrections | `GET /issues`, `GET /sectors/:id/issues`, `GET /issues/:id`, `POST /issues/:id/chat`, `POST /issues/:id/dismiss`, `POST /adjustments/:id/approve`, `POST /adjustments/:id/reject` | a screen, with reminders | 9.2 |
| Settling money by hand | `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`, `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off` | buttons on the issue's screen | 9.2 |
| Kill switch | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` | a screen: press, see what stands and why, lift | 9.3 |
| Policy: limits, thresholds, dust, auto-approve | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy` | a screen. The reserve floor and tradespace limits | 9.3, 8.1 |
| Installing and trusting a release | `GET /threads`, `POST /threads/:id/trust`, `POST /threads/:id/decline` | the install view: account sentence, reads, `hosts`, scan flags, updates that wait | 9.2 |
| Revoking a release | `POST /threads/:id/revoke` | a button with its `flatten` choice, and a view of what a `revoking` release is waiting on. A revoke of a real position on the testnet | 9.3, 9.6 |
| Secrets | `PUT /orbs/:id/secrets/:sub`, `GET /orbs/:id/secrets` | the app's own field, asked for by a `connect` panel | 13.4 |
| Your price source | `GET /price_source`, `PUT /price_source` | a screen, and telling you when a revoke cleared it | 9.3 |
| Values and balances | `POST /sectors/:id/value`, `GET /orbs/:id/balances` | views in USD with `as_of` and coverage | 8.1 |
| The journal | `GET /sectors/:id/journal`, `GET /sectors/:id/stream` | the mission on every entry, the story entries, a room per mission, and the journal as the scout's only memory. Truthful views over it | 6.7, 8.1 |
| Strategies | `POST /templates`, `POST /deployments`, `GET /deployments/:id`, `POST /deployments/:id/approve`, `POST /deployments/:id/decline`, `POST /deployments/:id/pause`, `POST /deployments/:id/resume`, `POST /deployments/:id/undeploy` | the composer: a tree of blocks, connections, selectors, the chart, and missions that explore and go live. No longer under one orb. A trade you ask for. Fitting. The template folder. An exit that reads a room whose only publisher was revoked holds. Screens, drawing undeploy's question from its refusal | phase 6, 6.9, 7.1, 7.2, 7.3, 9.2 |
| Tests in the studio | `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel` | a test is the whole deployment, on one pair, in a sandbox: it becomes a replay through the composer. A screen | 6.10, 9.2 |
| A host's insides | `GET /bus`, `GET /sandboxes`, `POST /orbs/:id/drills` | nothing: for authors and tests, so no screen | — |
| Outside assistants | `POST /mcp`, with the token in `mcp.token` | the gateway as the only MCP server, in front of `subscribe` and `call`. A screen: its token, what it read and raised. `toolsListChanged`, a stdio bridge. Asking for a trade | 6.2, 9.3, 12.2, 7.1 |
| Agents' reads | tools made from a manifest, recorded as `agent.read` | the same two verbs as everyone. Showing them in the views | 6.7, 8.1 |
| `agx test` | `bun run agx test` | checks for rooms and tools. A page drawing the same report | 6.2, 9.3 |
| A thread's data | reads by URL, published subjects, and MCP inside each thread | rooms and tools, with the new kit | 6.2 |
| The scout before an opening | `sectors.scout_on`, and `judge()` at the door | one scout per mission, which speaks only when a block asks | 6.7 |
| Outbound network | `hosts` in the manifest | showing them at install | 9.2 |
| Funding on an orb | a spec only: every orb is `cash` today | built with the first mode that needs it | 12.1 |
| Paper orbs | `mode: paper` | report what they can't tell you. Limit orders | 8.1, 9.4 |
| Portfolio modes | `modes/`, and `trade` in a manifest. `spot` is built, and 16 others are specs | A mode's test part: the test engine and the paper venue still simulate spot's fields, and `agx test`'s order checks speak spot. A trade per coin on a connection. Each mode as trading needs it. Reads per kind (`marks`, `funding`, `sized_quotes`) moving to their mode. `trade` gaining `mode` when a kind has two. Order types checked per mode. Showing a thread's modes at install. A kill's `flatten` for a mode that can't close at once, such as `stake` | phase 6, 6.10, 12.1, 10.1, 9.2 |
| `binance-testnet` | shipped with Agentix, attached only when you make an orb on it | the rows in 9.6. Whether a testnet thread ships to everyone, or moves to the store | 9.6, 13.4 |
| Reconciliation | runs by itself | adopting a foreign position | 9.4 |

## Still open, and not tied to one feature

| What | How | Step |
|---|---|---|
| A thread that doesn't use the helper can send a statement's `as_of` wrongly | `agx test` catches one after it's heard | 3.3, partly |
| 64 KB reply cap is a guess | nothing but `instruments://` has hit it, and it says it was cut | 10.2 |
| A thread that can read a key can send it anywhere | accepted, by your call: trust what you install | 12.5 |
| Dev mode with real keys | no rule, by your call | — |
| Threads calling threads | opens, declared: a thread lists the rooms it `listens` to and the tools it `calls`, shown at install. Money tools stay the door's | 6.2 |
| A user-data stream | the old route is gone. Decide after 9.6's numbers | 9.6 |
| A stop firing, 30 real fills, the officer's real review, a lost reply, a reset | a longer live run | 9.6 |
| A bare `start_mission` for assistants | not built: it asks for a trade you approve | 7.1 |
| The shadow | per deployment | 8.2 |
| The issue entry and reminders | the shell, then trade screens | 9.1, 9.2 |
| An exit can't move a stop; no resting targets; adopting a foreign position; the door sends no limit order | exits that do more | 9.4 |
| Check-ins, and a block asking you | what the scout still can't do | 9.5 |
| No install screen | the install view | 9.2 |
| A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits | views, and the same sums in the door | 8.1 |
| Two owners, type casts, stored JavaScript blocks, the host stopping as a kill, the misnamed `reflex.ts` and "engine" | the move | 10.1 |
| Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox | optimise, with numbers | 10.2 |
| Wei in expressions, the wallet, transfers, bridges | a chain | 12.3 |
| The panel choices in decision 21 | yours, before 13.2 | 13.2 |
| A testnet thread shipping to everyone | or the store | 9.6, 13.4 |
| A policy limit in another asset | refused when the policy is saved: policy limits are USD only, decided 2026-11-07. **Done (M2b)** | — |
| The sweep's timer | stays: the fallback for what has gone quiet | — |
| Older clients' `resources/subscribe` | not doing it | — |
