# Build plan

**Everything left to build, in the order to build it.** One file. The design is in [the docs](../docs/concepts/how-it-fits.mdx). What is already built is in [the build history](build-history.md).

## How to read this plan

Work is split into **phases**, and each phase into **steps**. A step is one piece of work that ends with something you can run.

Every step says the same eight things:

| Part | Means |
|---|---|
| What it is | the step in one or two plain sentences |
| Size | a guess at the worker's time: **small** is up to an hour, **medium** is one to two hours, **large** is two to four hours |
| Read first | the spec pages the step builds |
| Finished shape | what exists once the step is done, and what is gone, each with the spec page that defines it. The worker builds to this, and the master checks against it |
| Spikes | anything the spec claims that nobody has proven yet. Each is a question, how to answer it, and the result that decides it. Spikes are the step's first jobs |
| Do | the jobs, each with a box to tick |
| Waits on you | questions only you can answer. The docs already assume an answer, so work goes on with that answer until you say otherwise |
| Done when | a check anyone can run to see the step is finished |

### How big a step is

**A step has one finished shape, at most about eight jobs, and its title names that shape.** One worker can hold it in mind, and one check by the master can cover it. A step that outgrows this is split.

### How we know a step is done

1. **Every box under "Do" is ticked.**
2. **Its "Done when" check passes.** Each one is a test or a command, never an opinion.
3. **The spec says "built".** The note at the top of each spec page changes from "not built" to "built", with the step's number.
4. **It is written into the history,** with the date it finished and how long it took. The step is then removed from this file.
5. **The spec tests count it.** `bun test` in `packages/spec` prints how many of the spec's rules are named by a test. On 2026-11-12 that is 7 of 618. It should only go up.

### How long things take

The sizes are guesses, measured against what already happened: the old host, every step in [the build history](build-history.md), was built in about a day and a half of the worker's time. That is under an hour a step.

| Size | Steps in phases 6 to 11 | Each | All of them |
|---|---|---|---|
| Small | 2 | up to an hour | about 2 hours |
| Medium | 23 | one to two hours | about 35 hours |
| Large | 31 | two to four hours | about 93 hours |

**Phases 6 to 11, 56 steps, about 130 hours, come to about five days of the worker's time.** The steps were split so each holds one finished shape, which made them smaller but more of them; the total is now counted honestly from their sizes. Phase 12 is built only when something needs it, and phase 13, the panels, comes after.

When a step finishes, the history records how long it really took, and the guesses for the steps after it are corrected from that.

## Where we are

| | |
|---|---|
| Built | sectors, orbs, threads in sandboxes, the door, the kill switch, reconciliation, the paper venue, tests in the studio, and strategies as flat blocks. `spot` is the one built mode, and it has traded on the Binance test network |
| Written but not built | everything in phase 6: the composer, rooms and tools, the order block, missions with a journal, one scout per mission |
| Next | step 6.1a, with your answers to the open questions, then 6.1b |

| Phase | Is | Steps | Size |
|---|---|---|---|
| 6 | [The composer, and everything it needs](#6-the-composer-and-everything-it-needs) | 6.1a to 6.10b | very large |
| 7 | [Finish strategies](#7-finish-strategies) | 7.1 to 7.3 | medium |
| 8 | [Views that tell the truth](#8-views-that-tell-the-truth) | 8.1a to 8.2b | medium |
| 9 | [The app, and the first small real trade](#9-the-app-and-the-first-small-real-trade) | 9.1 to 9.6b | very large |
| 10 | [Move the code to its final home](#10-move-the-code-to-its-final-home) | 10.1a to 10.2 | large |
| 11 | [Proof](#11-proof) | 11.1a to 11.3 | large |
| 12 | [Built when something needs them](#12-built-when-something-needs-them) | 12.1, 12.3a to 12.5 (12.2 was removed by decision 49) | large or medium |
| 13 | [Panels, last by your choice](#13-panels-last-by-your-choice) | 13.1 to 13.7 | large |
| 14 | [Parity with Pine Script, after the native app](#14-parity-with-pine-script-after-the-native-app) | a step per row, written when the phase starts | large |

## Who does the work

Three roles, as in a firm. The worker builds, the manager decides, and the master checks.

| Role | Model | Does |
|---|---|---|
| **Master** | Fable | Checks each finished step against its finished shape and the spec. Tries to break one of the step's rules in at most three attempts, each a concrete case the spec says must hold. Sends the manager one clear issue: the rule, the case, and what happened. Never builds |
| **Manager** | Opus | Owns a step. Answers the worker's questions and steers it, thinking the way the section below says. Decides what the docs leave open. Anything that changes a spec page or a decision in this plan goes to you |
| **Worker** | Opus, at low effort | Builds the step to its finished shape. Runs the step's spikes first. Asks the manager when a spike contradicts the finished shape, when two options both fit the spec, or when the spec says nothing. **Before any question, it permutes: a table of every option against every case that matters, worked through in its own context, and it asks only the one question the tables can't settle,** with the options it weighed and the one it recommends |

### How the manager thinks

These are the owner's own words, and the manager follows them:

> You go to the root. You look for the one missing mechanism behind many symptoms. If I'm listing special cases, I haven't found it yet.
>
> You borrow what already works, usually old human practice rather than some library. Reconciliation the way accountants do it, trust the way VS Code does it, limits in one unit, USD.
>
> You specify the process and the agreement, not the inside. You care that our books and the platform agree, not how a thread gets its data.
>
> One feature per concern, and everything calls it: one kill switch, one price source, one data source.
>
> Agents are roles in a firm. The scout is the gatekeeper, a manager is an account manager, the compliance officer is the auditor. Code enforces, agents investigate and propose, and you approve what matters.
>
> Don't keep what the source can give you. Read it again from the source when needed, and keep a fingerprint.
>
> It's real money on real platforms, so you think in Binance terms, not weekend-project terms.

### Before the worker asks

**A worker never asks a question it could answer itself. Before it asks, it permutes.**

1. **It writes permutation tables first, in its own context:** every option down the side, every case that matters across the top (each state, each failure, each spec rule the step touches), and what each option does in each cell.
2. **It writes many, not one.** A table per open choice, and a table crossing the choices with each other, until every cell is filled or marked unknown.
3. **What the tables settle, it decides,** and writes the table into `context/reports/<step>.md` as the reason.
4. **It asks only what the tables can't settle,** and asks the best question: one question, the table that led to it, the options left, and the one it recommends.
5. **A question with no table behind it is sent back** by the manager, unanswered, with "permute first".

### How the roles talk

**What is judged is the git change, not the chat.** So the sessions aren't parents and children. You start each one yourself, with its role, and none of them reports to another automatically. A linked session sends its note to its parent and on to the grandparent, which would fill the master with every worker's turns.

1. **Each role writes normally.** There is no limit on a reply's length, because no one else receives it.
2. **The worker's work is its branch.** One branch per step, named for it, with one commit per step at the end.
3. **The manager and the master read the branch and its diff,** not the worker's transcript.
4. **Messages are sent only at a gate,** with `SendMessage` to the session by its id: the worker when it is blocked or done, the manager when it answers or hands a step to the master, the master when it passes a step or sends its issue.
5. **Detail goes in a file,** `context/reports/<step>.md`, on the step's branch: the spikes and their results, the questions and their answers, and the master's attempts.
6. **The gate is the merge.** A step is finished when the master passes its diff and it is merged, not when anyone says it is done.
7. **Each manager has at most three workers at once.**
8. **A session whose context is full starts again** from its step's branch and report file, not from memory.

## How every step is done

1. **Write the failing test first.** Each rule a step adds gets a test that fails before the code exists.
2. **Prove the test guards the rule.** Take the rule out, and the test must fail.
3. **Name the rule the test proves.** Each test says which spec rule it proves, in a comment such as `// proves: composer/runtime.7`. [How to read the spec](../docs/reference/conventions.mdx) explains this.
4. **New things are built in their final place.** The composer goes in `packages/composer`, schemas in `packages/spec`, the thread kit in `packages/sandbox`. Changes to code that already runs stay in `host-old/` until step 10.1b moves it.
5. **Keep old code working while its insides change.** Old functions keep their names until what replaces them passes the same tests.
6. **Everything passes before a step ends:** the tests (`bun run test`), the type check (`bun run check`), the state machine check (`bun run state:check`; it reports six problems today, all on the old design, which 6.1d fixes), and the docs check (`bun run docs:check`: the docs build, and no link is broken). `packages/spec/tests/plan.test.ts` holds this file to its own rules: every step has its eight parts, every rule, page, step and decision it cites exists, the decisions table's "Used by" matches the steps' "Waits on you", and no pointer rots. A step that edits this file keeps it passing.
7. **Change the spec page's note** from "not built" to "built".
8. **One commit per step.**
9. **Add the step to [the list of features](#every-feature-and-what-it-still-owes):** what was built, how you reach it today, and what it still owes with the step that pays it. Nothing is owed "later". It names a step.
10. **Write the step into the history** with its date and how long it took, and remove it from this file.

## Decisions waiting on you

The docs are already written on the answer shown, so no step waits for your answer. Say so if an answer is wrong. "Used by" lists every step whose "Waits on you" names the decision, and a test keeps the two in step.

| # | Question | The docs assume | Used by |
|---|---|---|---|
| 1 | Is the shape of the strategy file right? | the shape on [the strategy file](../docs/reference/composer/strategy-file.mdx) page | 6.1a, 9.2e |
| 2 | Is the shape of the spot order right: one shape, seven types, and a stop or take profit attached to an entry? | [the spot order](../docs/reference/modes/spot/overview.mdx#the-order) | 6.1a, 6.8a, 9.4a |
| 3 | Are the composer's files and its calls right? | [the composer's shape](#the-composers-shape), below | 6.1a |
| 4 | How long may a room's list get? | as long as the longest ask among its listeners, up to the room's own maximum | 6.2a |
| 5 | Must every room have a tool that serves its past? Without one a gap can't be filled | not required | 6.2c |
| 6 | Each item says when the thread could first know it. Keep that? | yes, so a replay can't see the future | 6.1b, 6.2a |
| 7 | A tool is named for its thread, such as `binance.bars`. Keep that? | yes | 6.1b, 6.2b |
| 8 | Where are the coins written, and what runs once per coin? | on the connection; a group marked `each` runs one copy per coin | 6.3 |
| 9 | A thread update changes the shape of a room a running strategy reads. What happens? | the deployment keeps the shapes it was checked against, and the update waits for you (connections rule 13) | 6.3, 6.8b |
| 10 | Two blocks set the same property in one cycle. Which wins? A block is switched off while it waits. What then? A switches B and B switches A. What then? | sets take effect at commit, the later in tree order wins, and a block switched off while waiting keeps its ask (blocks rules 13 to 16) | 6.4b |
| 11 | "No return" and "drain" both mean "when this passes, switch those off". Do they become plain `set`? | `no_return` stays its own field, since a selector can't say "every block before this one". There is no `drain` | 6.4b |
| 12 | May the scout change a running strategy? | only a value you bound to a range | 6.4b, 6.7d |
| 13 | How long does the runtime wait for a tool before going on without it? | 2 seconds | 6.6a |
| 14 | Events arrive faster than they are handled. What is dropped? | waiting messages of one room merge into the newest. Nothing from the door, the scout or you is ever dropped | 6.6a |
| 15 | Which data tools does the scout get? | every tool that only reads, under its thread's name, plus one tool to listen to a room | 6.2d, 6.7b |
| 16 | The scout is down while a block sends it a note. Kept or lost? | kept: the note is a journal entry | 6.7b, 6.7d |
| 17 | What is in the first version and what waits? | the "In v1" table on each composer page | 6.1a |
| 18 | Once `POST /missions` is gone, how do tests start a trade? 39 calls in 13 test files use it | replaced by decision 34 | 7.1 |
| 20 | How alike must a test and live be? | the same money sums and the same refusals from the door, and no more | 6.10a, 6.10b |
| 21 | Panels: a host name per panel, WebKit, and the seven smaller choices | J, a host name per panel: yes, since the frame needs one (thread UI plan, J). K and C to I: "not at first" | 13.2 |
| 22 | A long position can only sell at the bid. Should limits be checked against the ask, not the middle of the quote? | the middle, with a 1% margin | 9.6a, 9.6b |
| 23 | Your price source must quote against US dollars itself. A thread that only knows ETH/USDC is refused, not chained through USDC/USD. Keep that? | yes | 8.1a |
| 24 | Should a test network thread ship to everyone, or move to the store? | it ships | 9.6b |
| 25 | May the scout move money between orbs, as the old app's notes said, or only you? | only you | 12.3a |
| 26 | The old app said a live strategy always has an agent. The new design lets a strategy with no question for the scout run with no model. Keep the new rule? | yes | 6.7b, 6.8b, 9.2a |
| 27 | How many notes may one deployment send its scouts in a minute? A question to the scout is never counted or dropped | 10 | 6.7d |
| 28 | A plain number given as an order's quantity: is it in the coin you buy, or in the money you spend? | in the coin you buy. To spend a set amount, a market buy has its own field | 6.8a |
| 29 | Keep Mastra, now that its memory is gone? Without memory it only runs the tool loop and picks the model, and the AI SDK it is built on does both | drop it, and call models through the AI SDK directly | 6.7b |
| 30 | Policy thresholds run on the Go CEL today. Once it goes, should the door reach the composer's Rust CEL through a sixth call, `threshold(formula, facts)`? | yes | 6.8b, 6.10a |
| 31 | The scout works before any mission exists: fitting a deployment, and writing a change in the studio. Whose journal holds that conversation? | a fitting's entries carry a new column, `deployment_id`, and the scout's conversation is built from them. A studio request is one turn in the current sector's journal, with `cause` naming your words | 7.2a, 7.2b |
| 32 | The tradespace's limits sum every sector. Do paper sectors count? | no: only live sectors. Paper money is made up | 8.1b |
| 33 | How long may the scout take to fit a deployment before it stops? | 120 seconds | 7.2a |
| 34 | Decision 18 assumes a test-only route to start a trade. Should tests instead deploy a one-trade strategy through the real routes? | yes, if the spike shows it costs under 10% more time. This replaces decision 18's answer | 7.1 |
| 36 | The figure against inflation needs a rate. Where does it come from? | a configured yearly rate, 3% unless you set one, shown with its source on the figure. Never a guessed index | 8.1a |
| 37 | With one user and one token, is there a profile at all, and which notifications exist inside the app? | no profile; in-app notifications for issues and a block's question to you only | 9.1, 12.4c |
| 38 | Which settings does the compliance officer have, and what is a role's model budget? | its model budget only: 200 model calls a day per sector, which you change | 9.2c |
| 39 | When an orb with no trades open is archived and strategies still run there, does the app ask first? | yes | 9.2d |
| 40 | When does a block's state move, and what is "its group starts again"? | the moves in the blocks page's States table | 6.4b |
| 41 | When does an order block pass, so a resting stop doesn't time out? | on the door's first answer that the order stands: filled, or resting at the venue (order rule 10) | 6.1a, 6.4b |
| 42 | A price from a formula is rarely on the tick. Round it, or refuse it? | round it, toward the side that is safer (order rule 11) | 6.8a |
| 43 | How big may a strategy grow? | 500 blocks and groups, 16 deep, 1,000 lists on one connection; a store holds 16 values of up to 1 KB each | 6.4c |
| 44 | A formula's cost limit? | 100,000 (CEL rule 8) | 6.5 |
| 45 | A thread's `store` quota? | 100 MB per thread | 6.2c |
| 46 | Does Agentix serve MCP to outside assistants? | **Decided: no.** Agents call tools directly; the endpoint, its token and its screen are removed | 6.2d |
| 47 | Is the final host one Rust process that never starts another, with threads run inside it in Wasm? | open. [The future shape](future-shape.md) argues yes, for one tradespace per VM in 500 MB | 10.1a |
| 48 | Replace the shadow with expectations? | **Decided: yes.** Each order is measured against its expectations, and what the scout changed is a test you ask for | 8.2a, 8.2b |
| 49 | Drop the orb's `funding` setting, and the wrapped MCP server? | **Decided: yes.** The venue says what an account can hold; the books name each amount's source; a thread may call any API | 12.1 |

## The composer's shape

The composer never talks to the outside by itself. It is handed an event, and it hands back either "I need these answers" or "save this, then send that". The host does the talking. This is how protocol libraries are built, and it means a test needs no host: it feeds events in and compares what comes out.

There is also a hard reason. WebAssembly can't wait on a JavaScript promise in the middle of a call, so the composer can't call a tool and wait for it.

### Where the files go

```text
packages/
  spec/                       what the docs show and the code imports
    shapes/                   the zod source of every shape, one file each
    build.ts                  writes the schemas, and the field snippets the docs import
    schemas/                  one JSON Schema file per shape, made from shapes/
    cases/                    one file per set of cases: an input, and what is expected of it
    tests/                    the tests that hold the docs to the schemas and the rules

  composer/                   the Rust program, built to WebAssembly
    agx.json                  what it is allowed to use
    src/
      lib.rs                  the calls below    
      file.rs                 reads a strategy file and checks it against its schema
      tree.rs                 reads the file into an ego-tree and numbers each block
      select.rs               one adapter: a node implements selectors::Element, as scraper does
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

### The composer's calls

| Call | Takes | Gives back |
|---|---|---|
| `check(file, surface)` | a strategy file, and the surface: each room's `body` schema, each tool's `input`, `output` and `pure`, and each trading thread's modes, order types and `brackets`, as the installed manifests declare them | passed, or each refusal with its block's number and the reason |
| `load(file, saved)` | a strategy file, and what was last saved | the rooms to join |
| `take(event)` | one event | nothing: it joins the queue |
| `next()` | nothing | one of the three answers below |
| `answer(answers)` | the tool answers that were asked for | one of the three answers below |
| `threshold(formula, facts)` | one policy threshold and the sector's facts, with no strategy (decision 30) | true, false, or can't say |

| Answer | Means | The host then |
|---|---|---|
| idle | nothing is waiting | waits for the next event |
| gather | "I need these tool answers" | calls the tools, then calls `answer` |
| commit | "save this, then send that" | saves, sends, then calls `next` |

## The steps

### 6. The composer, and everything it needs

Steps 6.1e and 6.3 to 6.6b build the composer itself, in Rust, and can be tested with no host. Steps 6.2a to 6.2d move the old host and its threads onto rooms and tools. Steps 6.7a to 6.10b join the composer to the host.

**The order to build them in.** Mostly by number, with two changes: 6.4a, then 6.5, then 6.3, then 6.4b, since a connection's names are values a formula reads, so formulas come before connections, and both come before blocks run; and 6.7c before 6.7b, since the scout's journal needs the mission's states. 6.1e needs 6.1a's schemas. 6.1d and 6.2a to 6.2d need nothing from the Rust steps, so a second worker can take them side by side with 6.1e to 6.6b.

#### 6.1a The strategy's shapes, approved and written as zod

**What it is.** The strategy file, its connections, blocks and groups, and the values the composer's calls take and give, each get one zod source in `packages/spec/shapes/`. Four real strategies are written against them. If one can't be written, the shape is wrong and goes back to you.

**Size.** medium

**Read first.** `docs/reference/composer/strategy-file.mdx` · `docs/reference/modes/spot/overview.mdx` · `docs/reference/composer/connections.mdx` · `docs/reference/composer/blocks/overview.mdx` · `docs/reference/composer/runtime.mdx` "Events" · `context/build-plan.md` "The composer's shape" · `docs/concepts/composer.mdx` (its "In v1" tables) · `packages/spec/shapes/spot.order.ts` (the pattern to copy) · `packages/spec/build.ts`

**Finished shape.**

Exists after this step:
- `packages/spec/shapes/strategy.ts`, exporting `Strategy`, the whole file: `agentix`, `name`, `directions`, `explore`, `connections`, `tree` (strategy-file "The top", rules 4, 6, 7). Strict objects, so an unknown field fails (strategy-file rule 4).
- `packages/spec/shapes/connection.ts`: `Connection` as a union of exactly one of `value`, `room`, `function`, `trade`, each with `in_test` (strategy-file "A connection"; connections "The four kinds", "Who sets a value", "The wake rules", "In a test").
- `packages/spec/shapes/block.ts`: `Block` as a union of `logic`, `listen`, `order`, with `bound`, `ask` and its catch, `keep`, `on_pass`, `no_return`, and on an order block `expect` (strategy-file "A block"; [expectations](../docs/reference/composer/expectations.mdx); logic, listen, order "Fields"). The order block's `fields` is the spot order's own shape with each field widened to "a value or `{ cel }`" (order rule 2, spot rule 9), made from `SpotOrder`, not typed twice.
- `packages/spec/shapes/group.ts`: `Group` as `line`, `if` (branches with `guard`, the last without), `all`, each with `each` (strategy-file "A group"; line, if, all "Fields"; if rule 2).
- The values of the composer's calls, one file each: `packages/spec/shapes/composer.check.ts`, `CheckResult` (passed, or refusals each with block number and reason); `composer.rooms.ts`, `Rooms` (what `load` returns); `composer.event.ts`, `Event` (all six kinds of runtime "Events", `mission` among them); `composer.answer.ts`, `Answer` (`idle`, `gather`, `commit`) (plan ["The composer's calls"](#the-composers-calls); runtime "Events").
- `packages/spec/schemas/strategy.schema.json`, `connection.schema.json`, `block.schema.json`, `group.schema.json`, `composer.check.schema.json`, `composer.rooms.schema.json`, `composer.event.schema.json`, `composer.answer.schema.json`, made by `bun run build` (conventions rule 6).
- `packages/spec/cases/strategy-*.json`: four strategies, each a real case: the "trend-trade" example from strategy-file; a 50-coin breakout under `each` with an `all` ranking (connections "Example"); a regime switch with `if` (blocks "Example"); a listen-and-notify news exit with a scout-picked size. Each lists the rules it proves.
- `packages/spec/tests/strategies.test.ts`: each strategy file parses against `strategy.schema.json`; each refused case from strategy-file "Cases" (unknown field, two titles alike) is refused.
- `context/samples/composer/index.html` redrawn: the tree of "trend-trade" with an `order` block, and one cycle that gathers first, as runtime "Example" shows.

Gone after this step:
- Nothing in code. The strategy file page's note changes from "Draft" to "Settled", once you have answered decisions 1, 2, 3 and 17.

**Spikes.**
1. *Can a `{ cel }`-or-value widening of `SpotOrder` be made from the one source without retyping it?* Write a zod helper `formulaOr(shape)` that maps each leaf of an object shape to `z.union([leaf, z.object({ cel: z.string() })])`, run `z.toJSONSchema` on it, and check the spot-order example blocks still parse as plain values. Decides: if it works, `block.ts` imports `SpotOrder`; if not, the order block's `fields` is `z.record(z.unknown())` at save and the spot schema is checked on the values the formulas give (spot rule 9 already says that); this step then adds that sentence to the `fields` row of [the order block](../docs/reference/composer/blocks/order.mdx).
2. *Can every example in strategy-file and connections be written as a valid file?* Write the four strategies. A field the examples use that the tables don't list (for example `deadline` on a function connection is listed, but `title` on a branch is not) is either added to the shape or removed from the page. Decides the field list sent to you with decision 1.

**Do.**
- [ ] Spike 1, then `connection.ts`, `block.ts`, `group.ts`, `strategy.ts`, each with a one-line header naming the spec section it answers.
- [ ] `composer.check.ts`, `composer.rooms.ts`, `composer.event.ts` and `composer.answer.ts`.
- [ ] Add each to `shapes/index.ts` and run `bun run build`.
- [ ] Once decisions 1, 2, 3 and 17 are answered, change the strategy file page's note to "Settled".
- [ ] Spike 2: the four strategy files as case files, and `strategies.test.ts`.
- [ ] Check the four strategies against the rules now on the strategy file and connections pages. A rule that doesn't fit goes back to you as a decision.
- [ ] Redraw the sample page.

**Waits on you.** Decisions 1, 2, 3, 17 and 41. `check` takes the surface (the composer's calls), and an order block passes on the door's first answer (decision 41).

**Done when.**
- `cd packages/spec && bun test tests/strategies.test.ts` passes: four strategy files fit, and each refused case is refused.
- `cd packages/spec && bun test tests/shapes.test.ts` passes for every new shape: each committed schema matches its source.

#### 6.1b The bus's shapes, as zod

**What it is.** Every shape the thread and journal pages name gets its zod source: the item and the message, the error, the manifest, each room's body, each tool's input and answer, and each journal entry type.

**Size.** large

**Read first.** `docs/reference/threads/rooms/overview.mdx` · every page under `docs/reference/threads/rooms/` and `docs/reference/threads/tools/` · `docs/reference/threads/errors.mdx` · `docs/reference/threads/manifest.mdx` · `docs/reference/threads/capabilities/overview.mdx` · `docs/reference/threads/rooms/journal.mdx` · `host-old/src/threads/manifest.ts` and `host-old/src/threads/market.ts` (today's zod for the same things, to move rather than retype)

**Finished shape.**

Exists after this step:
- `packages/spec/shapes/room.ts`: `Item` `{ id, time, visible_at?, body }` and `Message` `{ room, source, sent, items } | { room, source, sent, error }` (rooms "Item", "Message", rule 1; errors "Schema").
- `packages/spec/shapes/error.ts`: `ThreadError` with `kind` closed to the six kinds (errors "Fields", rule 1).
- `packages/spec/shapes/manifest.ts`: the whole `agx.json`, with `rooms` (`body`, `max`, `history`), `tools` (`input`, `output`, `pure`), `listens`, `calls` (manifest "Fields", "Refused when"). Moved from `host-old/src/threads/manifest.ts`, whose `Capabilities` it imports or replaces; the old file then imports the new shape so there is one source (build plan "How every step is done" 5).
- `packages/spec/shapes/rooms/*.ts`: one body per room page: `bar`, `quote`, `depth`, `orders-report`, `statement`, `clock`, `journal` (each room page "Schema"). The `data` room's body is the thread's own and has no shape here (data room "Fields").
- `packages/spec/shapes/tools/*.ts`: one input and one answer per tool page: `bars`, `quote`, `depth`, `mark`, `funding`, `items`, `instruments`, `trade`, `cancel`, `status`, `statement`, `transfer`, plus `Jobs<T>` for `{ jobs: [...] }` (tools "Many jobs in one call", rule 3). The `agentix.journal` tool's shape is 6.7b's. `trade`'s input is `SpotOrder` (spot "The order").
- `packages/spec/shapes/journal.ts`: `Entry` `{ id, sector_id, mission_id, deployment_id, seq, type, at, visible_at, by, cause, content }` and one `content` shape per narrative type in journal "The narrative types". Types not in that table (`fill`, `kill`, `reconcile.*` and the rest) get their content shape from today's writers in `host-old/src/trading/journal.ts`.
- `packages/spec/schemas/*.schema.json` for each, by `bun run build`.

Gone after this step:
- Duplicated zod for the same shapes in `host-old/src/threads/manifest.ts` (`Shape`, `Capabilities`) and `host-old/src/threads/market.ts` (bar, quote and instrument shapes), each replaced by an import of the new source. Their names stay as re-exports until 6.2a to 6.2d (build plan "How every step is done" 5).

**Spikes.**
1. *Can `host-old` import from `packages/spec` without breaking `host-old/tests/rules.test.ts` (packages never import each other; host-old may)?* Import `Item` into `host-old/src/infrastructure/bus.ts` and run `bun test host-old/tests/rules.test.ts`. Decides whether old code imports the shapes now or only from 6.2a.

**Do.**
- [ ] Spike 1.
- [ ] `room.ts`, `error.ts`.
- [ ] `manifest.ts`, moved from host-old, with the old file re-exporting it.
- [ ] The seven room bodies.
- [ ] The twelve tools and `Jobs`.
- [ ] `journal.ts`: the entry and each type's content.
- [ ] `bun run build`, and every host-old test still passes.

**Waits on you.** Decision 6 (an item keeps `visible_at`), decision 7 (a tool is named `<thread>.<tool>`). Both are in the shapes.

**Done when.**
- `cd packages/spec && bun test` passes, with one schema file per shape listed above.
- `cd host-old && bun test tests/capabilities.test.ts tests/venue-shapes.test.ts` passes on the moved manifest shape.

#### 6.1c The docs test themselves

**What it is.** Every data example on every page is real JSON naming the schema it fits; every field table a schema already holds is made from it; every page's cases are a case file the tests run; and the checks of "A closed page" that a machine can run are tests.

**Size.** large

**Read first.** `docs/reference/conventions.mdx` (rules 5 and 6, "A closed page") · `packages/spec/tests/examples.test.ts` · `packages/spec/build.ts` · `packages/spec/tests/rules.ts` · `docs/reference/glossary.mdx`

**Finished shape.**

Exists after this step:
- `CONVERTED` in `packages/spec/tests/examples.test.ts` covers every page under `docs/reference/`, so each `json` block names a schema it fits, and `bun test` prints "0 code blocks still to convert" (conventions rule 5). `js` blocks remain only where a page shows code, such as a thread written against the kit.
- `packages/spec/build.ts` writes a `<ResponseField>` snippet per shape into `docs/snippets/schema/`, and each reference page whose fields a schema holds imports it in place of a typed table (conventions rule 6).
- One case file per page that has a "Cases" table, in `packages/spec/cases/`, shown on the page and run by a test (conventions rule 5).
- `packages/spec/tests/closure.test.ts`, running checks 1, 2, 7 and 8 of "A closed page" and the numbering of rules (conventions "A closed page", last paragraph):
  - check 1: every word in a page's `{/* new words: … */}` comment, and every bold term in a table's first column, is in the glossary or has its own page;
  - check 2: every `{/* schema: x.json */}` names a file in `packages/spec/schemas/`;
  - check 7: every "not built" note names a step that exists in `context/build-plan.md`, and that step's text names the page;
  - check 8: every internal link lands on a page that exists, and every `#anchor` on a heading in it.
- `packages/spec/tests/rules.ts` `proved()` also reads `host-old/**/*.test.ts`, so the tests 6.2a to 6.2d add to the old host count toward the spec (today it reads only `packages/` and `host/`).

Gone after this step:
- Every typed field table on a reference page that a schema now makes (each named in the step's commit).
- Every code block not yet converted.

**Spikes.**
1. *Can check 7 be read by a machine?* Today's notes say "Build plan 6.2a to 6.2d." in free text. Parse `Build plan (\d+\.\d+[a-z]?)` from each `<Note>` and look the step up by its `####` heading in the plan. Decides whether notes need a fixed form, such as `Build plan 6.2a.` at the end of the note.

**Do.**
- [ ] Spike 1.
- [ ] Widen `proved()` to `host-old/**/*.test.ts`.
- [ ] Convert every remaining block, page by page, adding pages to `CONVERTED`.
- [ ] Generate field snippets for every shape from 6.1a and 6.1b, and replace the typed tables.
- [ ] Case files for each "Cases" table, and the test that runs them.
- [ ] `closure.test.ts`, checks 1, 2, 7 and 8.
- [ ] Fix every page the new test fails on. A page whose fix needs a later step's code is fixed in its words now, and its note names that step.

**Waits on you.** Nothing.

**Done when.**
- `cd packages/spec && bun test` passes and prints "0 code blocks still to convert".
- `cd packages/spec && bun test tests/closure.test.ts` passes.

#### 6.1d The law pages on the new design

**What it is.** The state machine and permutations pages describe missions that explore and go live, blocks with seven states, and one scout, in place of a manager, signals and a mission that is one trade. The old host keeps a frozen copy to be tested against.

**Size.** large

**Read first.** `docs/reference/laws/state-machine.mdx` · `docs/reference/laws/permutations.mdx` · `docs/concepts/failures.mdx` "Why the twelve state rules exist" and "New words" · `docs/reference/composer/missions.mdx` · `docs/reference/composer/blocks/overview.mdx` "States" · `host-old/tests/spec-as-built/README.md` · `host-old/tests/machine.test.ts`, `permutations.test.ts`, `findings.test.ts`, `deployments.test.ts`, `door.test.ts` (each reads these pages)

**Finished shape.**

Exists after this step:
- `host-old/tests/spec-as-built/state-machine.mdx` and `permutations.mdx`: the two pages as they stand now, and the five host-old tests above reading them from there (as the thread spec was frozen, spec-as-built README).
- `docs/reference/laws/state-machine.mdx` on the new design. Its machine table loses `Signal` and `Manager`; `Mission` has `exploring`, `live`, `closing`, `closed` (missions "States"); `Block` has the seven states of blocks "States" with the moves on blocks "States", which 6.4b builds; the scout holds no state, and its work is entries in its mission's journal (journal rules 11 to 13). `S11` speaks of asks in flight, not signals. `S5`, one open mission per orb and list of assets, is withdrawn, since a mission holds many trades (6.8a removes its index). `L1` names missions, actions and asks, not signals. The failures table loses "A manager loses its memory". Its note says "Settled. Built for the old host as the frozen copy; the new machines are built in 6.4b, 6.6a and 6.6b and 6.7a to 6.7d."
- `docs/reference/laws/permutations.mdx` with its `Mission` table's columns `exploring`, `live`, `closing`, `closed`, and rows for "start another on its assets" replaced by a mission's policy caps (missions; 6.7c), and "A signal" in "Every key holds every part of what it names" replaced by "An ask: mission, block, event, try" (runtime rule 8).
- `docs/concepts/failures.mdx` "Why the twelve state rules exist" names no signal, and "New words" drops `asleep` and `thinking`, which were a manager's states.
- `state-machine.mdx`'s comment `{/* new words: asleep thinking */}`, under its title, removed.

Gone after this step:
- `Signal` and `Manager` sections of `docs/reference/laws/state-machine.mdx` (its `### Signal` and `### Manager` sections), and the old `Block` machine in its `### Block` section (`disarmed`, `armed`, `fired`).
- The `opening` column of `docs/reference/laws/permutations.mdx` "Mission".

**Spikes.** None: this rewrites pages to what other settled pages already say.

**Do.**
- [ ] Copy both pages into `host-old/tests/spec-as-built/`, point the five tests at the copies, and run them green.
- [ ] Rewrite the machine table and the mission, block and run-path sections.
- [ ] Rewrite "What must always be true" and "Failures, mapped to moves" without signals or a manager.
- [ ] Rewrite the permutations tables for the four mission states.
- [ ] The two sections of Failures, and the glossary if a state word moves.
- [ ] `bun test` in `packages/spec` (the machine diagrams carry `%% machine:` names the state machine check reads).
- [ ] Carry these moves into the rewrite, which the reference pages already assume:
  - `deployed → winding_down` when `explore` is `"once"` and its one mission closed (missions rule 12).
  - `fitting → stopped` when the scout failed, gave nothing in 120 seconds, or you cancelled. That writes `deployment.refused`, naming what is still missing. It stops after 120 seconds (decision 33). With no model set, nothing enters `fitting` (decision 26).
  - A mission `live → closed` when a resting order fills for everything held (missions rule 10).
  - An orb with a `connect` panel stays `created` until its secret is stored, and says it waits for you.
  - Archiving an orb with nothing open still stops every strategy whose only lane it is. The app asks first (decision 39); the route itself doesn't.
  - The rules of what must always be true are checked after every step of [the simulator](../docs/project/state-machine-checks.mdx#the-simulator) (11.1a to 11.1c).

**Waits on you.** Nothing new; the pages follow missions.mdx, which you settled.

**Done when.**
- `bun run state:check` passes: the six problems it reports today are gone (`judging`, `asleep` and `thinking` as state words; three failures rows the page doesn't cover).
- `rg -n "%% machine: (manager|signal)|\| \`opening\`|asleep|thinking" docs/reference/laws/state-machine.mdx docs/reference/laws/permutations.mdx docs/concepts/failures.mdx` prints nothing, and L1 on the state machine page names missions, actions and asks, not signals.
- `cd host-old && bun test tests/machine.test.ts tests/permutations.test.ts tests/findings.test.ts tests/deployments.test.ts tests/door.test.ts` passes against the frozen copies.

#### 6.1e The composer's crate builds to WebAssembly

**What it is.** `packages/composer` exists as a Rust crate that builds to WebAssembly with every library the composer will use, and runs in a workerd sandbox. Its structs are made from the JSON Schema files, and it checks a strategy file against `strategy.schema.json`. Nothing else is in it yet.

**Size.** medium

**Read first.** `context/build-plan.md` "The composer's shape" · `docs/reference/composer/cel.mdx` "Fields" · `docs/reference/composer/selectors.mdx` "The crates" · `docs/reference/composer/overview.mdx` rule 2 · `context/build-history.md` S1 and S2 (how a WebAssembly module reaches a workerd worker) · `packages/spec/schemas/strategy.schema.json` (from 6.1a)

**Finished shape.**

Exists after this step:
- `packages/composer/Cargo.toml` with `ego-tree`, `selectors`, `cssparser`, `cel` (0.15.0, or the newest that builds), `serde_json`, the chosen JSON Schema crate, and `typify` at build time (plan "Where the files go"; cel "Fields"; selectors "The crates").
- `packages/composer/build.rs`: runs `typify` over `packages/spec/schemas/{strategy,connection,block,group,composer.check,composer.rooms,composer.event,composer.answer}.schema.json` into Rust structs.
- `packages/composer/src/lib.rs` with the composer's six calls as stubs, and `check(file, surface)` real only as far as `file.rs`: the file against its schema, each refusal with the block's number where it has one, and the reason (strategy-file rule 3; plan "The composer's calls").
- `packages/composer/agx.json`: the composer's manifest, packaged like a thread (composer rule 2), with the four bindings runtime "Where it runs" lists, `agentix:trade` (the door) among them (composer rule 4).
- `packages/composer/tests/cases.rs`: runs `packages/spec/cases/strategy-*.json` through `check`.
- A build script, `bun run build:composer`, giving `packages/composer/dist/composer.wasm`, not committed, as `cel_wasm.wasm` is not (packages README).

Gone after this step:
- The JSON Schema crate chosen by spike 1, written with its reason into the "Crates" table of [the runtime](../docs/reference/composer/runtime.mdx) (today "not chosen yet") and the open row of [the composer](../docs/concepts/composer.mdx).

**Spikes.**
1. *Which JSON Schema crate builds to `wasm32-unknown-unknown` with no network or file resolving, and validates draft 2020-12?* Try `jsonschema` with `default-features = false` and `boon`; build each with `cargo build --target wasm32-unknown-unknown --release`, validate the four strategies and the two refused cases. Decides: the first that builds, validates all six correctly and adds least size. If neither builds, validation runs in the host before `check`, and the composer trusts its input (record that as a decision for you, since it moves strategy-file rule 3's enforcer).
2. *Do `ego-tree`, `selectors`, `cssparser` and `cel` all build to the same WebAssembly target in one crate?* Add each, build, record the `.wasm` size. Decides the target: `wasm32-unknown-unknown` if all build; `wasm32-wasip1` if one needs WASI.
3. *Does the module load and answer inside workerd?* As spike S2 in the build history found, the module is listed among the worker's own modules. Call `check` on one strategy from a worker under `host-old/src/sandbox/sandboxes.ts`'s spawner, and time the first call and the second. Decides whether a deployment's sandbox can hold one composer instance (composer rule 2), with the numbers written into the history.
4. *Does `typify` make usable structs from zod's JSON Schema output (unions as `anyOf`)?* Run it on `strategy.schema.json`. If a union comes out as an untyped value, decide per shape: hand-written `serde` enums checked against the schema by a test, recorded in the file's header.

**Do.**
- [ ] Spikes 1 to 4, each result written into the history; spike 1's crate written into the runtime and composer pages.
- [ ] The crate, `build.rs`, `lib.rs` stubs, `file.rs`.
- [ ] `agx.json` for the composer.
- [ ] `cases.rs` over the strategy cases, and `build:composer`.

**Waits on you.** Only if spike 1 finds no crate that builds.

**Done when.**
- `cd packages/composer && cargo test` passes: the four strategies pass `check`; the unknown-field case is refused. Two blocks with one title is 6.4a's case, since a schema can't say a title is unique.
- `cd packages/composer && cargo build --target wasm32-unknown-unknown --release` succeeds.

---

#### 6.2a The host routes rooms and tools

**What it is.** The router in the old host speaks the two verbs. A room's message is a list of recent items, the host keeps only the newest message of each room and checks every body; a call is checked on the way in and out, may carry many jobs, and fails in the one error shape. The host publishes the clock rooms.

**Size.** large

**Read first.** `docs/reference/threads/rooms/overview.mdx` · `docs/reference/threads/rooms/clock.mdx` · `docs/reference/threads/tools/overview.mdx` · `docs/reference/threads/errors.mdx` · `host-old/src/infrastructure/bus.ts` · `host-old/src/infrastructure/clock.ts` · `host-old/src/sandbox/sandboxes.ts` (`callSubject`, `socketFolder`) · `host-old/tests/bus.test.ts`

**Finished shape.**

Exists after this step:
- `subscribe(room, { last }, handler)` in the router: hands over the newest message at once (rooms rule 7); tells the room's thread which rooms have listeners and the longest `last` each, up to the room's `max`, 1,000 by default (rooms rule 5; "What the host does").
- `publish(room, items)` from a thread: refused for a room its manifest doesn't declare (rooms rule 8; kit/publish rule 1), each body checked against the room's schema (rooms rule 8; kit/publish rule 2), the message kept as the room's newest and delivered (kit/publish rule 3). Rooms whose name holds `{orb}` are filled in by the host and joinable only by that orb's listeners (rooms rule 9).
- `call(tool, input)`: input checked, caller checked against `calls` or the door, delivered, output checked (tools "A call"; kit overview rule 4); `{ jobs: [...] }` answered in order (tools rule 3); no answer before the deadline gives `timeout` (tools rule 6; errors rule 1); a bad input or output gives `invalid` (errors "Fields").
- The gate on `rate_limited` moves from today's calls to `call` unchanged (errors rules 7 to 10).
- A listener helper in the host, `Listener`, holding the last id acted on per room, posting only items after it, and reporting a gap when the list doesn't reach back (rooms rules 3, 4, 6). Reconciliation and the agents use it.
- `clock.<interval>` rooms published by the host for every interval someone listens to, on whole multiples since the epoch, with recent ticks in each message (clock rules 5 to 9, "Fields"). `clock.1s` is the shortest (clock rule 7).
- A migration that drops `bus_log` (rooms rule 10: the host keeps no history).
- The socket folder emptied of earlier runs' sockets at host start.
- The old subjects kept beside the rooms, untouched, for the shipped threads, which still use `bar.*`, `schedule.recheck`, `wanted.<thread>` and calls over `callSubject` until 6.2c moves them. The host's own listeners move to the rooms now.

Gone after this step (all in `host-old/src/`):
- `infrastructure/bus.ts`: `bus_log` reads and writes, `since`, `trim`, `KEEP_LOGGED` and `seq` per subject (a room keeps only its newest message).
- `infrastructure/migrations.ts`: the `bus_log` table (by a new migration that drops it).
- What the host itself listened to on `schedule.recheck` (statement silence, threshold windows), moved to a clock room.

**Spikes.**
1. *How many bytes do long lists cost on a busy room?* Publish a 1,000-item bar list to 10 listeners at 1 message a second, and a 200-item quote list at 10 a second, through the router as it is built today (one HTTP request per message: the WebSocket path was never built, build history 1.3); measure bytes a second and CPU. Decides: if it is under 5% of one core, lists go as they are; if not, the router sends each listener only the items after its last id plus one overlap item, and rooms rule 1 gains a sentence saying so (sent to you first).

**Do.**
- [ ] Spike 1.
- [ ] Write failing tests naming `threads/rooms/overview.1` to `.11`, `threads/tools/overview.3` and `.6`, `threads/errors.1`, `threads/rooms/clock.5` to `.9`.
- [ ] `subscribe`, `publish` with checks, newest message per room.
- [ ] `call` with checks, jobs, `timeout` and `invalid`; the gate moved onto it.
- [ ] The `Listener` helper with gaps; move reconciliation's statement listening onto it.
- [ ] Clock rooms; move the host's own `schedule.recheck` listeners onto them.
- [ ] Drop `bus_log`; clear old sockets at start.

**Waits on you.** Decision 4 (a list is as long as the longest ask, up to the room's `max`) and decision 6 (`visible_at` kept). Both are built as the docs assume.

**Done when.**
- `cd host-old && bun test tests/bus.test.ts` passes, including: a listener whose last id is not in the list is told it has a gap; a publish to a room the thread never declared is refused; a body that doesn't fit is refused; a tool past its deadline gives `timeout`; a `clock.5s` message lands on a whole multiple of 5 seconds; a `rate_limited` answer shuts the gate on `call`; a socket left by an earlier run is gone after start.
- `cd host-old && bun test tests/paper.test.ts tests/binance.test.ts tests/parity.test.ts` still passes, on the old subjects.
- `sqlite3 <data folder>/agentix.db ".tables"` after boot lists no `bus_log`.

#### 6.2b Threads are written against the kit

**What it is.** A thread is no longer an MCP server with addresses. It declares its rooms, tools, `listens` and `calls` in its manifest, and is written against one module, `agentix:thread`, which talks to the host over the sandbox's socket.

**Size.** large

**Read first.** `docs/reference/threads/kit/overview.mdx`, `thread.mdx`, `publish.mdx`, `subscribe.mdx`, `call.mdx`, `says.mdx` · `docs/reference/threads/manifest.mdx` · `docs/reference/threads/capabilities/overview.mdx` "What each capability must serve" · `host-old/src/threads/kit/*` · `host-old/src/threads/manifest.ts` · `host-old/src/sandbox/sandboxes.ts`

**Finished shape.**

Exists after this step:
- `packages/sandbox/src/kit/thread.js`, supplied to every sandbox as `agentix:thread`, exporting `thread`, `publish`, `subscribe`, `call` and `Says` (kit overview "Fields"; plan "Where the files go"). It owns the socket; the thread never sees it (rooms "The transport").
- `thread({ tools, serves, onRooms, on })`: `onRooms(rooms, env)` told which of its rooms have listeners with each `last` (kit/thread rule 1); `on(room, items, env)` handed each list of a room in `listens`, which are joined at start with `last: 1` (kit/thread rule 4; kit/subscribe).
- `Says(message, { kind, retry_after_ms })` sent as the one error shape; anything else counts as the thread failing (kit/says rules 1 and 2).
- The manifest shape from 6.1b in force at install: `rooms` each with `body`, `max` and optional `history`; `tools` each with `input`, `output`, `pure`; `listens`; `calls`; and the four refusals of manifest "Refused when" (a room outside its own name, a room with no `body`, a tool named for a capability's tool, `calls` naming a tool that moves money).
- The rooms and tools a capability implies, made from the capability table, so they need no entry (manifest "Fields"; capabilities "What each capability must serve").
- A thread can reach another only through `listens` and `calls` (rooms rule 11; manifest rule 2; kit/call rules 1 and 2).
- `paper-entry.js` rewritten on the kit: on a paper orb it still answers `trade`, `cancel`, `statement` and `status`, and passes every other call and room to the real thread (paper venue page; history 3.1e).

Gone after this step: nothing yet. The old kit modules, the host's MCP client and the old manifest fields stay beside the new kit, since the shipped threads use them until 6.2c rewrites them.

**Spikes.**
1. *Can a thread stay awake to hold a venue's live connection?* (rooms "The transport" row on `preventEviction`.) Run a worker as a Durable Object with `preventEviction`, hold a WebSocket to a local echo server for 10 minutes with no host traffic, and publish on each message. Decides: if it holds, push venues use it, as rooms "Cases" says; if workerd drops it, the thread reads on its clock room and the case row is changed to say so (sent to you).
2. *Does one socket carry the three host-to-thread messages and the thread's publish and call back?* Rooms "The transport" says it does: three messages in and two out. Wire the kit and count round trips. Decides: if one socket can't carry the two outbound messages, that section changes, sent to you first.

**Do.**
- [ ] Spikes 1 and 2.
- [ ] Failing tests for `threads/kit/overview.1` to `.4`, `threads/kit/thread.1` to `.4`, `threads/kit/publish.1` to `.3`, `threads/kit/call.1` to `.3`, `threads/kit/says.1` and `.2`, `threads/manifest.2`.
- [ ] The kit module and its supply to every sandbox.
- [ ] The manifest's new fields and refusals, from the 6.1b shape.
- [ ] Rooms and tools implied by capabilities.
- [ ] `paper-entry.js` on the kit.

**Waits on you.** Decision 7 (tools named `<thread>.<tool>`).

**Done when.**
- `cd host-old && bun test tests/sandbox.test.ts tests/capabilities.test.ts` passes, including: a manifest with `calls: ["binance.trade"]` is refused; a call to a tool the manifest doesn't declare never reaches the thread.
- A test thread written only against `agentix:thread` publishes a room and answers a tool, in the same sandbox as a shipped thread still on the old kit.

#### 6.2c The shipped threads serve rooms and tools

**What it is.** `paper-net`, `paper-dex` and `binance-testnet` are rewritten on the kit, and everything the host reads from a thread is a call to a tool. The market threads keep the bars they publish in their own store and serve `bars` from it.

**Size.** large

**Read first.** `docs/reference/threads/tools/bars.mdx`, `quote.mdx`, `instruments.mdx`, `status.mdx`, `statement.mdx`, `items.mdx` · `docs/reference/threads/rooms/bar.mdx`, `quote.mdx`, `statement.mdx`, `orders-report.mdx` · `docs/reference/threads/bindings/store.mdx` · `threads/*/agx.json` and `threads/*/logic/*.js` · every caller of `sandboxes.read` in `host-old/src` (listed under "Gone")

**Finished shape.**

Exists after this step:
- `threads/paper-net`, `threads/paper-dex`, `threads/binance-testnet` written against `agentix:thread`, each `agx.json` with `listens` (`clock.<interval>` where it doesn't push) and no `publishes` or `subscribes` (kit/thread rules 2 and 3; clock rule 1).
- Each serves, by `serves`, the tools its capabilities owe: `instruments`, `quote`, `bars`, `status`, `statement`, and on Binance `trade` and `cancel` (capabilities "What each capability must serve"; each tool page).
- Each publishes the rooms its capabilities imply, only for rooms with listeners, as long as the longest `last` (bar rules 2 and 3; kit/thread rule 1).
- `env.store` built as a binding, since none exists today (store page; bindings overview "Modules" row `agentix:store`), with a quota of 100 MB per thread (decision 45; store rule 2). `paper-dex` and `binance-testnet` keep every bar they publish there and serve `bars` from it, filling gaps from the venue (bar rule 4; bars rule 4).
- Every host caller reads through `call(tool, input)`: the door's instruments and quote, reconciliation's instruments, the action status sweep, valuation, and the studio's bars and data. `agx test`, the agents' reads and `api/mcp.ts` still use `sandboxes.read`, which 6.2d moves or removes.
- `paper-dex`'s and `binance-testnet`'s `order_types` say `stop_loss`, not `stop`, matching the spot order (spot "What each type needs").
- `paper-dex`'s and `binance-testnet`'s manifests ask for `store` in `permissions`.

Gone after this step (all in `host-old/src/` unless named):
- Every URI read: `instruments://`, `market://…/ohlc`, `market://…/quote`, `market://…/depth`, `status://action/…`, `statement://orb`, `reports://new`, `journal://recent`.
- The URL strings in each caller above: in `trading/trading.ts`, `trading/valuation.ts`, `reflex/reconcile.ts`, `reflex/studio.ts`, `composition/host.ts` and `threads/kit/paper-entry.js` (find them with `rg -n "sandboxes.read|://" <file>`).
- The old subjects 6.2a kept for the threads: `bar.<interval>`, `schedule.recheck`, `wanted.<thread>`, `callSubject` (`mcp.<thread>.<orb>.<hash>`), and request and reply over `_inbox.*`, with `deliveryOf` and `subjectMatches` in `infrastructure/bus.ts`.
- The old kit: `threads/kit/mcp.ts` (`agentix:mcp`, `serve`, `resources`, `templates`, `read(uri)`), `threads/kit/broadcast.js` (`agentix:broadcast`, `heard`), and `threads/kit/build.ts` that bundles them.
- `threads/mcp.ts` (`mcpRequest`, `mcpHeaders`, `decode`) and the `server/discover` readiness check in `sandbox/sandboxes.ts`. `MCP_VERSION` stays, moved into `reflex/blocks.ts`, which uses it until 6.10a removes that file.
- The manifest fields `publishes`, `subscribes` and `reads`, and their checks in `threads/manifest.ts`.
- `@modelcontextprotocol/server` as a dependency of any thread.
- `readBars` and `readData` URL helpers in `reflex/bars.ts`, replaced by `call("<thread>.bars")` and `call("<thread>.items")`.
- `threads/gateway.ts` `STANDARD` table of URI templates (the declared surface is now the manifest's rooms and tools; agents' tools in 6.2d read that).

**Spikes.**
1. *Is `env.store` a new binding, or `storage::isolated` under another name?* The bindings page says `store` is settled and not built, and `host-old/src/sandbox/bindings.ts` has no `store` binding. Read the 3.1d storage spike in the history. Decides: whether `store` is a binding of its own, a file area per thread under the data folder, or `storage::isolated` with the 100 MB quota added.

**Do.**
- [ ] Spike 1, then the `store` binding.
- [ ] Failing tests for `threads/tools/bars.1` to `.7`, `threads/rooms/bar.1` to `.4`, `threads/bindings/store.1` to `.4`.
- [ ] `paper-net` and `paper-dex` on the kit.
- [ ] `binance-testnet` on the kit, with its bars kept in its store.
- [ ] Move every host caller above from a URI to a call.
- [ ] Remove the URI reads, `STANDARD`, the old subjects, the old kit and the old manifest fields.

**Waits on you.** Decisions 5 (a room needs no history tool) and 45 (100 MB a thread).

**Done when.**
- `cd host-old && bun test tests/paper.test.ts tests/binance.test.ts tests/engine.test.ts tests/parity.test.ts` passes on the rewritten threads.
- `rg -n "(instruments|market|status|statement|reports|journal)://" host-old/src threads --glob '!agx/**' --glob '!agents/**' --glob '!api/mcp.ts'` prints nothing.
- `rg -n "agentix:mcp|agentix:broadcast|callSubject|schedule\.recheck|wanted\." host-old/src threads --glob '!reflex/blocks.ts'` prints nothing.

#### 6.2d Agents and `agx test` use rooms and tools, and the MCP endpoint goes

**What it is.** Agents get every read-only tool under its thread's name through `call`. `agx test` checks rooms and tools. Agentix serves no MCP to anyone: the endpoint built in 3.1c for assistants outside Agentix is removed, by decision 46.

**Size.** medium

**Read first.** `docs/reference/threads/tools/overview.mdx` ("What an agent gets") · `docs/reference/threads/conformance.mdx` · `host-old/src/api/mcp.ts` · `host-old/src/agents/reads.ts` · `host-old/src/agx/test.ts`

**Finished shape.**

Exists after this step:
- Agents inside Agentix get one tool per read-only tool on their orb, plus every installed data thread's tools, called with `call`, each answer marked as evidence and cut at 64 KB, and each call still written as `agent.read` where it is today, in the sector's journal (tools "What an agent gets"; rules 8 and 9). `agentix.journal`, and `agent.read` in the mission's journal, are 6.7b's.
- `agx test` checks, with the two verbs: every declared room and tool exists and nothing else answers; a room's lists agree with its `history` tool and no id's body changes; a `pure` tool answers the same twice (conformance "What it checks", first three rows).

Gone after this step (all in `host-old/src/`):
- `api/mcp.ts` whole: `POST /mcp`, `toResource`, `fromResource`, `subjectOf`, `Wanted`, resources as `agentix://orb/<n>/<thread>/…`, `raise_kill` and `agentix.orbs` for an outside assistant.
- `mcp.token` in the data folder, and the code that writes and checks it.
- `@modelcontextprotocol/server` and `@modelcontextprotocol/client` from every `package.json`.
- The `/mcp` route in `api/server.ts`, and its wiring in `composition/host.ts`.
- `sandboxes.read`, once `agx test` and the agents read through `call`.
- `agents/reads.ts`'s generation of one tool per URI template.
- `agx/test.ts`'s checks written against URIs (`broadcasts`, and `orders` reading `status://`), rewritten on `call` and `subscribe`.
- `host-old/tests/mcp.test.ts` and `host-old/tests/mcp-endpoint.test.ts`.

**Spikes.** None.

**Do.**
- [ ] Failing tests for `threads/tools/overview.8` and `.9`, and for the first three rows of conformance "What it checks", each test named for its row.
- [ ] Agents' tools from the declared surface, through `call`.
- [ ] `agx test` on the two verbs, with the room-against-history and `pure` checks.
- [ ] Remove the MCP endpoint, its token and its dependency.

**Waits on you.** Decision 15 (which data tools the scout gets). Decision 46 is settled: no MCP endpoint.

**Done when.**
- `cd host-old && bun test tests/agx.test.ts` and the agents' tool tests pass.
- `rg -n "modelcontextprotocol|mcp\.token|/mcp\b|sandboxes\.read" host-old/src host-old/package.json` prints nothing.
- `bun run agx test ./threads/paper-net`, `bun run agx test ./threads/paper-dex --paper` and `bun run agx test ./threads/binance-testnet` all pass.

---

#### 6.3 A strategy's connections are typed and checked at save

**What it is.** The composer reads a strategy's connections, knows the type of every name a formula can read, refuses at save a connection whose shape doesn't fit what it feeds, and gives each block a connection's four names, or "can't say" when the list is too short or holds an error.

**Size.** medium

**Read first.** `docs/reference/composer/connections.mdx` · `docs/reference/composer/strategy-file.mdx` "A connection" · `docs/reference/composer/runtime.mdx` rules 2, 5, 12, 14 · `docs/reference/threads/tools/overview.mdx` rule 3 · `docs/reference/threads/assets.mdx` (how a list of assets is one word in a room name)

**Finished shape.**

Exists after this step:
- `packages/composer/src/connection.rs`:
  - the four kinds, each read from the file with its JSON Schema type (connections "The four kinds"; rule 5);
  - `set_by` on a value: `written` is fixed, `open` must be filled before deploy, `scout` stays inside its bounds (connections "Who sets a value");
  - a room name's `{assets}` filled from `assets`, one room per list (strategy-file "A connection"; assets page);
  - the four names `latest`, `range`, `as_of`, `age` per room and function connection (connections "The four names");
  - the three wake rules `each`, `{ every }`, `{ all }`, and the `all` round's deadline, with a coin that misses it sitting out and journaled as `connection.missed` (connections "The wake rules"; rule 9; journal "The narrative types");
  - "can't say" when a formula takes more of `range` than there is, when a connection holds an error, or when a list doesn't reach back (connections rules 6 and 7; errors rule 6; runtime rule 12).
- The surface a check needs: `check(file, surface)` where `surface` holds each room pattern's body schema, each tool's input, output and `pure`, and each trading thread's modes, order types and `brackets`, handed in by the host from installed manifests (needed by connections rules 3, 5 and 11, and order rule 1). It carries no tick or lot step: the host puts a quantity on the lot step and a price on the tick just before the door (6.8a), so the composer passes numbers through.
- `each` on a group: one copy per list on its room connection, each with its own state; a function connection whose `when` is that room is called once per list, as one call with `{ jobs }` (connections rules 8 and 12; tools rule 3).
- A block may read any connection, so one coin can gate another (connections rule 8, last sentence).
- `in_test` read and kept for 6.10a (connections "In a test").
- Connections rule 13, a deployment keeping the shapes it was checked against, is 6.8b's: it stores the surface's hash per deployment and compares it on each update.
- `packages/spec/cases/connections.json`: every row of connections "Cases" that needs no host, run by `cases.rs`.

Gone after this step:
- Nothing in code: today's `host-old/src/reflex/needs.ts` (what a strategy wants to hear) keeps running until 6.8c moves today's deployments onto the composer.

**Spikes.**
1. *Is one call to an indicator thread per bar affordable?* A toy data thread with `sma` and `atr`, called once per closed 1m bar for 50 coins: once as 50 calls, once as one call with 50 jobs, through 6.2a's router. Measure the time per cycle. Connections rule 12 already makes one call with jobs the default for an `each` group. Decides: whether that is fast enough. If it is over 100 ms per cycle, the number is written down for 10.2.

**Do.**
- [ ] Spike 1.
- [ ] Case file first, from connections "Cases", with `proves` naming `composer/connections.1` to `.12`.
- [ ] Read the four kinds, with types from their schemas and the surface.
- [ ] `{assets}` filled in; one room per list.
- [ ] The four names, with "can't say" for a short list, an error and a gap.
- [ ] The three wake rules and the `all` deadline.
- [ ] `each`: copies, and jobs in one call.
- [ ] Reading another coin's connection, and keeping `in_test` for 6.10a.

**Waits on you.** Decision 8 (coins written on the connection, `each` runs a copy per coin). Decision 9 (a thread update changes a room's shape under a running strategy): the deployment keeps the shapes it was checked against, and the update waits for you (connections rule 13).

**Done when.**
- `cd packages/composer && cargo test` runs `packages/spec/cases/connections.json`: a function connection whose output is a list where a number is expected is refused at save; a formula needing 50 bars with 3 in `range` answers "can't say"; a block on one coin reads another coin's connection.

---

#### 6.4a The tree, numbered and searchable by selector

**What it is.** The composer reads a strategy into a tree, numbers every block and group from its place, and finds them with CSS-like selectors through one adapter, refusing at save any selector that doesn't parse or names something absent.

**Size.** medium

**Read first.** `docs/reference/composer/selectors.mdx` · `docs/reference/composer/blocks/overview.mdx` "Numbers", "Properties", rules 1 and 2 · `docs/reference/composer/strategy-file.mdx` rules 5 and 8 · the `scraper` crate's `element_ref/element.rs` (the adapter to copy)

**Finished shape.**

Exists after this step:
- `packages/composer/src/tree.rs`: the file into an `ego-tree`, each node numbered `1.2`, `1.3a`, `1.4·1` (blocks "Numbers"; rule 1; strategy-file rule 5); duplicate titles refused (strategy-file rule 8); a title that doesn't start with a letter refused (strategy-file rule 10).
- `packages/composer/src/select.rs`: a node implements `selectors::Element`: element name is the type, `id` the title made lowercase with `-` for spaces, classes the tags, attributes the properties (selectors "How a block looks to the engine"); page states always no (`:hover`, `:active`); matches in tree order (selectors rule 2); on one mission's snapshot (selectors rules 3 and 4).
- Save checks in `select.rs`: a selector that doesn't parse is refused with the engine's reason (selectors rule 5); every type, title, tag and property named must exist; values are not checked (selectors rules 6 and 7). Each refusal names the block's number.
- `packages/spec/cases/selectors.json`: every row of selectors "Schema", "Example" and "Cases", run by `cases.rs`.

Gone after this step: nothing.

**Spikes.** None. Strategy-file rule 10 already makes a title start with a letter, so `#title` always parses.

**Do.**
- [ ] The case file from the selectors page, with `proves` naming `composer/selectors.1` to `.7`, `.9`, `composer/blocks/overview.1`, and `composer/strategy-file.8` and `.10`. Selectors rule 8, a literal string in `$()`, is 6.5's.
- [ ] `tree.rs`: reading and numbering.
- [ ] `select.rs`: the adapter, copying `scraper`.
- [ ] The save checks, wired into `check`.

**Waits on you.** Nothing.

**Done when.**
- `cd packages/composer && cargo test` runs `selectors.json`: every selector on the selectors page finds what it says; `#buy-ful`, `order[colour=red]` and `order >` are refused; `order[state=waiting]` on a saved strategy is accepted and finds nothing; two blocks with one title are refused; a title starting with a digit is refused.

#### 6.4b Blocks and groups run, with their seven states

**What it is.** The three blocks and the three groups behave as their pages say over one pass of the tree: `logic` and `listen` pass on their formula, `order` asks the door with fields that are values or formulas, a `line` runs in order, an `if` picks a branch, an `all` listens at once. Each block moves through its seven states.

**Size.** large

**Read first.** `docs/reference/composer/blocks/overview.mdx` · `logic.mdx` · `listen.mdx` · `order.mdx` · `docs/reference/composer/groups/line.mdx`, `if.mdx`, `all.mdx` · `docs/reference/modes/spot/overview.mdx` rules 3, 7, 8, 9 · `docs/reference/composer/runtime.mdx` rules 3, 4, 8, 9 · `docs/reference/composer/overview.mdx` rules 12, 16, 17

**Finished shape.**

Exists after this step:
- `packages/composer/src/block/logic.rs`, `listen.rs`, `order.rs`, one file each (plan "Where the files go"):
  - `logic`: runs `pass`; `true` passes; a guard that isn't true or false is "can't say" (logic rules 1 and 2); `asks_scout` makes it ask and wait (logic "Fields");
  - `listen`: reacts to new items on `on`; `notify` adds a note to the outbox (listen rules 1 and 2, sending is 6.7d);
  - `order`: its fields are the mode's order, each a value or `{ cel }`, the spot schema checked on the values each time it asks (order rule 2; spot rule 9); only order types the trading thread declares, from the surface (order rule 1); an attachment only with `brackets` (order rule 6; spot rule 7); a quantity and a price passed as the numbers the formulas give, for the host to put on the lot step and the tick (order rules 9 and 11, built in 6.8a); it asks the door and never acts itself (order rule 7).
- `packages/composer/src/group/line.rs`, `if.rs`, `all.rs`: `line` runs on in the same pass until a block doesn't pass or must ask (line rule 1; runtime rule 4); `if` picks the first branch whose guard is true, must end in `else`, and closes an old branch's trade before a new one wakes (if rules 2 to 4); `all` starts every child at once and ends when its trade holds nothing with nothing in flight (all rules 1 to 4).
- Each block's properties `number`, `title`, `type`, `state`, `tags`, `active`, `runs`, `passed_at`, `bound`, `directions` (blocks "Properties"); the seven states with each move and its trigger, as the blocks "States" table gives them, with sets applied at commit and a block switched off while waiting keeping its ask (blocks rules 13 to 16); `bound` as `once`, `max`, `ttl`, `cooldown` (composer rule 16); `no_return` locking every block before it (blocks rule 8).
- An order block passes on the door's first answer that the order stands (order rule 10).
- `packages/spec/cases/blocks.json`: the rows of blocks "Cases", logic, order "Refused when", if and all rules, run by `cases.rs`.

Gone after this step:
- Nothing in code yet. Today's `host-old/src/reflex/blocks.ts` (flat CEL blocks: probe, condition, entry, exit, threshold) and `step.ts` keep running until 6.8c moves today's deployments onto the composer, and 6.10a removes them.

**Spikes.** None. The cost of fifty copies under `each` is measured in 6.6a, once `next()` runs.

**Do.**
- [ ] The case file first, `proves` naming `composer/blocks/overview.3`, `.5` to `.10` and `.13` to `.16`, `composer/blocks/logic.1`, `.2` and `.4`, `composer/blocks/listen.2`, `composer/blocks/order.1` to `.8` and `.10`, `composer/groups/line.1` and `.2`, `composer/groups/if.1` to `.4`, `composer/groups/all.1` to `.4`.
- [ ] Properties and the seven states, with every move.
- [ ] `logic` and `listen`.
- [ ] `order`: fields, types and attachments; passing on the door's first answer.
- [ ] `line` and `if`.
- [ ] `all`, and `no_return`.

**Waits on you.** Decision 10 (blocks rules 13 to 16 answer it), decision 11 (`no_return` is its own field), decision 12 (only a range lets the scout change a running strategy), decision 40 (the moves of the States table), and decision 41 (when an order block passes).

**Done when.**
- `cd packages/composer && cargo test` runs `blocks.json`, including: an `if` with no `else` is refused; an order block of a type its thread didn't declare is refused at save; a stop attached on a thread without `brackets` is refused; after `no_return` passes, every block before it is `locked`; a resting stop passes on the door saying it rests.

#### 6.4c Stores, `set`, limits, and no dead ends

**What it is.** A block keeps values in its own store, changes other blocks only by `set` on a selector, everything that can grow has a number, and a strategy that could reach a state with no way forward is refused at save.

**Size.** medium

**Read first.** `docs/reference/composer/blocks/overview.mdx` "Store and properties", "What is bounded", rules 5, 6, 7, 12 · `docs/reference/composer/scout-tools/set.mdx` · `docs/reference/composer/strategy-file.mdx` (`keep`, `on_pass`, `bound`) · `docs/reference/composer/runtime.mdx` rule 15 · `docs/reference/composer/overview.mdx` rules 7, 12, 16, 17

**Finished shape.**

Exists after this step:
- `packages/composer/src/instance.rs` holds each block's store: written only by its own block, through `keep` when it passes; at most 16 values, each at most 1 KB of JSON; read by any block through `$()` (blocks rules 5 and 7; strategy-file `keep`).
- `set(selector, property, value)` reaching every block the selector finds, used by `on_pass` and, from 6.7d, by the scout's tool; only `active` may be set (blocks rule 6; set rules 1 and 2; the `property` row of set "Fields"). Sets made in a pass take effect after it.
- Every growing thing has its number: a block's passes by `bound`, a store by its 16 values and 1 KB each, a strategy by at most 500 blocks and groups, 16 deep, and 1,000 lists on one connection (blocks rule 12; blocks "What is bounded"; decision 43).
- `packages/composer/src/check.rs`'s dead-end checks, each refusal naming the block and the reason (runtime rule 15; composer rule 7): every order that opens a trade reaches an order that gets out, or carries a stop; every ask has a deadline and a catch; a `back` catch names an earlier block of the same `line`; a block that can pass more than once has a `bound` (composer rule 16).
- `packages/spec/cases/stores-and-sets.json`, run by `cases.rs`.

Gone after this step: nothing.

**Spikes.** None.

**Do.**
- [ ] The case file first, `proves` naming `composer/blocks/overview.5`, `.6`, `.7`, `.12`, `composer/scout-tools/set.1` and `.2`, `composer/overview.7`, `.16`, `.17`.
- [ ] Stores and `keep`, with their limits.
- [ ] `set` and `on_pass`, applied after the pass.
- [ ] The strategy's own limits.
- [ ] The dead-end checks.

**Waits on you.** Decision 43 (how big a strategy may grow).

**Done when.**
- `cd packages/composer && cargo test` runs the case file, including the plan's three: a strategy that opens a trade with no way out is refused; a store is written only by its own block; `set(".buys", "active", false)` switches off every block tagged `buys`.

---

#### 6.5 Formulas in CEL, checked at save

**What it is.** Every formula is CEL, run by the Rust `cel` crate inside the composer, with one added function `$("selector")` and five list functions. Three checks at save stand in for the type checker the crate lacks, and every formula's cost is counted and capped.

**Size.** medium

**Read first.** `docs/reference/composer/cel.mdx` · `docs/reference/composer/selectors.mdx` rule 8 · `docs/reference/composer/runtime.mdx` rules 14, 15 · `docs/concepts/composer.mdx` "CEL" · `packages/tradespace/src/strategy/reflex/cel_wasm/` (today's Go checker and cost estimate, to compare against)

**Finished shape.**

Exists after this step:
- `packages/composer/src/formula.rs`:
  - each formula compiled once at save with `Program::compile`, run with `program.execute` per event (cel rule 6);
  - `$("selector")` taking only a string literal, returning one item per block in tree order (cel rules 1 and 2; selectors rule 8). Until 6.4b and 6.4c build them, the case file gives each item's `state`, `runs`, `passed_at` and `store` as fixed values;
  - `sum`, `min`, `max`, `sort`, `flatten`, and nothing else added (cel rule 1);
  - what a formula sees: each connection's four names, `self`, `$()`, `event` (cel "What a formula sees");
  - the three checks: every name exists with its type, from `Program::references()` and each connection's schema; a dry run on a sample made from the schemas; the answer's type on every run, giving "can't say" when wrong (cel "Our three checks"; rule 7);
  - the cost count at save, refusing over the limit with the number (cel rule 8);
  - the names each formula reads, from `Program::references()`, which 6.6a builds the listeners map from (runtime rule 14).
- `packages/spec/cases/cel.json`: every row of cel "Cases", and every formula in today's stored templates moved over, each with the answer cel-go gives.

Gone after this step:
- Nothing yet. The Go build of CEL, `packages/tradespace/src/strategy/reflex/cel_wasm/` and `bun run build:cel`, stays until 6.10a removes the old engine.

**Spikes.**
1. *Where does the Rust crate differ from cel-go?* No list exists (cel "Fields"; concepts/composer "Costs"). Run every case in `cel_wasm/checker_test.go` and every formula in today's templates through both, and diff the answers. Decides: each difference becomes a case row; any that changes a trading answer goes to you before the case is accepted.
2. *Is it fast enough for fifty coins on one-minute bars?* Run the trend-trade formulas for 50 coins over a day of 1m bars inside workerd. Decides: if a cycle is under 5 ms, done; if not, the number goes to 10.2.
3. *What does `Program::references()` give for names inside a macro such as `map(b, b.body.close)`?* Compile three formulas and print it. Decides whether the first check needs its own walk over the parsed tree (as spike S1 in the build history needed for cel-go).

**Do.**
- [ ] Spikes 3 and 1.
- [ ] The case file first, `proves` naming `composer/cel.1` to `.8`.
- [ ] Compile and run, and what a formula sees.
- [ ] `$()` and the five list functions.
- [ ] The three checks.
- [ ] The cost count and its limit.
- [ ] The names each formula reads; then spike 2.

**Waits on you.** Nothing: the cost limit is decision 44, 100,000 (CEL rule 8).

**Done when.**
- `cd packages/composer && cargo test` runs `cel.json`: a guard that answers with a number is refused when saved; a formula over its cost is refused, with the number; `$(self.target)` is refused.

---

#### 6.6a One cycle, end to end

**What it is.** The composer's loop, with no host: the mailbox, the seven steps of a cycle, the commit that comes before the send, and the composer's calls. Feed it events and it gives back the same answers every time.

**Size.** large

**Read first.** [The runtime](../docs/reference/composer/runtime.mdx) · [the composer's rules](../docs/reference/composer/overview.mdx) · [missions](../docs/reference/composer/missions.mdx), rules 6 and 8 · [the composer's shape](#the-composers-shape)

**Finished shape.**

Exists after this step:
- `packages/composer/src/mailbox.rs`: a `VecDeque` of events ([runtime](../docs/reference/composer/runtime.mdx), Fields, "Mailbox"). Waiting `data` and `clock` events of one room merge into the newest; a `door`, `agent`, `edit` or `mission` event is never merged or dropped (runtime.13).
- `packages/composer/src/cycle.rs`: the seven steps, take, store, gather, route, pass, commit, send (runtime.1), ending at Store when nothing is new or the wake rule isn't met (runtime.2), one snapshot per pass (runtime.3), a pass that goes as far as it can (runtime.4).
- Gather: every function connection that depends on what is new, each with its deadline, 2 seconds when the connection gives none (runtime.1 step 3, runtime.5, runtime.6, runtime.16; decision 13). A late answer is dropped and its readers can't say.
- Commit: one write holding every changed store and state, the last id posted per connection, and the outbox (runtime.1 step 6, runtime.7).
- Ask ids: a hash of the mission, the block's address, the event's id and the try number (runtime.8).
- `packages/composer/src/instance.rs`: one mission's block states and stores; many per program; a `mission` event makes a new one, with the id the event carries (missions.6, missions.8; runtime "Events", the `mission` row).
- The snapshot table, the programs map, and the listeners map, built from the names 6.5 reads out of each formula (runtime Fields; runtime.14).
- `packages/composer/src/trace.rs`: one line per block per cycle (runtime Fields, "Trace").
- `packages/composer/src/lib.rs`: the six calls `check`, `load`, `take`, `next`, `answer` and `threshold`, and the three answers `idle`, `gather`, `commit`, as the WebAssembly program's only way in ([the composer's calls](#the-composers-calls); composer/overview.2).
- `packages/spec/shapes/composer.commit.ts` and `composer.trace.ts`, each with its JSON Schema, beside the event, answer, check and rooms shapes 6.1a wrote (conventions, a closed page, check 2).
- `packages/spec/cases/runtime-cycle.json`: the cases on the runtime page that need no ask to wait and no host: rows 1 to 5 and 7 of runtime "Cases". Row 6, a restart while a mission explores, is 6.8b's.
- `packages/composer/tests/cases.rs` runs every case file.

Gone after this step: nothing. The old engine still runs every live deployment until 6.8c.

**Spikes.**
1. *Does a merged message really carry everything the older ones did?* Runtime.13 assumes a room's list always overlaps its predecessor. Feed three messages of `market.binance.SOL.bar.1m` with `last: 5` behind a slow cycle, take only the newest, and compare the items with all three. Decides: if any item is lost, merging needs the room's `max` to be at least the listener's `last` plus the waiting count, and the rooms page gets that rule before work goes on.
2. *Can a commit hold a whole outbox in one storage write?* Runtime.7 needs one atomic write. Write a commit of 50 missions' states plus an outbox of 50 asks to `agentix:storage` as one value and time it. Decides: under 64 KB and under 5 ms, one key; otherwise one key per mission with the outbox written last, and the runtime page says so.
3. *Fifty copies of a group's state under `each`*. Build the 50-coin strategy from 6.1a, run 1,000 cycles of 1m bars through `next()`, and measure memory and time per cycle. Decides: copies as full state per coin if under 1 MB and 5 ms per cycle; otherwise the numbers are written down for 10.2.

**Do.**
- [ ] Spikes 1 and 2.
- [ ] The mailbox, with merging by room, and the six event kinds, `mission` among them.
- [ ] The seven steps, the one snapshot, and a pass that goes as far as it can.
- [ ] Gather, with each function's deadline and the 2-second default.
- [ ] Commit before send, and ask ids from mission, block, event and try.
- [ ] One set of block states and stores per mission, all sharing one queue, and a new mission on a `mission` event.
- [ ] One trace line per block per cycle.
- [ ] The six calls, as the only way in, and the case files above; then spike 3.

**Waits on you.** Decisions 13 and 14.

**Done when.**
- `cargo test --manifest-path packages/composer/Cargo.toml` passes `tests/cases.rs` with `runtime-cycle.json`, which proves: the same events fed twice give the same commits, byte for byte (composer/overview.20); a replayed event gives asks with the same ids (runtime.8); a program killed between Commit and Send sends the outbox after `load(file, saved)` (runtime "Cases", "The composer dies between Commit and Send").
- `bun test` in `packages/spec` counts runtime.1 to runtime.8, runtime.10, runtime.12 to runtime.14, and runtime.16 as named by a test.

---

#### 6.6b Asks that wait, guards, and the checks at every edit

**What it is.** Everything the runtime does when something doesn't answer, can't say or fails, and the one `check` that refuses a strategy before it runs.

**Size.** large

**Read first.** [The runtime](../docs/reference/composer/runtime.mdx), rules 9, 11 and 15 · [the composer's rules](../docs/reference/composer/overview.mdx), rules 7 and 10 to 19 · [blocks](../docs/reference/composer/blocks/overview.mdx), "States" · [logic](../docs/reference/composer/blocks/logic.mdx) and [order](../docs/reference/composer/blocks/order.mdx), the `ask` field

**Finished shape.**

Exists after this step:
- The open asks table: each ask to the door or the scout, its id and its deadline (runtime Fields, "Open asks"). A block that asked moves to `waiting` (runtime.9; blocks "States").
- `clock.1s` always joined, whatever the strategy reads; every open ask checked on each of its messages; one past its deadline fails with `timeout` (runtime.11; [errors](../docs/reference/threads/errors.mdx)).
- The guards, each a rule of [the composer's rules](../docs/reference/composer/overview.mdx): stale data blocks an entry and lets exits run (10); can't say holds an exit and blocks an entry, and is traced (11); no entry without a stop whose price can be worked out (12); a stop the venue says is gone, on a trade that still holds, is asked for again (13); paused or winding down runs exits only (14). Entry and exit are told apart by the order's side against what the mission holds (order.4), never by a marker.
- The catch: `{ "retry": n }`, `{ "back": "<title>" }`, `"end_group"` or `"up"` (composer/overview.17; strategy-file "A block"). A retry is a new try with a new id (runtime.8).
- Errors climb from the block to its group, the strategy, the scout, then you (composer/overview.18). At the top the runtime adds a `block.failed` message to the outbox. A formula that can't say adds `block.cant_say`, and a block of a type it can't read adds `block.unknown` ([the journal room](../docs/reference/threads/rooms/journal.mdx), "The narrative types"; overview.11). 6.7d sends the outbox's messages.
- A close is retried and never dropped; after 3 failed tries the runtime's commit carries a `close_failed` report for the host to raise (composer/overview.19; the kill reason is `close_failed` in kill-switch's registry, raised by the host in 6.8b).
- `packages/composer/src/check.rs`: every check in runtime.15's table, run by `check(file, surface)` and again by `load`, each refusal naming the block's number and the reason. It calls the checks 6.4a to 6.4c and 6.5 already built (selectors exist, every `if` ends in `else`, no way out, every ask has a deadline and a catch, cost) and adds the one no earlier step owns: no block reads itself through any path.
- `packages/spec/shapes/composer.refusal.ts` and its schema.
- `packages/spec/cases/runtime-asks.json`, `runtime-guards.json`, `runtime-checks.json`.

Gone after this step: nothing in the running host.

**Spikes.**
1. *Is a deadline checked on `clock.1s` exact enough?* Runtime.11 says a deadline is only as exact as its clock room. Run a case with a 20-second ask and `clock.1s` messages arriving 0 to 1,500 ms late. Decides: runtime.11 already says a deadline ends up to 1 second late plus that room's own delay; if an ask can end more than 2 seconds late, that delay is measured and named there, sent to you first.

**Do.**
- [ ] The spike.
- [ ] The open asks table, `waiting`, and deadlines on `clock.1s`.
- [ ] The five guards, rules 10 to 14.
- [ ] The catch, the error climbing to the top, and `block.failed`, `block.cant_say` and `block.unknown` in the outbox.
- [ ] A close retried, and `close_failed` after 3 tries.
- [ ] `check(file, surface)`: runtime.15's whole table, with the self-read check added, refusing with the block's number and the reason; and `composer.refusal.ts`.

**Waits on you.** Nothing.

**Done when.**
- `cargo test` passes the three case files, which prove: the door never answering ends the ask with `timeout` (runtime "Cases", "The door never answers"); an entry with stale data is refused while an exit on the same event goes (overview.10); a close that fails three times reports `close_failed` and is still open in the table (overview.19); a strategy whose `if` has no `else` is refused naming the `if`'s number (runtime.15).
- `bun test` in `packages/spec` counts runtime.9, runtime.11, runtime.15 and overview.10 to overview.19 as named.

---

#### 6.7a Every journal entry names its mission

**What it is.** The journal stays one record per sector, but each entry carries its mission as a column of its own, each mission gets its own room, and one route reads one mission's journal.

**Size.** medium

**Read first.** [The journal room](../docs/reference/threads/rooms/journal.mdx) · [rooms](../docs/reference/threads/rooms/overview.mdx) · [agents and missions](../docs/concepts/agents.mdx), "One record for everyone"

**Finished shape.**

Exists after this step:
- `journal.mission_id INTEGER NULL REFERENCES missions (id)`, with an index on `(sector_id, mission_id, seq)` (journal.2, journal.3, journal.4). A migration, one file, fills it for old entries from `content.mission_id`, or from `cause` where the entry type's writer put the mission there; this derives a column and changes no entry's content (journal.6, journal.14).
- `append()` takes `mission_id` as an argument and never reads it out of `content` (journal.2).
- `by.kind` is one of `thread`, `composer`, `scout`, `compliance`, `door`, `policy`, `user`, `host` for every new entry (journal Fields). Old entries keep their kinds, `manager` and `reflex` among them, and stay readable.
- A mission's id is a whole number, as `missions.id` is today; the docs' examples write it so.
- One zod source per entry type in `packages/spec/shapes/journal/`, one file per type, with its JSON Schema, for every type in journal "Entry types in a mission's journal" and "Entry types with no mission", including the new narrative types: `mission.live`, `mission.closing`, `block.notified`, `block.asked`, `block.failed`, `block.cant_say`, `block.unknown`, `connection.missed`, `scout.said`, `scout.answered`, `scout.failed`, `user.feedback`, and `tool.answered` (journal "The narrative types"). The types a later step brings are written by that step: `template.*` (7.2b), `expectation.*` (8.2a), `checkin.due` and `user.answered` (9.5). `mission.started` and `mission.closed` gain the content journal "The narrative types" gives them. A type's schema is checked on write (journal.5).
- The two rooms: `journal.<sector>.<mission>` for every entry with that `mission_id`, `journal.<sector>` for every entry with none (journal "Schema"; journal.8). An entry is published once written, never before (journal.5). A thread's own types go to the mission's room when they name one (journal "Entry types with no mission", last paragraph).
- `GET /missions/:id/journal?after=<seq>&limit=<n>`: one mission's entries in `seq` order, at most 500 a page (journal "Routes").
- `POST /journal/:id/feedback` with `{ rating?: "up" | "down", comment?: string }`: writes `user.feedback` about entry `:id`, in that entry's mission (journal "Routes"; journal "The narrative types", `user.feedback`).

Gone after this step:
- The bus subjects `journal.<sector>.<type>` that `append` publishes today, and the listeners on them in `host-old/src/composition/host.ts:366-370` (thresholds, stops, managers, issues, the compliance officer). Each listens to the two rooms instead and reads `type` from the body.
- `GET /sectors/:id/stream`'s subscription to `journal.${sectorId}.*` (`host-old/src/api/server.ts:179`) becomes a join of `journal.<sector>` and the mission rooms of that sector.
- `GET /missions/:id/chat` (`host-old/src/api/server.ts:328`): the mission's journal replaces it. Its row in the plan's feature table changes.
- The journal's schemas inside `host-old/src/trading/journal.ts` (`SCHEMAS`): they move to `packages/spec/shapes/journal/`, and `journal.ts` imports them.

**Spikes.**
1. *Can every old entry's mission be found without guessing?* Run the migration's query on a copy of a real `agentix.db` and count entries of a type that names a mission in `content` or `cause` but where neither gives one. Decides: zero, the migration fills the column; any, those types are listed in the migration and stay `null`, and the journal page's note says which old types have no mission.

**Do.**
- [ ] The spike.
- [ ] The `mission_id` column, its index, and the migration that fills it.
- [ ] `append` takes the mission; every writer passes it.
- [ ] One zod source and schema per entry type, the narrative ones included.
- [ ] The two rooms, and every listener moved onto them.
- [ ] `GET /missions/:id/journal`, and `GET /missions/:id/chat` removed.
- [ ] `POST /journal/:id/feedback`.

**Waits on you.** Nothing.

**Done when.**
- `bun test host-old/tests/journal-rooms.test.ts` (new) proves: an entry naming mission 7 is published in `journal.<s>.7` and not in `journal.<s>` (journal.2, journal.3); an entry failing its type's schema is never published (journal.5); a listener of another sector can't join (journal.8).
- `bun test host-old/tests/migrate.test.ts` proves the migration fills `mission_id` for a fixture database and changes no `content`.
- `curl localhost:<port>/missions/1/journal` on the dev host returns only mission 1's entries, in `seq` order.

---

#### 6.7b The scout remembers through its journal

**What it is.** One scout per mission, from exploring to closed, whose only memory is its mission's journal. Mastra goes; the agent harness calls the model itself and writes every turn into the journal. The manager goes, and the scout keeps its two asks of the door.

**Size.** large

**Read first.** [Agents and missions](../docs/concepts/agents.mdx) · [the journal room](../docs/reference/threads/rooms/journal.mdx), rules 7 and 10 to 13 · [tools, "What an agent gets"](../docs/reference/threads/tools/overview.mdx) · [the agent channel, "What the scout asks the door"](../docs/reference/composer/agent-channel.mdx)

**Finished shape.**

Exists after this step:
- `packages/harness/src/runner.ts`: one runner for every agent. It calls the model through the AI SDK directly (decision 29), keeps one model budget per role (agents "What an agent is"), and on each turn builds the conversation from the journal: the mission's latest 200 entries, oldest first (journal.13). The compliance officer's conversation is built the same way, from its issue's entries.
- The harness writes every turn itself, in the turn it happens: `scout.said` for the model's text, `scout.answered` for a block tool call, `agent.read` for each read, now in the mission's journal rather than the sector's, `scout.failed` when the model fails (journal.11, journal.12; agents "One record for everyone"). The scout has no tool that writes the journal.
- `agentix.journal`, a tool the scout and the officer both have: `{ mission_id?, before_seq?, limit? }` in, entries out, at most 200 (journal.10, journal.13; [tools, "What an agent gets"](../docs/reference/threads/tools/overview.mdx), row "Agentix itself"; its tool page is `docs/reference/threads/tools/journal.mdx`).
- One scout per mission: started with `mission.started`, it wakes on its mission's fills, refusals, kills over it, your chat and `mission.closed` (agents "Once the mission is live", "It wakes only on events"). It doesn't hear what it wrote (agents "What an agent is").
- Once its mission is live, `close(part)` and `arm_stop(trigger_price)` through the door as `scout` ([agent channel](../docs/reference/composer/agent-channel.mdx), "What the scout asks the door"; door.1). While exploring or once closed it is offered neither (agents "Once the mission is live").
- The scout's data tools: every tool that only reads, under its thread's name, such as `binance.bars`, plus `subscribe(room, { last })` (decision 15; agent-channel.9; [rooms](../docs/reference/threads/rooms/overview.mdx), "The two verbs"). What a thread said reaches it marked as evidence (agents "The scout", third bullet).
- With no model, chat is refused with 409 and a block's ask gets no (agents "The scout", last paragraph; agents "Once the mission is live").
- A closed mission's journal takes no entry but `chat`, `scout.said` and `user.feedback`, refused by `append` (journal.7).
- When its mission closes, the scout writes one `scout.said` with `kind: "reflection"` (journal "The narrative types", `scout.said`).
- At a restart a scout picks up from its journal's last entry, with nothing to rebuild (agents "Once the mission is live", last bullet).

Gone after this step:
- `host-old/src/agents/managers.ts`, the `managers` table (migration `0007-agents`), `managerMachine` in `host-old/src/lifecycle/machines.ts:108` and its row in `STORED`, the journal types `manager.said` and `manager.failed` for new writes (old entries stay readable), and `By` kind `manager`.
- `host-old/src/agents/runner.ts`'s `Memory` and `LibSQLStore`, the file `memory.db`, and the dependencies `@mastra/core`, `@mastra/libsql` and `@mastra/memory` in `host-old/package.json`. `process.env.MASTRA_TELEMETRY_DISABLED` in `host-old/src/agents/model.ts` goes with them.
- `packages/harness/src/memory.ts` and `packages/harness/src/agents/manager.ts` (write-ups only today) are deleted; `packages/README.md` stops listing them.
- `host-old/src/agents/compliance.ts`'s Mastra conversation; it uses the new runner.

**Spikes.**
1. *How many entries fit before a turn gets slow or costly?* Build the conversation from a fixture mission of 1,000 entries at windows of 50, 200 and 500, and time a turn and count tokens with the dev model. Decides: the window is the largest of the three whose turn takes under 10 seconds and 30,000 input tokens. 200 is written until then.
2. *Does the AI SDK alone give the tool loop and the model choice Mastra gave?* Decision 29 assumes it. Write the scout's turn with `generateText`, `tools` and `stopWhen: stepCountIs(4)` against `AGENTIX_MODEL` and an OpenAI-compatible URL. Decides: both work, Mastra goes; either fails, decision 29 goes back to you with what failed.

**Do.**
- [ ] The two spikes.
- [ ] The runner on the AI SDK, with the budget, and Mastra removed.
- [ ] The conversation built from the journal window, for the scout and the officer.
- [ ] The harness writing every turn, and `agentix.journal`.
- [ ] One scout per mission, waking on its mission's events; the manager removed.
- [ ] `close` and `arm_stop` once live, nothing once closed.
- [ ] The read-only data tools under their threads' names, and `subscribe`.
- [ ] A closed journal refusing all but three types, and the reflection on close.

**Waits on you.** Decisions 15, 16, 26 and 29.

**Done when.**
- `bun test host-old/tests/agents.test.ts` proves, with a scripted model: a restart loses nothing the scout said, and its next turn's conversation is the journal's last entries (journal.11, journal.13); a `scout.answered` entry exists for every tool call the model made (journal.12); a live mission's scout closes half through the door and the action's `started_by` is `scout`; an exploring mission's scout is offered no `close` (agent-channel "What the scout asks the door").
- `ls ~/.agentix/memory.db` finds nothing after a run, and `grep -r "@mastra" host-old/package.json packages/*/package.json` prints nothing.

---

#### 6.7c A mission's four states, and the caps on its trades

**What it is.** A mission keeps one id from exploring to closed and moves through four states on its fills. The policy caps how many trades open in one mission and in one day, and how much money goes out, and the door refuses past a cap.

**Size.** medium

**Read first.** [Missions](../docs/reference/composer/missions.mdx) · [policy, the concept](../docs/concepts/policy.mdx) · [policy, the fields and rules](../docs/reference/laws/policy.mdx) · [the door](../docs/reference/laws/door.mdx), rule 6

**Finished shape.**

Exists after this step:
- `missionMachine`: `exploring → live` on its first fill; `exploring → closed` when stopped, killed or the host restarts before any fill; `live → closing` when a sell of everything it holds is sent; `closing → live` when that sell fills only in part; `closing → closed` when nothing is held and nothing is in flight; `live → closed` when an order resting at the venue fills for everything held (missions "States"; missions.1, missions.7, missions.9, missions.10). The `missions.state` CHECK and every stored row move from `opening` to `exploring` in one migration.
- The host writes `mission.started` when it makes a mission (today, where a mission is made now; 6.8b moves it to the explore schedule), and `mission.live`, `mission.closing` (with what started it: a block, the scout, the user or a kill) and `mission.closed` (realized profit or loss per quote asset, or `null`, and `by`: `block`, `scout`, `user`, `kill` or `venue_order`) on each move (journal "The narrative types"; journal.1).
- At boot, every mission still `exploring` is closed and journaled (missions.9; agents "Missions", last paragraph).
- Three caps in the policy, checked by the door at step 6 (door.6; policy "Trades are capped, not held back"; missions.5): `max_trades_per_run` on the deployment and sector layers, `max_trades_per_day` on the sector and orb layers, and `max_out_per_day` (USD, a whole number at 8 decimal places) on the sector and orb layers. A day is the UTC calendar day (policy "Fields", the caps rows; policy.9).
- `max_open_missions` counts only missions that are `live` or `closing`, since an exploration has no money at stake (policy "Fields", the `max_open_missions` row).

Gone after this step:
- The state `opening` and the move `opening → closing` (`host-old/src/lifecycle/machines.ts:69-74`).
- The "one mission is one trade" shape is not gone yet: `missions.assets`, `missions.orb_id` and `missions.thread_id` stay until 6.8a and 6.9.

**Spikes.** None. Nothing here is a claim nobody has proven.

**Do.**
- [ ] The four states, the migration, and the moves with their triggers.
- [ ] The four `mission.*` entries written on each move.
- [ ] Explorations closed at boot.
- [ ] The three caps in the policy schemas, checked by the door.
- [ ] `max_open_missions` counting runs only.

**Waits on you.** Nothing.

**Done when.**
- `bun test host-old/tests/machine.test.ts` holds the mission machine equal to the missions page's diagram.
- `bun test host-old/tests/limits.test.ts` proves: the trade past `max_trades_per_day` is refused at the door with step `policy`, and journaled `refused` (missions.5); a sell that fills in part moves the mission from `closing` back to `live` (missions.10); a resting stop that fills for everything held closes a `live` mission with `by: "venue_order"`.

---

#### 6.7d The agent channel, in the composer

**What it is.** The composer's half of talking with the scout: the three messages, the budget, and the four block tools as events in the mailbox. Built and tested with no host, as 6.6a and 6.6b are.

**Size.** medium

**Read first.** [The agent channel](../docs/reference/composer/agent-channel.mdx) · [`select`](../docs/reference/composer/scout-tools/select.mdx) · [`read`](../docs/reference/composer/scout-tools/read.mdx) · [`fill`](../docs/reference/composer/scout-tools/fill.mdx) · [`set`](../docs/reference/composer/scout-tools/set.mdx)

**Finished shape.**

Exists after this step:
- `packages/composer/src/channel.rs`: the three messages, notify from a `listen` block with `notify: true`, ask from a block with `asks_scout` and a deadline, error from the top of the climb, each carrying the block's number and title, its `directions` and the values it read marked as evidence (agent-channel "The three messages", "What a message carries"). Each leaves in the commit's outbox as a `block.notified`, `block.asked` or `block.failed` entry; this step adds the first two, and sends all of them, with 6.6b's `block.cant_say` and `block.unknown`.
- The budget: at most 10 notes a minute per deployment, counted on the clock rooms; past it notes are counted and not sent, and the trace says so; a block's waiting notes are replaced by its newest, with a count; an ask and an error are never counted or dropped (agent-channel.3, .4, .5; decision 27).
- The four tools as `agent` events: `select`, `read`, `fill`, `set`, each waiting its turn in the mailbox, each answered with the blocks it changed and the blocks that refused it with the reason (agent-channel.6, .7; select.1, read.1, fill.3, set.3).
- `fill` only on an `open` or `scout` field, or the value an `asks_scout` names, or `go`; outside a range it is refused, never moved to the nearest bound; a pick holds for its mission only (fill.1, .2, .5).
- `set` reaches every block its selector finds, and is the same call a block makes through `on_pass` (set.1, set.2).
- A late answer, an answer in the wrong shape, and no model are all a no (agent-channel.2; composer/overview.15; agents "The scout").
- `packages/spec/shapes/scout-tools/select.ts`, `read.ts`, `fill.ts`, `set.ts`, each tool's input and answer, with schemas.
- `packages/spec/cases/agent-channel.json` with the page's six cases.

Gone after this step: nothing in the running host.

**Spikes.** None.

**Do.**
- [ ] The three messages and what each carries.
- [ ] The budget, the newest-note rule and its count.
- [ ] `select` and `read`.
- [ ] `fill`, with its bounds and its one-mission hold.
- [ ] `set`.
- [ ] A late or malformed answer as a no.
- [ ] The tools' shapes and the case file.

**Waits on you.** Decisions 12, 16 and 27.

**Done when.** `cargo test` passes `agent-channel.json`, which proves: a hundred news items while the scout thinks send one notify with a count of 99 (agent-channel.4); `fill("#pick-size", "size", 500)` on a `50..150` range is refused and the block keeps its value (fill.2); an answer after the deadline leaves the block as if it had said no (agent-channel.2). `bun test` in `packages/spec` counts agent-channel.2 to .7, select.1, read.1, fill.1 to .5 and set.1 to .3 as named. Agent-channel.9 is 6.7b's and .10 is 9.5's.

---

#### 6.8a The door counts trades, not missions

**What it is.** A mission can hold several trades on one coin. The door tells an entry from a close by the fills and the side, sizes every sell to what is held less what is already leaving, and accepts every type of the spot order.

**Size.** large

**Read first.** [The door](../docs/reference/laws/door.mdx) · [about the door](../docs/concepts/door.mdx) · [reconciliation](../docs/reference/laws/reconciliation.mdx), "Double entry" · [the spot order](../docs/reference/modes/spot/overview.mdx#the-order) · [order](../docs/reference/composer/blocks/order.mdx), rules 4, 6 and 9

**Finished shape.**

Exists after this step:
- `actions.trade_id TEXT NOT NULL`: an entry's own id, or the id of the trade a sell closes (composer/overview.6; door "Fields", `trade_id`; schema, the `actions` row). An ask to the door carries the mission and, for a sell, the trade it closes; a sell that names no trade is sized first-in, first-out over the mission's trades.
- The door works out entry or close from the order's side against what the mission's fills show it holds (door Fields, the paragraph after the table; order.4).
- A close never sends more than its trade holds, nor more than the venue holds, less every sell already in flight on that coin; several resting stops on one coin together never lock more than is held (door.13, door.14; composer/overview.8; policy "Getting out is never refused").
- Reconciliation adds every trade's holding on a coin before comparing with the statement, so a second trade isn't a stranger's position (reconciliation "Double entry", `position:<mission>`; the note at the top of the page).
- Every spot order type at the door: `market`, `limit`, `stop_loss`, `stop_loss_limit`, `take_profit`, `take_profit_limit`, `oco`, and the `stop_loss` and `take_profit` attachments where the thread declares `brackets` (door.4; [spot](../docs/reference/modes/spot/overview.mdx#the-order); order.6).
- `resting → failed` when the venue rejects or expires an order with no fill (door "Fields", `resting` row; this is fault 4, which 6.8c's test confirms).
- `toQuantity(mode, instrument, number)` and `toPrice(mode, instrument, number, side)`: a plain number becomes the mode's own amount on the lot step, and a price goes on the tick, a stop's trigger rounded up and every other price toward the side that fills less, just before the door, from the thread's `instruments` (order.9, order.11; decisions 28 and 42). The composer passes numbers; 6.8b's binding calls these two.

Gone after this step:
- The unique index `one_open_mission_per_position` on `missions (orb_id, assets)` (migration `0021`, `host-old/src/infrastructure/migrations.ts:567`) and the door's check that refuses a second trade on a coin (`checkStart` in `host-old/src/trading/door.ts`).
- `actions.effect` and its CHECK (`open`, `close`, `stop`, `cancel`), and every read of it (`host-old/src/trading/door.ts:101, 170, 204, 213, 234, 251, 263`). A cancel is the action kind `cancel`, not an effect.
- The `effect` field of the `refused` journal type (`host-old/src/trading/journal.ts:30`): new entries carry the order's side instead. Old entries stay readable.
- `missions.assets` and `missions.display`: a mission's coins are its trades' coins.

**Spikes.**
1. *Does summing per coin really clear the false alarm?* The reconciliation page claims it. Open two trades on ETH in one mission on a paper orb, run a statement, and look for `foreign_position`. Decides: none raised, go on; raised, the sum in `host-old/src/reflex/reconcile.ts:97` is keyed by `(assets, side)` where it must be keyed by coin, and that is the fix.

**Do.**
- [ ] The spike.
- [ ] `trade_id` on every action, first-in, first-out for a sell that names none.
- [ ] Entry or close worked out by the door; `effect` removed.
- [ ] Sells sized to held less in flight; stops never locking more than held.
- [ ] Reconciliation summing every trade on a coin.
- [ ] Every spot order type and attachment at the door, and `resting → failed`.
- [ ] `toQuantity` and `toPrice`.
- [ ] The one-per-coin index and check removed.

**Waits on you.** Decisions 2, 28 and 42.

**Done when.** `bun test host-old/tests/door.test.ts host-old/tests/books.test.ts` proves: three entries on one coin in one mission are three trades and reconciliation raises no kill (this step's spike, kept as a test); with 1 ETH held and a 0.6 ETH sell in flight, a close asking for 1 ETH sends 0.4 (door.13); two stops of 0.7 ETH each on 1 ETH held, the second is refused (composer/overview.8); a `limit` order passes the door's kind check on a thread that declares it, and an attached stop is refused on one without `brackets` (order.6); `toPrice` puts a stop's trigger of 2400.004 on a 0.01 tick at 2400.01 (order.11).

---

#### 6.8b The composer runs every live strategy

**What it is.** One composer program per deployment runs in workerd, and a small piece of JavaScript does its talking with the host: rooms, tools, the door, the journal, the scout and the explore schedule. New deployments run on it. Today's deployments and the old engine are 6.8c's.

**Size.** large

**Read first.** [The composer](../docs/concepts/composer.mdx) · [the composer's rules](../docs/reference/composer/overview.mdx), rules 1 to 5 · [the runtime, "Where it runs"](../docs/reference/composer/runtime.mdx) · [missions](../docs/reference/composer/missions.mdx), rules 2 to 5 · [the agent channel](../docs/reference/composer/agent-channel.mdx) · [bindings](../docs/reference/threads/bindings/overview.mdx)

**Finished shape.**

Exists after this step:
- `packages/sandbox/src/bindings/composer.js`: does the composer's talking. It joins the rooms `load` returns and hands each message to `take`; on `gather` it calls the tools and calls `answer`; on `commit` it writes the commit through `agentix:storage`, then sends: orders to the door through `agentix:trade`, messages to the journal as `block.*` entries, `close_failed` to the host (runtime "Where it runs"; composer/overview.2, .4). Every non-`pure` tool answer it gathered is written as `tool.answered` in the mission's journal, so a later replay can read it (journal "The narrative types", `tool.answered`).
- The composer packaged like a thread: one release with a manifest granting `agentix:bus`, `agentix:trade`, `agentix:storage` and the agent channel; one program per deployment, in workerd (composer/overview.2, .4).
- At restart: stores and states from the last commit, the outbox sent, each room joined again, open trades asked from the door, and a mission still exploring closed by the host with the scout's open asks ending in `timeout` (runtime "Cases": "The composer dies between Commit and Send", "It restarts while a mission is still exploring", "It dies before Commit", "It restarts").
- The schedule: on each tick of the strategy file's `explore`, if none of the deployment's missions is `exploring` and the door's pre-check of the caps passes, the host mints a mission id, writes `mission.started` and hands the composer a `mission` event (missions.2, missions.3, missions.5; runtime "Events", the `mission` row).
- The scout hears its mission's `block.notified`, `block.asked` and `block.failed`, and its four block tools reach the composer as `agent` events (agent-channel.6; agents "The scout").
- The host raises the kill `close_failed` (mission scope, `reduce`, lifted by the user) when the composer reports a close failed 3 times; the kill opens an issue (composer/overview.19; reconciliation.1; kill-switch's registry, `close_failed`).
- Each deployment keeps the hash of the surface it was checked against; a thread update that changes a room or tool it reads waits for you, and the deployment keeps running on the old shapes (connections rule 13; decision 9).

Gone after this step: nothing yet. Today's deployments still run on the old engine until 6.8c moves them.

**Spikes.**
1. *Can a composer program in workerd hold a deployment's rooms open and still be stopped by a kill at once?* Nobody has run the composer in workerd. Run one program with five rooms joined, raise a `flatten` kill on its orb, and time until its next order is refused. Decides: under 1 second, go on; slower, the kill must reach the door, which it already does, and the runtime page says the program's own stop is not what keeps money safe.

**Do.**
- [ ] Spike 1.
- [ ] `bindings/composer.js`, and the composer's release and manifest.
- [ ] One program per deployment, with restart from the last commit.
- [ ] The explore schedule, one exploration at a time, no new one past a cap; `mission.started` moved onto it.
- [ ] The scout hearing block messages, its tools as `agent` events, and `close_failed`.
- [ ] The surface's hash kept per deployment.

**Waits on you.** Decisions 9, 26 and 30.

**Done when.**
- `bun test host-old/tests/composer-host.test.ts` (new) proves: a strategy file deployed now runs on the composer and opens a trade on a paper orb; the schedule starts nothing while a mission is still exploring (missions.2); a program restarted between Commit and Send sends its outbox once; a close that fails three times raises `close_failed` and opens an issue; a thread update that changes a room's body leaves the deployment on the old shape and waiting for you.

---

#### 6.8c Today's deployments on the composer, and the old live engine gone

**What it is.** Every deployment made before 6.8b is converted to a strategy file of one `line` and moved onto the composer, unchanged, and the old live engine goes. The ten faults of 2026-11-07 are checked first, against the code as 6.8b left it.

**Size.** large

**Read first.** [The composer's rules](../docs/reference/composer/overview.mdx), rules 1 and 3 · [the strategy file](../docs/reference/composer/strategy-file.mdx) · `host-old/src/reflex/` · `host-old/src/agents/scout.ts`

**The ten faults found on 2026-11-07.** Nobody has confirmed which are still there. This step's first job writes one failing test per fault against the code as 6.8b left it. Each then ends one of three ways: it is gone with the code this step removes, and a composer case proves the rule it broke; it is fixed here; or it was fixed by an earlier step, and the test proves it.

| # | Fault | Where | Ends |
|---|---|---|---|
| 1 | The newest bars are shared between deployments, so the scout can see another deployment's bars | `reflex/reflex.ts:263, 299, 239` (`let latestBars` is one per reflex, not per deployment) | gone with the reflex; a composer case proves each mission sees only its own connections (missions.8) |
| 2 | Exits are judged on the deployment's coins, not the trade's | `reflex/reflex.ts:189, 307` | gone with the reflex; a case proves an exit reads its own trade (composer/overview.8) |
| 3 | Stopping deployments doesn't raise the "wound down" kill | `reflex/commands.ts:69-72` (`stopDeployments`), `reflex/winding.ts:31` | fixed here: `stopDeployments` calls `windDown`, which raises it |
| 4 | A resting stop the venue rejects tries a move the state machine forbids | `lifecycle/machines.ts:53`, `trading/trading.ts:161` | fixed by 6.8a's `resting → failed`; the test proves it |
| 5 | Two identical commands at once give a raw database error | `trading/trading.ts:612-628` (`startMission` reads `command_id` outside its transaction) | fixed here: the read moves inside the transaction, and a repeat answers as `created: false` |
| 6 | What a strategy wants to hear ignores the reads it was fitted with | `reflex/reflex.ts:447` (`wanted()`) | gone with the reflex; the composer's `load` returns its rooms from its connections (runtime.14) |
| 7 | Recovery scans every signal ever recorded | `reflex/reflex.ts:483` | gone with the reflex and the `signal` type |
| 8 | The `fitting` state is never entered | `lifecycle/machines.ts` has it, but `reflex/commands.ts` inserts `awaiting_approval` | left for 7.2a, which enters `fitting` when a value or a lane is left open; its test passes there |
| 9 | The CEL loader and its notes lag the Go source | `packages/tradespace/src/strategy/reflex/cel_wasm/load.ts` | gone in 6.10a with the Go CEL |
| 10 | The scout's judgement says yes when no scout exists | `reflex/reflex.ts:238` | gone with `judge()` here; a case proves a block that asks with no model gets no (agents "The scout") |

**Finished shape.**

Exists after this step:
- A converter from today's template version (`blocks`, `entry`, `needs`, `defaults` in `template_versions`) to a strategy file of one `line`, run once per deployment at boot, so each runs on the composer unchanged (composer/overview.1; strategy-file).
- `host-old/tests/rules.test.ts` checks that nothing on the live path evaluates CEL: nothing in `host-old/src` outside `trading/`, except `reflex/step.ts`, `reflex/blocks.ts` and the Go CEL, which the studio and the thresholds still use until 6.10a (composer/overview.3).
- One test per fault, each passing, or written to pass in the step its "Ends" names (fault 8 in 7.2a, fault 9 in 6.10a).

Gone after this step:
- The live engine: `createReflex` and its loop in `host-old/src/reflex/reflex.ts`, its wiring in `host-old/src/composition/host.ts` (`judge`, and the subscriptions on the journal), `host-old/src/reflex/needs.ts`'s live inputs, `host-old/src/reflex/bars.ts`'s bar reading for live, and the `tape` table (migration `0006-reflex`) once nothing reads it.
- `judge()`, `host-old/src/agents/scout.ts` (`createScout`, `noModel`, `buildBrief`), the `briefs` table, and the journal types `signal`, `no_go` and `scout.decided` for new writes.
- `sectors.scout_on`, and `scout_on` in `UpdateSector` (`host-old/src/api/server.ts`) and `host-old/src/tradespace/sectors.ts`.
- `By` kind `reflex`; new entries use `composer`.
- Not gone yet, and why: `host-old/src/reflex/step.ts` (`stepBar`), `blocks.ts` and the Go CEL in `packages/tradespace/src/strategy/reflex/cel_wasm/` stay, because the studio and the policy thresholds still run on them. 6.10a removes them.

**Spikes.** None. The fault tests are the first job, not a spike.

**Do.**
- [ ] The ten fault tests, first.
- [ ] The converter, and every existing deployment moved onto the composer as one `line`.
- [ ] The live engine, `judge()` and `scout_on` removed.
- [ ] Faults 3 and 5 fixed.
- [ ] The rules test on the live path.

**Waits on you.** Nothing.

**Done when.**
- `bun test host-old/tests/composer-host.test.ts` proves, too: a deployment made before 6.8b runs on the composer and opens the same trade on the same bar as before; a deployment's bars never reach another deployment's mission (fault 1).
- The fault tests for faults 1 to 7 and 10 pass; faults 8 and 9's tests are written and marked for 7.2a and 6.10a.
- `grep -rn "createReflex\|judge(\|scout_on" host-old/src` prints nothing.

---

#### 6.9 A strategy on more than one orb

**What it is.** One strategy trading on two or more orbs, with one approval. A deployment belongs to its sector, each `trade` connection is matched to an orb, and a mission's trades may sit on several orbs.

**Size.** large

**Read first.** [Strategies, "Lanes"](../docs/concepts/strategies.mdx#lanes) and ["Deploying"](../docs/concepts/strategies.mdx#deploying) · [the kill switch](../docs/reference/laws/kill-switch.mdx), "Scope" · [orbs](../docs/concepts/orb.mdx)

**Finished shape.**

Exists after this step:
- `deployment_lanes (deployment_id, connection, orb_id)`: one row per `trade` connection, filled at deploy (strategies "Deploying", step 1; strategies "Lanes").
- At deploy, each orb is checked: its threads declare the connection's mode and every order type the strategy's order blocks use; what nothing meets is refused by name (strategies "Deploying", step 1; order.1).
- One approval: `values_hash` covers every lane and every value (strategies "Deploying", step 3).
- Each `order` block's ask goes to the orb its `via` connection's lane names (strategies "Lanes", first bullet).
- A kill on one orb stops only the blocks trading through it; a kill on the strategy stops them on every orb (strategies "Lanes", third bullet; kill-switch "Scope").
- Archiving an orb with trades open stays refused; archiving one with none stops that lane only, and a strategy whose last lane goes is `stopped` (strategies "Lanes", third bullet).
- A mission's trades carry their own orb; reconciliation's `position:<mission>` is kept per orb (reconciliation "Double entry", the `position:<mission>` row).

Gone after this step:
- `deployments.orb_id` (migration `0006-reflex`) and every read of it, such as `stopDeployments(db, orbId)` (`host-old/src/reflex/commands.ts:68`), which winds down the whole deployment.
- `missions.orb_id` and `missions.thread_id` (migration `0005`): each action already carries both.

**Spikes.**
1. *Does the kill target really carry both scopes?* Kill-switch "A kill", the Scope row, says it does. Write the test across two orbs first, with no code change. Decides: it passes, go on; it fails, `covers()` in `host-old/src/trading/kills.ts` gains the lane check first.

**Do.**
- [ ] The spike.
- [ ] `deployment_lanes`, and a deployment owned by its sector.
- [ ] The deploy check of each orb's mode and order types.
- [ ] One approval: `values_hash` over every lane and every value.
- [ ] Each order block's ask sent to its lane's orb.
- [ ] Archiving one lane, and a strategy stopped when its last lane goes.
- [ ] A mission's trades on several orbs, `position:<mission>` kept per orb, and `missions.orb_id` removed.

**Waits on you.** Nothing.

**Done when.** `bun test host-old/tests/deployments.test.ts host-old/tests/kills.test.ts` proves: a strategy runs on two paper orbs; a kill on one leaves the other trading; a kill on the strategy stops both; archiving one orb with nothing open leaves the strategy running on the other; changing one lane's orb changes `values_hash`, so the deployment needs approving again; a lane whose orb lacks an order type the strategy uses is refused at deploy, by name; reconciliation on each orb sees only that orb's part of a mission.

---

#### 6.10a A test is a replay through the composer

**What it is.** A test feeds recorded events to the same composer that runs live, off the host's main thread, and gets the same asks. The studio's old engine and the Go CEL go.

**Size.** large

**Read first.** [Strategies, "Three ways to try a strategy"](../docs/concepts/strategies.mdx#three-ways-to-try-a-strategy) and ["One engine"](../docs/concepts/strategies.mdx#one-engine) · [the runtime, "Cases"](../docs/reference/composer/runtime.mdx#cases) · [tools](../docs/reference/threads/tools/overview.mdx), rule 2 · [the composer's rules](../docs/reference/composer/overview.mdx), rules 20 and 21

**Finished shape.**

Exists after this step:
- A replay reads each room's past from its thread's `history` tool and hands items over in `visible_at` order (runtime "Cases", "A test replays a room's list"; [rooms](../docs/reference/threads/rooms/overview.mdx), Fields, `visible_at`).
- A `pure` tool is computed again; any other tool's answer is read from `tool.answered` in the journal; an agent's tool call from `scout.answered` (tools.2; runtime "Cases", "A test replays a tool's answer" and "A test replays an agent's tool call").
- The test's clock publishes in the same clock rooms at the recorded times (runtime "Cases", "A test replays the clock").
- The replay runs in a worker, never on the host's main thread (strategies "A test").
- The door's `decide` and the books' apply run in the worker, the same functions the door runs live, so the money sums and the door's refusals match live, and nothing else is promised (strategies "One engine"; decision 20).
- The report lists every way it couldn't be made the same as live: live quotes, USD limits priced from today's prices, kills, a venue refusing, network timing (composer/overview.21).
- Thresholds evaluated through the composer's CEL, by its `threshold` call (decision 30).
- Each decision keeps a fingerprint of the window it read, and a replay that reads different bars says the history changed since live decided (strategies "Live becomes history").
- A connection with no past is disarmed as its `in_test` says, `pass` or `block`, and listed in the report; one that says nothing refuses the test by name (strategies "What a block needs"; connections "In a test").

Gone after this step:
- `host-old/src/reflex/step.ts` (`stepBar`), `host-old/src/reflex/blocks.ts`, the studio's call into them in `host-old/src/reflex/backtest-impl.ts` and `studio.ts`, and `runInSandbox`'s `studio-<id>` thread (`studio.ts:315`).
- `packages/tradespace/src/strategy/reflex/cel_wasm/` whole, with `bun run build:cel` and `bun run test:cel`, and its paragraph in `packages/README.md` (fault 9 ends here).

**Spikes.**
1. *Where does a long replay run?* Run a year of one-minute bars through the composer program three ways, inside the studio's workerd sandbox, in a Bun worker, and in a child process, and measure the time and whether a kill raised meanwhile on the same host is applied within 1 second. Decides: the fastest that keeps the kill under 1 second; the step's plan is written from it before any other job.
2. *Does the replay match today's reports?* Run the five report fixtures in `host-old/tests/fixtures` through both engines and diff. Decides: identical, go on; a difference, each one is either a fault of the old engine (written down) or a fault of the replay (fixed) before the old engine goes.

**Do.**
- [ ] The two spikes, and this step's plan written from spike 1.
- [ ] Rooms replayed from `history`, in `visible_at` order.
- [ ] `pure` tools computed again, other answers and the scout's calls read from the journal.
- [ ] The test's clock.
- [ ] The replay in its worker, with `decide` and apply.
- [ ] The report's list of what isn't the same as live; `in_test`; the window's fingerprint.
- [ ] Thresholds through `threshold`.
- [ ] The old studio engine and the Go CEL removed.

**Waits on you.** Decisions 20 and 30.

**Done when.**
- `bun test host-old/tests/engine.test.ts host-old/tests/parity.test.ts` proves: today's test reports come out the same as before; a test running a year of bars doesn't delay a kill on the same host by more than 1 second; the same test twice gives the same report hash; a connection with no past and `in_test: "block"` stops every entry and is listed; a threshold gives the same answer through `threshold` as through the Go CEL before it went.
- `ls packages/tradespace/src/strategy/reflex/cel_wasm` fails: the folder is gone. Fault 9's test from 6.8c passes.

---

#### 6.10b Each mode brings its own test part

**What it is.** The test engine, the paper venue and the shared pricing stop assuming spot. Each mode says what a test needs of it, or says it can't be tested.

**Size.** medium

**Read first.** [Strategies, "A test"](../docs/concepts/strategies.mdx#a-test) · [portfolio modes](../docs/modes/overview.mdx) · [the paper venue](../docs/reference/threads/paper-venue.mdx)

**Finished shape.**

Exists after this step:
- Each mode's own file gains a test part: what it reads, how it fills, and what accrues while it is held; a mode that can't be tested honestly declares `test: null` and goes to simulation only (strategies "A test", "It trades only what can be simulated"; modes overview).
- The test engine, the paper venue and `agx test`'s order checks call the mode's part instead of reading spot's fields.
- A test of a mode with `test: null` is refused by name, saying the mode goes to simulation only (strategies "A test").

Gone after this step:
- Spot's fields read directly in `host-old/src/trading/engine.ts`, `host-old/src/threads/paper.ts`, `host-old/src/reflex/backtest-impl.ts` and `host-old/src/agx/test.ts`, and their entries on the rules test's shrinking list (build history, entry noting "the test engine, the paper venue and `agx test` still speak spot", which names this step).

**Spikes.** None.

**Do.**
- [ ] The test part on `host-old/src/modes/spot.ts`, and `test: null` allowed in a mode.
- [ ] The test engine through the mode's part.
- [ ] The paper venue through the mode's part.
- [ ] `agx test`'s order checks through the mode's part.

**Waits on you.** Decision 20.

**Done when.** `bun test host-old/tests/modes.test.ts host-old/tests/rules.test.ts` proves: a mode written only in a test with `test: null` is refused by name in a test; the shrinking list of spot-only files is empty.

---

### 7. Finish strategies

#### 7.1 A one-trade deployment

**What it is.** A deployment can be set to start one mission and then stop. Every trade you ask for, from a person, the scout or a test, is such a deployment, so `POST /missions`, the way to start a trade with no strategy, goes.

**Size.** large

**Read first.** `docs/concepts/strategies.mdx#a-trade-you-ask-for` · `docs/concepts/strategies.mdx#deploying` · `docs/reference/composer/missions.mdx` · `docs/reference/composer/strategy-file.mdx#the-top` · `docs/reference/laws/state-machine.mdx#deployment` · `docs/reference/laws/door.mdx#fields` · `docs/reference/threads/tools/overview.mdx#what-an-agent-gets` · `docs/project/decisions.mdx` rows D and E

**Finished shape.**

Exists after this step:
- The strategy file's `explore` takes `"once"` as well as `{ "every": … }`. Zod source `packages/spec/shapes/strategy.ts` (from 6.1a), JSON Schema `packages/spec/schemas/strategy.schema.json`. Spec: `reference/composer/strategy-file.mdx`, "The top", the `explore` row.
- The schedule (built in 6.8b) starts exactly one exploration in the life of a deployment whose `explore` is `"once"`. Spec: `composer/missions.12`.
- The deployment machine's move `deployed → winding_down` when `explore` is `"once"` and its one mission closed, then `winding_down → stopped` at once, since nothing is open. Spec: `reference/laws/state-machine.mdx#deployment`, where 6.1d draws the move. It lives in the deployment's one transition function, `host-old/src/lifecycle/machines.ts`.
- `missions.started_by`, the column the schema page already names, set to `user` for a mission of a deployment made from a request (you, the scout, or a test), and `composer` otherwise. Spec: `reference/laws/schema.mdx`, the `missions` row; `composer/missions.13`.
- `POST /deployments` takes `explore` for this one deployment, as the strategy file page already allows ("can be changed for one deployment without a new version"). Shape: `packages/spec/shapes/deployment.ts`, new, with `deployment.request.schema.json`. Spec: `reference/composer/deployments.mdx`.
- The agents' tool `agentix.deploy`: an agent asks for a deployment, given a template version (or a strategy file, which is checked and saved as a template first), its values, its lane and `explore`. The deployment waits in `awaiting_approval`. Nothing runs until you approve the `values_hash`. Spec: `threads/tools/overview.12`.
- A test helper, `startTrade(orb, order)` in `host-old/tests/fixtures/host.ts`, that saves a one-trade template, deploys it with `explore: "once"` and approves it, through the real routes. It replaces every `POST /missions` call in the tests (see the spike and decision 18).
- One shipped template, `templates/one-trade.json`, whose entry order block reads `open` value connections for the order's fields and whose exit is a `stop_loss` order block with an `open` `trigger_price`. It is what the order ticket fills and what `startTrade` deploys. Spec: `concepts/strategies.mdx#a-trade-you-ask-for`, "You pick a template for its exits".

Gone after this step:
- `POST /missions`, `host-old/src/api/server.ts:291-294`, and its body `StartMission`, `host-old/src/api/server.ts:74`.
- `startMission` as a public entry, `host-old/src/trading/trading.ts:605`. It stays inside the door's own path, called only by the composer's order block (after 6.8b) and never by a route.
- 39 calls to `POST /missions` in `host-old/tests/` (`agents`, `paper`, `errors`, `capabilities`, `reflex`, `revoke`, `permutations`, `findings`, `compliance`, `parity`, `limits`, `door` and `live/binance-testnet.ts`), each moved to `startTrade`.
- The ledger row "Trades, each its mode's own JSON" loses `POST /missions`, and the open-list row "A bare `start_mission`" is answered.

**Spikes.**
1. *Can the tests start a trade through a real one-trade deployment without slowing the suite?* Decision 18 assumes a route only the test setup adds. Port the calls in `host-old/tests/door.test.ts` to `startTrade` (three call sites, one a helper the file calls several times), and time that file before and after with `bun test host-old/tests/door.test.ts`. If it is no more than 10% slower, every test moves to `startTrade` and no test-only route is made. If it is slower, `startTrade` stays but calls `createDeployment` and `approveDeployment` inside one transaction instead of through the routes, never through a route that production lacks.

**Do.**
- [ ] Run the spike, and write its two times into this step's report.
- [ ] `explore: "once"` in the strategy shape and its schema, with a case file `packages/spec/cases/explore-once.json`: one exploration starts, a second never does, and the deployment stops when the mission closes.
- [ ] The deployment's move to `winding_down` and then `stopped` after its one mission closes, in the one transition function, with its test against the state machine page's diagram.
- [ ] `POST /deployments` taking `explore`, with `packages/spec/shapes/deployment.ts` and `deployment.request.schema.json`.
- [ ] `started_by` on the mission: `user` for a deployment made from a request, `composer` otherwise. A test reads it back from `GET /missions/:id`.
- [ ] `templates/one-trade.json`, shipped with Agentix, and a test that it passes `check(file, surface)` with a paper orb's surface and that removing its stop makes `check` refuse it with "no way out".
- [ ] `agentix.deploy` among the agents' tools, landing in `awaiting_approval`, and its refusal when the strategy has no exit.
- [ ] `startTrade` in the test fixture; move every `POST /missions` call to it.
- [ ] Remove `POST /missions` and `StartMission`, and add a test that the route answers 404.

**Waits on you.** Decision 34, which replaces decision 18's answer.

**Done when.**
- `bun test host-old/tests/one-trade.test.ts` passes, with these cases: a request with no exit is refused by name (`composer/overview.7`); a request you decline sends nothing (no action row, `stopped`); when its one mission closes, the deployment is `stopped`; a second exploration never starts; `POST /deployments` with `explore: "once"` makes a deployment that does all this; `GET /missions/:id` shows `started_by: "user"`; `agentix.deploy` leaves its deployment in `awaiting_approval`; `POST /missions` answers 404.
- `rg -n '"POST /missions"' host-old/src` prints nothing, and `rg -n "/missions\"" host-old/tests` prints nothing.
- `bun test` in `packages/spec` passes and counts `composer/missions.12`, `composer/missions.13` and `threads/tools/overview.12`.

---

#### 7.2a The scout fits a deployment

**What it is.** When a deployment has values left `open` or no lane named, it waits in `fitting` while the scout proposes each value and the lane, with its reason. You see which values the scout chose, and approve before anything runs. A trade you ask for in words is the same thing: a deployment of the one-trade template that the scout fits from your sentence.

**Size.** large

**Read first.** `docs/concepts/strategies.mdx#deploying` · `docs/concepts/strategies.mdx#a-trade-you-ask-for` · `docs/reference/laws/state-machine.mdx#deployment` · `docs/reference/composer/connections.mdx#who-sets-a-value` · `docs/reference/composer/blocks/overview.mdx#a-fields-value` · `docs/concepts/agents.mdx` · `docs/reference/threads/rooms/journal.mdx` · `docs/project/decisions.mdx` rows E and J

**Finished shape.**

Exists after this step:
- The deployment state `fitting`, entered when a deployment has an `open` value or a lane unset and a model is set. Today `host-old/src/lifecycle/machines.ts` has it, but nothing enters it: `createDeployment` in `host-old/src/reflex/commands.ts` inserts `awaiting_approval` (fault 8 of 6.8c's list). Moves: `[*] → fitting`, `fitting → awaiting_approval`, `fitting → stopped`, `awaiting_approval → fitting`. Spec: `reference/laws/state-machine.mdx#deployment` (step 6.1d gives `fitting → stopped` its triggers: the scout failed, gave nothing in 120 seconds, or you cancelled).
- The scout's second scope: a deployment while it is `fitting`. Its conversation is written in the journal with the deployment named on each entry (decision 31). Spec: `concepts/agents.mdx`, the table under "What an agent is"; `threads/rooms/journal.15`.
- The journal column `deployment_id`, set on every entry written while a deployment is fitting, and `null` otherwise. Spec: `threads/rooms/journal.15`. Owner: `host-old/src/trading/journal.ts`.
- New entry types `deployment.fitting`, `deployment.fitted`, `deployment.refused`, each with a zod source in `packages/spec/shapes/journal/`. Spec: `reference/threads/rooms/journal.mdx`, the table "Entry types for a deployment that is fitting", already written.
- The scout's tool `agentix.deploy`, from 7.1. When the scout calls it during fitting it proposes values and a lane for the deployment it fits; each value carries `source: "scout"` and a `reason`. Spec: `threads/tools/overview.12`, `reference/composer/deployments.mdx` rules 3 and 4.
- `sources` on a deployment gains `scout`, beside `you` and `template` (`host-old/src/reflex/commands.ts:236`), and each scout value carries its reason. `GET /deployments/:id` shows them as `sources`, renaming today's `from`. Spec: `concepts/strategies.mdx#deploying`, step 3, "Any value chosen for you is labelled"; `reference/composer/deployments.mdx` rule 4.
- `POST /deployments` with `{ "ask": "<your words>" }` and no template: it makes a deployment of `templates/one-trade.json` in `fitting`, and your words are its first entry, a `chat` with the deployment named. Spec: `concepts/strategies.mdx#a-trade-you-ask-for`, step 1.
- `POST /deployments/:id/chat` while it is fitting or awaiting approval: you say what to change, and it moves back to `fitting` (`awaiting_approval → fitting: the user asks for a change`). Spec: the state machine's existing move; `reference/composer/deployments.mdx` rule 5.
- The no-model path: with no model set, nothing enters `fitting`; a value nobody gave is refused by name, as built today. Spec: `docs/project/decisions.mdx` row J; `concepts/strategies.mdx#deploying`.

Gone after this step:
- `from` in `GET /deployments/:id`'s answer, renamed `sources`.
- The old app's lane picking is already gone (`packages/README.md`, "Not carried over": `lock-orb-selection.ts`). Nothing else.

**Spikes.**
1. *Can the scout, given only the one-trade template's open values and your sentence, give values that pass `check` on the first try?* Run five sentences ("buy 1 ETH on Main, stop 5% below", "spend 200 USDC on SOL, no stop", and three more) through the AI SDK with the template and `agentix.deploy` as its only tool. Count how many pass `check(file, surface)` with the values given. Four of five or better: one turn is the design. Fewer: the scout gets `check`'s refusal back and one more turn, and the limit is two turns.

**Do.**
- [ ] Run the spike; record the count.
- [ ] Enter `fitting` from `POST /deployments` when a value or lane is missing and a model is set, with each move tested against the page's diagram.
- [ ] The journal's `deployment_id` column, its database step, and the three `deployment.*` entry types with their shapes.
- [ ] The scout's deployment scope: its conversation built from the entries naming this deployment, oldest first, as `threads/rooms/journal.13` does for a mission.
- [ ] `agentix.deploy` handed to the scout while it fits; every value it gives is checked against its connection's JSON Schema and range, and one outside them is refused, never moved to fit (`composer/scout-tools/fill.2`, applied here by `composer/deployments.3`).
- [ ] `sources: "scout"` with a reason on each value, shown by `GET /deployments/:id` as `sources`, and included in `values_hash`.
- [ ] `POST /deployments` with `ask`, and `POST /deployments/:id/chat`.
- [ ] The time limit: a fitting with no proposal after 120 seconds, or a scout that fails, moves to `stopped` with a `deployment.refused` entry naming each value still missing.

**Waits on you.** Decision 31 (whose journal holds a fitting), decision 33 (the 120-second limit).

**Done when.**
- `bun test host-old/tests/fitting.test.ts` passes: a value from the scout shows `source: "scout"` with a reason; approving with an old `values_hash` is refused; a strategy with no `open` value and no `scout` value runs with no model call (the model stub counts zero calls); a scout that answers late leaves the deployment `stopped`, naming what was missing; `POST /deployments` with `ask` makes a one-trade deployment in `fitting` whose first entry is your words; `POST /deployments/:id/chat` on one awaiting approval moves it back to `fitting`; every entry written while fitting carries `deployment_id`.
- The deployment machine's test, which holds the code equal to `state-machine.mdx`'s diagram, passes with `fitting` drawn and entered.

---

#### 7.2b The scout writes a change to a template

**What it is.** In the studio you describe a block or a change in words, and the scout writes it as a patch to the strategy file. Nothing is saved until you approve; approving saves the new version, and each deployment of the old version is offered the upgrade.

**Size.** medium

**Read first.** `docs/reference/composer/strategy-file.mdx` · `docs/concepts/strategies.mdx#templates` · `docs/reference/composer/overview.mdx`, rule 5 · `docs/reference/laws/state-machine.mdx#template`

**Finished shape.**

Exists after this step:
- The scout's tool `agentix.propose`, input `{ template_version, patch }`, where `patch` is a JSON Patch (RFC 6902) against the strategy file. The host applies it, runs `check(file, surface)` on the result, and writes a `template.proposed` entry with the patch, the base version, the new hash and `check`'s answer. Nothing is saved as a template. Spec: `reference/composer/strategy-file.mdx` rules 11 and 12, already written.
- `POST /templates/proposals/:entry/approve`: saves the proposed file as a new template version, only if `check` passed and the base version is still the newest. `POST /templates/proposals/:entry/reject` writes `template.rejected`. Spec: `reference/composer/strategy-file.mdx` rule 12.
- `POST /templates/:id/chat`: your words to the scout about one template, held in the current sector's journal with `cause` naming your entry (decision 31, its second half).
- The entry types `template.proposed`, `template.approved`, `template.rejected`, with zod sources. Spec: `reference/threads/rooms/journal.mdx`, "Entry types with no mission".
- The upgrade offer: `GET /deployments/:id` shows `upgrade: { version, hash }` when its template has a newer version; `POST /deployments/:id/upgrade` holds the new version and its values as a pending upgrade, which you approve like a deployment; once approved, new missions run on it. The deployment's state doesn't change, as the state machine's Deployment section says. Spec: `concepts/strategies.mdx#templates` ("is offered the upgrade"); `composer/overview.5`; `reference/composer/deployments.mdx` rule 6.

Gone after this step: Nothing in code. The old app's plan for this, "Describe → agent writes probes → compile" (`agentix-retarded/context/strategy-model.md` §8), is the source, and its probes are not carried over: the scout writes blocks, never code.

**Spikes.**
1. *Does a model write a valid JSON Patch against a strategy file more reliably than it writes the whole file again?* Ten requests ("add a 3% take profit", "only trade on weekdays", …) against the example file on the strategy file page, each both ways. Count the results that pass `check`. The way with more passes is the tool's input; if they tie, the patch wins, since a patch shows you exactly what changes.

**Do.**
- [ ] Run the spike; record both counts.
- [ ] `agentix.propose`, applying the patch with a standard library (`fast-json-patch`), refusing a patch that does not apply, and journaling `template.proposed` with `check`'s refusals by block number.
- [ ] Approve and reject, with approval refused when the base version is no longer the newest ("someone changed it since").
- [ ] `POST /templates/:id/chat`.
- [ ] The upgrade offer, `POST /deployments/:id/upgrade` and its approval, with the deployment's state unchanged; a running mission keeps the version it started under (`composer/overview.5`).

**Waits on you.** Decision 31.

**Done when.**
- `bun test host-old/tests/template-proposals.test.ts` passes: a proposal saves nothing until approved (template count unchanged); a proposal that fails `check` cannot be approved; approving a proposal against an old base is refused; after an upgrade a running mission still reads its old version, and the deployment stays `deployed` throughout.

---

#### 7.3 Copying part of one strategy into another

**What it is.** You copy a group of blocks from any template version into another strategy, with the connections that group reads. It is a copy, not a link: rule 1 of the strategy file says nothing a strategy needs sits outside it, so a copy is the only way that keeps it true. The copy records where it came from, as the old app's "import pins a version; upgrades are explicit".

**Size.** small

**Read first.** `docs/reference/composer/strategy-file.mdx`, rules 1, 5 and 8 · `docs/reference/composer/connections.mdx` · `docs/reference/composer/selectors.mdx`

**Finished shape.**

Exists after this step:
- The scout's and your copy, as one more use of 7.2b's proposal: `POST /templates/:id/copy` with `{ from: { version, path }, to: { path }, rename: { … } }`, where `path` is a JSON Pointer (RFC 6901) into the `tree`. It writes a `template.proposed` entry whose patch adds the group and every connection it reads, and approving it saves a new version. Spec: `reference/composer/strategy-file.mdx` rule 13, already written.
- `copied_from: { version, path }` on the copied group, in the group's shape and schema. Spec: the strategy file's "A group" table, which already has it.
- Saving a group to reuse later is saving it as a template in `draft`: a strategy file whose tree is that group. The template machine already has `draft` for a file that doesn't yet yield an entry and an exit. Spec: `reference/laws/state-machine.mdx#template`.

Gone after this step: nothing in code. The old app's template folders (`strategy_folders`, history 4.1d) are not carried over, since a template is one file.

**Spikes.** None. JSON Pointer and JSON Patch are standards with libraries, and the checks on the result are `check`'s own.

**Do.**
- [ ] `POST /templates/:id/copy`, building the patch: the group at `to.path`, and every connection the group reads, added under its own name: through `via`, `asks_scout`, `when` and a function's inputs as well as the formulas (`Program::references()`, `composer/runtime.14`), and the connections those connections read in turn.
- [ ] Refuse a copy whose block titles or connection names clash with the target, by name, unless `rename` maps each one (strategy file rule 8; connections must keep one meaning).
- [ ] `copied_from` on the group, in the shape and schema.
- [ ] Saving a group as a template in `draft`.

**Waits on you.** Nothing.

**Done when.**
- `bun test host-old/tests/copy.test.ts` passes: the "guard" group of the example on the strategy file page copied into a second strategy passes `check`, and brings `venue`, `sol`, `sma50`, `atr14`, `news` and `size`; a copy that clashes on a title is refused, naming it; with `rename` it passes; the copied group carries `copied_from`; a group saved alone is a template in `draft`.

---

### 8. Views that tell the truth

#### 8.1a Money views and the dashboard's figures, each with its unit, time and coverage

**What it is.** Every money number the API gives is in US dollars from the books, with the time it was true and which holdings it covers. A price that can't be read is said, never guessed. The dashboard's six figures from the old app are served the same way; 9.2b draws them.

**Size.** large

**Read first.** `docs/reference/threads/tools/quote.mdx#the-price-source` · `docs/concepts/policy.mdx` · `docs/reference/threads/paper-venue.mdx#what-it-cant-show` · `docs/reference/laws/reconciliation.mdx` · `docs/reference/threads/rooms/journal.mdx` (`fill`, `mission.closed`)

**Finished shape.**

Exists after this step:
- One view shape, `money.view`: `{ usd, as_of, coverage: { priced: [asset…], unpriced: [{ asset, why }…] }, source }`. Zod `packages/spec/shapes/money-view.ts`, schema `money.view.schema.json`. `usd` is the sum of what was priced only; nothing unpriced is counted as zero or guessed. Spec: `reference/laws/valuation.mdx`, rules 1 to 4.
- `GET /sectors/:id/value` and `GET /orbs/:id/value`, from the books (positions and postings), each a `money.view`. They replace `POST /sectors/:id/value` for views. Spec: `reference/laws/valuation.mdx` rule 5 and "Routes".
- `GET /orbs/:id/balances` adds `usd` per asset with its `as_of`, or `unpriced` with the reason. Spec: valuation rule 2 and "Routes".
- A fill's dollar value: each `fill` entry's view shows `usd` priced at the fill's own price and time, from `quote` with `at` (`threads/tools/quote.6`), worked out each time the view is read, and never written on the entry, since an entry never changes (`threads/rooms/journal.6`). Spec: valuation rule 6.
- `cant_show` on a paper orb's view: the five items of "What it can't show", as data. Spec: `reference/threads/paper-venue.mdx#what-it-cant-show`.
- The six dashboard figures, each a view at `GET /sectors/:id/figures`: your result against inflation with the working shown; win rate with both counts, wins and losses, and the trades that broke even shown apart; the deepest loss from a peak; results per coin; money at risk from the stops that are set; what is deployed. Each says its unit, `as_of` and coverage, and a figure that can't be worked out says why. Source: `agentix-retarded/host/src/services/user/account-analytics-service.ts` (its `InflationComparison`, `WinRate`, `DrawdownWindow`). Spec: `reference/laws/valuation.mdx` rule 7, "Figures" and "Routes".

Gone after this step:
- `POST /sectors/:id/value` as a way to read a view (`host-old/src/api/server.ts:351`). It stays only if a test or the door uses it; the door calls `createValuation` directly, so it goes.

**Spikes.**
1. *Does every thread we ship answer `quote` with `at` for a past time, so a fill can be priced at its own time?* Call it on `paper-net`, `paper-dex` and `binance-testnet` for a time an hour ago. Each that answers: a fill is priced at its time. Each that says it can't (`threads/tools/quote.6`): the fill's view says `unpriced: "the source can't say what it was then"`, and nothing is guessed.

**Do.**
- [ ] Run the spike; record which threads answer.
- [ ] The `money.view` shape and its schema; every view below returns it.
- [ ] `GET /sectors/:id/value` and `GET /orbs/:id/value` from the books, with coverage.
- [ ] `usd` per asset on `GET /orbs/:id/balances`.
- [ ] A fill's dollar value at its own price and time.
- [ ] `cant_show` on every paper orb's view, read from one list in `host-old/src/threads/paper.ts`.
- [ ] The six figures at `GET /sectors/:id/figures`, with the inflation rate as a configured number shown with its source (decision 36).

**Waits on you.** Decision 23 (unchanged), decision 36 (the inflation figure).

**Done when.**
- `bun test host-old/tests/money-views.test.ts` passes: a holding with no price appears in `coverage.unpriced` with its reason and adds nothing to `usd`; a view's `as_of` is the oldest price it used; a paper orb's view lists all five `cant_show` items; a win rate over one win and one break-even shows 1 win, 0 losses and 1 break-even; every figure validates against its schema.
- The ledger row "Values and balances" names only 8.1b.

---

#### 8.1b The reserve floor and limits across the tradespace

**What it is.** Two policy layers the spec names and nothing enforces: a sector's reserve floor, and the tradespace's own policy over every sector. The door checks both with the same sums as 8.1a, and a test checks them the same way, priced from your source's history.

**Size.** medium

**Read first.** `docs/concepts/policy.mdx` · `docs/concepts/sector.mdx` · `docs/concepts/how-it-fits.mdx` · `docs/reference/laws/door.mdx`, rules 6 and 7 · `docs/concepts/strategies.mdx#a-test`

**Finished shape.**

Exists after this step:
- `reserve_floor_usd` in the sector's policy, a whole number at 8 places like every USD limit. Zod `packages/spec/shapes/policy.ts` (new: today's `SectorPolicy` and `OrbPolicy` in `host-old/src/trading/door.ts:24-43` move there as the source). Spec: `reference/laws/policy.mdx`, rule 3.
- The rule: an entry is refused when, once its cost is counted at 1% above the price (`concepts/policy.mdx`, "An entry is valued 1% above"), the sector's free money in USD would fall below the floor. A close is never refused by it. Enforced by the door, in `decide`. Spec: `laws/policy.3`, `laws/policy.4`.
- The tradespace policy: a row of its own, `tradespace.policy`, holding `thresholds` and `max_at_risk_usd`, counting live sectors only (decision 32). Routes `GET /tradespace/policy` and `PUT /tradespace/policy`. Every layer must pass (`concepts/policy.mdx`, "Layers"), so it stands alone and no sector copies it. Spec: `laws/policy.5`, `laws/policy.6`, and policy "Fields", the Tradespace row.
- In a test, a USD limit and the reserve floor are priced from your source's history at each bar, as the door would have priced them; a source with no past refuses every entry. Spec: `concepts/strategies.mdx#a-test`, "A limit in USD is priced from your source's history"; `laws/policy.7`.

Gone after this step:
- The open-list row "A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits", with 8.1a.

**Spikes.** None. The sums exist (`host-old/src/trading/valuation.ts`, `atRisk` in `host-old/src/trading/instruments.ts`), and `decide` is already one function.

**Do.**
- [ ] Move `SectorPolicy` and `OrbPolicy` to `packages/spec/shapes/policy.ts` as their one source, and add `reserve_floor_usd`.
- [ ] The reserve floor in `decide`, with its refusal naming the floor, the free money and the trade's cost, in USD.
- [ ] The tradespace policy row with `thresholds` and `max_at_risk_usd`, its routes and its database step, read by `decide` as the first layer.
- [ ] A test's limits and floor priced from your source's history.
- [ ] One table of refusals run against both the door and a test, as `host-old/tests/parity.test.ts` does, with the floor and a tradespace limit added.

**Waits on you.** Decision 32.

**Done when.**
- `bun test host-old/tests/parity.test.ts host-old/tests/limits.test.ts` passes, with a trade that would break the reserve floor refused, in a test and live alike, with the same reason; a close under the floor goes through; a trade that would take the tradespace past `max_at_risk_usd` is refused; a paper sector's trades don't count toward it; `GET /tradespace/policy` gives back what `PUT` set.

---

#### 8.2a Every order measured against its expectations

**What it is.** Each order says what it expects once it is sent: how far its fill may be from the price it was decided at, how long the fill may take, how soon its stop must rest, how late a bar may arrive. A measure inside its normal range is met, in the band past it has drifted, and past its limit or drifting too often is missed. This is decision 48: it replaces the test that ran beside live.

**Size.** medium

**Read first.** `docs/reference/composer/expectations.mdx` · `docs/reference/composer/blocks/order.mdx`, rule 12 · `docs/reference/laws/policy.mdx`, rule 8 · `docs/reference/threads/rooms/journal.mdx` · `host-old/src/reflex/backtest-impl.ts` and `host-old/src/reflex/studio.ts` (where slippage and delay are measured from fills today)

**Finished shape.**

Exists after this step:
- `decided_price` on every action, from your price source, the price the door checked the order's limits with. Spec: `composer/expectations.1`.
- `expect` on the order block, and `expectations` in the sector's and the orb's policy, each checked when saved. Spec: `composer/expectations.9`; `blocks/order.12`; `laws/policy.8`.
- The five measures, each taken from the journal's own entries, with the host's defaults. Spec: expectations "The measures" and "Where the ranges come from"; rules 2 to 6.
- `expectation.drifted`, `expectation.missed` and `expectation.report` in the journal, and `on_miss` opening an issue or waking the scout. Spec: rules 7, 8 and 11; the journal's tables.

Gone after this step: nothing in code; expectations are new. Slippage and delay measured from fills today become the `slippage_bps` and `fill_seconds` measures.

**Spikes.**
1. *Does every venue thread say when a stop starts resting?* Place a market buy with an attached stop on the Binance testnet and on paper, and read `status` until the stop shows. Decides: if a thread can't say, `stop_resting_seconds` doesn't apply to its orders, and the thread's manifest says so.

**Do.**
- [ ] Failing tests for `composer/expectations.1` to `.11`, `blocks/order.12` and `laws/policy.8`.
- [ ] `decided_price` on the action.
- [ ] `expect` and `expectations`, with the check at save.
- [ ] The five measures and their bands, with `runs`.
- [ ] The three entries, and `on_miss`.

**Waits on you.** Nothing: decision 48 settled it.

**Done when.** `bun test` in `packages/spec` counts `composer/expectations.1` to `.11`: a fill 17 basis points from its decided price under a 15 and 50 range writes `expectation.drifted`; a stop not resting 15 seconds after the fill writes `expectation.missed` and opens an issue; 5 drifts in 20 write a miss with `by: "runs"`.

---

#### 8.2b What the scout changed, as a test you ask for

**What it is.** A report on what the scout's gates were worth over a period a deployment ran live: the same version tested twice, once with the scout's recorded answers and once with every block that asks the scout disarmed as `pass`.

**Size.** small

**Read first.** `docs/reference/composer/expectations.mdx#what-the-scout-changed` · `docs/concepts/strategies.mdx#a-test`

**Finished shape.**

Exists after this step:
- `POST /deployments/:id/compare` with a period the deployment ran live: two tests of its version, both reports saved, with the difference in USD. Spec: `composer/expectations.12` and `.13`.

Gone after this step: nothing.

**Spikes.** None.

**Do.**
- [ ] Failing tests for `composer/expectations.12` and `.13`.
- [ ] The route, running both tests in the test worker.

**Waits on you.** Nothing: decision 48 settled it.

**Done when.** A test names `composer/expectations.12`: over a period where the scout answered no once, the two reports differ by that trade, and nothing in the deployment changed.

---

### 9. The app, and the first small real trade

#### 9.1 The app's frame runs against the real host

**What it is.** The old app's frame, its sidebar, sector switcher, first-run slides and settings, moved into `app/` and talking to the new host with its one token. No screen of trading yet.

**Size.** large

**Read first.** `docs/concepts/how-it-fits.mdx#the-local-api` · `docs/project/thread-ui-plan.mdx#the-frame-on-the-web` · `docs/reference/app/screens.mdx` · `docs/project/app-ui.mdx` · `docs/concepts/sector.mdx` · `docs/concepts/orb.mdx` · `docs/reference/glossary.mdx`

**Finished shape.**

Exists after this step:
- `app/src/routes/__root.tsx` with the frame: the sidebar, the sector switcher and an outlet. Source: `screens.mdx`, Fields, "Sidebar". Was: `agentix-retarded/app/src/components/organisms/app-sidebar.tsx`, `molecules/sector-switcher.tsx`.
- `app/src/api/client.ts`: one client for the host's API, sending `Authorization: Bearer <token>` on every call, and nothing else as identity. Source: `how-it-fits.mdx#the-local-api`. Was: `agentix-retarded/app/src/api/client.ts`, less its `/auth/*` handling.
- The token hand-over: the host prints one address to open, `http://127.0.0.1:<port>/#token=<token>`, at boot; the app reads the token from the address's fragment, keeps it in the tab's session storage, and removes it from the address bar. Source: `how-it-fits.mdx#the-local-api`. Was: nothing in the old app. Borrowed from Jupyter's token address.
- `app/src/routes/sectors/*`: list, create, rename and archive a sector, through `GET /sectors`, `POST /sectors`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`. Source: `concepts/sector.mdx`; the feature table's "Sectors" row ("a screen", 9.1).
- `app/src/routes/sectors/$id/orbs.tsx`: an orb list and the create-orb form, through `GET /sectors/:id/orbs`, `POST /orbs`. Source: `concepts/orb.mdx`; the feature table's "Orbs" row (9.1 part). The orb's own page is 9.2d.
- `app/src/routes/welcome.tsx`: the first-run slides explaining the tradespace, sectors and orbs, shown until dismissed, in the glossary's words. Source: `glossary.mdx`, "Places". Was: `agentix-retarded/app/src/components/organisms/onboarding-slides.tsx`, `routes/_auth/onboarding.tsx`.
- `app/src/routes/settings.tsx` with the theme (light, dark, the system's), held in the browser. Was: `agentix-retarded/app/src/routes/_main/settings.tsx`. Source: none needed; it never reaches the host.
- Every page of the app is served with `Content-Security-Policy: frame-src 'none'` until 13.2 changes it to the panel host. Source: `thread-ui-plan.mdx`, "The frame on the web".
- A test, `app/tests/no-frames.test.ts`, that loads each route and fails on any `<iframe>`, `<frame>`, `<object>` or `<embed>`, and on a missing `frame-src` in the policy.

Gone after this step:
- The starter's `app/src/components/Header.tsx`, `Footer.tsx` and `app/src/routes/about.tsx`, and the starter's text in `app/src/routes/index.tsx`.
- The "a screen" owed by the feature table's "Sectors" row.

**Spikes.**
1. *Can the app read a token from the address's fragment and keep it out of history, logs and the `Referer` header, in Chrome and Firefox?* A 20-line page served by the host; open it with `#token=x`, call `history.replaceState`, then check the browser's history, the host's request log, and an outgoing request's headers. Decides: if the fragment is ever sent or kept, use a pasted token in a first-run field instead, and the local API section says so.
2. *Does the old app's frame build against React 19 and TanStack Router 1.170 as `app/` pins them?* Copy `app-sidebar.tsx` and its atoms into `app/`, run `bun run check` and `bun run build`. Decides: what is copied whole and what is rewritten.

**Do.**
- [ ] Run the two spikes.
- [ ] The token hand-over at the host's boot and in `app/src/api/client.ts`. A call that gets `401` sends you back to the first-run screen, which says to open the address the host printed.
- [ ] Port the frame: the sidebar, the sector switcher, the routes. The sidebar's mission list is 9.2a; here it holds only the sectors and orbs links.
- [ ] The sector and orb list screens over their routes.
- [ ] The first-run slides.
- [ ] Settings: the theme. Your profile and the notifications you want wait on decision 37 below, and the page says so.
- [ ] `frame-src 'none'` on every page, and the test that no page loads a frame.

**Waits on you.** Decision 37: with one user and one token, is there a profile at all, and which notifications exist inside the app?

**Done when.** `bun run --cwd app check` and `bun run --cwd app build` pass. With the host running, `bun test app/tests` passes, including `no-frames.test.ts` and a test that starts the host, opens the printed address, and lists sectors. A request without the token gets `401` and the app shows the first-run screen. App tests create, rename and archive a sector, create an orb, dismiss the slides so they don't show again, and switch the theme so it survives a reload.

#### 9.2a Missions in the sidebar, each opening as its conversation

**What it is.** The sidebar lists missions with their sign, and opening one shows its journal as a conversation with its scout. When a mission closes, its scout writes one reflection into that journal.

**Size.** large

**Read first.** `docs/reference/app/screens.mdx` · `docs/reference/threads/rooms/journal.mdx` · `docs/reference/composer/missions.mdx` · `docs/concepts/agents.mdx` · `docs/project/app-ui.mdx#the-mission-sidebar`

**Finished shape.**

Exists after this step:
- The sidebar's mission list: explorations and runs of the current sector, newest first, each with one of the three signs. Source: `screens.mdx`, "The three signs", rules 1 and 2. Was: `agentix-retarded/app/src/components/molecules/mission-icon.tsx`.
- The sign is worked out in the app from the mission's state and its `mission.closed` entry: the chart glyph while `exploring`, `live` or `closing`, or closed with `null` profit; an arrow up when the sum of realized profit is above zero; an arrow down when below. With more than one quote asset, the sum is in USD at your price source, and with no price the sign stays the chart glyph. Source: `screens.mdx` rules 1 and 2; `journal.mdx`, "The narrative types", `mission.closed`. More than one quote asset is summed in USD (screens rule 1).
- A frozen mission's row carries a mark, with the kill's reason one click away. Source: `screens.mdx` rule 11; `app-ui.mdx`, "Everywhere else".
- `app/src/routes/missions/$id.tsx`: the mission's screen, reading `GET /missions/:id/journal` (built in 6.7a) and the room `journal.<sector>.<mission>` for new entries. Each entry type has one way it is drawn, chosen from a table in one file, `app/src/journal/entries.tsx`, so a new entry type is one new row. Source: `screens.mdx` rules 3 and 4; `journal.mdx` rules 4, 7 and 13.
- On every entry: who wrote it (`by.kind`), the scout's confidence when `scout.said` carries one, and a rating that writes `user.feedback`. Source: `screens.mdx` rule 6; `journal.mdx`, "The narrative types", `user.feedback`. A rating is `up` or `down` (journal, `user.feedback`).
- `scout.answered` shows the blocks it changed and those that refused, each with its reason. Source: `screens.mdx` rule 5.
- A closed mission's header says what closed it, read from `mission.closed`'s `by`: a block, the scout, you, a kill, or an order resting at the venue. Source: `screens.mdx` rule 8.
- A closed mission's chat box stays, and only chat and feedback can be added. Source: `screens.mdx` rule 3; `journal.mdx` rule 7.
- The scout's reflection: when the host writes `mission.closed`, it wakes the mission's scout once, and the harness writes what it says as `scout.said` with `kind: "reflection"`. With no model, nothing is written and nothing waits. Source: `journal.mdx`, `scout.said`; `agents.mdx`, "Once the mission is live" (the scout wakes on "its mission closing"). The harness code lives in `packages/harness/src/agents/scout.ts`.

Gone after this step:
- The "a screen, with a frozen mark" owed by the feature table's "Trades" row.

**Spikes.**
1. *How many entries does one busy mission's journal hold, and does the screen draw them without stalling?* Run a strategy exploring every 2 seconds for an hour on a paper sector, count the entries of one mission, and time the first draw of `missions/$id.tsx` in Chrome. Decides: under 100 ms for the first draw, draw all; above it, draw the newest 200 and read older ones as you scroll, with the same `seq` paging the scout's tool uses.

**Do.**
- [ ] Run the spike.
- [ ] The mission list in the sidebar, with its sign worked out from the mission and its `mission.closed` entry, and the frozen mark.
- [ ] The mission's screen: its journal as a conversation, live from its room, one drawing per entry type in one table.
- [ ] Who wrote each entry, the confidence, and the rating that writes `user.feedback`.
- [ ] What closed a closed mission, and a closed mission's read-only journal with its chat box.
- [ ] The scout's reflection on close, in the harness.
- [ ] One test per screens rule 1 to 6, 8 and 11, each naming its rule.

**Waits on you.** Nothing new. Decision 26 (a strategy with no question uses no model) means no reflection is written without a model, as above.

**Done when.** `bun test app/tests/missions` passes, with tests naming `app/screens.1`, `.2`, `.3`, `.4`, `.5`, `.6`, `.8`, `.11`. A case file in `packages/spec/cases/app/` holds a mission that closes at a loss with nothing going wrong and expects the arrow down. A test closes a mission on a paper sector with a model stub and finds exactly one `scout.said` with `kind: "reflection"` after `mission.closed`.

#### 9.2b A mission's four actions, the history page, and the dashboard

**What it is.** The four one-click actions on a mission's screen, each the same request as typing it, the history page of every mission across sectors, and the dashboard's six figures.

**Size.** medium

**Read first.** `docs/reference/app/screens.mdx` rules 7 and 9 · `docs/reference/laws/kill-switch.mdx` · `docs/reference/composer/agent-channel.mdx` · `docs/reference/laws/door.mdx` · `docs/reference/laws/valuation.mdx`, "Figures" and "Routes"

**Finished shape.**

Exists after this step:
- "Close all or part": `POST /missions/:id/close` with `{ part }`, `part` from 0 to 1, through the door as `user`. Source: `screens.mdx` rule 7; `door.mdx` rules 13 and 14. Today the route takes `{ qty }` (`CloseMission` in `host-old/src/api/server.ts`); this step changes it to `{ part }`.
- "Tighten the stop": `POST /missions/:id/stop` with `{ trigger_price }`. A first stop is placed; a stop already resting is moved, which only 9.4a allows. Until 9.4a is built, the button is shown only while no stop rests, and says why otherwise. Source: `screens.mdx` rule 7; `door.mdx` rules 27 and 28.
- "Stop new entries for this mission": `POST /sectors/:id/kill` with a mission scope and level `reduce`, raised by `user`. Source: `kill-switch.mdx`, the registry's first row ("The user presses it", scope "any"); `screens.mdx` rule 7.
- "Ask the scout to look now": writes a `chat` entry with the fixed text "Look now", which wakes the scout as any chat does. With no model, the button is hidden, as chat is refused. Source: `agents.mdx` ("You talk to it ... With no model, chat is refused"); `screens.mdx` rule 7, the "Look now" row.
- `app/src/routes/history.tsx`: every mission across sectors, filtered by state (`exploring`, `live`, `closing`, `closed`) and by date, each row opening its journal. It reads a new route, `GET /missions?state=&from=&to=`, which pages by mission id. Source: `screens.mdx` rule 9. Was: `agentix-retarded/app/src/routes/_main/history.tsx`.
- The dashboard: six cards over `GET /sectors/:id/figures` (8.1a), each showing its unit, its time and what it covers, and a figure that can't be worked out saying why. Source: valuation "Figures" and rule 7. Was: the old app's dashboard (`account-analytics-service.ts`'s figures).

Gone after this step: nothing in code.

**Spikes.** None. Each action calls a route that exists today, or 9.4a's.

**Do.**
- [ ] `POST /missions/:id/close` taking `{ part }`, with a test.
- [ ] The four buttons, each sending exactly the request its words would, and each showing the journal entry that results.
- [ ] `GET /missions` with its filters, and a test that it returns missions from two sectors.
- [ ] The history page.
- [ ] The dashboard's cards, drawn from `GET /sectors/:id/figures`, each showing its unit, its time and what it covers ([valuation](../docs/reference/laws/valuation.mdx), "Figures").
- [ ] A test per action that pressing it and typing it give the same journal entries.

**Waits on you.** Nothing.

**Done when.** `bun test app/tests/mission-actions` passes, with a test naming `app/screens.7` for each of the four actions and one naming `app/screens.9`. Pressing "close all" on a paper mission ends with `mission.closed` in its journal. The dashboard shows six cards, each with its unit and `as_of`, and a card whose figure can't be worked out shows why, never zero (`laws/valuation.7`).

#### 9.2c Issues: pinned, on the switcher, and decided with a button

**What it is.** Open issues are pinned above every mission and marked on the sector switcher. Each issue opens as a conversation with the compliance officer, with Approve and Reject buttons, the buttons for settling money by hand, and a reminder that grows. The agents screen holds the officer's card.

**Size.** large

**Read first.** `docs/reference/app/screens.mdx` · `docs/concepts/reconciliation.mdx` · `docs/reference/laws/reconciliation.mdx` · `docs/concepts/agents.mdx` · `docs/reference/laws/kill-switch.mdx`

**Finished shape.**

Exists after this step:
- Open issues pinned at the top of the sidebar, above every mission, never folded. Source: `screens.mdx` rule 10; `laws/reconciliation.mdx` rule 6.
- A mark on the sector switcher and on the collapsed sidebar when another sector has an open issue, read from `GET /issues`. Source: `screens.mdx` rule 10.
- `app/src/routes/issues/$id.tsx`: the same conversation screen as a mission, over `GET /issues/:id` and `POST /issues/:id/chat`, with Approve and Reject for each proposed adjustment (`POST /adjustments/:id/approve`, `/reject`) and Dismiss for a review (`POST /issues/:id/dismiss`). Typing approves nothing. Source: `concepts/reconciliation.mdx`, "Approving is a button, not a chat"; `screens.mdx`, Fields, "Issue".
- The buttons for settling money by hand, on the issue they settle: accept the venue's balances (`POST /orbs/:id/accept_balances`), accept a position's size (`POST /missions/:id/accept_position`), mark a position outside Agentix's care (`POST /orbs/:id/outside_care`), and write off an `unknown` action (`POST /actions/:id/write_off`). Each shows what it will change before you press it. Source: `laws/reconciliation.mdx`, "What each case becomes"; `door.mdx` rule 24; the feature table's "Settling money by hand" row.
- Each issue shows how long it has been open, is marked overdue after 1 hour, and after 24 hours the mark also shows on every sector's switcher. Source: `screens.mdx` rule 12.
- `app/src/routes/agents.tsx`: the compliance officer's card, its past issues and reviews, and the daily closes (`reconcile.day_closed`), and its one setting, the model budget (decision 38), as `model_calls_per_day` in the sector's policy over `PUT /sectors/:id/policy`. Source: `screens.mdx`, Fields, "Agents screen". Was: `agentix-retarded/app/src/routes/_main/observatory/agents.tsx`.

Gone after this step:
- The "a screen, with reminders" owed by the feature table's "Issues and corrections" row, and the "buttons on the issue's screen" owed by "Settling money by hand".
- "The issue entry and reminders" in "Still open, and not tied to one feature".

**Spikes.** None.

**Do.**
- [ ] The pinned issues and the switcher's mark.
- [ ] The issue's screen, with Approve, Reject and Dismiss, and a test that a chat saying "yes, post it" moves nothing.
- [ ] The four settling buttons, each on the issue it settles.
- [ ] How long each issue has been open, the overdue mark, and the 24-hour mark on every switcher.
- [ ] The agents screen: the officer's card, past issues, reviews, daily closes, and the model budget, with `model_calls_per_day` in the policy shape.

**Waits on you.** Nothing: decision 38 settles it. The officer's one setting is its model budget, 200 model calls a day per sector, which you change on the agents screen.

**Done when.** `bun test app/tests/issues` passes, with tests naming `app/screens.10` and `app/screens.12`, and `laws/reconciliation.6`. An issue raised in sector B while sector A is open shows on A's switcher. Resolving it removes it from the top, and it still shows on the agents screen's past issues. Setting the budget to 1 lets the officer make one model call in a day, then wait.

#### 9.2d An orb's page, the install screen, and archiving with trades open

**What it is.** The orb's own page, the screen where you decide to trust a release, and the archive flow that lists what is still open and offers to close it first.

**Size.** large

**Read first.** `docs/concepts/orb.mdx` · `docs/reference/threads/trust.mdx` · `docs/reference/threads/manifest.mdx` · `docs/reference/threads/hosts.mdx` · `docs/reference/threads/capabilities/overview.mdx` and each capability page's "What the user sees at install" · `docs/reference/laws/state-machine.mdx#orb` · `docs/reference/laws/kill-switch.mdx`

**Finished shape.**

Exists after this step:
- `app/src/routes/orbs/$id.tsx`: the orb's name, its network thread and extensions with their versions and trust, what it holds from `GET /orbs/:id/balances`, its state (`created`, `connected`, `archived`) and why a `created` orb is not connected yet, every kill over it, and what it can't do yet and why. Source: `state-machine.mdx`, "Orb" ("Until it works the orb stays `created` and says why"); `kill-switch.mdx` rule 10; `app-ui.mdx`, "Threads" and "Kills". Was: `agentix-retarded/app/src/routes/_main/observatory/orbs/$orbId.tsx`. "What it can't do yet" is the list of modes and order types its threads don't declare, from `capabilities/overview.mdx`.
- `app/src/routes/threads/$id.tsx`, the install screen, over `GET /threads`, `POST /threads/:id/trust` and `/decline`: the `account` sentence beside the capabilities, each capability's "What the user sees at install" line, the modes it trades, the rooms it `listens` to and the tools it `calls`, the addresses it "says it talks to", who holds the keys, the panels and journal types it adds, what the scan flagged and what it didn't check, and updates that wait for you. Source: `trust.mdx`, the "Trust" step; `manifest.mdx` rows `account`, `hosts`, `listens` and `calls`; `hosts.mdx` rule 3; `trust.mdx` rules 2 and 3. Was: `agentix-retarded/app/src/routes/_main/observatory/threads.tsx`.
- Archiving an orb: the button reads the orb's open trades and the strategies running there. With trades open it lists them, and offers "close them first", which sends `flatten` on the orb through `POST /sectors/:id/kill`, or a close per trade. With nothing open it says which strategies will stop, and asks before `POST /orbs/:id/archive`. Source: the feature table's "Orbs" row; `state-machine.mdx`, "Orb" (`connected --> archived: no open mission or action in flight`); decision 39 (it asks first).

Gone after this step:
- The "a screen" owed by "Orbs" (9.2d part), and the row's "decide whether it should ask first", which decision 39 answers; and the screens owed by "Installing and trusting a release", "Outbound network", and "showing a thread's modes at install" in "Portfolio modes".
- "No install screen" in "Still open, and not tied to one feature".

**Spikes.** None.

**Do.**
- [ ] The orb's page, with its state, holdings, threads, kills, and what it can't do and why.
- [ ] The install screen, line by line from the manifest and the scan report.
- [ ] Updates that wait: an update asking for more shows beside the running release, with Trust and Decline.
- [ ] The archive flow, with trades open and with none.
- [ ] Tests: `threads/hosts.3` (the words "says it talks to", never "can only"), `threads/trust.2` and `.3`.

**Waits on you.** Nothing: decision 39 settles it. The app asks first.

**Done when.** `bun test app/tests/orbs app/tests/install` passes, with tests naming `threads/hosts.3`, `threads/trust.2`, `threads/trust.3`. Archiving a paper orb with one open trade lists that trade and its strategy, and "close them first" leaves the orb archived with nothing open.

#### 9.2e The studio, and the deployment and approval screens

**What it is.** Where you draw a strategy as a tree, see each block's state, open a block's side pane, run a test and read its report, approve the scout's proposals, then deploy, approve, pause and undeploy, and read how the orders met their expectations.

**Size.** large

**Read first.** `docs/concepts/strategies.mdx` · `docs/reference/composer/strategy-file.mdx` · `docs/reference/composer/blocks/overview.mdx` · `docs/reference/composer/runtime.mdx` (the "Trace" row) · `docs/reference/composer/selectors.mdx` · `docs/reference/laws/state-machine.mdx#deployment`, `#test` · `docs/reference/composer/deployments.mdx` · `docs/reference/composer/expectations.mdx` · `templates/one-trade.json` (7.1)

**Finished shape.**

Exists after this step:
- `GET /templates`, new, listing templates with the current sector's first; and `POST /templates/check`, new, which runs the composer's `check(file, surface)` in the host with the sector's surface and answers with its refusals.
- `app/src/routes/studio/*`: templates listed, with a toggle for all; a strategy drawn as its tree of groups and blocks, edited through `POST /templates/check`, which shows each refusal on its block's number. Source: `strategies.mdx`, "Templates"; the plan's ["The composer's calls"](#the-composers-calls) (`check`). Was: `agentix-retarded/app/src/components/organisms/strategy-studio.tsx`, `strategy-blocks.tsx`.
- Each block's state drawn on the block, from the runtime's trace. Source: `runtime.mdx`, Fields, "Trace".
- The block's side pane, opened by a click on a block in the studio or in a mission: its fields, properties, store, `directions` and last trace lines, the same five things the scout's `read` tool gives. Source: `screens.mdx`, Fields, "Block side pane"; `blocks/overview.mdx#the-side-pane`; `scout-tools/read.mdx`.
- Running a test from the studio, `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel`, and its report with its fidelity gaps. Source: `strategies.mdx`, "A test"; the feature table's "Tests in the studio" row.
- The deployment screens: deploy, the approval screen showing exactly what you approve, pause, resume, undeploy. Undeploy's question ("close what it holds, or let exits run") is drawn from the refusal the route gives, never written in the app. Source: `strategies.mdx`, "Deploying", "Pausing and stopping"; the feature table's "Strategies" row. Was: `agentix-retarded/app/src/components/organisms/compile-approval.tsx`, `undeploy-dialog.tsx`.
- The approval screen: each value and lane with where it came from, and the scout's reason beside each of its picks. Source: `deployments.mdx` rule 4.
- The order ticket: what you asked for, filled into `one-trade`, with every open value shown before you approve. Source: `strategies.mdx`, "A trade you ask for".
- A proposal from the scout drawn as a change to the tree, with Approve and Reject, and the studio's chat with the scout. Source: `strategy-file.mdx` rules 11 and 12.
- Expectations on a deployment's screen: each measure's counts met, drifted and missed, its middle and worst value, and the comparison with the scout when you ask for it. Source: `expectations.mdx` rules 11 and 12.

Gone after this step:
- The "Screens" owed by the feature table's "Strategies" row, and "A screen" owed by "Tests in the studio".

**Spikes.**
1. *Can the tree be drawn with React Flow (`@xyflow/react`) from the composer's numbered blocks without a second copy of the tree in the app?* Draw the strategy file example from `strategy-file.mdx` with a layout function over `check(file, surface)`'s output. Decides: React Flow if the example draws in one function of the file; a plain nested list if not.

**Do.**
- [ ] Run the spike.
- [ ] `GET /templates` and `POST /templates/check`, and the tree edited through them, with refusals on their blocks.
- [ ] Block states from the trace, and the side pane.
- [ ] Running a test and reading its report.
- [ ] The deployment screens, with undeploy's question drawn from its refusal.
- [ ] The approval screen: each value and lane with where it came from, and the scout's reason beside each of its picks ([deployments](../docs/reference/composer/deployments.mdx) rule 4).
- [ ] The order ticket: what you asked for, filled into the `one-trade` template, with every open value shown before you approve (strategies, "A trade you ask for").
- [ ] A proposal from the scout drawn as a change to the tree, with Approve and Reject, and the studio's chat with the scout (strategy file rules 11 and 12).
- [ ] Expectations on a deployment's screen: each measure's counts met, drifted and missed, its middle and worst value, and the comparison with the scout when you ask for it ([expectations](../docs/reference/composer/expectations.mdx)).

**Waits on you.** Decision 1 (the strategy file's shape), since the studio draws it.

**Done when.** `bun test app/tests/studio` passes. The strategy file example opens, a block's side pane shows the same five things as the scout's `read` for it, a test runs to its report, and undeploy shows the route's own question. The approval screen labels a scout's value with its reason; the order ticket shows every open value before approval; approving a proposal saves a version and rejecting saves none; a deployment's expectations show their counts.

#### 9.3 The control screens, for everything only the API reaches today

**What it is.** The kill switch, policy, extensions, revoking, your price source and the `agx test` report, each as a screen over its existing route.

**Size.** large

**Read first.** `docs/reference/laws/kill-switch.mdx` · `docs/concepts/policy.mdx` · `docs/reference/threads/trust.mdx` · `docs/reference/laws/kill-switch.mdx#revoking-trust` · `docs/reference/threads/tools/quote.mdx#the-price-source` · `docs/reference/threads/conformance.mdx`

**Finished shape.**

Exists after this step:
- The kill switch screen: press it with a scope and a level, see every kill that stands with its reason and who may lift it, and lift one, over `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift`. A kill you can't lift shows who can. Source: `kill-switch.mdx` rules 3, 4, 10, and its registry.
- The policy screen per layer, over `PUT /sectors/:id/policy` and `PUT /orbs/:id/policy`: limits in USD, thresholds with their level, dust, auto-approve, and which limits hold offline and which only while Agentix runs. Source: `policy.mdx`, "Layers", and its last line ("The UI says which limits hold offline").
- Attaching an extension to an orb and detaching it, over `POST /orbs/:id/threads` and `DELETE /orbs/:id/threads/:sub`. Source: `concepts/threads.mdx#extension-threads`.
- Revoking a release, over `POST /threads/:id/revoke`, with the `flatten` choice, and a view of what a `revoking` release still waits on. Source: `kill-switch.mdx#revoking-trust`; `state-machine.mdx`, "Release" (`revoking --> revoked: nothing is open on any orb running it`).
- Your price source, over `GET /price_source` and `PUT /price_source`, and a message when a revoke cleared it. Source: `kill-switch.mdx#revoking-trust` ("If it was the price source, it stops being the source at once").
- The `agx test` report drawn as a page, from the report `agx test --json` gives (spike 1). Source: `conformance.mdx`, "Flags".

Gone after this step:
- Every row of the feature table that names 9.3: "Attaching extensions", "Kill switch", "Policy" (9.3 part), "Revoking a release" (9.3 part), "Your price source", "`agx test`" (9.3 part).

**Spikes.**
1. *Can `agx test --json` write its report to a file the app can read?* `--json` exists (conformance "Flags"); run it on `threads/paper-dex` and see whether it prints or writes. Decides: if it only prints, `--json <path>` writes to a path, added in this step, and conformance "Flags" says so.

**Do.**
- [ ] Run the spike.
- [ ] The kill switch screen.
- [ ] The policy screen, with "holds offline" marked on each limit.
- [ ] Attaching and detaching extensions.
- [ ] Revoking, with `flatten`, and what a revoking release waits on.
- [ ] The price source, and the message when a revoke cleared it.
- [ ] The `agx test` report page.

**Waits on you.** Nothing.

**Done when.** `bun test app/tests/controls` passes: a test per route presses its button and finds the journal entry the route writes. The `agx test` report page draws a saved report with every row it holds, and the policy screen marks each limit as holding offline or not. `awk '/^## Every feature/,/^## Still open/' context/build-plan.md | grep -c "9\.3"` prints 0.

#### 9.4a Every spot order type, live, moving a stop your way, and taking in a foreign position

**What it is.** The Binance thread places every type of the spot order, a resting stop can be moved only towards the price, a take profit rests with its entry, and a position Agentix never opened can be taken into a mission with your approval.

**Size.** large

**Read first.** `docs/reference/modes/spot/overview.mdx#the-order` and every page in `docs/reference/modes/spot/order-types/` · `docs/reference/laws/door.mdx` · `docs/reference/laws/reconciliation.mdx` · `docs/reference/threads/conformance.mdx` · `docs/reference/threads/tools/trade.mdx` · `docs/reference/threads/tools/cancel.mdx`

**Finished shape.**

Exists after this step:
- `threads/binance-testnet/logic/worker.js` places `limit`, `stop_loss_limit`, `take_profit`, `take_profit_limit` and `oco`, besides `market` and `stop_loss`. Source: `spot/overview.mdx#the-order`; one page each in `spot/order-types/`. Today `worker.js:182` sends only `MARKET` or `STOP_LOSS`.
- `agx test --orders --testnet <origin>` checks each of the seven types on the Binance Spot testnet. Source: conformance "What it checks", the row "Each order type it declares is placed and then cancelled"; conformance rule 1 and "Flags".
- Moving a resting stop: the door sends a cancel, then a new stop, as two actions of the same mission, and refuses a move whose trigger is further from the price than the one resting (lower for a sell stop under a long). The old stop is cancelled before the new one is sent, so the two never rest at once. Source: `door.mdx` rules 27 and 28, already written; `policy.mdx` ("A resting stop is cancelled before anything else sells the same coins").
- A take profit resting at the venue, attached to its entry where the thread declares its venue places attachments, and placed after the entry fills where it doesn't. Source: `spot/overview.mdx#the-order` (attachments); decision 2.
- Taking a foreign position into a mission: `POST /orbs/:id/adopt` with the position's assets and size, which you approve, writing `mission.started` and then `mission.live` with the venue's statement as its first fill's evidence, and lifting the "position nobody here opened" kill. Source: `laws/reconciliation.mdx`, "What each case becomes", the row "A position Agentix never opened"; `kill-switch.mdx`, the registry row "A position nobody here opened".

Gone after this step:
- The `STOP_LOSS`-or-`MARKET` choice at `threads/binance-testnet/logic/worker.js:182`.
- The refusal "a stop is resting; close the whole position or cancel it first" at `host-old/src/trading/engine.ts:163`, for a move (it stays for a sell that isn't a move).
- "An exit can't move a stop; no resting targets; adopting a foreign position" in "Still open, and not tied to one feature", and the "adopting a foreign position" owed by "Reconciliation".

**Spikes.**
1. *Does the Binance Spot testnet accept `OCO` (`POST /api/v3/orderList/oco`) and `TAKE_PROFIT_LIMIT` with the testnet's filters, and does an OCO's fill report name both legs?* One script with your testnet key, placing and cancelling each type on ETHUSDT. Decides: any type the testnet refuses is declared as not placed by this thread, and the door refuses it by rule 4.
2. *Can a cancel and a new stop leave the position unguarded long enough to matter?* Measure the time between the cancel's acknowledgment and the new stop's on the testnet, ten times. This is a measurement, not a choice: on spot the old stop must go first (door rule 27). The number is written down beside rule 27. Decides: if it is over 1 second, the stop's screen says the position is unguarded for that long while a stop moves.

**Do.**
- [ ] Run the two spikes.
- [ ] The five new order types in the Binance thread, each passing `agx test --orders` on the testnet.
- [ ] Moving a resting stop, by door rules 27 and 28, and their tests.
- [ ] The take profit attached to its entry, or placed after the fill.
- [ ] Taking a foreign position into a mission, with your approval.

**Waits on you.** Decision 2 (the spot order's shape).

**Done when.** A test names `laws/door.27` and `laws/door.28`: a move up under a long is accepted, a move down is refused, and a stop never rests twice on the same coins. `bun run agx test --orders --testnet <origin> threads/binance-testnet` passes for all seven types on the testnet. A coin put into a paper orb with `POST /orbs/:id/deposit`, which no mission holds, is a foreign position: approved with `POST /orbs/:id/adopt`, it becomes a mission, and its kill lifts.

#### 9.4b Limit orders on paper, and a tie inside a bar settled from smaller bars

**What it is.** The paper venue fills limit orders, and a test that finds two resting orders able to fire inside one bar reads that bar's smaller bars to say which came first.

**Size.** medium

**Read first.** `docs/reference/threads/paper-venue.mdx` · `docs/concepts/strategies.mdx#a-test` · `docs/reference/threads/tools/bars.mdx` · `docs/reference/modes/spot/order-types/limit.mdx`, `oco.mdx`

**Finished shape.**

Exists after this step:
- The paper venue rests a limit order, holding its cost and fee for a buy or its coins for a sell, and fills it when the price reaches it. Source: `paper-venue.mdx` ("A limit buy holds its cost and fee while it rests"). Today the paper venue's fills are in `host-old/src/threads/kit/fill.js` and `paper-entry.js`, which have no limit.
- The door sends a `limit` order to the paper venue; it has accepted the type since 6.8a.
- In a test, when two resting orders of one trade could both fire inside one bar, the engine reads the same coin's bars of the next smaller interval the market thread serves, down to one minute, to find which price was reached first. With none, it takes the one that loses more and marks the trade as a guess in the report's fidelity gaps. Source: `strategies.mdx`, "A test", the bullet on a stop resting, already written.

Gone after this step:
- "A stop rests at the venue, so it fires inside the bar, before anything that waits for the close" as the only rule, in the composer's test as 6.10a leaves it.
- The "Limit orders" owed by "Paper orbs", and "the door sends no limit order" in "Still open, and not tied to one feature".

**Spikes.**
1. *Does every market thread serve bars smaller than the strategy's own, for the same past range?* Call `binance.bars` on the testnet thread and on `paper-dex` for one-minute bars over a year. Decides: the fallback ("the one that loses more, marked as a guess") is needed when it doesn't.

**Do.**
- [ ] Run the spike.
- [ ] Limit orders sent by the door, and filled on the paper venue with their holds.
- [ ] A tie inside one bar, read from smaller bars.
- [ ] The guess, marked in the report when no smaller bars exist.

**Waits on you.** Nothing.

**Done when.** A case file in `packages/spec/cases/` holds a bar where both a stop and a take profit are inside its range, with one-minute bars that reach the take profit first, and expects the take profit to fill. The same case with no smaller bars expects the stop and a fidelity gap naming the guess. A limit buy on a paper orb holds its cost and fee until it fills.

#### 9.5 Check-ins you schedule, and a block that asks you

**What it is.** You can set a mission's scout to look at its mission on a schedule, and a block can ask you, not the scout, with a time limit where silence is a no.

**Size.** medium

**Read first.** `docs/reference/composer/agent-channel.mdx` · `docs/concepts/agents.mdx` · `docs/reference/threads/rooms/journal.mdx` · `docs/project/roadmap.mdx` · `docs/reference/app/screens.mdx`

**Finished shape.**

Exists after this step:
- A check-in: `POST /missions/:id/checkins` with `{ every_ms }`, at least 60,000, and `DELETE` to stop it. Each time it falls due the host writes `checkin.due` in the mission's journal, which wakes the scout as chat does. A closed mission's check-ins end. Source: `agents.mdx`, "Once the mission is live"; journal "The narrative types", `checkin.due`.
- A block that asks you: a block with `asks_user` in place of `asks_scout` writes `block.asked` with `to: "user"`, and the question shows pinned at the top of the mission's screen and as a mark on its row in the sidebar, with Yes and No buttons. Your answer is a `user.answered` entry. The deadline passes as a no. Source: `agent-channel.mdx` rule 10; `screens.mdx` rule 13; `logic.mdx`, `asks_user`; journal, `user.answered`.

Gone after this step:
- The notes saying check-ins and a block asking you are build plan 9.5, on `agents.mdx`, `agent-channel.mdx` and the roadmap's "Open" list, which change to "built".
- "Check-ins, and a block asking you" in "Still open, and not tied to one feature".

**Spikes.** None; both are a new entry written by the host and read by the existing wake.

**Do.**
- [ ] Check-ins: the route, the schedule's job, `checkin.due`, and the wake.
- [ ] A block that asks you: `asks_user` in the shape, `block.asked` with `to: "user"`, the pinned question, `user.answered`, and the deadline as a no.

**Waits on you.** Nothing.

**Done when.** A case file holds a block that asks you with a 10-second deadline and no answer, and expects the block to read no. A test sets a check-in every 60 seconds on a paper mission, advances the clock two minutes, and finds two `checkin.due` entries and two scout turns; closing the mission ends its check-ins. An app test finds the question pinned on the mission's screen and marked on its row; pressing Yes writes `user.answered` with `yes`, and the block passes.

#### 9.6a What the testnet really does, measured

**What it is.** Seven things the spec claims about a real venue, each seen on the Binance Spot testnet and its number written down.

**Size.** large (it runs for days, but the worker's time is a few hours)

**Read first.** `docs/reference/threads/errors.mdx#the-gate` · `docs/reference/laws/door.mdx` rules 18 to 24 · `docs/reference/laws/kill-switch.mdx#revoking-trust` · `docs/concepts/strategies.mdx` (the defaults from your own fills) · `docs/reference/laws/state-machine.mdx`, "Failures, mapped to moves"

**Finished shape.**

Exists after this step:
- `context/reports/9.6a.md` with one row per claim: the claim, the spec rule, what the testnet did, the number, and the date.
- Thirty live entries on the testnet, so the test's default slippage and delay come from your own fills, each with its fill price beside the quote's middle and ask when it was decided, for decision 22. Source: `strategies.mdx`, "The defaults get better as you trade".
- A stop that fired at the venue, recorded as an ordinary fill and closing its mission. Source: `door.mdx` rule 22; `state-machine.mdx`, "Host" recovery, the step that asks about each unknown and resting action.
- A revoke of a release with a real position, ending with the orb archived and the money untouched. Source: `kill-switch.mdx#revoking-trust`.
- A reply lost on the way back, forced by cutting the network after the send, ending `unknown` and then resolved by `status`. Source: `door.mdx` rules 18 and 20.
- The gate's waits measured against what Binance sends in `Retry-After`. Source: `errors.mdx` rules 7 to 10.
- A closed market seen live, and the door's refusal it gives. Source: `door.mdx` rule 6.
- A venue reset, recorded if one happens in the run, with what reconciliation raised. Source: `laws/reconciliation.mdx`.

Gone after this step:
- "Slippage and delay need 30 live entries" and "the gate's waits, silence after three rechecks" from the build history's list of what is unproven, as each is measured.
- "A stop firing, 30 real fills, ..., a lost reply, a reset" in "Still open, and not tied to one feature".

**Spikes.** The step is spikes; each row of the report is one. Decides, for each: the number goes into the rule it tests, and a number the spec gives that the testnet contradicts goes to you before the rule changes.

**Do.**
- [ ] Thirty live entries and exits on the testnet, with slippage and delay worked out.
- [ ] A stop firing at the venue.
- [ ] Revoking a release with a real position open.
- [ ] A reply lost on the way back.
- [ ] A rate limit, its waits and its silences.
- [ ] A closed market.
- [ ] A venue reset, if one comes during the run.

**Waits on you.** Decision 22 (limits at the middle of the quote or at the ask) is decided from the thirty fills.

**Done when.** `context/reports/9.6a.md` has a number for each of the seven rows, or "did not happen in N days" for the reset. Every rule cited above has a test naming it that ran against the testnet's recorded answers.

#### 9.6b The officer's real review, and the account stream decided

**What it is.** The compliance officer reviews a real difference with a real model, and from 9.6a's numbers you decide whether the venue's live stream of account changes is used.

**Size.** medium

**Read first.** `docs/concepts/reconciliation.mdx` · `docs/concepts/agents.mdx` · `docs/reference/threads/rooms/statement.mdx` · `docs/reference/threads/tools/statement.mdx`

**Finished shape.**

Exists after this step:
- One issue on the testnet orb, opened by a real difference, reviewed by the officer with a model, ending in a proposed adjustment you approve or reject. Source: `concepts/reconciliation.mdx`; `journal.mdx`, "Entry types with no mission".
- A written decision on the account stream in `docs/project/decisions.mdx`, with 9.6a's numbers. If yes, a step is named for it.
- Decision 24 answered: the testnet thread ships to everyone, or moves to the store.

Gone after this step:
- "A user-data stream" in "Still open, and not tied to one feature".

**Spikes.**
1. *Does the officer, given the issue's orb only, propose the adjustment a person would?* The review below is the run. Decides: if not, what it got wrong is written down, and a step to change its prompt or tools is named in this step's report.

**Do.**
- [ ] Make a real difference on the testnet orb (a deposit Agentix didn't make), and let the officer review it.
- [ ] Write the account stream decision, from the numbers.
- [ ] Answer decision 24.

**Waits on you.** Decisions 22 and 24, and the account stream decision.

**Done when.** The issue's journal holds `issue.opened`, the officer's `issue.said` and `adjustment.proposed`, and your `adjustment.posted` or `adjustment.rejected`. `docs/project/decisions.mdx` has the account stream row.

---

### 10. Move the code to its final home

#### 10.1a The audit and the clean-up before the move: every file of the old host has a destination

**What it is.** Before anything moves, the old host is measured, mapped and cleaned: copies merged, dead code deleted, rules in two places and hidden state machines given one owner, unchecked assumptions checked, import loops marked, and a destination for every file.

**Size.** large

**Read first.** `packages/README.md` · `docs/reference/laws/state-machine.mdx` · `docs/reference/laws/schema.mdx` · `host-old/tests/rules.test.ts` · [the future shape](future-shape.md)

**Finished shape.**

Exists after this step:
- `context/reports/10.1a.md` with these sections: copies found, dead code deleted, rules with two owners, hidden state machines, unchecked rules, the import graph with its loops, and the starting numbers.
- The starting numbers, measured by commands written in the report: the number of tests (`bun test` in `host-old`, `packages/*`), how long they take, and the number of type casts. On 2026-11-12, by `grep`, there are 33 test files in `host-old/tests` and 68 type casts in `host-old/src`.
- `packages/README.md`'s tree updated so every source file in `host-old/src` (68 today) has one destination, or is marked for deletion with the reason. The tree also loses what earlier steps removed: `harness/src/agents/manager.ts` and `harness/src/memory.ts` (6.7b), and `tradespace/src/strategy/reflex/cel_wasm` (Go, 6.10a). Source: `packages/README.md`, rules 1 to 6.
- Each copy merged, or written down with why it stays. Each dead export, file and dependency deleted. Source: `packages/README.md` rule 1 ("One owner per fact").
- Each hidden state machine given one owner in `host-old/src/lifecycle/machines.ts` and a row in `state-machine.mdx`. Source: `state-machine.mdx` rule 1 ("Each state is stored, derived or in memory, and never more than one of these").

Gone after this step:
- Dead code, by name in the report.
- The stale lines of the tree in `packages/README.md`.

**Spikes.**
1. *Which copy detector and which dead-code finder work on Bun and TypeScript 6 here?* Run `bunx jscpd host-old/src packages` and `bunx knip` once each. Decides: the tool that runs is used; if neither does, `tsc --noUnusedLocals` and a hand search, and the report says so.
2. *Does `madge` or `dependency-cruiser` read this repository's imports, `@agentix/kernel` included?* Run `bunx madge --circular host-old/src`. Decides: the tool for the import graph.

**Do.**
- [ ] Run the two spikes.
- [ ] Find copies, and merge or explain each.
- [ ] Find and delete dead code.
- [ ] Find rules in more than one place, and give each one owner.
- [ ] Find every hidden state machine, and give each one owner.
- [ ] Find every rule the code relies on but never checks, and check it or write it down.
- [ ] Draw what imports what, and mark every loop.
- [ ] Give every file a destination in `packages/README.md`, and measure the starting numbers.

**Waits on you.** Decision 47 (whether the final host is one Rust process), since it decides some destinations.

**Done when.** `context/reports/10.1a.md` exists with all seven sections. A script in the report, run once, prints every file in `host-old/src` with its destination from `packages/README.md` and prints none without one. `bun test` passes in `host-old` with the same number of tests as before, less the tests of deleted dead code, each listed by name in the report.

#### 10.1b The move: `host-old/` is gone

**What it is.** Every file moves to its destination, from the bottom up, one move per commit, and nothing changes in what the code does.

**Size.** large

**Read first.** `packages/README.md` · `context/reports/10.1a.md`

**Finished shape.**

Exists after this step:
- Each file of `host-old/src` at its destination in `packages/*/src` or `host/src`, with its tests beside it in the package's `tests/`, and its header's `Today:` line removed and its `Was:` and `Spec:` lines kept. Source: `packages/README.md`, the write-up lines.
- `host-old/tests/rules.test.ts` moved to `packages/spec/tests/` or `host/tests/`, still checking rules 1, 3 and 5 of `packages/README.md`.
- One commit per move, each with every test passing and the same number of tests.

Gone after this step:
- `host-old/` and every reference to it: in `package.json` workspaces, `bun.lock`, the write-ups' `Today:` lines, and the docs.

**Spikes.** None; 10.1a's map is the plan.

**Do.**
- [ ] Move, then change, never both in one commit.
- [ ] Move from the bottom up: `kernel`'s users first, `host` last.
- [ ] Tests move with their code.
- [ ] One commit per move, with every test passing and the same count.
- [ ] Every file keeps its header saying where it came from and which spec page it answers.

**Waits on you.** Nothing.

**Done when.** `test ! -d host-old` passes. `grep -rln "host-old" package.json bun.lock packages host docs --exclude-dir=node_modules` prints nothing. (The plan and the history keep the name, as history.) `bun test` at the root passes with at least 10.1a's count, in no more than 10.1a's time.

#### 10.1c The shape that holds afterwards: a new variant is one file and one line

**What it is.** The code after the move keeps the rules that make it easy to grow: one file per variant, no branching on a variant's name outside its file, packages that don't import each other, and sums with no storage or clock.

**Size.** medium

**Read first.** `packages/README.md` rules 3 and 5 · `docs/modes/overview.mdx#adding-a-mode` · `docs/reference/laws/kill-switch.mdx#the-registry` · `docs/reference/laws/schema.mdx`

**Finished shape.**

Exists after this step:
- A test, `packages/spec/tests/variants.test.ts`, listing each kind of variant (a mode, a thread, a kill reason, an agent, a block, a journal entry type, a database step) with its folder and its registry list, and failing when a variant's name appears in code outside its own file and its registry line. Source: `modes/overview.mdx#adding-a-mode` ("One file in `modes/`, and one entry in the registry"); `kill-switch.mdx#the-registry` ("Every reason is declared once, in one table").
- `packages/modes/` as its own package, sitting under `sandbox` and `tradespace` as `kernel` does, so they may import it; `packages/README.md`'s tree and rule 3 say so. Source: `modes/overview.mdx#adding-a-mode`; `packages/README.md` rule 3.
- `rules.test.ts` rule 3 passing with `modes` beside `kernel`.
- Sums as plain functions in `packages/kernel/src/` or `packages/modes/`, with no database, no clock and no storage, and a test that imports them with no host. Source: `modes/overview.mdx#adding-a-mode` step "Add its money" ("Its sums in the plain functions a test and a paper orb share").
- Database steps as one file each in `host/src/infrastructure/database/migrations/`, run in order at boot. Source: `packages/README.md` rule 2. Today they are one file, `host-old/src/infrastructure/migrations.ts` (614 lines).

Gone after this step:
- `host-old/src/infrastructure/migrations.ts` as one file (if 10.1b hasn't split it already).

**Spikes.**
1. *Does a new mode really touch only its own file and one list?* Add a trial mode `trial` copied from `spot`, and `git diff --stat`. Decides: each file outside the mode's own that had to change is a fault fixed here.

**Do.**
- [ ] Run the spike, and fix each file it touched beyond the two.
- [ ] The variants test.
- [ ] Modes in their own package.
- [ ] Sums as plain functions, and their host-free test.
- [ ] Database steps as one file each.
- [ ] Packages never import each other: `rules.test.ts` rule 3 passes with `modes` added.

**Waits on you.** Nothing.

**Done when.** `bun test packages/spec/tests/variants.test.ts` passes. The trial mode's `git diff --stat` shows two files, and is reverted.

#### 10.1d Known faults fixed on the way

**What it is.** Six things already known to be wrong or loose, fixed while the code moves.

**Size.** medium

**Read first.** `docs/reference/laws/kill-switch.mdx` (rule 8 and the registry's last row) · `docs/reference/glossary.mdx`, "Retired words" · `docs/reference/threads/conformance.mdx`

**Finished shape.**

Exists after this step:
- `reflex.ts` gone, so the word means the retired word only, and "engine" means only "the venue a test trades against". Source: `glossary.mdx`, "engine" and "Retired words" ("reflex: the composer, once built").
- Each of the two tables with two owners given one, named in its write-up's `Owns` line. Source: `packages/README.md` rule 1.
- The host stopping raises a `reduce` kill on the tradespace, lifted at the next boot, as the registry says. Source: `kill-switch.mdx`, the registry's last row, and rule 8. Today it is not raised (`host-old/src/trading/kills.ts:23`).
- A per-check time limit for `agx test`, measured on the 2.5 MB `exchangeInfo` open. Source: `conformance.mdx` rule 6, which gives 8 seconds and `--check-ms`; the number there and in the code changes if the measurement says so.
- Each type cast counted by 10.1a replaced by a parse or a type, or written down with why it stays.

Gone after this step:
- Support for old JavaScript blocks in `packages/sandbox/src/blocks/` (6.10a already removed `host-old/src/reflex/blocks.ts`), since no stored data needs it.
- The readers that upgrade old stored rows, once no stored data needs them.
- `host-old/src/reflex/reflex.ts` under that name.
- "Two owners, type casts, stored JavaScript blocks, the host stopping as a kill, the misnamed `reflex.ts` and "engine"" in "Still open, and not tied to one feature".

**Spikes.**
1. *Which two tables have two owners?* Run `host-old/tests/rules.test.ts` with its allowance list emptied, and read which writes fail. Decides: the two tables named in this step.

**Do.**
- [ ] Run the spike.
- [ ] `reflex.ts` and "engine" each mean one thing.
- [ ] Give each of the two tables one owner.
- [ ] The host stopping raises its kill.
- [ ] Remove old JavaScript blocks, and the readers of old stored rows.
- [ ] Measure `agx test`'s check time, and set conformance rule 6's number from it.
- [ ] The type casts.

**Waits on you.** Nothing.

**Done when.** A test names `laws/kill-switch.8`: stop the host, boot it, and find the `kill` and `kill.lifted` entries. `grep -rn "reflex" packages host --include=*.ts` finds no file name. `bun test` passes.

#### 10.2 Fast, against numbers: each slow thing has a target it meets

**What it is.** Speed work on eight known slow things, each measured first, given a target from the measurement, and met.

**Size.** medium

**Read first.** `context/build-history.md` lines 311 and 501 · `docs/reference/threads/tools/overview.mdx` rule 9 · `docs/reference/threads/rooms/journal.mdx` (`agent.read`) · `docs/concepts/strategies.mdx#a-test`

**Finished shape.**

Exists after this step:
- `context/reports/10.2.md` with one row per item: what was measured, how, the number before, the target, the number after.
- The whole suite under its target, measured first (not measured yet).
- A year's test under its target, from 7 to 9 seconds today with 44,300 fills (`context/build-history.md:311`).
- Calls that wait on each other in a row run together where neither needs the other's answer.
- Bars parsed once.
- The pause while a large report is stored and read under its target, today about 3 seconds at 350,000 fills (`context/build-history.md:311`).
- Sandboxes that stay awake only to hear the clock put to sleep, or the measurement says why not.
- One live connection per sandbox, if the streams need it.
- The open of a large `exchangeInfo` (2.5 MB on Binance) under its target.
- The reply limit, today 64 KB (`host-old/src/agents/reads.ts:22`), set from the largest real reply seen, with tools rule 9 and the journal's `agent.read` row changed to the new number if it changes.

Gone after this step:
- "64 KB reply cap is a guess" and "Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox" in "Still open, and not tied to one feature".

**Spikes.** Each item's first job is its measurement.

**Do.**
- [ ] The whole test suite.
- [ ] A year's test.
- [ ] Calls in a row that could run together.
- [ ] Bars parsed twice.
- [ ] The pause storing and reading a large report.
- [ ] Sandboxes awake only for the clock.
- [ ] One live connection per sandbox.
- [ ] The large `exchangeInfo` open.
- [ ] The 64 KB reply limit.

**Waits on you.** Nothing.

**Done when.** Each row of `context/reports/10.2.md` has a target and an "after" number that meets it, each from a command written in the row.

---

### 11. Proof

#### 11.1a One clock and one source of chance

**What it is.** Everything in the host that reads the time, waits, or picks something at random does it through one clock and one source of random numbers, handed in when the host is put together. Live, they are the real ones. In the simulator, a seed drives both, so a run can be repeated exactly. This is how FoundationDB and TigerBeetle test: all time, chance and I/O behind ports, driven by one seed.

**Size.** large

**Read first.** `packages/kernel/src/clock.ts` (its write-up names this step) · `docs/reference/composer/runtime.mdx`, rule 10 ("The clock is a room") · `docs/reference/laws/permutations.mdx#crash-points` · `packages/README.md`, rule 3 (ports)

**Finished shape.**

Exists after this step:
- `Clock` in `packages/kernel/src/clock.ts`: `now()`, `sleep(ms, signal)`, `every(ms, fn)`, and nothing else. Spec: `docs/project/state-machine-checks.mdx#the-simulator`, rule 1.
- `Chance` in `packages/kernel/src/chance.ts`: `bytes(n)` and `int(n)`, used for ids, the bus's message ids (today `crypto.randomUUID` in `host-old/src/infrastructure/bus.ts:156`, `:214`) and backoff jitter. Secrets and tokens keep the system's random source and are named as the only exceptions, since a predictable key is a weak key. Spec: the same section, rule 2.
- The queue behind a port: `host/src/infrastructure/queue.ts` keeps bunqueue live, and has a second implementation over the clock for the simulator, with the same at-least-once delivery. Spec: rule 3.
- A test that fails when any source file under `host/` or `packages/`, tests aside, other than `kernel/src/clock.ts` and `kernel/src/chance.ts` calls `Date.now`, `setTimeout`, `setInterval`, `performance.now`, `Math.random` or `crypto.randomUUID`. Spec: rule 4.

Gone after this step:
- About 90 direct calls to `Date.now()` and 19 timers, races and timeouts in today's code (counted in `host-old/src` on 2026-11-12; by now they sit under `host/` and `packages/`).
- `startClock`'s own `setInterval` (`host-old/src/infrastructure/clock.ts`, by then in `host/`), which runs on `Clock.every`.

**Spikes.**
1. *Can a thread's sandbox run on the pretend clock?* Workerd keeps its own time and advances it only around I/O. Start `paper-net` under workerd and see whether its `Date.now()` can be set from outside. If it can't, the simulator runs threads in the host's own process against the kit (`agentix:thread`, from 6.2b), with sim bindings, and workerd itself is tested by `agx test` and the sandbox tests as today. Expect "can't".
2. *Does bunqueue fire anything on its own timers?* Read `bunqueue/client` for `setTimeout` and `setInterval`. Decides how the second queue implementation is built: if bunqueue uses its own timers, the second one replaces its scheduling over `Clock`; if not, it wraps bunqueue with `Clock` driving its retries.

**Do.**
- [ ] Run both spikes; record the answers.
- [ ] `Clock` and `Chance` in `kernel`, with tests that a pretend clock moves only when told and a seeded `Chance` repeats.
- [ ] Hand both in when the host is put together (`host/src/composition`), and move every call site to them.
- [ ] The queue's second implementation.
- [ ] The test that refuses a direct call anywhere else.

**Waits on you.** Nothing.

**Done when.**
- `bun test packages/kernel` passes, including the repeat tests.
- The test that refuses direct calls passes, and `rg -n "Date\.now\(|setTimeout\(|setInterval\(|performance\.now\(|Math\.random\(|randomUUID\(" host packages --glob '!packages/kernel/src/clock.ts' --glob '!packages/kernel/src/chance.ts' --glob '!**/node_modules/**' --glob '!**/tests/**'` prints only the secrets and token lines it names.
- The whole suite passes with the real clock, as many tests as before.

---

#### 11.1b The pretend world

**What it is.** Everything outside the host, made up from one seed: venues that fill, fill in part, reject, lose replies, rest stops and drift; market data that arrives late or with gaps; a scout that answers yes, no, late, in the wrong shape or not at all; and the host itself crashing at any point and booting again on the same database.

**Size.** large

**Read first.** `docs/concepts/failures.mdx` · `docs/reference/laws/state-machine.mdx#failures-mapped-to-moves` · `docs/reference/laws/permutations.mdx#crash-points` · `docs/reference/threads/paper-venue.mdx#statements-and-drills` · `host-old/tests/fixtures/fault-threads/` (by then under `host/tests/fixtures/`)

**Finished shape.**

Exists after this step:
- `host/sim/world.ts`: one seed, one `Chance`, one pretend `Clock`, and a schedule of events, each taken in time order. Spec: `state-machine-checks.mdx#the-simulator`, rule 5.
- `host/sim/venue.ts`: a pretend venue written against the kit, with the paper venue's fill functions (today `host-old/src/threads/kit/fill.js`, by then beside the kit) for prices, and the venue's faults chosen by the seed: a lost reply, a garbage reply, a hang, a rate limit, a rejection, a partial fill, a stop firing while the host is down, a balance changed with no action, a fill that doesn't match its action. Spec: rule 6.
- Every row of `state-machine.mdx#failures-mapped-to-moves` made by the part of the world it belongs to: the venue's rows by the pretend venue, late or missing data by the world's schedule, the scout's rows by the pretend scout, and crashes by crash and boot. The step's report lists each row with what makes it.
- `host/sim/scout.ts`: a pretend model behind the AI SDK's model interface (decision 29), answering by the seed. Spec: rule 7.
- Crash and boot: at a point chosen by the seed, the host is dropped with no cleanup, and a new host boots on the same database file, as `permutations.mdx#crash-points` asks. Spec: rule 8.
- `bun run sim --seed <n>` runs one seed and prints its trace; the same seed prints the same trace. Spec: rule 9.

Gone after this step:
- Nothing in code. The fault threads in `host/tests/fixtures/fault-threads/` stay for the tests that use them; the pretend venue takes their faults as its list, and the step's report says which fault thread each one came from.

**Spikes.**
1. *Can a host be dropped and booted again inside one process without a leftover timer or worker firing?* With 11.1a's clock, drop a host mid-cycle and boot another on the same file, 1,000 times. Zero callbacks from the dropped host: crash and boot stay in one process. Any: each seed's crash runs the host in a child process, which is slower, and the step records how much.

**Do.**
- [ ] Run the spike; record the count.
- [ ] `world.ts`: the seed, the clock, the schedule.
- [ ] `venue.ts`, with every fault in the failures table.
- [ ] `scout.ts`.
- [ ] Crash and boot at a point chosen by the seed.
- [ ] `bun run sim --seed`.

**Waits on you.** Nothing.

**Done when.**
- `bun run sim --seed 1 > a.txt && bun run sim --seed 1 > b.txt && cmp a.txt b.txt` succeeds.
- Across `bun run sim --seeds 100`, every fault in the failures table happens at least once, and the run prints the count of each.

---

#### 11.1c Thousands of seeds, and the rules held

**What it is.** After every step of every seed, the simulator checks each rule of what must always be true, on the database and the pretend venue together. Once the faults stop, every mission and action must settle. A seed that breaks a rule is printed, and running it again shows the same break.

**Size.** large

**Read first.** `docs/reference/laws/state-machine.mdx#what-must-always-be-true` (as 6.1d rewrites it) · `docs/project/state-machine-checks.mdx#method` · `docs/reference/laws/permutations.mdx#properties-of-the-whole`

**Finished shape.**

Exists after this step:
- `host/sim/rules.ts`: one function per rule of `state-machine.mdx#what-must-always-be-true`, S1 to S13 as 6.1d leaves them (S5 among them withdrawn), each reading the database and the pretend venue, run after every step. Spec: `state-machine-checks.mdx#the-simulator`, rule 10.
- The quiet period, borrowed from TigerBeetle: after the seed's faults stop, the world runs for 30 simulated minutes, and L1 to L3 must hold by its end: every mission, action and ask settled, no hung thread holding the door, no `reduce` kill keeping an open mission from closing. Spec: rule 11.
- `bun run sim --seeds <n>`: runs seeds in parallel workers, prints each failing seed with the rule it broke, and exits non-zero on any. Spec: rule 12.
- The proof that it can fail: with each rule's enforcing code taken out one at a time (commit before send, `composer/runtime.7`; ask by id and never resend, `laws/door.20`; a close never sells more than held, `laws/door.13`; and each S rule's guard), `bun run sim --seeds 2000` must find a failing seed. A rule nothing catches without its code hasn't proved the simulator can see it. This is the method already used for the model (`state-machine-checks.mdx#method`, item 2). Spec: rule 13.
- A night run: `bun run sim --seeds 100000`, its result written to `context/sim/results.md` like `context/state-model/results.md`.

Gone after this step: Nothing. The executable model in `context/state-model/` stays: it walks every state of a small design, and the simulator samples the real code. Each finds what the other can't.

**Spikes.**
1. *How long is one seed?* Run 100 seeds of one simulated day each, on one-minute bars, with one deployment on two orbs. If 2,000 seeds fit in 10 minutes on this machine with its cores, the done check is 2,000 seeds. If not, the simulated day shortens until it fits, and the step records the length.

**Do.**
- [ ] Run the spike; record the time per seed.
- [ ] One function per S rule, run after every step.
- [ ] The quiet period and L1 to L3.
- [ ] `bun run sim --seeds`, in parallel workers, printing failing seeds.
- [ ] Take out each listed rule's code in turn and show a seed finds it; record which seed.
- [ ] Fix every real break found, each with the seed as its test.
- [ ] The night run and its results file.

**Waits on you.** Nothing.

**Done when.**
- `bun run sim --seeds 2000` passes in under 10 minutes on this machine.
- `bun test host/tests/sim-mutations.test.ts` passes: for each rule taken out, a recorded seed fails.
- `context/sim/results.md` shows the night run with no failing seed.

---

#### 11.2 The decision on Effect

**What it is.** Effect is a TypeScript library for work that waits: timeouts, retries, cancelling, cleaning up, and a clock that tests can drive. This step decides, from what the simulator found, whether the host uses it, and writes the decision down with its numbers. It decides nothing about the composer, which is Rust, or the money sums, which are plain functions.

**Size.** medium

**Read first.** `context/sim/results.md` and 11.1a to 11.1c's reports · `packages/kernel/src/clock.ts`, `single-flight.ts`, `once.ts` · `context/build-plan.md`, decision 29 · `docs/project/decisions.mdx`

**Finished shape.**

Exists after this step:
- A decision row in the plan's decisions table and a row in `docs/project/decisions.mdx`, saying yes or no, the numbers it rests on, and what would change it. Spec: `docs/project/decisions.mdx` (a new lettered row).
- If yes: step 12.6 in phase 12, which moves the host's waiting edges to Effect, one unit per commit, with its finished shape, and its row in the phase table. If no: the kernel's `Clock`, `singleFlight` and `once`, plus one `withDeadline(ms, signal, work)` helper, are named as the host's way to wait, in `packages/README.md`.

Gone after this step: Nothing in the product. A throwaway branch for the trial is deleted.

**What decides it.** Sort every break 11.1a to 11.1c found into one of four kinds, and count them:
1. a wait or timer that didn't go through the clock;
2. work left running after a stop, a kill or a crash (an orphan);
3. a timeout or retry written by hand with rules that differ from another one;
4. cleanup missed when something failed.

Effect answers those four kinds directly: its `Clock` and `TestClock`, its fibres that are cancelled with their parent, `Schedule` for retries, and `Scope` for cleanup. If those kinds are at least a third of all breaks, or a fix to one of them took more than one place in the code, the trial below runs. If they are fewer, the answer is no, since the kernel's pieces already cover what remains.

**Interaction with decision 29.** Decision 29 drops Mastra and calls models through the AI SDK. Effect has its own model library, `@effect/ai`. This step keeps the AI SDK either way: the scout's harness is one loop around one call, and it waits through the kernel's `withDeadline` or Effect's timeout equally well. Replacing the AI SDK would be a new decision, not part of this one.

**Spikes.** None separate: the trial is the measurement.

**Do.**
- [ ] Count the four kinds from 11.1a to 11.1c's breaks; write the table into this step's report.
- [ ] If the count calls for it, the trial: on a throwaway branch, move one unit to Effect, the door's send and its asking about an `unknown` action, with its timeout and retry. Record its lines before and after, its tests passing, and `bun run sim --seeds 2000` passing.
- [ ] Write the decision, with the counts, the trial's numbers if it ran, and what would change it.
- [ ] If yes, write the phase 12 step. If no, add `withDeadline` to `kernel` and name the four pieces in `packages/README.md`.

**Waits on you.** The decision itself is yours; this step brings it to you with the numbers.

**Done when.**
- The plan's decisions table has the row, with the four counts and the trial's numbers or "the trial didn't run, because …".
- `docs/project/decisions.mdx` has the new lettered row.
- If yes: step 12.6 exists in this file with all eight parts. If no: `bun test packages/kernel` passes with `withDeadline`'s tests, and `packages/README.md` names the four pieces.

---

#### 11.3 The first two tutorials, run from a clean checkout

**What it is.** The two lessons on [the tutorials page](../docs/tutorials/overview.mdx), written once there is a composer, a scout and an app to follow them in. A tutorial is a proof too: a newcomer follows it from nothing, and it either ends with something running or the product has a gap.

**Size.** medium

**Read first.** `docs/tutorials/overview.mdx` · `docs/reference/threads/rooms/overview.mdx` ("Example") · `docs/reference/threads/conformance.mdx` · `docs/concepts/strategies.mdx` · `docs/reference/composer/strategy-file.mdx`

**Finished shape.**

Exists after this step:
- `docs/tutorials/build-your-first-thread.mdx`: the weather thread of rooms "Example", built, run under `agx test`, installed in a paper sector, its room seen in the app and read by a scout.
- `docs/tutorials/write-your-first-strategy.mdx`: a strategy that buys a breakout on a paper orb with a stop, tested over the past, deployed on paper, and its first mission followed in the app to closed.
- Both listed under Tutorials in `docs/docs.json`, and their rows on the tutorials page marked written.

Gone after this step: "not written" in the two rows, which now say "written".

**Spikes.** None.

**Do.**
- [ ] Write each tutorial from what the product does, not from the spec.
- [ ] Run each by hand from a clean checkout, on a machine with no data folder, and fix the product, not the lesson, where it breaks. A break too big for this step becomes a step of its own, named in the report, which the manager plans.

**Waits on you.** Nothing.

**Done when.** `test -f docs/tutorials/build-your-first-thread.mdx && test -f docs/tutorials/write-your-first-strategy.mdx` passes; `grep -c "tutorials/" docs/docs.json` counts both; `grep -c "not written" docs/tutorials/overview.mdx` finds neither row; and the step's report says, for each tutorial, that it was followed start to finish from a clean checkout, how long it took and what broke.

---

### 12. Built when something needs them

No order is set inside this phase. Each waits for a need.

#### 12.1 A new mode, built end to end

**What it is.** One more portfolio mode, such as `spot::isolated` or `perp::isolated`, from its spec to a real test network.

**Size.** large

**Read first.** `docs/modes/overview.mdx#adding-a-mode` · `docs/reference/modes/mode-spec.mdx` · the mode's page in `docs/reference/modes/<mode>/overview.mdx` · `docs/reference/laws/reconciliation.mdx#where-the-money-came-from` · `docs/reference/laws/kill-switch.mdx`

**Finished shape.**

Exists after this step:
- The mode's page with its nine items filled from a real venue, and its order as a section with a page per order type. Source: `mode-spec.mdx`, "The nine items"; `spot/overview.mdx#the-order` as the pattern.
- `packages/modes/src/<mode>.ts` and one registry line: its list, settings, order schema, the answers in "What the host asks a mode", what a limit measures, and its test part or `test: null`. Source: `modes/overview.mdx#adding-a-mode`; `mode-spec.mdx`, "What the host asks a mode".
- A thread that trades it, passing `agx test` and then a real test network.
- If the mode borrows, the `loan:<coin>` account and the borrowed source, read from the statement, with the venue's margin numbers shown as it says them. Source: `reconciliation.mdx`, "Where the money came from"; rules 7 and 8.
- Before `stake`: the kill switch's answer for a position that can't close at once. Source: `stake/overview.mdx` rule 2.

Gone after this step:
- "spec" in the mode's row on `modes/overview.mdx`, replaced by "built".

**Spikes.** *Does the venue's own order form fit the mode's schema with no field left over?* place each order type by hand on the venue's test network. Decides: the schema's fields.

**Do.**
- [ ] Finish the mode's spec from a real venue.
- [ ] Its order and its order types.
- [ ] Its file, its money sums, its test part or `test: null`.
- [ ] A running thread, `agx test`, then a real test network.
- [ ] If it borrows: the `loan:<coin>` account, the borrowed source, and the venue's margin numbers from the statement.
- [ ] For `stake`: the kill's answer for a lock.

**Waits on you.** Which mode, when the need comes. Decision 49 is settled: an orb has no `funding` setting.

**Done when.** The mode's row on `docs/modes/overview.mdx` says built, the test that holds that table and the registry to one list passes, and `git diff --stat` for the mode touches only what "Adding a mode" lists. Its thread passes `agx test`, and the test-network run is in the step's report. If it borrows, a statement test finds the `loan:` rows, and a loan never shows as profit.

#### 12.3a The first chain thread: a wallet that signs only what the door admitted, and moves money only where you allowed

**What it is.** Trading on a blockchain: the wallet, signing, and moving money out to places you allowed, or between your own orbs.

**Size.** large

**Read first.** `docs/reference/threads/bindings/wallet.mdx` · `docs/reference/threads/capabilities/sign.mdx` · `docs/reference/threads/capabilities/transfer.mdx` · `docs/reference/threads/tools/transfer.mdx` · `docs/reference/laws/door.mdx` rule 12 · `docs/reference/laws/reconciliation.mdx#where-the-money-came-from` · `docs/modes/on-chain.mdx`

**Finished shape.**

Exists after this step:
- The wallet: keys in the operating system's keychain, signing only an action the door admitted, keeping each account's nonce, and journaling each signature. Source: `wallet.mdx` rules 1 to 5; `door.mdx` rule 12.
- The list of allowed destinations, with its waiting period for a new address, and the size under which the wallet signs without asking you. Source: `wallet.mdx`, steps "The wallet checks the limits" (a new address waits 24 hours) and "The user approves" (a size you set; with none, every signature waits for you).
- Moving money out through the door's `transfer`, only to an allowed destination. Source: `tools/transfer.mdx` rules 1 to 8.
- A transfer between two of your orbs posted on both, against `transfer`, each side naming the transfer's id, so it is moved money and not a deposit or a withdrawal. Source: `reconciliation.mdx`, "Where the money came from".

Gone after this step:
- "the wallet, transfers" in the "Still open" row on wei, the wallet, transfers and bridges.
- The "Settled, not built" notes on `wallet.mdx`, `capabilities/sign.mdx`, `capabilities/transfer.mdx` and `tools/transfer.mdx`, which change to "built".

**Spikes.**
1. *Does a simulation of the payload (for example `eth_simulateV1` or a fork) give the balance changes the wallet must compare, on a public test network?* Simulate one USDC transfer on Sepolia. Decides: the simulator the wallet uses.

**Do.**
- [ ] The spike.
- [ ] The wallet, its keychain, its nonce, its checks.
- [ ] Allowed destinations, the waiting period, the size that needs you.
- [ ] Moving money out through the door.
- [ ] A transfer between your orbs, posted on both.

**Waits on you.** Decision 25 (who may move money between orbs).

**Done when.** Tests name `threads/bindings/wallet.1` to `.5` and `threads/tools/transfer.1` to `.8`: a transfer to an address added an hour ago is refused for its waiting period; one above your size waits for you; a transfer between two paper orbs posts `transfer` on both, naming one id, and neither orb's contributed money changes.

#### 12.3b Money in formulas, large enough for wei

**What it is.** A formula can hold an amount in the smallest unit of ether, so a mode whose amounts are that small can be traded.

**Size.** medium

**Read first.** `docs/reference/composer/cel.mdx`, "Money too big for a number" · `docs/project/roadmap.mdx`, "Open" item 3

**Finished shape.**

Exists after this step:
- A money type in formulas, built as `cel.mdx`'s section "Money too big for a number" says.

Gone after this step:
- The error `money_too_large` for an amount a formula couldn't hold, and the section's "Not built" note.
- "Wei in expressions" in "Still open", and the roadmap's "Open" item 3.

**Spikes.**
1. *Does the `cel` crate let a custom type carry exact arithmetic through `+`, `-` and comparisons?* Add a type wrapping a 256-bit integer and run the cases. Decides: a custom type, or amounts as decimal strings with the five list functions taught to read them.

**Do.**
- [ ] The spike.
- [ ] The money type, with its case file.

**Waits on you.** Nothing.

**Done when.** A case file runs a formula that adds `1000000000000000000` wei to itself and compares it exactly, with no `money_too_large`.

#### 12.4a A `together` group: positions on two orbs that open and close as one

**What it is.** A group whose trades on different orbs open and close as one, such as an arbitrage, with a spec for the case where one side fills and the other doesn't.

**Size.** large

**Read first.** `docs/modes/assets.mdx` · `docs/concepts/strategies.mdx#lanes` · `docs/reference/composer/groups/all.mdx` · `docs/reference/laws/door.mdx`

**Finished shape.**

Exists after this step:
- `docs/reference/composer/groups/together.mdx`, written first, saying what happens when one side fills and the other doesn't: the filled side is closed through the door at market, and the mission journals both. Source: `roadmap.mdx`, "Open" item 7.
- `packages/composer/src/group/together.rs`, one new file. Source: the plan's "Where the files go" ("a new block is one new file").

Gone after this step: "`together` is a group of its own, not built" in `docs/modes/assets.mdx`, `docs/concepts/strategies.mdx` ("A group that opens and closes together across lanes") and the two `together` rows of `docs/reference/threads/assets.mdx`.

**Spikes.** *On two testnets, how far apart in time do two market orders sent at once fill?* Decides: the deadline the group waits for the second side.

**Do.**
- [ ] Write `together.mdx` and have it approved.
- [ ] The group, and a case file for one side filling alone.

**Waits on you.** Approving `together.mdx`.

**Done when.** A case file holds one side filling and the other refused, and expects the filled side closed.

#### 12.4b Blocks for ladders, and for adding to a position in steps

**What it is.** Blocks that place several orders at stepped prices, and that add to a held position in steps.

**Size.** medium

**Read first.** `docs/reference/composer/blocks/overview.mdx` · `docs/reference/composer/blocks/order.mdx`

**Finished shape.** A spec page per new block under `docs/reference/composer/blocks/`, and one file per block in `packages/composer/src/block/`. Nothing else moves. Source: `blocks/overview.mdx`; the plan's "Where the files go".

**Spikes.** None.

**Do.**
- [ ] Write the two block pages, and have them approved.
- [ ] Build each as one file, with its case files.

**Waits on you.** Approving the two block pages.

**Done when.** Each new page's rules are named by a passing case.

#### 12.4c Notifications outside the app

**What it is.** What needs you reaches you when the app is closed.

**Size.** medium

**Read first.** `docs/project/roadmap.mdx#after-that` · `docs/reference/app/screens.mdx` (issues)

**Finished shape.** A spec page, `docs/reference/app/notifications.mdx`, saying what sends a notification (an issue opening and a block asking you, as decision 37 has it), by which channel, and that a notification never carries a secret or an approval. `packages/tradespace/src/activity/notifications.ts` built behind it. Source: the header comment of `packages/tradespace/src/activity/notifications.ts`, which names `roadmap.mdx#after-that`.

**Spikes.** None.

**Do.**
- [ ] Write `notifications.mdx`, and have it approved.
- [ ] Build `notifications.ts`, with its test.

**Waits on you.** Decision 37 (which notifications exist), and approving the page.

**Done when.** A test opens an issue and finds one notification sent, with no amount and no link that approves anything.

#### 12.5 A model reviews each thread's code before it is installed

**What it is.** Before a thread reaches the store, and on every update, a model reads its code and adds what it finds to the scan's report. The scan informs you, and you still decide.

**Size.** large

**Read first.** `docs/reference/threads/trust.mdx` · `docs/concepts/trust-and-panels.mdx` · `docs/reference/threads/bindings/secrets.mdx` (its note) · `docs/reference/threads/hosts.mdx`

**Finished shape.**

Exists after this step:
- Three answers written into `trust.mdx` first: when it runs (on every new release hash, before the trust prompt), what happens when it is wrong (it only adds findings; it never passes or fails a release by itself, and the report says what it can't see), and who runs it (the store, with your machine as a fallback using your model). Source: `trust.mdx`, "Scan" step ("The report says what it didn't check"); the three answers are this step's proposal to you.
- The review's findings in the scan report, shown on the install screen (9.2d).

- "A thread that can read a key can send it anywhere" in "Still open" stays, now with the review as its watch.

Gone after this step: the sentence that a model review of threads is build plan 12.5, in `secrets.mdx`'s note and in `concepts/capabilities.mdx`.

**Spikes.** *Does a model find a key being sent to an undeclared address, hidden behind string building that the pattern checks miss?* three planted threads. Decides: whether the review earns its cost.

**Do.**
- [ ] Write the three answers into `trust.mdx`, and have them approved.
- [ ] The review, added to the scan's report.
- [ ] The three planted threads as tests.

**Waits on you.** Approving the three answers in `trust.mdx`.

**Done when.** The three planted threads each get a finding naming the line that sends the key.

---

### 13. Panels, last by your choice

A panel is a small screen a thread adds to the app. [The plan](../docs/project/thread-ui-plan.mdx) has the detail. **U0** is the hostile-panel run of 2026-11-06 that the plan describes ("Tested"): 78 attacks in Chrome and Firefox, with a throwaway check and runtime, written up in `context/thread-ui-research.md`.

#### 13.1 One checked panel drawn by Blitz inside a GPUI window, with a real click

**What it is.** The first spike of the phase: can a native window draw a checked panel with Blitz, take a real click to the same `logic.wasm`, and send the same messages as the web.

**Size.** large

**Read first.** `docs/project/thread-ui-plan.mdx` ("In GPUI", "What we don't know yet", "Order of work") · `docs/reference/threads/panels.mdx` rules 5 and 6

**Finished shape.**

Exists after this step:
- A scratch Rust program in `spikes/13.1/` at the repository's root, deleted once the report is written, that opens a GPUI window, draws one panel from the fixture set with Blitz without `blitz-net`, and forwards a real click to `logic.wasm` run by `wasmi` or `wasmtime`. Source: `thread-ui-plan.mdx`, "The shape" table (GPUI column).
- `context/reports/13.1.md` with: whether it works; the layout time of the fixture panel at the limits; whether slow layout can be interrupted; what a crash in Blitz does to the window; and the fallback chosen if it fails. Source: `thread-ui-plan.mdx`, "What we don't know yet" rows 1 and 2; "Freeze the app" last row ("13.1 measures it").

Gone after this step: rows 1 and 2 of "What we don't know yet" answered.

**Spikes.**
1. *Do Blitz and GPUI work together with real input, at an acceptable cost?* The program above, with one click and one typed number, timed. Decides: if not, paint Blitz to an image for GPUI's `paint_image`; failing that, translate the allowed tags into GPUI elements (`thread-ui-plan.mdx`, "What we don't know yet", the row on Blitz and GPUI).
2. *Can slow layout in Blitz be interrupted?* Draw the slowest panel the check allows and try to stop layout after 50 ms. Decides: if not, Blitz gets its own process (`thread-ui-plan.mdx`, "What we don't know yet", the row on interrupting layout).
3. *Do the web runtime and the Rust runtime give the same messages for the same fixture?* Run the fixture set's messages through both and compare outputs byte for byte. Decides: where outputs differ, the runtime that disagrees with the fixture is fixed, and the difference is written in the report (`thread-ui-plan.mdx`, "In GPUI", last row).

**Do.**
- [ ] The fixture set first: `packages/spec/cases/panels/fixtures.json`, one panel's messages in and the messages out it must give, the contract both runtimes are held to.
- [ ] The scratch program, with one panel and its `logic.wasm`.
- [ ] Each spike, with its number in the report.
- [ ] The fallback chosen, if one is needed.

**Waits on you.** Nothing; 13.1 needs nothing (`thread-ui-plan.mdx`, "Order of work").

**Done when.** `context/reports/13.1.md` says "works" with the measured numbers, or names the fallback chosen. The fixture comparison prints no difference.

#### 13.2 One panel shows live prices on an orb's page, with no logic

**What it is.** The host checks a release's `ui/`, serves the panel under its policy, and the app shows `paper-dex`'s order book panel on the orb's page, listening to its room through the bridge.

**Size.** large

**Read first.** `docs/reference/threads/panels.mdx` · `docs/project/thread-ui-plan.mdx` ("What a panel may contain", "The frame on the web", "How the frame is hosted", "Permutations", "What has to change first") · `docs/reference/threads/manifest.mdx` (the `ui` row) · `docs/reference/threads/tools/overview.mdx`

**Finished shape.**

Exists after this step:
- The panel check in the host, on `ui/` at release and again when served, refusing anything not on the allow-list, and writing the panel back out from its parsed form. Source: `panels.mdx` rules 1 to 3; `thread-ui-plan.mdx`, "What a panel may contain". Code: `packages/sandbox/src/registry/scan.ts` (destination of today's scan) and a new `packages/sandbox/src/panels/check.ts`.
- `ui` in the manifest as `{ panels: [{ id, slot, size, file, logic, rooms, tools }] }`, with `entry` gone. Source: `manifest.mdx`, the `ui` row; `thread-ui-plan.mdx`, "What has to change first".
- `host/src/api/panels.ts` serving each panel under the policy of "The frame on the web", from the host name decision 21 picks, and one bridge route per ask, taking the attachment id and nothing else. Source: `panels.mdx` rules 4 and 6; `thread-ui-plan.mdx`, "What has to change first" ("one route per ask"). The routes are panels rule 10.
- The app's frame for the `orb` slot on the orb's page (9.2d), with the one hashed script, passing theme tokens and the slot size, and `frame-src` set to the panel host. Source: `panels.mdx` rules 4 and 7.
- `threads/paper-dex/ui/` with an order book panel and no logic.
- The permutation tables "Slot against orb state" and "Ask against state" as rows on `docs/reference/laws/permutations.mdx`, each with a test. Source: `thread-ui-plan.mdx`, "Permutations".

Gone after this step: `host/src/api/panels.ts`'s `export {}` stub; "The panel choices in decision 21" in "Still open".

**Spikes.**
1. *Does U0's throwaway check, moved into the host, still refuse all 78 attacks?* Run U0's attack set from `context/thread-ui-research.md` against the host's check. Decides: any that passes is fixed before anything is served.

**Do.**
- [ ] Run the spike.
- [ ] The check in the host, at release and when served.
- [ ] The manifest's `ui` shape.
- [ ] Serving panels under the policy, and the bridge's `call` and `subscribe` routes.
- [ ] The frame and the hashed script in the app.
- [ ] The `paper-dex` order book panel.
- [ ] The two permutation tables, as tests.

**Waits on you.** Decision 21 (J, a host name per panel; K, WebKit; and C to I).

**Done when.** A test names `threads/panels.6`: the panel hears the order book room, and a `call` naming another orb is refused. The 78 attacks all fail against the host's check. A release whose `ui` is in the old shape is refused; each panel page loads its one hashed script; the app's pages carry `frame-src` naming the panel host; the two permutation tables pass.

#### 13.3 A thread's dashboard cards, in three sizes, beside the app's own

**What it is.** The `dashboard` slot: a thread's panel as a card in `sm`, `md` or `lg`, placed beside the app's own cards.

**Size.** medium

**Read first.** `docs/reference/threads/panels.mdx` ("Slots") · `docs/project/thread-ui-plan.mdx` ("Where things stand": the widget registry)

**Finished shape.**

Exists after this step:
- The dashboard's card registry, holding `native` and `thread` cards, as the old app's did. Source: `thread-ui-plan.mdx`, "Where things stand". Was: `agentix-retarded/app/src/components/organisms/dashboard-canvas.tsx`, `widget-picker.tsx`.
- A thread card drawn in its declared size, shown as waiting while its orb is `created`, and hidden when it is `archived`. Source: `thread-ui-plan.mdx`, "Permutations", "Slot against orb state", `dashboard` row.

Gone after this step: nothing.

**Spikes.** None.

**Do.**
- [ ] The card registry, with native and thread cards.
- [ ] Thread cards in three sizes, with their orb-state rows.

**Waits on you.** Nothing.

**Done when.** A test puts a `paper-dex` card in each size beside a native card, and the `dashboard` row of "Slot against orb state" passes for all three orb states.

#### 13.4 Connect: a panel asks for a key, and you type it into the app's own field

**What it is.** The `connect` slot: a panel asks to connect, the app draws its own secret field outside the panel, and what you type goes to the secret store and never comes back out.

**Size.** medium

**Read first.** `docs/reference/threads/panels.mdx` rule 8 · `docs/reference/threads/bindings/secrets.mdx` · `docs/reference/laws/state-machine.mdx#orb` · `docs/project/thread-ui-plan.mdx` ("Take your keys or secrets", "What has to change first")

**Finished shape.**

Exists after this step:
- The `connect` ask, opening the app's own field outside the panel, naming the thread, writing with `PUT /orbs/:id/secrets/:name` with the app's own token only. Source: `panels.mdx` rule 8; `secrets.mdx` rule 4.
- An orb whose thread has a `connect` panel waits in `created` for you, instead of retrying, until its secret is stored. Source: `thread-ui-plan.mdx`, "What has to change first", first bullet; `state-machine.mdx`, "Orb", as 6.1d draws it.
- `secret.stored` in the journal, naming the secret and not its value. Source: `journal.mdx`, "Entry types with no mission"; `secrets.mdx` rule 3.

Gone after this step: the "Secrets" row's "the app's own field" owed by 13.4; and the "13.4" in the `binance-testnet` row of "Every feature", since its key is then typed through a `connect` panel.

**Spikes.** None; secrets are built (3.2).

**Do.**
- [ ] The `connect` ask and the app's field.
- [ ] The orb waiting for you, not retrying.
- [ ] Tests that nothing reads the value back, through REST or a panel.

**Waits on you.** Nothing.

**Done when.** A test names `threads/bindings/secrets.6` and `threads/panels.8`: after typing a key, no route, tool or panel message returns it, and the orb goes `connected`.

#### 13.5 Buttons: a Buy click only asks, and you approve on the app's screen

**What it is.** A panel's Buy becomes a trade you ask for, turned by the scout into a one-trade deployment, approved on the app's own screen before anything is sent.

**Size.** medium

**Read first.** `docs/reference/threads/panels.mdx` rule 9 · `docs/concepts/strategies.mdx#a-trade-you-ask-for` · `docs/project/thread-ui-plan.mdx` ("What a panel can ask", "Mislead you")

**Finished shape.**

Exists after this step:
- The `trade` ask: allowed only during a real click, only when the thread declares `trade`, and only with no other approval from this panel open; at most one open approval per panel and at most 60 asks a second. Source: `thread-ui-plan.mdx`, "What a panel can ask", `trade` row; "Bad logic", "Flooding asks".
- The approval screen drawn by the app over the panel, with the panel `inert` while it is open and Approve working only after half a second, showing the real values, not the panel's. Source: `thread-ui-plan.mdx`, "Mislead you".
- The click reaching the scout as a trade you ask for (built in 7.1). Source: `strategies.mdx#a-trade-you-ask-for`.

Gone after this step: nothing.

**Spikes.** None; U0 tested the approval's double click and bursts against a throwaway screen. This step reruns them against the real one.

**Do.**
- [ ] The `trade` ask with its three conditions and its limits.
- [ ] The app's approval screen over the panel, inert panel, half-second Approve.
- [ ] U0's four real-input checks against the real screen.

**Waits on you.** Nothing.

**Done when.** A test names `threads/panels.9`: a faked click sends nothing, a real click opens one approval, a double click approves nothing, and declining sends nothing to the door.

#### 13.6 A panel's own logic, in its own worker, failing alone

**What it is.** A panel's `logic.wasm` runs in its own Worker on the web, held to each limit, and a hostile module that breaks one is marked unwell without harming anything else.

**Size.** large

**Read first.** `docs/reference/threads/panels.mdx` ("Logic") · `docs/project/thread-ui-plan.mdx` ("The WebAssembly boundary", "Bad logic", "Reach other panels")

**Finished shape.**

Exists after this step:
- The web runtime for `logic.wasm`: one Worker per panel, importing only `agx.send`, with each limit from "Bad logic": 50 ms a message, 250 ms to load, 32 MB of memory declared, 2 MB in size, 256 KB a message, 60 asks a second, marked unwell when a limit breaks, and stopped after 3 crashes. Source: `thread-ui-plan.mdx`, "Bad logic"; the numbers are on `panels.mdx` already.
- The release check refusing a module with another import or a start function. Source: `thread-ui-plan.mdx`, "Bad logic", first and third rows.
- `paper-dex`'s panel showing order value as you type, through its logic.
- The "Panel against interface" permutation rows for Chrome and Firefox. Source: `thread-ui-plan.mdx`, "Permutations".

Gone after this step: "Are the starting limits sensible?" in "What we don't know yet", answered from what this step sees.

**Spikes.**
1. *Does killing a Worker after 50 ms on each message cost a panel that does real work, such as sorting 2,000 rows?* Time a sort of 2,000 rows in `logic.wasm` on a slow laptop profile. Decides: the 50 ms limit stays or changes, and the panels page's limit with it.

**Do.**
- [ ] Run the spike.
- [ ] The Worker runtime with every limit.
- [ ] The release check for imports and start functions.
- [ ] The order value panel.
- [ ] U0's hostile modules, one test each.
- [ ] The "Panel against interface" rows for Chrome and Firefox, as tests.

**Waits on you.** Nothing.

**Done when.** Each hostile module from U0 hits its limit and its panel is marked unwell, while a second panel on the same page keeps updating. Tests name the rows of `panels.mdx`'s "Logic" limits table, one each.

#### 13.7 The native app shows the same panels, unchanged

**What it is.** The GPUI app draws the same checked panels with Blitz and runs the same `logic.wasm` in Rust, and passes the same fixture tests as the web.

**Size.** large

**Read first.** `docs/project/thread-ui-plan.mdx` ("In GPUI", "Permutations") · `context/reports/13.1.md`

**Finished shape.**

Exists after this step:
- The GPUI app, showing the `orb`, `dashboard` and `connect` slots, with the Rust runtime over `blitz-dom` events and `wasmi` or `wasmtime` for logic, from the design 13.1 chose. Source: `thread-ui-plan.mdx`, "The shape" table.
- The Blitz column of "Panel against interface", passing. Source: `thread-ui-plan.mdx`, "Permutations".
- The app's own secret field and approval screen, drawn natively. Source: `panels.mdx` rules 8 and 9.

Gone after this step: nothing.

**Spikes.**
1. *Does Blitz need its own process?* If 13.1 found slow layout can't be interrupted, run Blitz in a child process and time a panel's first draw. Decides: one process, or Blitz apart.
2. *Do the Rust runtime's messages still match the fixture set for every panel, not only 13.1's one?* Run them all. Decides: nothing ships until they match.

**Do.**
- [ ] The native frame for the three slots.
- [ ] The Rust runtime, against the one fixture set.
- [ ] The native secret field and approval screen.
- [ ] The Blitz column of the permutations.

**Waits on you.** Nothing.

**Done when.** The one fixture set gives byte-identical messages on the web and in the GPUI app, and the same hostile panels and modules fail alone in both.

---

### 14. Parity with Pine Script, after the native app

**What it is.** What a trader coming from TradingView's Pine Script, v6 today, expects, and what Agentix still lacks, measured once the native app (13.7) runs. Each row becomes a step, with its finished shape, when this phase starts. By then most of it is closer than it looks, since strategies are written the AI-native way: you describe what you want, the agent builds the tree and charts it, and you read and approve. Nobody writes the JSON by hand.

**How far apart we are today.** Agentix is behind on writing and seeing a strategy, and ahead on running one with real money. Pine stops at an alert; the order, the checks, the books and the record after it are left to a webhook or a broker. That part is Agentix's.

| Pine Script has | Agentix today | The gap | What closes it |
|---|---|---|---|
| A language you type | a JSON tree you describe to the agent, which writes it with `agentix.propose` (7.2b) and `check` refuses what's broken | small once the agent writes it | the studio's agent builds a whole strategy from a description, tests it, and shows it, not only a change to one |
| `ta.*`: moving averages, RSI, ATR, Bollinger bands, crossovers, highest and lowest, pivots, VWAP and about a hundred more | none built in, by design: each is a data thread's tool (CEL rule 4) | large | an indicators thread shipped with Agentix, covering Pine's common core, about 30 functions, each `pure` so a test computes it again |
| Every value a series: `close[1]`, `ta.highest(high, 20)`, `var` state kept across bars | a connection's `latest` and `range`, and a block's `store` | medium | looking back by index on a connection, such as `sol.close[1]`, and `highest` and `lowest` over a range |
| `request.security` for another timeframe or coin | another connection to another room | none. `visible_at` rules out look-ahead by design, where Pine leaves it to the author | nothing |
| `strategy.exit` with a trailing stop; pyramiding; size as a percent of equity | a stop and a take profit as the venue's own orders, OCO, size as a formula | medium | a trailing stop, the venue's where it has one and Agentix's own otherwise; a rule for adding to a position (12.4b); size as a share of what you own, from [the sources](../docs/reference/laws/reconciliation.mdx#where-the-money-came-from) |
| `plot`, shapes and labels, with trades drawn on the chart | not specified | large | a chart of a test and of a mission: the bars, each value a block read, and each trade. The agent draws what you ask for, which is charting by description |
| A tester with commission, slippage, finer bars inside a bar and its statistics | an engine, reports named by hash with their fidelity gaps, sweeps; finer bars inside a bar in 9.4b | small | the tester's common statistics on each test's report: drawdown, win rate, profit factor, Sharpe ratio (8.1a shows win rate and drawdown for live, not for a test) |
| Libraries others can import | templates | medium | sharing a template, and an indicators thread anyone can install |

What Pine has no answer to, and Agentix keeps: one door with policy and the kill switch, reconciliation against the venue with each amount's source, the journal as one record, the scout as a gate whose answers a test replays, [expectations](../docs/reference/composer/expectations.mdx) on every order, lanes across orbs and venues, and a strategy that can't be saved broken.

## Not in the first version

Kept so they aren't lost. None has a step yet.

| What | From |
|---|---|
| Bridges and lending on a chain, after the first chain thread trades | 12.3a, before it was split |
| A strategy offers its own tools to the scout | you, 2026-11-10 |
| Hooks before and after the scout's input | you, 2026-11-10 |
| Take another project's CEL type checker if the Rust library's own doesn't arrive | you, 2026-11-10 |
| Edit a strategy as text | 2026-11-11 |
| A private room per deployment | held off on 2026-11-10 |
| Handing a trade from one branch of a strategy to another | the build plan of 2026-11-08, in git history |
| Splitting one deployment's queue if hundreds of coins make it slow | the build plan of 2026-11-08, in git history |
| A better agent harness than a window and a read tool: durable turns that survive a crash midway, and memory that is summarized rather than cut off. Look at pi, the coding agent in `badlogic/pi-mono`, for ideas | you, 2026-11-12 |

## Every feature, and what it still owes

What is built, how you reach it today, and which step finishes it. A row leaves when it owes nothing. Most of this works only through the API today: **step 9.1 brings the app over, and 9.2a to 9.2e and 9.3 give the screens.** A test fails if a route of the API is missing from this table.

| Feature | How you reach it today | Still owes | Step |
|---|---|---|---|
| Sectors | `GET /sectors`, `POST /sectors`, `GET /sectors/:id`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`, `GET /sectors/:id/orbs` | a screen | 9.1 |
| Orbs | `POST /orbs`, `GET /orbs/:id`, `PATCH /orbs/:id`, `POST /orbs/:id/connect`, `POST /orbs/:id/archive`, `POST /orbs/:id/deposit` | a screen. Archiving an orb with trades open is refused today; the screen must list those trades and the strategies running there, and offer to close them, through the door's close or a `flatten` on the orb, before you archive. Archiving with no trades open still stops the strategies there, and the app asks first (decision 39) | 9.1, 9.2d |
| Attaching extensions | `POST /orbs/:id/threads`, `DELETE /orbs/:id/threads/:sub` | a screen | 9.3 |
| Trades, each its mode's own JSON | `POST /missions`, `GET /missions/:id`, `POST /missions/:id/close`, `POST /missions/:id/stop`, `POST /missions/:id/chat`, `GET /missions/:id/chat` | a mission as one pass of a strategy, with one scout and its own journal at `GET /missions/:id/journal`. A screen, with a frozen mark. `POST /missions` goes | 6.7a, 6.7b, 7.1, 9.2a |
| Issues and corrections | `GET /issues`, `GET /sectors/:id/issues`, `GET /issues/:id`, `POST /issues/:id/chat`, `POST /issues/:id/dismiss`, `POST /adjustments/:id/approve`, `POST /adjustments/:id/reject` | a screen, with reminders | 9.2c |
| Settling money by hand | `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`, `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off` | buttons on the issue's screen | 9.2c |
| Kill switch | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` | a screen: press, see what stands and why, lift | 9.3 |
| Policy: limits, thresholds, dust, auto-approve | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy` | a screen. The reserve floor and tradespace limits | 9.3, 8.1a and 8.1b |
| Installing and trusting a release | `GET /threads`, `POST /threads/:id/trust`, `POST /threads/:id/decline` | the install view: account sentence, reads, `hosts`, scan flags, updates that wait | 9.2d |
| Revoking a release | `POST /threads/:id/revoke` | a button with its `flatten` choice, and a view of what a `revoking` release is waiting on. A revoke of a real position on the testnet | 9.3, 9.6a |
| Secrets | `PUT /orbs/:id/secrets/:sub`, `GET /orbs/:id/secrets` | the app's own field, asked for by a `connect` panel; the route's `:sub` renamed `:name`, as `secrets.mdx` writes it | 13.4 |
| Your price source | `GET /price_source`, `PUT /price_source` | a screen, and telling you when a revoke cleared it | 9.3 |
| Values and balances | `POST /sectors/:id/value`, `GET /orbs/:id/balances` | views in USD with `as_of` and coverage (8.1a), and the same sums at the door (8.1b) | 8.1a, 8.1b |
| The journal | `GET /sectors/:id/journal`, `GET /sectors/:id/stream` | the mission on every entry, the story entries, a room per mission, and the journal as the scout's only memory. Truthful views over it | 6.7a, 6.7b, 8.1a |
| Strategies | `POST /templates`, `POST /deployments`, `GET /deployments/:id`, `POST /deployments/:id/approve`, `POST /deployments/:id/decline`, `POST /deployments/:id/pause`, `POST /deployments/:id/resume`, `POST /deployments/:id/undeploy` | the composer: a tree of blocks, connections, selectors, the chart, and missions that explore and go live. No longer under one orb. A trade you ask for. Fitting. An exit that reads a room whose only publisher was revoked holds (composer rule 11). Screens, drawing undeploy's question from its refusal | 6.1a to 6.10b, 7.1, 7.2a, 7.2b, 7.3, 9.2e |
| Tests in the studio | `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel` | a test is the whole deployment, on one pair, in a sandbox: it becomes a replay through the composer. A screen | 6.10a, 9.2e |
| A host's insides | `GET /bus`, `GET /sandboxes`, `POST /orbs/:id/drills` | nothing: for authors and tests, so no screen | — |
| Outside assistants | `POST /mcp`, with the token in `mcp.token` | nothing: removed by decision 46 | 6.2d |
| Agents' reads | tools made from a manifest, recorded as `agent.read` | the same two verbs as everyone (6.2d), in the mission's journal (6.7b). Showing them in the views | 6.2d, 6.7b, 8.1a |
| `agx test` | `bun run agx test` | checks for rooms and tools. A page drawing the same report | 6.2a to 6.2d, 9.3 |
| A thread's data | reads by URL, published subjects, and MCP inside each thread | rooms and tools, with the new kit | 6.2a to 6.2d |
| The scout before an opening | `sectors.scout_on`, and `judge()` at the door | one scout per mission, which speaks only when a block asks | 6.7b, 6.8c |
| Outbound network | `hosts` in the manifest | showing them at install | 9.2d |
| Paper orbs | `mode: paper` | report what they can't tell you. Limit orders | 8.1a, 9.4b |
| Portfolio modes | `modes/`, and `trade` in a manifest. `spot` is built, and 16 others are specs | A mode's test part: the test engine and the paper venue still simulate spot's fields, and `agx test`'s order checks speak spot. A trade per coin on a connection (6.3). Showing a thread's modes at install (9.2d). Each mode as trading needs it, with its reads per kind (`marks`, `funding`, `sized_quotes`), `trade` gaining `mode` when a kind has two, its order types checked, and a kill's `flatten` for a mode that can't close at once, such as `stake` (12.1) | 6.3, 6.10b, 9.2d, 12.1 |
| `binance-testnet` | shipped with Agentix, attached only when you make an orb on it | the rows in 9.6a and 9.6b. Whether a testnet thread ships to everyone, or moves to the store (decision 24, 9.6b). Its key typed through a `connect` panel (13.4) | 9.6a, 9.6b, 13.4 |
| Reconciliation | runs by itself | adopting a foreign position | 9.4a |

## Still open, and not tied to one feature

| What | How | Step |
|---|---|---|
| A thread that doesn't use the helper can send a statement's `as_of` wrongly | `agx test` catches one after it's heard (built in 3.3); nothing catches it sooner | — |
| 64 KB reply cap is a guess | nothing but the `instruments` tool has hit it, and it says it was cut | 10.2 |
| A thread that can read a key can send it anywhere | accepted, by your call: trust what you install | 12.5 |
| Dev mode with real keys | no rule, by your call | — |
| Threads calling threads | opens, declared: a thread lists the rooms it `listens` to and the tools it `calls`, shown at install. Money tools stay the door's | 6.2b, 9.2d |
| A user-data stream | the old route is gone. Decide from 9.6a's numbers | 9.6b |
| A stop firing, 30 real fills, the officer's real review, a lost reply, a reset | a longer live run | 9.6a and 9.6b |
| A bare `start_mission` | not built: a trade you ask for is a deployment you approve | 7.1 |
| Expectations | ranges on every order, drifts and misses in the journal, and comparing with the scout as a test | 8.2a and 8.2b |
| The issue entry and reminders | the issue's screen | 9.2c |
| An exit can't move a stop; no resting targets; adopting a foreign position; the door sends no limit order | exits that do more | 9.4a and 9.4b |
| Check-ins, and a block asking you | what the scout still can't do | 9.5 |
| No install screen | the install view | 9.2d |
| A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits | views, and the same sums in the door | 8.1a, 8.1b |
| Two owners, type casts, stored JavaScript blocks, the host stopping as a kill, the misnamed `reflex.ts` and "engine" | the move | 10.1d |
| Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox | optimise, with numbers | 10.2 |
| Wei in expressions, the wallet, transfers | a chain | 12.3a, 12.3b |
| The panel choices in decision 21 | yours, before 13.2 | 13.2 |
| The sweep's timer | stays: the fallback for what has gone quiet | — |
