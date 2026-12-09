# Build plan

**Everything left to build, in the order to build it.** One file. The design is in [the docs](../docs/concepts/how-it-fits.mdx). What is already built is in [the build history](build-history.md).

**Greenfield until the owner declares the first stable version.** Development data is disposable. When a contract changes, replace the old shape and update its writers, readers, fixtures and seeds together. Carry one supported contract forward. The next wiring design applies this rule to approval and execution records. [Wiring inspector brief](design/wiring-inspector.md)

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
| Medium | 6 | one to two hours | about 9 hours |
| Large | 5 | two to four hours | about 15 hours |

**Phases 6 to 11, 11 steps still open, about 24 hours, come to about a day of the worker's time.** The steps were split so each holds one finished shape, which made them smaller but more of them; the total is now counted honestly from their sizes. Phase 12 is built only when something needs it, and phase 13, the panels, comes after.

When a step finishes, the history records how long it really took, and the guesses for the steps after it are corrected from that.

## Where we are

| | |
|---|---|
| Built | sectors, orbs, threads in sandboxes, the door (counting trades), the kill switch, reconciliation, the paper venue, and `spot`, which has traded on the Binance test network. The composer runs every live strategy in workerd (6.8b); old deployments are converted and the old live engine is gone (6.8c); mission journals, four mission states, the agent channel and one scout per mission whose memory is its journal (6.7a–6.7d); rooms as lists, the data plane, types, codes, stable ids and shells (6.7e–6.7j); TA-Lib indicators as a data thread (6.9b); a test is a replay through the composer, in a worker, and the Go CEL is gone (6.10a); each mode brings its own test part (6.10b); what the scout changed, as a test you ask for (8.2b); a resting exit sized `"qty": "held"`, worked out by the door at placing time (9.4d); replay rests `limit`, `stop_loss_limit`, and `take_profit_limit` sells with declared-type checks (9.4e); qualifying spot `oco` as an entry's stop and lost `oco` re-placed sized `"held"` (9.4f); tradespace policy screen and foreign-position adopt button (9.2f); old things destroyed — converter, old template/block/needs/defaults shapes, Q5 legacy data shims, and old app strategy screens gone (10.1e); known faults F0–F22 fixed including D1 part 1 replay speed, D2 `in_test`, D3 pure tools in replay, D4 take-profit gap/slippage, D5 refusal order, and D8 compare fidelity gap (10.1d faults); chain wallets: the treasury and its engines (local, Openfort, ZeroDev), an orb's wallet, named contracts, the door's chain-swap limits, the signing pipeline with `AgentixCheck`, the provider in the sandbox, moving money, and the first chain thread `hsk-chain` on HSKSwap (12.3a, 12.3c to 12.3j; their proofs on a real chain are still owed) |
| In progress (2026-12-05) | 12.3k (wallets in folders), 12.3l (Solana as a second chain type), and **12.6 (one address per thread: `instances`, `deployment_bindings`, `targetOf`, instance-scoped rooms & Composer round-trip, `hsk-chain` CAS order book + EIP-5792 `request_id`, versioned `env.store` + shared kit candle helper, portable strategies & unified `/instances/:id/secrets`, 12.6a–12.6e + Final Gate)** are built and on `main`; see `context/design/instances-and-bindings.md`. What 12.3 still owes on a real chain stays in 12.3g and 12.3i, which wait on your keys and funds. 12.3b, wei in formulas, is not built |
| Next | **12.8: Multi-network `assets` tool, in-thread TS builds, Uniswap v3 (`Base` + `Arbitrum`), and keyless chain prices (2026-12-06, completed; spike in `context/reports/12.8-spike.md`, Arc CDP proof in `context/reports/12.8-arc/`).** `threads/reactive` and Phase D, the True Markets demo, were dropped by you on 2026-12-06 (`context/workers/tasks/demo-tm.md` stays only as a record). Next after 12.8: **12.9, Phoenix perps on Solana, `perp::isolated` + spec fixes, and standard wallet cleanup removing `AgentixCheck`/`Lighthouse` (decisions 80, 81, 82, 83 and 84 decided 2026-12-08; first milestone scoped below)**; then 10.1b/c/d (the move); 10.2 (optimise with numbers) |

| Phase | Is | Steps | Size |
|---|---|---|---|
| 6 | [The composer, and everything it needs](#6-the-composer-and-everything-it-needs) | 6.1a to 6.10b | very large |
| 7 | [Finish strategies](#7-finish-strategies) | 7.1 to 7.3 | medium |
| 8 | [Views that tell the truth](#8-views-that-tell-the-truth) | 8.1a to 8.2b | medium |
| 9 | [The app, and the first small real trade](#9-the-app-and-the-first-small-real-trade) | 9.1 to 9.7g | very large |
| 10 | [Move the code to its final home](#10-move-the-code-to-its-final-home) | 10.1a to 10.2 | large |
| 11 | [Proof](#11-proof) | 11.1a to 11.3 | large |
| 12 | [Built when something needs them](#12-built-when-something-needs-them) | 12.1, 12.3b, the live proofs 12.3g and 12.3i owe, 12.6, 12.8, 12.4a to 12.5 (12.2 was removed by decision 49; 12.3a and 12.3c to 12.3j are built) | large or medium |
| 13 | [Panels, last by your choice](#13-panels-last-by-your-choice) | 13.1 to 13.7 | large |
| 14 | [Parity with Pine Script, after the native app](#14-parity-with-pine-script-after-the-native-app) | a step per row, written when the phase starts | large |

## Who does the work

Three roles, as in a firm. The worker builds, the manager decides, and the master checks.

| Role | Model | Does |
|---|---|---|
| **Master** | Fable | Reviews a finished sub-group bundle, at most three review rounds per sub-group. Each review checks the bundled commits against their finished shapes and the spec, tries to break a rule with a concrete case, and judges the manager's bundled decisions, keeping or overturning each. Sends the manager one answer: passed, or a clear issue. Never builds, and answers no questions mid-step |
| **Manager** | Opus | Owns each step. Answers the worker's questions itself and takes a stand, permuting first, thinking the way the section below says. Decides what the docs leave open. Reviews the worker's diff, makes the step's commit and merges it; sends the master one bundle after the sub-group is finished, with its commits and decisions, at most three review rounds. Anything that changes a spec page or a decision in this plan goes to you, not the master |
| **Worker** | GPT-6.1 Terra, at low effort, raised by you when its work regresses (2026-11-19) | Builds the step to its finished shape. Runs the step's spikes first. Ends every turn by sending the manager a message with its result or current state, evidence, and any blocker. Asks the manager when a spike contradicts the finished shape, when two options both fit the spec, or when the spec says nothing. **Before any question, it permutes: a table of every option against every case that matters, worked through in its own context, and it asks only the one question the tables can't settle,** with the options it weighed and the one it recommends |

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
2. **The worker builds on its step's branch and never commits.** One branch per step, named for it. The worker leaves its changes uncommitted and names its files; the manager reviews the diff and makes the step's one commit.
3. **The manager reads each step's branch and diff; the master reads the completed sub-group bundle,** not the worker's transcript.
4. **The worker ends every turn with a message to its manager,** using `SendMessage` to the session by its id, including its result or current state, evidence, and any blocker. The manager messages when it answers the worker or hands a finished sub-group to the master; the master messages when it passes a bundle or sends its issue.
5. **The master is called at most three times per sub-group.** Each call bundles its commits, test results and every decision the manager made, with the permutations behind them, so the master can keep or overturn them. The master is never asked a question mid-step. An issue goes back to the worker, and the next call bundles the fixes. If the third review still finds an issue, it goes to you.
6. **Detail goes in a file,** `context/reports/<step>.md`, on the step's branch: the spikes and their results, the questions and the manager's answers with their tables, and each of the master's reviews.
7. **The gates are the merges.** The manager reviews, commits and merges each finished step. Once the sub-group is complete, the master reviews its bundle; it is passed only when the master passes it, not when anyone says it is done.
8. **Each manager has at most five workers at once** (you, 2026-11-19), on steps that touch different files. **The manager reviews a worker's work at most twice before asking you to raise that worker's effort or model.**
9. **A session whose context is full starts again** from its step's branch and report file, not from memory.

## How every step is done

1. **Write the failing test first.** Each rule a step adds gets a test that fails before the code exists.
2. **Prove the test guards the rule.** Take the rule out, and the test must fail.
3. **Name the rule the test proves.** Each test says which spec rule it proves, in a comment such as `// proves: composer/runtime.7`. [How to read the spec](../docs/reference/conventions.mdx) explains this.
4. **New things are built in their final place.** The composer goes in `packages/composer`, schemas in `packages/spec`, the thread kit in `packages/sandbox`. Changes to code that already runs stay in `host-old/` until step 10.1b moves it.
5. **Keep old code working while its insides change.** Old functions keep their names until what replaces them passes the same tests.
6. **What passes before a step ends:** its Done-when tests, and every test file that covers what it touched: a test that imports a changed file or names its rule. Then the four fast checks: the spec's tests (`cd packages/spec && bun test`), the type check (`bun run check`), the state machine check (`bun run state:check`) and the docs check (`bun run docs:check`: the docs build, and no link is broken). The whole suite, `bun run test`, runs once per sub-group, the steps that share a number before their letter, on its last step, after that step's last fix. Each report lists every run it did, what it ran, and when. `packages/spec/tests/plan.test.ts` holds this file to its own rules: every step has its eight parts, every rule, page, step and decision it cites exists, the decisions table's "Used by" matches the steps' "Waits on you", and no pointer rots. A step that edits this file keeps it passing.
7. **Change the spec page's note** from "not built" to "built".
8. **One commit per step.**
9. **Add the step to [the list of features](#every-feature-and-what-it-still-owes):** what was built, how you reach it today, and what it still owes with the step that pays it. Nothing is owed "later". It names a step.
10. **Write the step into the history** with its date and how long it took, and remove it from this file.

## Decisions waiting on you

The docs are already written on the answer shown, so no step waits for your answer. Say so if an answer is wrong. "Used by" lists every step whose "Waits on you" names the decision, and a test keeps the two in step.

| # | Question | The docs assume | Used by |
|---|---|---|---|
| 1 | Is the shape of the strategy file right? | **Decided 2026-11-12: yes,** with the fifteen changes in `context/reports/6.1a.md`, written onto [the strategy file](../docs/reference/composer/strategy-file.mdx) and the pages it names | 9.2e |
| 2 | Is the shape of the spot order right: one shape, seven types, and a stop or take profit attached to an entry? | **Decided 2026-11-12: yes, with attachments on buys only and oco as a sell,** on [the spot order](../docs/reference/modes/spot/overview.mdx#the-order) | 6.8a, 9.4a |
| 3 | Are the composer's files and its calls right? | **Decided 2026-11-12: yes,** [the composer's shape](#the-composers-shape), below | — |
| 4 | How long may a room's list get? | as long as the longest ask among its listeners, up to the room's own maximum; built so in 6.2a | — |
| 5 | Must every room have a tool that serves its past? Without one a gap can't be filled | not required; built so in 6.2c | — |
| 6 | Each item says when the thread could first know it. Keep that? | yes, so a replay can't see the future; built so in 6.2a | — |
| 7 | A tool is named for its thread, such as `binance.bars`. Keep that? | yes; built so in 6.2b | — |
| 8 | Where are the coins written, and what runs once per coin? | **Decided 2026-11-13: yes,** as written: on the connection; a group marked `each` runs one copy per coin. Built so in 6.3 | — |
| 9 | A thread update changes the shape of a room a running strategy reads. What happens? | **Decided 2026-11-13: yes,** as written: the deployment keeps the shapes it was checked against, and an update that removes or renames a room it reads waits for you (connections rule 13). A released room's shape never changes (6.3b). The surface is built (6.3); keeping its hash is 6.8b's | 6.8b |
| 10 | Two blocks set the same property in one cycle. Which wins? A block is switched off while it waits. What then? A switches B and B switches A. What then? | **Decided 2026-11-14: yes,** as written: sets take effect at commit, the later in tree order wins, and a block switched off while waiting keeps its ask (blocks rules 13 to 16). Built so in 6.4b | — |
| 11 | "No return" and "drain" both mean "when this passes, switch those off". Do they become plain `set`? | **Decided 2026-11-14: yes,** as written: `no_return` stays its own field, since a selector can't say "every block before this one". There is no `drain`. Built so in 6.4b | — |
| 12 | May the scout change a running strategy? | **Decided 2026-11-14: yes,** as written: only a value you bound to a range. Built so in 6.4b, where nothing but a `set` of `active` changes a running block | 6.7d |
| 13 | How long does the runtime wait for a tool before going on without it? | **Decided 2026-11-14: yes, as written,** 2 seconds | — |
| 14 | Events arrive faster than they are handled. What is dropped? | **Decided 2026-11-14:** room data and clock ticks don't queue. Each connection holds its newest message, replaced on arrival, and a cycle reads what each holds when it starts. Door, agent, edit and mission events queue in order and are never merged or dropped (spike 1 of 6.6a showed merging into the newest loses items; the owner chose live slots). The room's message as its shape is 6.7e; shapes as JSON Schema is 6.6c | — |
| 15 | Which data tools does the scout get? | **Decided 2026-11-13: yes, as written:** every tool that only reads, under its thread's name, plus one tool to listen to a room. The reading part is built in 6.2d; the listening tool is 6.7b's | 6.7b |
| 16 | The scout is down while a block sends it a note. Kept or lost? | **Decided 2026-11-15: yes,** as written: kept, the note is a journal entry | 6.7b, 6.7d |
| 17 | What is in the first version and what waits? | **Decided 2026-11-12: yes,** the "In v1" table on each composer page | — |
| 18 | Once `POST /missions` is gone, how do tests start a trade? 39 calls in 13 test files use it | replaced by decision 34 | 7.1 |
| 20 | How alike must a test and live be? | the same money sums and the same refusals from the door, and no more | 6.10a, 6.10b |
| 21 | Panels: a host name per panel, WebKit, and the seven smaller choices | J, a host name per panel: yes, since the frame needs one (thread UI plan, J). K and C to I: "not at first" | 13.2 |
| 22 | A long position can only sell at the bid. Should limits be checked against the ask, not the middle of the quote? | **Decided 2026-11-24:** the middle, with a 1% margin (confirmed by 9.6a live fills) | 9.6a, 9.6b |
| 23 | Your price source must quote against US dollars itself. A thread that only knows ETH/USDC is refused, not chained through USDC/USD. Keep that? | yes | 8.1a |
| 24 | Should a test network thread ship to everyone, or move to the store? | **Decided 2026-11-24:** it ships bundled to everyone | 9.6b |
| 25 | May the scout move money between orbs, as the old app's notes said, or only you? | only you | 12.3h |
| 26 | The old app said a live strategy always has an agent. The new design lets a strategy with no question for the scout run with no model. Keep the new rule? | **Decided 2026-11-15: yes,** as written | 6.7b, 6.8b, 9.2a |
| 27 | How many notes may one deployment send its scouts in a minute? A question to the scout is never counted or dropped | **Decided 2026-11-15 (you: no limit):** no budget. Every note is a journal entry; a note doesn't wake the scout, which knows notes exist and reads them when it wants. An ask and an error wake it, as before. Nothing is counted, merged or dropped | 6.7d |
| 28 | A plain number given as an order's quantity: is it in the coin you buy, or in the money you spend? | **Decided 2026-11-15: yes,** for the spot order block: a plain number is in the coin you buy, and a market buy has its own field to spend a set amount. Each other mode's order block defines its own quantity fields, from what its thread takes | 6.8a |
| 29 | Keep Mastra, now that its memory is gone? Without memory it only runs the tool loop and picks the model, and the AI SDK it is built on does both | **Decided 2026-11-15: yes,** as written: drop it, and call models through the AI SDK directly | 6.7b |
| 30 | Policy thresholds run on the Go CEL today. Once it goes, should the door reach the composer's Rust CEL through a sixth call, `threshold(formula, facts)`? | **Decided 2026-11-15: yes,** as written | 6.8b, 6.10a |
| 31 | The scout works before any mission exists: fitting a deployment, and writing a change in the studio. Whose journal holds that conversation? | a fitting's entries carry a new column, `deployment_id`, and the scout's conversation is built from them. A studio request is one turn in the current sector's journal, with `cause` naming your words | 7.2a, 7.2b |
| 32 | The tradespace's limits sum every sector. Do paper sectors count? | no: only live sectors. Paper money is made up | 8.1b |
| 33 | How long may the scout take to fit a deployment before it stops? | 120 seconds | 7.2a |
| 34 | Decision 18 assumes a test-only route to start a trade. Should tests instead deploy a one-trade strategy through the real routes? | yes, if the spike shows it costs under 10% more time. This replaces decision 18's answer | 7.1 |
| 36 | The figure against inflation needs a rate. Where does it come from? | a configured yearly rate, 3% unless you set one, shown with its source on the figure. Never a guessed index | 8.1a |
| 37 | With one user and one token, is there a profile at all, and which notifications exist inside the app? | no profile; in-app notifications for issues and a block's question to you only | 9.1, 12.4c |
| 38 | Which settings does the compliance officer have, and what is a role's model budget? | its model budget only: 200 model calls a day per sector, which you change | 9.2c |
| 39 | When an orb with no trades open is archived and strategies still run there, does the app ask first? | yes | 9.2d |
| 40 | When does a block's state move, and what is "its group starts again"? | **Decided 2026-11-14: yes,** as written: the moves in the blocks page's States table. Built so in 6.4b | — |
| 41 | When does an order block pass, so a resting stop doesn't time out? | **Decided 2026-11-14: yes,** as written: on the door's first answer that the order stands: filled, or resting at the venue (order rule 10). Built so in 6.4b | — |
| 42 | A price from a formula is rarely on the tick. Round it, or refuse it? | **Decided 2026-11-15 (you):** Agentix never snaps a value you wrote. Where the thread's `instruments` give a tick and a lot step (not every venue has them: an on-chain swap has neither), the door refuses a price off the tick and a size off the lot step, naming the value, the step and the block. Snapping is the author's own modifier (decision 51); the studio reminds you, and a tutorial says why and how. An amount the door works out itself, such as "sell everything it holds", it puts on the lot step | 6.8a, 9.2e |
| 43 | How big may a strategy grow? | **Decided 2026-11-14: yes,** as written: 500 blocks and groups, 16 deep, 1,000 lists on one connection. **Changed 2026-11-14 (you: "strategy should be able to hit high numbers and store"; the manager chose the numbers from `context/reports/storage-limit.md`):** a store holds 64 values of up to 1 MiB of JSON each, and one storage write, a commit included, holds up to 128 MiB, counted in bytes and refused before it is read. Measured on the self-hosted runtime, nothing failed up to 128 MiB, a 128 MiB write took about 3 s, and V8 can't build one string above about 512 MiB. The tree's limits and the cost limit stay until they are measured on a quiet machine (10.2) | — |
| 44 | A formula's cost limit? | 100,000 (CEL rule 8). Built so in 6.5 | — |
| 45 | A thread's `store` quota? | 100 MB per thread; built so in 6.2c | — |
| 46 | Does Agentix serve MCP to outside assistants? | **Decided: no.** Agents call tools directly; the endpoint, its token and its screen are removed. Built so in 6.2d | — |
| 47 | Is the final host one Rust process that never starts another, with threads run inside it in Wasm? | open. [The future shape](future-shape.md) argues yes, for one tradespace per VM in 500 MB | 10.1a |
| 48 | Replace the shadow with expectations? | **Decided: yes.** Each order is measured against its expectations, and what the scout changed is a test you ask for | 8.2a, 8.2b |
| 49 | Drop the orb's `funding` setting, and the wrapped MCP server? | **Decided: yes.** The venue says what an account can hold; the books name each amount's source; a thread may call any API | 12.1 |
| 50 | A trade holds coins with no stop resting: a stop the door refused, whatever its catch; retries spent; a late fill after a timed-out entry. Who is told? | **Decided 2026-11-15 (you: "Yes, always report"):** always reported, whatever the catch: the runtime tells the scout, or you when the scout is down, and journals it, naming the trade and the coin. Once when it starts; again only if a stop rested and it happens again | — |
| 51 | Connection modifiers: something between a block and its connection that shapes the data passing? | **Decided 2026-11-15 (you):** yes. A modifier is the author's own code (CEL) on any connection, either way: when data passes, the connection hands it to its modifiers in order and takes their output back onto its own path. The author does whatever they want with it. Agentix specs a modifier only for compatibility: on the way in, a modifier may reshape freely, and the blocks after it read the type traced from what it gives (decision 53); on the way out, what the last one gives must fit the receiver's fixed schema, such as the venue's order or the tool's input. No built-ins, no bundles, nothing on groups, and no other limits: a rule that narrows what a modifier may do is rejected. A strategy is blocks, connections and modifiers, nothing else: the scout, the journal and mission events are connections too | 6.7f |
| 52 | What are a strategy's parts, made of? | **Decided 2026-11-19 (you):** each connection, modifier and block is a shell: its id, given once when it is added and kept in the file; the types it takes and gives; its own compiled CEL; a view of the store under the visibility rules (a line's later blocks see earlier writes, a copy sees its coin); and its kind's Rust code. Shells pass JSON to each other. The runtime holds the store, every shell's state as JSON, and walks `line`, `if` and `all` over the shells. CEL computes and returns a value; the shell acts on it, so no formula sends anything. A block kind is solid Rust, and an order block is one per mode | 6.7f, 6.7i, 6.7j |
| 53 | How is every value typed? | **Decided 2026-11-19 (you):** only sources declare a type: a room's item, a tool's input and answer, a value, an order. Everything else is traced from them. A value that passes through unchanged keeps its source's schema exactly; a value a formula builds gets the type of what it builds. The types are number, text, true or false, a list of one type, a record of named fields, an optional field, and a tagged choice (several records told apart by one field with a different fixed value in each). An optional field is read only after `has()`, a field one shape has only after its tag is checked, both inside the same formula (`&&`, `\|\|`, a ternary); a `filter` by the tag gives a list of that shape. `null` means optional. Refused: an untagged union, a mixed list, keys with no schema, a schema with no type. A schema's limits are checked on the values that arrive. A stored JSON value is checked against its type, never read back to make one. The tutorial stub is `docs/tutorials/shape-your-data.mdx` | 6.7g |
| 54 | Should every refusal and error carry a stable code beside its words? | yes: `cel.parse` and `cel.type` for CEL's own errors, families such as `type.unguarded`, `type.untagged`, `type.mixed_list` and `stop.none` for ours, the same code at save and at run where the cause is the same, all listed on one reference page | 6.7h |
| 55 | Where does a plain `qty`'s decimals come from, when the composer's number becomes the door's integer? | **Decided 2026-11-20 (the master):** from the instrument, which gains required `qty_decimals` and `quote_decimals`. The statement drops zero balances and paper seeds only the quote coin, so a first buy would have nothing to read. The lot step is a trading filter, not accounting decimals. The bridge converts with exact decimal-string math and refuses a value with more places. If the books already hold the asset at other decimals, it refuses before the door. `quote_qty` is refused at the bridge until `modes/spot.ts` takes it | 6.8b |
| 56 | What is the Observatory's place for wallets, and later cards, called? | **the Treasury**, `/observatory/treasury`; what you make there is a wallet, and later a card. "Vault" stays retired (glossary). Reasons in `context/design/treasury.md`, "The name of the place" | 12.3c |
| 57 | Who sends a signed transaction to the chain: the thread or the wallet? | the wallet signs and sends, so what lands is what was simulated, and an ERC-4337 user operation can be sent at all. `wallet.mdx`'s last step changes | 12.3a |
| 58 | Where do a chain orb's keys live? | in the engine of the treasury wallet you pick: your keychain (`local`), a secure enclave (`remote-tee`, Openfort) or split keys (`remote-mpc`), shown as a badge. Every key is backed up, the treasury's and each orb's, sealed for your browser or under a passphrase. `wallet.mdx` "The keys" changes | 12.3a, 12.3c |
| 59 | What kind of account is a chain orb's? | **Superseded 2026-12-08 by decision 84.** Originally restricted chain orbs to EIP-7702/ERC-4337 atomic batches carrying `AgentixCheck`. Plain EOA/keypair accounts are allowed and `AgentixCheck` is removed in 12.9 | 12.3a |
| 60 | May Agentix top up an orb's gas from the treasury by itself? | no: an orb keeps a gas reserve the door never trades, and running low raises an issue to you; a top-up is moving money, which only you do (decision 25) | 12.3d |
| 61 | ZeroDev: one owner key per treasury wallet, or one per orb? | one per orb, so a lost key touches one orb | 12.3i |
| 62 | Who decides that an action needs you: the door when it admits the action, or the wallet when it is asked to sign? | the door, at admission, before `sent`, using the policy's auto-approve. The wallet never waits for a person inside the door's 10-second call to a thread; mid-call it only matches or refuses | 12.3j |
| 63 | Where do a chain swap's least-out and most-in come from? | the door works them out at admission from your price source, with 1% slippage unless you set another, as decision 22 uses 1%. Never from the thread or its quote | 12.3j |
| 64 | A close's coin has no price right now. What least-out does it carry? | the door's last price for it within 15 minutes, at double the slippage. With none, the close is blocked and raised as an issue naming the coin, and a kill's `flatten` keeps retrying it, as when an exchange is down. A close never waits for size | 12.3j |
| 65 | How are an orb's chain wallets laid out? | **Decided 2026-12-03 (you):** a Treasury per sector; in it a folder per orb; in that, one address per chain type, each with the engine you pick; each address branching into networks, each with its own gas reserve. No root address and no funding pot: money arrives at the orb's address and leaves by Withdraw or orb-to-orb (`context/design/wallet-folders.md`) | 12.3k |
| 66 | May an orb's thread add a network? | **Decided 2026-12-03 (you):** yes, as a website asks MetaMask (`wallet_addEthereumChain`, EIP-3085); you approve it and see its node. The on-chain guard holds `min_out` whatever the node says | 12.3k |
| 67 | Keep the list of allowed addresses, with a 24-hour wait for a new one? | **Decided 2026-12-03 (Master, on the owner's go-ahead to run 12.3k to the end):** yes, only for money leaving Agentix to an outside address, per sector. Its first reason, an untrusted thread sending money away, is gone (threads only swap through contracts you trusted, and only you move money, decision 25); what is left is someone holding your Agentix token | 12.3k |
| 68 | You approve a buy of a token that has no price. What least-out does it carry? | **Decided 2026-12-03 (Master, same go-ahead):** you type the least you'll accept when you approve; without it the approval is refused. Today the approval sends it with no limits and the wallet refuses it | 12.3k |
| 69 | What guards a Solana swap on chain, as `AgentixCheck` does on EVM? | **Superseded 2026-12-08 by decision 84.** Originally picked Lighthouse (`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`) for swap `min_out` assertions (`context/design/solana-spikes.md`). Removed alongside `AgentixCheck` in 12.9 | 12.3l |
| 70 | Which Solana venue first? | **Decided 2026-12-03 (Master, on the owner's go-ahead):** Orca Whirlpools (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`): an SDK on `@solana/kit` with no hosted API, a pool that clones onto the local validator, and token flows `simulateTransaction` shows. Jupiter needs its hosted quote API; Raydium CLMM next if wanted | 12.3l |
| 71 | Does a template name an orb by its id, or name what kind of orb it needs and let the deployment pick the orb? | **Decided 2026-12-05 (you, go-ahead for 12.6 loop; Opus, Neon and Astra agreed): the deployment picks.** This reverses your 2026-11-30 ruling that `uses.<k>.orb` is an orb id. A template writes `"main": { "orb": "hsk-chain" }`, meaning "an orb whose network thread is `hsk-chain`". Deploying it, you pick the orb for each such handle (`main` → orb 12, `hedge` → orb 29), and you approve that choice with the rest. The account is still named exactly, by the deployment, which is where your 11-30 concern is met. Why: templates belong to the tradespace and run unchanged in a test, a paper sector and a live sector (`docs/concepts/strategies.mdx`), but orb 12 lives in one sector. And the id is the root of today's bug: `bindOrbs` turns it back into a thread name before anything runs, so every road but the door has to guess the orb | 12.6 |
| 72 | Four strategies call one thread at once, and its handlers overlap at each `await`. Who keeps its writes apart? | **Decided 2026-12-05 (Master, after Neon and Astra): versioned writes, not a queue.** A worker-wide queue would hold an urgent `cancel` or a kill's `flatten` behind a slow clock poll, and a clock handler's reading, which `docs/concepts/rooms-and-tools.mdx` says runs after it answers, would fall outside the queue anyway. So: private state (`env.storage`) is written only through the kit's `record()`, a versioned write whose change can refuse, and an order is recorded as `"sending"` in that same step before the wallet or venue is called; the public store (`env.store`) gets a version per key, and the one candle helper merges and retries. `thread.js` stays concurrent. A thread whose tool replaces a snapshot the caller read earlier takes the version it read and refuses a stale one: the thread's own API, as `If-Match` is a website's | 12.6 |
| 73 | How do network threads list all the coins they support across networks? | **Decided 2026-12-06 (you):** a new `assets` tool implied by `instruments`, separate from `instruments({ assets })` (which answers one pair's trading rules or `null`). Normative contract: `assets({ network?, assets?, query?, after?, limit? }) -> { items, next, as_of }`, where each item is `{ asset, network, symbol, name, decimals, logo }` (`network` is a CAIP-2 id in `sign.chains` or `null` for venue coins, and `logo` is `https:` or `null`). Implementation guidance (lazy TTL caching in `env.store`) lives on a separate non-normative page | 12.8 |
| 74 | How does a DEX thread approve a token that is not listed in `sign.contracts`? | **Revised for decision 84.** Keep the narrow EVM permission for dynamic input tokens. The Door supplies the admitted token and spending cap. The EVM adapter may accept an unlisted target only for canonical ERC-20 `approve` calldata (exactly 68 bytes, zero value), on that token, up to that cap, for a spender in the release’s `sign.contracts` on this network. Every other unlisted target is refused. The thread builds the approval and swap, encodes price limits and expiry, and clears any residual allowance when the swap spends less than the approved amount. The wallet can execute an atomic batch when supported. Decision 84 retires the injected reset and on-chain allowance assertion. | 12.8 |
| 75 | Which Uniswap version and router first? | **Decided 2026-12-06:** Uniswap v3 via `SwapRouter02` first (wrapping every swap in `multicall(deadline, [...])` to enforce `limits.expiry`, `ADDRESS_THIS = address(2)` + `unwrapWETH9` for native ETH out, `refundETH` on exact-out); v4 + Universal Router + Permit2 later | 12.8 |
| 76 | Where do USD prices for chain tokens come from without an API key? | **Decided 2026-12-06 (after spike `context/reports/12.8-spike.md`):** Pyth Hermes now requires an API key (since Aug 26, 2026) and `valuation.ts` runs price sources on keyless public workers. Ship a keyless `threads/chain-prices` thread using curated canonical-address Kraken top-of-book (`https://api.kraken.com/0/public/Ticker`, real `bid <= ask`, `<1s` fresh) for majors (`ETH`/`WETH`, `USDC`, `USDT`, `WBTC`/`cbBTC`, `ARB`, `SOL`) with DefiLlama (`https://coins.llama.fi/prices/current/<chain>:<address>`) fallback for long-tail ERC-20s/SPLs (mapping canonical wrapped ETH `WETH9` to native ETH when stale >45s) | 12.8 |
| 77 | How do threads bundle TypeScript and npm packages? | **Decided 2026-12-06 (you, after spike `context/reports/12.8-spike.md`):** build directly inside `threads/<name>/` (`src/` + `package.json` → `bun build --target=browser --external=agentix:thread --minify` → `logic/worker.js`) using `viem` + named `{ abi }` imports from `@uniswap/swap-router-contracts` and `@uniswap/v3-periphery` (~63 KB raw / 17 KB gzip, tree-shaken, stripping harmless library doc URLs so `scan.ts` reports zero undeclared origins). `releases.ts` reads, hashes, and copies only the release files (`agx.json`, `README.md`, `CHANGELOG.md`, icon, `logic/**`, `ui/**`), ignoring `src/`, `package.json`, and `node_modules/` | 12.8 |
| 78 | Should Treasury keep a manual "+ Add network" chain picker, or do network threads propose networks MetaMask-style? | **Decided 2026-12-06 (you):** network threads propose networks via EIP-3085 `wallet_addEthereumChain` (triggered by an explicit thread `add_network` call from the Orb/PairPicker button, or automatically on `4100` in `trade()`), and you approve via one MetaMask-style confirmation card. Approving never overwrites an existing host-configured `chains` node (only inserts unknown chains). Remove Treasury's manual `+ Add network` picker; Treasury shows active networks and any pending network requests (`context/design/12.8-ux-and-networks-plan.md`) | 12.8 |
| 79 | How should creating a new strategy start? | **Decided 2026-12-06 (you):** clicking `+ New Strategy` opens a blank strategy titled `"New strategy"` directly in Strategy Studio with no pre-form forcing an orb or single asset pair up front. Allow `uses: {}` for `draft` templates in `strategy.schema.json` / `composer.wasm` while keeping `deploy` strictly gated on bound lanes + entry + exit | 12.8 |
| 80 | Phoenix: its SDK or its HTTP API? | **Decided 2026-12-08 (you):** the SDK, `@ellipsis-labs/rise` at latest (`0.13.1`, dropping the self-imposed 14-day package-age rule), bundled by `agx build`. It reads Phoenix's public API (markets, candles with mark prices, funding, trader state) and builds order instructions **locally** from that metadata so what gets signed is built by code inside the release hash. Phoenix's server-built bundles (`/v1/ix/*`) are fallback only if spike S1 shows an isolated entry can't be built locally. Evidence: `context/reports/12.9-phoenix-research.md` | 12.9 |
| 81 | Who holds the Phoenix keys, and what wallet interface does the thread speak? | **Decided 2026-12-08.** The orb’s internal Solana wallet is the authority. The thread gets a public account and supported Solana Wallet Standard features through the kit. The host owns keys, signing and submission. Phoenix registration, its co-signer, subaccounts and collateral belong in the thread. A co-signed transaction uses the same authorization as a send. Ship sign-only support when registration requires it. | 12.9 |
| 82 | Which perp mode first? | **Decided 2026-12-08 (you):** `perp::isolated`. A Phoenix isolated subaccount (`subaccount_index > 0`, `max_positions = 1`) holds one position with its own margin, matching `perp::isolated`'s boundary; `perp::cross` (`subaccount_index = 0`, up to 128 positions) after | 12.9 |
| 83 | Phoenix has no devnet. Where do we test? | **Decided 2026-12-08 (you):** (1) a local chain running Phoenix's real mainnet program from spike S3 (LiteSVM with programs dumped from mainnet, or a mainnet-fork validator) for the full door → wallet → fill → kill path; (2) a paper sector on live Phoenix market data for strategies; (3) one small mainnet trade with your funds last. Phoenix is not offered in the U.S. or sanctioned places: you confirm eligibility before (3) | 12.9 |
| 84 | Keep `AgentixCheck` (EVM) and `Lighthouse` (Solana) on-chain balance-assertion guards and swap-only locking in the wallet pipeline? | **Decided 2026-12-08 (you).** Retire the injected balance guards and swap-only account restriction. The Door admits the action. The wallet authenticates the live invocation, orb, release, account and network, rechecks the kill state, validates authorized targets and simulates the transaction before signing. An explicit Treasury operation has its own host authorization. The installed, hash-pinned thread is trusted to encode the admitted action faithfully. The same allowed program can simulate both a trade and a withdrawal successfully. Reconciliation compares the resulting statement with the books after execution. Decision 74 defines the narrow ERC-20 approval permission. | 12.9 |

## The composer's shape

The composer never talks to the outside by itself. It is handed an event, and it hands back either "I need these answers" or "save this, then send that". The host does the talking. This is how protocol libraries are built, and it means a test needs no host: it feeds events in and compares what comes out.

There is also a hard reason. WebAssembly can't wait on a JavaScript promise in the middle of a call, so the composer can't call a tool and wait for it.

### Where the files go

```text
packages/
  spec/                       what the docs show and the code imports
    schemas/                  one JSON Schema file per shape, the source of every shape
    build.ts                  writes types/, runtime/schemas.ts and the field snippets the docs import, from schemas/
    types/                    the TypeScript of each shape, generated from schemas/ (conventions rules 5 and 6)
    runtime/                  the runtime's copy of the schemas, and the loaders that read them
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
| `take(event)` | one event | nothing when it is taken (a door, agent, edit or mission event joins the queue; room data and a clock tick replace what their connection holds), or why it wasn't |
| `next()` | nothing | one of the four answers below |
| `answer(answers)` | the tool answers that were asked for | one of the four answers below |
| `threshold(formula, facts)` | one policy threshold and the sector's facts, with no strategy (decision 30) | true, false, or can't say |

| Answer | Means | The host then |
|---|---|---|
| idle | nothing is waiting | waits for the next event |
| gather | "I need these tool answers" | calls the tools, then calls `answer` |
| commit | "save this, then send that" | saves, sends, then calls `next` |
| refused | the commit is over one write's limit (`commit_too_large`) | stops that deployment and sends nothing; a later `load` resumes from the last save (runtime rule 17) |

## The steps

### 6. The composer, and everything it needs

Steps 6.1e and 6.3 to 6.6b build the composer itself, in Rust, and can be tested with no host. Steps 6.2a to 6.2e moved the old host and its threads onto rooms and tools (built). Steps 6.7a to 6.10b join the composer to the host; 6.7a to 6.8c, 6.9b, 6.10a and 6.10b are built (see the build history).

**The order to build them in.** Mostly by number, with two changes: 6.4a, then 6.5, then 6.3, 6.3c and 6.3b (all five built), then 6.4b and 6.4c (built), since a connection's names are values a formula reads, so formulas come before connections, and both come before blocks run; and 6.7c before 6.7b, since the scout's journal needs the mission's states; 6.2e after 6.2d, which moved the last readers of the old addresses (built), so 6.2e can delete MCP outright. From 6.7a on: 6.7a, 6.7d and 6.7e first (in progress, 2026-11-19), 6.7c after 6.7a; 6.7g beside them in its own worktree; then 6.7e's composer part, 6.7h, 6.7i, 6.7j and 6.7f, all before 6.8a, so the composer is reshaped before it goes on the host. 6.1e needs 6.1a's schemas. 6.1d and 6.2a to 6.2e need nothing from the Rust steps, so a second worker can take them side by side with 6.1e to 6.6b.

---

### 9. The app, and the first small real trade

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
- The gaps between messages of each live room the shipped threads publish, over the run, with their spread, so that what makes data stale (composer overview rule 10) has a measured basis; the rule's threshold and whether an exit runs on stale data are then put to you. Source: the owner, 2026-11-14 ("skip this if no empirical evidence").
- A reply lost on the way back, forced by cutting the network after the send, ending `unknown` and then resolved by `status`. Source: `door.mdx` rules 18 and 20.
- The gate's waits measured against what Binance sends in `Retry-After`. Source: `errors.mdx` rules 7 to 10.
- A closed market seen live, and the door's refusal it gives. Source: `door.mdx` rule 6.
- A venue reset, recorded if one happens in the run, with what reconciliation raised. Source: `laws/reconciliation.mdx`.

Gone after this step:
- "Slippage and delay need 30 live entries" and "the gate's waits, silence after three rechecks" from the build history's list of what is unproven, as each is measured.
- "A stop firing, 30 real fills, ..., a lost reply, a reset" in "Still open, and not tied to one feature".

**Spikes.** The step is spikes; each row of the report is one. Decides, for each: the number goes into the rule it tests, and a number the spec gives that the testnet contradicts goes to you before the rule changes.

**Do.**
- [ ] **Before the live run:** `threads/binance-testnet/logic/worker.js` `onClock` follows errors rule 11. While its own backoff is open, it skips the routine `sayStatement` and quote polls, but keeps `sayReports` and inbound closes, cancels and stops. Unit tests with a 429 double, with and without `retry_after_ms`. On Binance, ignoring 429s on the clock escalates to a 418 IP ban (the Master's ruling, 2026-11-23).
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

#### 9.7g Remaining UX, Strategy Page, Custom Thread Chart, Stop-Loss vs. Exit & 2-Orb Live Pass

**What it is.** Closes the remaining open items from the `9.7` pass alongside upcoming strategy-page edits: external docs cleanup, true freestyle mission composer runs, thread-backed historical Vela charts, removing `"live"` mode from the strategy editor, finalizing the stop-loss vs. strategy-exit venue abstraction, and verifying 2-orb + live sidebar PnL end-to-end.

**Size.** medium

**Read first.** `docs/reference/ui/widgets-and-panes.mdx`, `app/src/components/organisms/mission-chart-drawer.tsx`, `app/src/components/strategy-builder/live-builder.tsx`, `templates/sol-pullback.json`.

**Finished shape.**
- **#5 External docs URL & cleanup:** `EXTERNAL_DOCS_URL` in `app-sidebar.tsx` points to the final public docs URL and the dead internal `/documentation` route (`app/src/routes/_main/documentation.tsx`) is removed.
- **#8 True freestyle mission / on-the-fly composer run:** Starting a mission directly (bare mission / freestyle composer run) opens a mission and lets you build & run a composer graph interactively inside it rather than only deploying a template draft.
- **#9 Thread-backed historical Vela `DataProvider`:** Concluded and live mission charts fetch historical entry→close OHLCV bars and live quotes directly from the mission's venue/thread (`paper-net`, etc.) instead of falling back to real Binance (`BinanceProvider`).
- **#22 Remove `"live"` tab from the Strategy page:** Live strategy monitoring lives solely in the Mission `PanelRight` drawer (`mission-pane-drawer.tsx`), removing the duplicate `"live"` mode from `live-builder.tsx`.
- **#26 Stop-loss vs. strategy-exit dilemma (first-class venue model):** Beyond `9.7f`'s `sp_11` guard and Compliance `venueSupportsStopLoss()`, distinguish **venue-native order stops** (attached SL/TP on entry or resting venue `stop_loss`, e.g. MT5 / CEX) from **strategy-computed exits** (indicator/price `logic` → `market` swap, e.g. Uniswap / DeFi) directly in the strategy builder & spec so strategies adapt cleanly to venue capabilities.
- **2-orb live setup & #27 live sidebar PnL:** Create 2 orbs in `.data/agentix.db`, run a 2-orb strategy end-to-end, verify multi-orb order/entry-type categorization in `Positions` & `Accounts`, and observe tick-by-tick `unrealized_usd` + green/red `Map` updates in the sidebar on a live open position.

**Do.**
- [ ] Wire final external docs URL and delete dead `app/src/routes/_main/documentation.tsx` (#5).
- [ ] Support true freestyle mission creation & on-the-fly composer execution (#8).
- [ ] Build custom thread/venue-backed Vela `DataProvider` for historical entry→close and live mission charts (#9).
- [ ] Remove duplicate `"live"` mode from `live-builder.tsx` now that `PanelRight` hosts Live Strategy View (#22).
- [ ] Design & wire first-class venue-native order stop (MT5/CEX) vs. strategy-computed exit (DeFi/Uniswap) in the strategy builder & spec (#26).
- [ ] Create 2 live orbs, run a 2-orb strategy end-to-end, and verify multi-orb order categorization + live sidebar PnL (`#27`).

**Waits on you.** Final external docs URL, plus any additional strategy-page edits to fold in.

**Done when.** `bun run --filter @agentix/app check`, `cd app && bun test src/`, and `cd host-old && bun run check` pass, and all 6 items above are verified live.

---

### 10. Move the code to its final home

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
- A composer cycle for 50 coins under 5 ms: nearly 10 ms in workerd today (9,740 µs), the trend-trade's four formulas for each coin, 288,000 runs over a day in about 14 seconds (build plan 6.5, spike 2). Each run builds a fresh CEL context, registering the five list functions and converting the JSON, so that is the first thing to measure.
- A sandbox stop without the two-second wait, about 800 stops in a full host-old run (6.6d). It needs a quiet acknowledgement in the kit: the host asks a thread to quiesce, the thread acks only once it starts no new work and every accepted call and its nested calls have ended, nested calls carry their parent's id, host bindings are counted, all under one deadline; a missing ack falls back to SIGTERM, 2 s, SIGKILL. The deterministic cases are in `context/reports/6.6d.md`; a timed-out call is an unknown outcome, never a cancel.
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
- If yes: step 12.7 in phase 12, which moves the host's waiting edges to Effect, one unit per commit, with its finished shape, and its row in the phase table. If no: the kernel's `Clock`, `singleFlight` and `once`, plus one `withDeadline(ms, signal, work)` helper, are named as the host's way to wait, in `packages/README.md`.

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
- If yes: step 12.7 exists in this file with all eight parts. If no: `bun test packages/kernel` passes with `withDeadline`'s tests, and `packages/README.md` names the four pieces.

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

#### 12.3g The first chain thread: `hsk-chain`, spot through HSKSwap

**Built so far (2026-12-03).** The thread, its trades through `evm(env.wallet)`, and its README, icon and panels are built, and `agx test` passes (`context/reports/12.3eg-provider-and-hsk-thread.md`, `context/reports/12.3-fix/`). The outstanding proofs are a mainnet-fork test against the real router (the Anvil test uses a stand-in) and a reconciled real trade. Only the real trade needs a funded mainnet account.

**What it is.** A network thread for HSK Chain whose orb trades spot through HSKSwap, a Uniswap v3 fork, using the wallet. Its market data comes from the pool's swaps and price. The final proof is one small real trade. Built after 12.3e. The reasons are in `context/design/treasury.md`, holes H1, H5, H8, H17 and H20.

**Size.** large

**Read first.** `context/design/treasury.md` · `docs/reference/threads/capabilities/sign.mdx` · `docs/reference/modes/spot/overview.mdx` · `threads/binance-testnet/`

**Finished shape.**

Exists after this step:
- **`threads/hsk-chain`:**
  - `custody: "wallet"`, `sign.chains: ["eip155:177"]`;
  - `sign.contracts`: HSKSwap's SwapRouter `0x56d15cF00b5D853D6eE4CbB1463E6DAD2899fBf5`, its QuoterV2 `0x1095A23A4812185344D9abd5143191D8a3A7E36f`, WHSK and the listed tokens;
  - pools from factory `0x972cA9D1662F5e029cD18327D29026532E84c742`;
  - bars from Swap logs read through Blockscout;
  - quotes from the pool's `slot0`, for display only;
  - a statement read from the orb's balances.

  It builds swaps with the action's `min_out` and `expiry` from the door, and sends approve and swap in one `wallet_sendCalls`:
  - paying out native HSK: `multicall([exactInputSingle(recipient = router), unwrapWETH9(min_out, orb)])`;
  - paying out WHSK or a token: `exactInputSingle(recipient = orb)`;
  - paying in native HSK: the router wraps it from the transaction's value.

  Source: treasury.md H20.
- **Fees and wrapping.** The fee comes from the wallet's journal entry, `l1Fee` included. Wrapping HSK as WHSK is valued one to one. Source: treasury.md H8.
- **README, icon and panels,** as for the other threads.

Gone after this step:
- Nothing. It is new.

**Spikes.**
1. *Is SwapRouter `0x56d1…fBf5` the one HSKSwap's own app uses?* Read the router address from a swap made in the HSKSwap app, on the explorer. Decides: which router `sign.contracts` names.

**Do.**
- [x] The spike.
- [x] Manifest, market data from the pool, quotes, statement.
- [x] Trades through `evm(env.wallet)`: one batch, with the door's `min_out` and `expiry`.
- [x] README, icon, panels.
- [ ] Both directions, native HSK and WHSK, tested against the real router on a fork of mainnet.
- [ ] One real trade of under 5 USDT on mainnet, its fill reconciled.

**Waits on you.** Nothing.

**Done when.**
- `agx test` passes for `hsk-chain`.
- The mainnet trade's journal shows the action, its limits, the hash, the fee with `l1Fee`, and a fill that reconciles with the orb's balances read from the node.

#### 12.3i ZeroDev as a second engine, with no change outside `engines/`

**Built so far (2026-12-03).** `engines/zerodev.ts` and its registration are built, and the pipeline is tested with ZeroDev's bundler mocked at its HTTP edge (`context/reports/12.3ih-zerodev-and-transfers.md`). Still owed are the spike and the swap through both engines on a test network, which wait on Openfort and ZeroDev keys.

**What it is.** ZeroDev's ERC-4337 Kernel accounts as an engine: an atomic batch, an optional paymaster, and a key per orb. It proves the engine contract's second way to send. The reasons are in `context/design/treasury.md`, holes H10 and H16.

**Size.** medium

**Read first.** `context/design/treasury.md` · `docs/reference/threads/bindings/wallet.mdx`

**Finished shape.**

Exists after this step:
- **`packages/wallet/src/engines/zerodev.ts`** and one line in `engines/index.ts`:
  - `custody: "local"`, with the owner key sealed in the keychain, one per orb (decision 61);
  - `account: "smart-4337"`, `broadcast: "engine"`;
  - `prepare` signs the user operation with the local owner key and returns its hash before `submit` sends it to the bundler; `status` turns it into a real transaction hash through `eth_getUserOperationReceipt`;
  - `chains` are read from where its bundler answers.

  Source: treasury.md H10 and H16.

Gone after this step:
- Nothing. It is new.

**Spikes.**
1. *Does ZeroDev run a bundler for HSK Chain, chain 177?* Ask its bundler endpoint for `eth_supportedEntryPoints` on chain 177. Decides: whether HSK Chain is in its `chains` now or later.

**Do.**
- [ ] The spike.
- [x] `engines/zerodev.ts` and the line that registers it.
- [ ] The same viem script from 12.3e run through ZeroDev.

**Waits on you.** Decision 61.

**Done when.**
- `git diff --stat` for the step touches only `packages/wallet/src/engines/` and its tests.
- The 12.3e script swaps through both Openfort and ZeroDev on a test network.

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
1. *Does `cel-core` let a custom type carry exact arithmetic through `+`, `-` and comparisons?* Add a type wrapping a 256-bit integer and run the cases. Decides: a custom type, or amounts as decimal strings with the five list functions taught to read them.

**Do.**
- [ ] The spike.
- [ ] The money type, with its case file.

**Waits on you.** Nothing.

**Done when.** A case file runs a formula that adds `1000000000000000000` wei to itself and compares it exactly, with no `money_too_large`.

#### 12.6 One address per thread: instances and bindings

**What it is.** Every running copy of a thread in a sector gets one id, its **instance**, and every road into a thread reaches it by that id, there and back: a strategy's reads, gathers, effects and room subscriptions; the door; the scout; secrets, private storage and the worker itself. Today a deployment turns the orb you chose back into a thread name, so every road but the door guesses which orb was meant. Each road guesses differently, and a data thread's credentials, storage and rooms have no clean owner. Agreed by Opus, Neon and Astra on 2026-12-05, after the owner's "one id, a clean connections API" (Master thread, runs 509–538).

**Why now.** `threads/reactive` is a data thread that two sectors run with different settings (testnet and mainnet), and the Reactive demo needs that. Today their rooms would overwrite each other, their workers wouldn't start from a subscription, and their secrets would need a second set of tables (the uncommitted `0050-sector-thread-bindings`). Separately:
- a strategy with two orbs on the same venue reads the first orb's balance for both;
- `hsk-chain` keeps every orb's orders in one unversioned `env.store` key, which can lose a real order;
- the candle helper can lose bars when two workers write the same chunk.

**Size.** very large, so it lands as five sub-steps, 12.6a to 12.6e, each with its own tests and commit.

**Read first.**
- `context/design/instances-and-bindings.md` (the combined design spec, rejected alternatives, failure matrix, and full sign-off checklist from Master runs 509–540).
- The Master thread, runs 509–540, for the design and the Neon, Astra and Opus reviews.
- `docs/concepts/strategies.mdx`, `docs/concepts/threads.mdx` ("Combining threads is a strategy's job"), `docs/concepts/rooms-and-tools.mdx` (a thread answers a clock message at once and reads afterwards), `docs/reference/composer/uses-inputs-rooms.mdx`, `docs/reference/threads/rooms/overview.mdx`, `docs/reference/threads/bindings/overview.mdx`, `docs/reference/threads/kit/call.mdx`.
- The code where identity or concurrency breaks today:
  - `host-old/src/composer/orb-ref.ts:45` (`bindOrbs`);
  - `composer/manager.ts:84` and `:125` (the first lane);
  - `reflex/pure-tools.ts:150` (`resolveThreadFromUses`);
  - `infrastructure/declared.ts:124` (`deliverTool`);
  - `infrastructure/rooms.ts:28` (`Publisher`, `Who`);
  - `packages/composer/src/cycle.rs:174`, `:302`, `shapes.rs:30`, `host-old/src/composer/runtime.ts:773` (a room's message is kept under one name, so two names for one room overwrite each other);
  - `tradespace/sector-threads.ts:85` and `tradespace/orbs.ts:106` (a thread is installed in a sector before any orb exists);
  - `sandbox/secrets.ts:43` (each secret's encryption is bound to `[thread, orb_id, name]`);
  - `sandbox/sandboxes.ts:127` (`storeRoute`), `:589` (worker identity), `:717` (`roomsChanged`);
  - `sandbox/kit.ts:70` (`paperRoom` checks the `{orb}` room pattern);
  - `packages/spec/schemas/journal.secret-stored.schema.json:97` (`orb_id` required);
  - `composer/door-bridge.ts:298` (the one road that works);
  - `trading/valuation.ts:152`, `reflex/studio.ts:569`, `agents/reads.ts:106` (the `orb 0, sector 0` callers);
  - `threads/hsk-chain/logic/worker.js:29`–`:62`, `:224`–`:325`, `:417` (the shared order book, the order recorded only after it is sent, the statement read inside the clock handler);
  - `threads/binance-testnet/logic/market.js:61`–`:75` (a 500-bar chunk read, merged and written back with no version);
  - `packages/wallet/src/chain-types/evm/provider.ts:318`, `:520` and `host-old/src/wallet/sign-handler.ts:250`, `:770` (the batch id is made at send time; the durable send record and its lookup).

**The model, in six lines.**
1. **"Installed" stays the sector's list of threads.** `sector_threads(sector_id, name, state, installed_at)` is unchanged. You install `binance-testnet` in a sector with no orbs, then make orbs on it (`orbs.ts:106`).
2. **An instance is one running copy of a thread in a sector, with a stable address even while its worker sleeps:** `instances(id, sector_id, thread, release_hash, state)`. Each orb owns one instance of its network thread (`orbs.instance_id`). Installing a data thread in a sector makes its instance. There is one per sector today; the id leaves room for a second, separately configured feed later. Two Binance accounts are two instances. Four strategies on one configured feed share one.
3. **The instance's id is its address; the release is what it runs now.** Upgrading changes `instances.release_hash` and nothing else: bindings, secrets and storage stay.
4. **A template names the kind; a deployment picks the instance** (decision 71). `deployment_bindings(deployment_id, handle, instance_id, stopped_at)` records the exact choices you approve. An `orb` handle binds to the orb you chose and a `thread` handle to the sector's instance of that thread. The approval shows and hashes them.
5. **Every road resolves `(deployment, handle)` → instance through one function, and room messages carry the strategy's room key back.** Calls, gathers, effects, rooms and the door all go through `targetOf`. The composer gets each room's own key, so two orbs on one venue never collide. The thread name still tells the composer which tools and rooms exist (the model); the instance tells the host who answers (the socket).
6. **Money keeps the orb id.** Actions, trades, positions, fills, the journal's money entries and the wallet's tables stay keyed by `orb_id`, since they're about the account. Only what belongs to a running thread moves to `instance_id`. `actions.thread_id` is the one money column that pointed at `threads(id)`; it re-points to `instances(id)`, with the old ids kept (`missions.thread_id` was dropped in `0039`).

**Finished shape.**

Exists after this step:
- **Tables and the migration:**
  - `sector_threads`, unchanged;
  - `instances(id, sector_id, thread, release_hash, state)` and `orbs.instance_id`;
  - `deployment_bindings` (replaces `deployment_lanes`; an orb handle's row keeps `stopped_at`, so a lane still stops alone);
  - `instance_secrets(instance_id, name, value, legacy_aad, …)` and `instance_storage(instance_id, data, version, …)`;
  - `thread_store` gains a `version` per key (below).
  - One migration fills them from today's rows:
    - each attached network thread row becomes its orb's instance, keeping `threads.id` as `instances.id`, so `actions.thread_id` needs no remapping. Data-thread instances are numbered after the highest kept id;
    - each data thread installed in a sector gets an instance on the current installed release;
    - `actions` is rebuilt under `PRAGMA defer_foreign_keys = ON` so `thread_id` references `instances(id)`, keeping `action_final_stays`, `actions_by_mission` and `actions_by_state`. Every host query reading `FROM threads` reads `instances` instead (`door.ts`, `trading.ts`, `reconcile.ts`, `expectations.ts`, `chain-limits.ts`, `revoking.ts`, `kills.ts`, `valuation.ts`, `tradespace/orbs.ts`, `threads/releases.ts`);
    - `secrets` rows move to `instance_secrets` with their old binding (`[thread, orb_id, name]`) in `legacy_aad`. A SQL migration can't reach the keychain's master key, so the host re-encrypts them under `["instance", instance_id, name]` once the keychain unlocks at startup, then clears `legacy_aad`. A `get` that comes first re-encrypts that row on the spot;
    - `thread_storage` rows move to `instance_storage`;
    - lanes become orb bindings, and each deployment's `thread` handles bind to its sector's instance;
    - a template version whose file names an orb by id is rewritten to that orb's network thread and its hash computed again. A running deployment keeps running and isn't offered a false upgrade.
- **Spec schemas (`@agentix/spec`):** `journal.secret-stored.schema.json` carries `instance_id`, with `orb_id` optional, so a data thread's secret is journaled without `orb_id: 0`. Room schemas drop the `{orb}` hole.
- **One resolver** in the host, beside the door's lane lookup, which becomes its first user: `targetOf(deployment, handle) → instance`. It refuses a handle with no binding, a stopped lane, or an instance in another sector, each by handle.
- **Who can be asked.** A target is an instance, or a release's **public worker**: one per release, with no secrets and no private storage, which reads and writes only the shared public store.
  - Studio and the price source use the public worker.
  - Studio fetches any missing public data while it prepares a test, through the public worker's `bars` tool. The replay itself then runs against those fixed inputs, read-only, with no venue calls (Astra).
  - A tool that needs a secret refuses on the public worker with "this needs an instance", never by reading sector 0's.
- **Callers:**
  - The tool router's `Caller` is `door`, `host` or `agent`, each with a target. A thread is never a caller.
  - `deliverTool` hands a call to the instance's worker in one branch.
  - The scout reads a data thread through its sector's instance, and an orb's thread through the orb's instance.
- **Rooms, there and back through the composer:**
  - The router keeps the newest message per `(publishing instance, room)`, so two sectors' `data.reactive.events` never meet.
  - In `packages/composer`:
    - `load` and `load_version` return `{ key, from, room, last }` per declared room, where `key` is the room's key in `strategy.rooms`.
    - `DataEvent` (`shapes.rs:30`) takes an optional `key`, which `apply_event` (`cycle.rs:302`) uses when present.
    - `room_aliases` (`cycle.rs:174`) becomes `BTreeMap<String, Vec<String>>`, so a replay event naming a concrete room updates every key that maps to it.
  - In `host-old/src/composer/runtime.ts:773`, the host:
    - resolves `from` through `targetOf`;
    - subscribes once per `(instance_id, room)`, never per bare room string;
    - hands each message to every strategy key bound to that pair.

    That covers both two orbs publishing `statement.{thread}` and one feed under two keys.
  - A thread listens only to the host's `clock.*` rooms.
  - The `{orb}` hole in room patterns goes, since the instance is the scope.
    - The host's statement and order-report watches learn the orb from the publishing instance.
    - `paperRoom` (`sandbox/kit.ts:70`) and `HOST_ROOMS` (`infrastructure/declared.ts`) move to the names without `{orb}`, so a paper orb still keeps the real thread's statements out of its paper rooms.
- **Workers:**
  - One live worker per instance, keyed by `instance_id`. A release change stops the old worker after its calls in progress finish (up to their deadline) and only then starts the new one.
  - `onWanted(instance, rooms)` **starts** a cold worker when the first listener joins. Today it only tells workers already running.
  - Demand is the room listeners plus the calls in progress, plus an orb's own `listens` and open orders, as `listening(orb)` does today. There's no new reference count.
  - Workers stay concurrent; there is no queue in `thread.js` (decision 72). A clock handler answers at once and does its reading afterwards (`rooms-and-tools.mdx`), and that later work runs outside any queue anyway. So the guarantee lives in versioned writes, below.
- **Stores, each with one rule:**
  - `env.secrets` and `env.storage` belong to the instance. `env.storage` is written only through the kit's `record()`, a versioned write that retries on a clash.
  - **`env.store` stays a plain store the thread shapes as it likes,** shared by every instance of that thread, for public data only. The host never learns what a candle is (your rule: no market-data record in the platform). What changes:
    - each key gets a version, and a write names the version it read: `put(key, value, version)` refuses a stale one, as `env.storage.write` does;
    - the three copies of the candle helper (`threads/{paper-net,binance-testnet,truemarkets-uat}/logic/market.js`) become one kit helper. It puts the source in its keys (venue or chain, interval, assets, contract), so testnet and mainnet never mix, and it merges and retries on a clash, so no bar is lost;
    - the store is read-only during a replay (6.10a), as today.
- **The `hsk-chain` order book (12.6a, lands first).**
  - **The bug.** `hsk-chain` keeps every order it sent, and every action id it answered "cancelled before sending", in one `env.store` key, `hsk-chain:orders:v1` (`worker.js:29`, `:47`–`:62`). It has four faults:
    1. **The store is per thread, not per orb,** so every HSK orb in every sector shares one order book. Orb B's `status` can find orb A's order and ask B's wallet about A's batch.
    2. **Each write puts back the whole book it read earlier,** with no version. Two trades each add an order, and the second write erases the first.
    3. **The order is recorded only after it is sent** (`worker.js:224`–`:289`). `trade` checks the cancel mark, awaits `wallet_sendCalls`, and only then records the order. A `cancel` in between answers "cancelled" for an order that is going out. A crash after the wallet accepts the batch leaves no record.
    4. **An erased or unrecorded order is real money.** Its swap is on chain, but `status` answers `not_found`, and the door reads that as never placed.
  - **The fix:**
    - The order book lives in `env.storage`, which is per orb today and per instance after 12.6b. `hsk-chain` already holds `storage::isolated`.
    - The versioned retry loop that `binance-testnet` and `truemarkets-uat` each copy (`binance-testnet/logic/worker.js:208`) moves into the kit as `record(env.storage, change, empty)` and `recorded(env.storage, empty)`. All three threads use it. Its `change` can refuse, so a check and a write happen in one versioned step, which closes the same check-then-record gap in the other two threads.
    - **One stable request id per send.** `trade` derives it from the action (the action id and its attempt). One action can have several sends, so the id names the exact one (Astra). The wallet's existing send record stays the single source of truth:
      - the thread passes the id as the `id` field of `wallet_sendCalls`, which EIP-5792 lets the caller set;
      - the provider uses it instead of making one (`provider.ts:520`);
      - the host stores it on the `wallet_sends` row as `request_id`. A second send with the same id returns the existing send and submits nothing;
      - `getCallsStatus` (`sign-handler.ts:770`) also finds a row by `request_id`, which works after a restart. The in-memory map (`provider.ts:318`) is no longer what recovery relies on.
    - `trade`, in one versioned step, refuses if the action is marked cancelled, and otherwise records `orders[id] = { state: "sending", request_id }`. Only then does it call `wallet_sendCalls`. Afterwards it records the reply the same way.
    - `cancel(target)`, in one versioned step: if the order is recorded, it doesn't mark it cancelled and answers the order's state; only an unrecorded order is marked cancelled.
    - `status` for a `"sending"` order asks the wallet by its `request_id`. It answers what the wallet knows, and `not_found` only if the wallet never got the send.
    - The clock handler answers at once and reads the statement afterwards, as `rooms-and-tools.mdx` says (`worker.js:417` awaits it inline today).
    - `readOrders` and `saveOrders` go.
  - **Existing data.** A migration splits the `hsk-chain:orders:v1` row by action id (`actions.id` is the text primary key). Each order and each cancel mark goes to the storage of the orb whose action it was; an id with no action is logged and dropped. Then the row is deleted.
  - **Why it lands before the rest.** It needs neither instances nor decision 71.
- **Routes and app:**
  - `GET/PUT/DELETE /instances/:id/secrets[/:name]` serves orbs and data threads alike. It refuses a write or delete when the instance isn't active, its sector is archived, or its orb is archived. The sector's threads list returns each instance's id.
  - Both the uncommitted data-thread credentials form and the existing orb credential screens move to `/instances/:id/secrets`: `app/src/api/hooks/use-orbs.ts:386`–`:401`, `app/src/routes/_main/observatory/orbs/$orbId.tsx:155` and `:372`, and `app/src/api/wiring.test.ts:30`. The form edits the instance's current release, never a historical one being viewed.
  - The deploy screen asks for an orb per `orb` handle, from the sector's orbs whose network thread matches. The strategy builder stops writing orb ids into the file.
- **Docs:**
  - `uses-inputs-rooms.mdx`: an orb handle names a network thread, and the deployment picks the orb.
  - `strategies.mdx`: bindings at deploy.
  - The rooms overview: scoped by instance, no `{orb}` hole, threads listen to `clock.*` only.
  - Bindings and secrets: by instance.
  - `store`: public data only, versioned writes, the thread's own format.
  - The sector and orb concept pages: installed threads and their instances.
  - The glossary: "instance".

Gone after this step:
- `composer/orb-ref.ts` whole (`bindOrbs`, `boundFile`, `withOrbIds`, `orbIdsOfFile`, `orbNetworkThread`), and the app's `bindDocOrbs` and `orbIdsOfDoc`.
- `resolveThreadFromUses`; the first-lane query in `manager.ts` and its copy at `reflex/commands.ts:932`.
- Every `orb_id: 0` and `sector_id: 0` sentinel, in valuation, studio, reads, declared and sandboxes.
- Tables `threads`, `deployment_lanes`, `secrets`, `thread_storage`. (`sector_threads` and `thread_store` stay.)
- The three copies of the candle helper in `threads/*/logic/market.js`.
- The uncommitted `0050-sector-thread-bindings` migration, its two tables, and the `/sectors/:id/threads/:sub/secrets` routes. They're never committed.
- `Caller`'s thread form and its `calls` check, the manifest's `calls`, the kit's `call()` export and `docs/reference/threads/kit/call.mdx`.
- `/orbs/:id/secrets`, replaced by the instance route.

**Spikes.**
1. *How many saved template versions name an orb by id?* Count them in a copy of a dev database. Decides: whether the rehash needs a step of its own.
2. *Does the startup re-encryption read and reseal every row of `secrets` in a copy of a dev database?* Run it against a copy with the real keychain. Decides: whether a missing or rotated keychain entry needs handling.
3. *Does each engine (local, Openfort, ZeroDev) accept a caller-supplied batch id, or must the host map it to the engine's own handle?* Read each engine's `sendCalls` path. Decides: whether `request_id` is passed through or stored beside the engine's handle.

**Sub-steps.** Each is its own commit, with its tests run one file at a time and logged under `context/reports/12.6<x>-*.log`. The full suite runs once, at the end of 12.6e.
- [x] **12.6a, the `hsk-chain` order book.** Worker 4: the kit's `record()`, `hsk-chain`, `binance-testnet`, `truemarkets-uat`, the provider's caller-supplied id. Worker 3: `wallet_sends.request_id`, `getCallsStatus` by it, and the migration that splits the old row. Ships now; doesn't wait on decision 71.
- [x] **12.6b, the data, the resolver and secrets.** Worker 3:
  - the migration (instances, bindings, instance secrets with the startup re-encryption, instance storage, the `actions` rebuild);
  - instances written where orbs are made and threads installed;
  - `followInstalled` moving `instances.release_hash`;
  - `targetOf`, used by the manager, gather, effects, the door and the scout;
  - `deliverTool` in one branch and `Caller` without threads;
  - the public worker for Studio and valuation;
  - `/instances/:id/secrets` with its refusals;
  - the journal schema;
  - dropping the uncommitted 0050 work.
- [x] **12.6c, rooms, the composer and workers.** Worker 4: `packages/composer` (`{ key, from, room, last }`, `DataEvent.key`, `room_aliases` as a list). Worker 3: rooms keyed by `(instance_id, room)`, the runtime subscribing once per pair and handing out by key, `{orb}` gone with `paperRoom`, `HOST_ROOMS` and the room schemas, workers keyed by instance, the cold start from `onWanted`, and stopping the old worker before the new one on an upgrade.
- [x] **12.6d, the store and the kit helper.** Worker 3: `thread_store.version` and the versioned put in `storeRoute`. Worker 4: the one candle helper in the kit, the three `market.js` copies deleted, `call()` gone, every thread's `agx test`.
- [x] **12.6e, the app and docs.** Worker 4: the deploy screen's orb picks, the builder writing no orb ids, every credential screen on `/instances/:id/secrets`, and the docs listed above.

**Waits on you.** Nothing — decision 71 approved 2026-12-05.

**Done when.** Each of these is a test that fails on today's code and passes after:
- **12.6a, the order book, on a stub wallet:**
  - two trades sent together on one orb, then `status` for each, find both orders. Today the first answers `not_found`.
  - the wallet accepts a swap, the worker is stopped before it saves the reply, and the host restarts. `status` recovers that same send, and the wallet saw exactly one submission (Astra).
  - a `cancel` that wins before the send: the wallet sees zero sends, and `trade` refuses.
  - a `trade` that wins: `cancel` never answers "cancelled".
  - orb B's `status` for orb A's action answers `not_found`.
  - the migration puts each order of a saved shared book into its own orb's storage.
- **12.6b:**
  - **Two orbs, one venue (calls and effects):** one sector, two `hsk-chain` orbs, one strategy with `main` → A and `hedge` → B on their own stub nodes. `main.statement` and `hedge.statement` return each orb's own balance; an effect on `hedge` reaches B's worker; the door admits `hedge`'s trade against B.
  - **Installed with no orbs:** installing a network thread in a sector with no orbs succeeds, shows in `GET /sectors/:id/threads`, survives a restart, and lets you make the first and second orbs on it.
  - **One thread, two sectors:** the same data thread in two sectors with different secrets. Each worker reads only its own secret and storage.
  - **Secrets:**
    - an orb secret sealed under the old binding decrypts after the migration and is resealed in `instance_secrets`;
    - a data thread's secret writes a valid `journal.secret-stored` entry without `orb_id: 0`;
    - `PUT` and `DELETE /instances/:id/secrets/:name` refuse an archived sector, an archived orb, or an instance no longer installed.
  - **Refusals, each in its own words:**
    - a deploy without an orb for an `orb` handle;
    - an orb from another sector, or with the wrong network thread;
    - a public-worker call to a tool that needs a secret.
  - **Upgrade:** a new release keeps the instance id, bindings, secrets and storage.
- **12.6c:**
  - **Two orbs, one venue (rooms):** with the strategy above subscribing to `acct_main` (`from: "main"`, `statement.{thread}`) and `acct_hedge` (`from: "hedge"`), each key receives its own orb's statement without overwriting the other. One feed bound under two keys delivers to both.
  - **Two sectors:** a room published in one sector never reaches a listener in the other.
  - **Cold start and sharing:**
    - after a host restart, a deployment subscribing to a data thread's room starts its worker;
    - four deployments on that instance share one worker;
    - stopping one leaves it running for the other three;
    - stopping the last lets it idle out as today.
  - **Upgrade:** the old worker has stopped before the new one answers.
  - **The money path isn't held up:** holding a slow `clock.5s` read open on a worker doesn't delay a `trade` or `cancel` on the same worker.
- **12.6d:**
  - two workers writing bars with different times into the same chunk keep every bar;
  - a stale `put` is refused;
  - testnet and mainnet bars of the same pair never share a key;
  - a replay can't write the store.
- **12.6e:** the deploy screen offers only matching orbs from the sector; the builder's saved file names no orb id; the orb credential screen and the data-thread form both save through `/instances/:id/secrets`.
- **At the end:**
  - **The grep:** `host-old/src` has no `bindOrbs`, `resolveThreadFromUses`, `deployment_lanes`, `thread_storage`, `orb_id: 0`, `sector_id: 0` or `calls:` left, and the manifest schema has no `calls`.
  - **The full suite**, once;
  - `agx test` for every thread in `threads/`;
  - `rules.test.ts`;
  - `bunx tsc --noEmit` for the host, the app and each package;
  - `cargo test` in `packages/composer`.

#### 12.8 Multi-network `assets` tool, in-thread TS builds, Uniswap v3 (`Base` + `Arbitrum`), and keyless chain prices

**What it is.** Adds the normative `assets` catalog tool (plus `instruments({ assets })` lookup), lets threads build TypeScript + tree-shaken npm deps in place inside `threads/<name>/`, ships a keyless chain price source (`threads/chain-prices`), and delivers a multi-network `threads/uniswap` (Uniswap v3 on Base and Arbitrum) proved end-to-end on Anvil forks and in Arc over CDP.

**Size.** large

**Read first.** `docs/reference/threads/tools/instruments.mdx` · `docs/reference/threads/release.mdx` · `docs/reference/threads/assets.mdx` · `docs/reference/threads/capabilities/sign.mdx` · `context/reports/12.8-spike.md`

**Finished shape.**

Exists after this step:
- **Part A (`assets` & `instruments({ assets })` spec):** `tool.assets.{input,output}.schema.json`, updated `tool.instruments.{input,output}.schema.json` supporting `{ assets } -> Instrument | null`, `manifest.schema.json` carrying `sign.contracts`, normative `assets` tool spec + separate non-normative `env.store` lazy-TTL caching guide, `sandboxes.ts` `instrument()` calling `instruments({ assets })`, `agx test` verifying `assets` and `instruments({ assets })`, and `assets` + `instruments({ assets })` implemented in `paper-net`, `binance-testnet`, `hsk-chain`, and `truemarkets-uat`.
- **Part B (In-thread builds, chains, and signing hardening):**
  - `releases.ts` reads, hashes, and stores only release files (`agx.json`, `README.md`, `CHANGELOG.md`, icon, `logic/**`, `ui/**`), ignoring `src/`, `package.json`, and `node_modules/` inside `threads/<name>/`; `bun run agx build <dir>` bundles `src/worker.ts` → `logic/worker.js` with `bun build --target=browser --external=agentix:thread --minify`, strips harmless library doc URLs, and runs `scan()`.
  - `evm.check()` implements decision 74 (strict 68-byte `approve`, `value === 0n`, `to === limits.inAsset`, `spender` in `sign.contracts`, `amount <= max_in`, `payload.length >= 2`).
  - `simulateEvmBatch()` surfaces `gasUsed` and `pipeline.ts` passes a buffered `gasLimit` into `ct.build()` instead of falling back to hardcoded `500_000n`.
  - `sign-handler.ts` enforces `request.chainId === ctx.chainId` and `chain === storedLimits.chain`; `POST /orbs` validates provider coverage against the initial network(s) being activated; `trading.ts` fixes `base_qty` `overrideMinOut`.
  - Migration `0056-uniswap-chains` seeds Base (`eip155:8453`), Arbitrum One (`eip155:42161`), Ethereum (`eip155:1`), Optimism (`eip155:10`), and Unichain (`eip155:130`) with Calibur v1.1.0; `scripts/deploy-agentix-check.ts` deploys `AgentixCheck.sol` onto forks/RPCs.
- **Part C (`threads/uniswap` + host/app picker):**
  - `threads/uniswap/` built in-place (`src/*.ts` + `package.json` with `viem` + named `{ abi }` from `@uniswap/swap-router-contracts` & `@uniswap/v3-periphery` → `logic/worker.js`), supporting Base (`eip155:8453`) and Arbitrum One (`eip155:42161`), `SwapRouter02` (`multicall(deadline, ...)` on every swap, single-hop + 2-hop via WETH, `address(2)` + `unwrapWETH9` + `refundETH`), `QuoterV2` quotes/sized quotes, `Multicall3` `aggregate3` statement scanning active tokens per enabled network, `https://tokens.uniswap.org` (+ synthesized `native:eip155:<chainId>`, dropping `ipfs://` logos) cached in `env.store` with lazy TTL, GeckoTerminal pool OHLCV (orienting via `relationships.base_token.data.id`, cached in `env.store`, `429` backoff), and 12.6 CAS order book + `request_id` recovery.
  - Host `GET /threads/:id/assets` answered by the thread's public worker (optionally filtered to an orb's enabled networks), plus a token/pair picker in the Strategy Builder.
- **Part D (`threads/chain-prices`):** Keyless price-source thread combining curated canonical-address Kraken top-of-book (`https://api.kraken.com/0/public/Ticker`, real `bid <= ask`, `<1s` fresh) for majors (`ETH`/`WETH`, `USDC`, `USDT`, `WBTC`/`cbBTC`, `ARB`, `SOL`) with DefiLlama (`https://coins.llama.fi/prices/current/...`) fallback for long-tail ERC-20s/SPLs (mapping canonical WETH9 to native ETH when wrapped timestamps lag >45s, and rejecting confidence `< 0.8`).
- **Part E (Proof):** Automated Base + Arbitrum Anvil Prague fork integration test proving buy, reconciliation, sell-back, kill-close, and multi-network switching on one orb; plus live UI verification in Arc over CDP with screenshots in `context/reports/12.8-arc/`.

Gone after this step: hardcoded `500_000n` swap gas fallback; cross-chain signing limit gap; host `instruments({})` full-dump assumption.

**Spikes.** Completed 2026-12-06 in `context/reports/12.8-spike.md` (verified `viem` + named `{ abi }` tree-shaking at 62.8 KB / 16.7 KB gzip, `workerd` execution, Base & Arbitrum Prague EIP-7702 + Calibur + `AgentixCheck` + `SwapRouter02` swaps including native ETH traces, GeckoTerminal pool orientation, and DefiLlama pricing).

**Do.**
- [x] Part A: `assets` + `instruments({ assets })` schemas, docs, host `sandboxes.ts` / `agx test`, and `assets` in the four existing threads.
- [x] Part B: `releases.ts` release-only hashing/copying, `agx build`, decision-74 `evm.check()`, `eth_simulateV1` `gasLimit`, cross-chain `sign-handler.ts` & `POST /orbs` hardening, Base/Arbitrum `chains` migration, and `deploy-agentix-check.ts`.
- [x] Part C: `threads/uniswap` built in-place + `GET /threads/:id/assets` + Strategy Builder token picker.
- [x] Part D: `threads/chain-prices` keyless Kraken top-of-book + DefiLlama fallback price source.
- [x] Part E: Base + Arbitrum Anvil Prague fork full-stack Door + kill-close integration test (`host-old/tests/integration/uniswap-e2e-fork.test.ts`) + live Arc CDP walkthrough with screenshots (`context/reports/12.8-arc/`).

**Waits on you.** Decisions 73, 74, 75, 76, 77, 78 and 79 (all settled 2026-12-06).

**Done when.** `cd packages/spec && bun test`, `cd packages/wallet && bun test`, `cd host-old && bun test tests/unit/rules.test.ts tests/integration/uniswap-e2e-fork.test.ts`, `bun run agx test threads/uniswap`, `cd app && bun test && bun run build` all pass, and the Arc CDP run shows an orb funding, buying WETH on Base, selling/killing back, and switching on Arbitrum.

#### 12.8f–12.8i Post-walkthrough fixes: MetaMask-style thread network addition, readable assets, mission UX & blank strategy Studio

**Plan.** `context/design/12.8-ux-and-networks-plan.md` (Decisions 78 & 79).

- [x] **12.8f:** MetaMask-style network addition via `add_network` tool + EIP-3085 `wallet_addEthereumChain` in `threads/uniswap`, host `sign.chains` + no-clobber RPC fixes, `POST /orbs/:id/networks/request` & `GET /orbs/:id/networks`, shared `<NetworkProposalDialog />`, remove manual `+ Add network` from Treasury, Orb/PairPicker enable triggers, fork E2E proving Arbitrum via thread proposal.
- [x] **12.8g:** Universal human-readable asset & network display using `GET /threads/:id/assets?assets=...` + host `GET /treasury/chains` (zero hardcoded token lists in host or app).
- [x] **12.8h:** Mission, spot ledger (fee currency, venue badge, `Realized`), `OrbAccountBlock`, closed-mission SSE transition, `Drain` copy, layout overflow fixes, Treasury formatting, Threads rail deduplication, and `Chain Prices` display name.
- [x] **12.8i:** Instant blank `"New strategy"` directly in Studio (`uses: {}` draft in `strategy.schema.json` + `composer.wasm` + composer docs; replace `/strategies/new` pre-form).

#### 12.9 Phoenix: the first perp mode, on Solana

**What it is.** Prove one isolated market position on a local Solana chain through the normal Door, installed thread and orb signer. Use one market and a funded local fixture. Open, observe the fill, close with `reduce_only`, and reconcile. This is the first milestone of 12.1 for `perp::isolated`.

**Size.** large

**Read first.** `docs/reference/threads/bindings/wallet.mdx`, `docs/reference/threads/capabilities/sign.mdx`, `docs/reference/modes/perp-isolated/overview.mdx`, and `context/reports/12.9-phoenix-research.md`.

**Finished shape.**

| Owner | Work for the first milestone |
|---|---|
| Public wallet binding and manifest | Threads use the orb account on an approved network via `env.wallet` and the chain’s standard methods. Specify when a request may sign, which destinations are authorized, observable refusal, batch capability and send status. Keep examples usable by any network thread. |
| Host and wallet internals | Use the existing invocation, release trust, kill switch, send record and recovery paths. Validate the actual message and simulate before signing. Pass the serialized Solana message bytes to the signer. The local provider currently falls back to empty EVM calldata when those bytes are absent. Persist the bytes or provider handle and submit through the configured node or provider. The current Solana handler returns a signer ID before broadcast and constructs a placeholder EVM transaction. Replace it with a typed Solana path and prove submission by looking up the signature on the validator. Keep retries tied to the original message. Remove Lighthouse injection from the Solana adapter and its dependency as this path lands. |
| Door, mode and books | Admit the order and classify risk from the trusted action. Use shared order and statement fields for direction, quantity, isolated position identity, fill, fee and realized PnL. Keep collateral in equity while it is posted. Reconcile the opened position and the final balance from the venue statement. |
| Network thread | Own the SDK, endpoints, program addresses in its manifest, instruction builders, registration and co-signer, collateral movement, subaccount layout, lot conversion and parsing of fills. Put venue-specific user actions in its panel. Use an explicitly authorized operation for registration or collateral movement. A venue withdrawal needs its own explicit authorization in the thread. The wallet cannot distinguish it from a trade that targets the same program. |
| Existing swap threads | Own approval sizing, router calls, recipient, price bounds, expiry and any cleanup of unused allowance. Preserve atomic approve-and-swap on capable accounts. An atomic request on an incapable account must fail before sending any call. |

**Spikes.** Record results and unresolved gates in `context/reports/12.9-spikes.md` when run.

- **S1.** Build instructions for a market entry and reduce-only close with the pinned SDK. For registration, distinguish fetching instructions from a fresh account actually confirmed with the onboarder’s co-signature. A pre-registered local fixture is sufficient for the first milestone. Fresh registration remains a gate for live use.
- **S2.** Bundle the thread with `agx build`, load it in workerd and exercise the SDK builder and required network reads there.
- **S3.** Load the real program and required account state locally. Pass only when a transaction signed by the orb changes an isolated position and the validator reports the change. Record signature, account, before and after state. A loaded program or simulated transaction alone leaves S3 open.
- **S4.** In the thread, check the lot size, units and collateral requirements for the selected fixture. The research report tracks the wider margin-tier work.

**Do.**

- [x] Establish the S1 and S2 fixture and SDK path. Document how to seed the local market, collateral and trader.
- [x] Wire the standard Solana account and sign-and-send path. Resolve instruction targets from the message or refuse unsupported address tables. Apply scope, kill and simulation checks to the exact message before signing. Exercise denial, submission, confirmation and restart through the host binding. If a co-signature is needed, bind the returned signature to that same authorized message.
- [x] Build the market open and reduce-only close in `threads/phoenix`. Implement only the shared mode, Door and accounting changes exercised by this round trip. Run S3, reconcile the result and test that freeze blocks a new signature.
- [x] Migrate the existing EVM swap path independently. Preserve decision 74 and account-specific batching. Run the existing Uniswap fork regression on Base or Arbitrum and HSKSwap against its fork router through the normal binding. Check exact-input and exact-output limits, reverted batches, native settlement and residual approval. Retire guard code, chain configuration, deploy tooling and dependencies once their callers are migrated. Keep existing send records recoverable.
- [x] Run the wallet and host signing tests with Phoenix absent. All Phoenix SDK imports, endpoints, program IDs and account decoding must leave with the thread and its integration fixtures.

**Waits on you.** Decisions 80, 81, 82, 83 and 84 are recorded. The local milestone, EVM swap migration, and full `perp::isolated` stack are built and verified locally. The later mainnet proof requires confirmed onboarding, owner eligibility and authorization for the funded trade.

**Done when.** For the first milestone, `agx test` passes for the thread, a local signature confirms each leg, position size moves from zero to open to zero, and balances, fees and realized PnL match the statement. Record that evidence before marking the milestone built. Track the EVM migration separately until its fork regressions pass.

**After the first milestone.** Complete the remaining mode contract before advertising full `perp::isolated` support. This includes both directions, TP/SL and mark-price rehearsal, funding, margin reporting, paper trading and app strategy views. The research report lists the corresponding schema, Composer and books changes. Live onboarding, deposit and withdrawal are thread work. Paper and mainnet proofs follow decision 83. Cross margin and additional wallet providers are outside the first milestone. *(Built & verified locally on 2026-12-08 — see `context/reports/12.9-spikes.md` for full evidence across Composer, `@agentix/spec`, `host-old` rehearsal & `agx test`, `threads/phoenix` full data/order/UI/account-ops surface, `app/` `perp-isolated` UI, and EVM `AgentixCheck` retirement; live mainnet onboarding and funded mainnet trade remain gated on owner eligibility and authorization per Decision 83.)*

#### 12.10 Alpha Demo (`agentixverse.com`) & Local `.env` Parity

**What it is.** Make Agentix deployable as a single-domain public alpha at `agentixverse.com` (3-day browser-bound workspaces behind a lightweight host-layer partitioner, no Docker, no subdomains) while keeping local `.env` parity: `AGENTIX_MASTER_KEY` for headless Linux, non-standard demo-only `AGENTIX_THREAD_<THREAD>_*` env injection (zero spec/schema changes), CoinMarketCap replacing GeckoTerminal in `threads/uniswap`, local-only wallet signer (Openfort/ZeroDev greyed out), and `AGENTIX_DEMO_MAX_TRADES` per-workspace trade cap. Full plan: `context/design/12.10-agentixverse-demo-plan.md`.

**Size.** medium

**Spikes.** Record in `context/reports/12.10-cmc-spike.md` and `context/reports/12.10-demo-infra-spike.md`:
- **S1 (Worker 1).** Live-verify CoinMarketCap DEX endpoints (keyless `/public-api` + authenticated schema) for Base & Arbitrum Uniswap v3 pools, intervals, history depth, orientation, and rate limits before rewriting `threads/uniswap`.
- **S2 (Worker 2).** Benchmark local `host-old` + `workerd` boot time & RSS memory, audit single-domain cookie/SSE/auth proxy seams, and specify the Linux `systemd` + Caddy unit layout.

**Do.**
- [x] Run Spikes S1 (Worker 1) and S2 (Worker 2).
- [x] Phase 1A (Worker 3): `.env.example`, `AGENTIX_MASTER_KEY` fallback (outside `AGENTIX_DATA_DIR`), non-standard demo-only `AGENTIX_THREAD_<THREAD>_*` → `THREAD_ENV` binding (zero spec changes), and `AGENTIX_DEMO_MAX_TRADES` cap in Door (blocking opens, allowing closes).
- [x] Phase 1B (Worker 4): Local-only wallet signer in Treasury UI; grey out `openfort` and `zerodev`.
- [x] Phase 1C (Worker 3, gated on S1): Migrate `threads/uniswap` from GeckoTerminal to CoinMarketCap, enforce `"sized quote unavailable"` on `QuoterV2` failure, move bar broadcasts to `clock.1m` + `keptBars`.
- [x] Phase 2 (Worker 4, gated on S2): Single-domain `agentixverse.com` provisioner/proxy (email + 3-day alpha consent + WebCrypto IndexedDB keypair, idempotent register, challenge → `HttpOnly` cookie, isolated per-workspace `host-old` via `systemd`/process, HTTP+SSE proxy injecting internal token, max-workspaces cap, 3-day reaper) + two-profile isolation E2E test.

**Done when.** Fresh local checkout runs from `.env` (local wallets, CMC Uniswap, True Markets user-entered keys, trade cap), `packages/spec/` has zero schema diff from `THREAD_ENV`, and two separate browser profiles on one provisioner URL get isolated 3-day workspaces with working SSE streams.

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

**What it is.** The host checks a release's `ui/`, serves the panel under its policy, and the app shows `paper-net`'s order book panel on the orb's page, listening to its room through the bridge.

**Size.** large

**Read first.** `docs/reference/threads/panels.mdx` · `docs/reference/threads/release.mdx` (`ui/`) · `docs/project/thread-ui-plan.mdx` ("What a panel may contain", "The frame on the web", "How the frame is hosted", "Permutations", "What has to change first") · `docs/reference/threads/manifest.mdx` (the `ui` row) · `docs/reference/threads/tools/overview.mdx`

**Finished shape.**

Exists after this step:
- The panel check in the host, on `ui/` at release and again when served, refusing anything not on the allow-list, and writing the panel back out from its parsed form. Source: `panels.mdx` rules 1 to 3; `thread-ui-plan.mdx`, "What a panel may contain". Code: `packages/sandbox/src/registry/scan.ts` (destination of today's scan) and a new `packages/sandbox/src/panels/check.ts`.
- `ui` in the manifest as `{ panels: [{ id, slot, size, file, logic, rooms, tools }] }`, with `entry` gone. Source: `manifest.mdx`, the `ui` row; `thread-ui-plan.mdx`, "What has to change first".
- `host/src/api/panels.ts` serving each panel under the policy of "The frame on the web", from the host name decision 21 picks, and one bridge route per ask, taking the attachment id and nothing else. Source: `panels.mdx` rules 4 and 6; `thread-ui-plan.mdx`, "What has to change first" ("one route per ask"). The routes are panels rule 10.
- The app's frame for the `orb` slot on the orb's page (9.2d), with the one hashed script, passing theme tokens and the slot size, and `frame-src` set to the panel host. Source: `panels.mdx` rules 4 and 7.
- `threads/paper-net/ui/` with an order book panel and no logic.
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
- [ ] The `paper-net` order book panel.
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

**Done when.** A test puts a `paper-net` card in each size beside a native card, and the `dashboard` row of "Slot against orb state" passes for all three orb states.

#### 13.4 Connect: a panel asks for a key, and you type it into the app's own field

**What it is.** The `connect` slot: a panel asks to connect, the app draws its own secret field outside the panel, and what you type goes to the secret store and never comes back out.

**Size.** medium

**Read first.** `docs/reference/threads/panels.mdx` rule 8 · `docs/reference/threads/capabilities/credentials.mdx` · `docs/reference/threads/bindings/secrets.mdx` · `docs/reference/laws/state-machine.mdx#orb` · `docs/project/thread-ui-plan.mdx` ("Take your keys or secrets", "What has to change first")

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
- `paper-net`'s panel showing order value as you type, through its logic.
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
| Cards in the treasury, beside wallets: the `card` kind already in `treasury_accounts` | you, 2026-12-02 |
| Two nodes that must agree before a large signature | `context/design/treasury.md`, H2 |
| A local recovery key on an EIP-7702 account, to sign without a remote engine | `context/design/treasury.md`, H11 |
| A strategy offers its own tools to the scout | you, 2026-11-10 |
| Hooks before and after the scout's input | you, 2026-11-10 |
| Take another project's CEL type checker if the Rust library's own doesn't arrive | you, 2026-11-10 |
| Edit a strategy as text | 2026-11-11 |
| A private room per deployment | held off on 2026-11-10 |
| Handing a trade from one branch of a strategy to another | the build plan of 2026-11-08, in git history |
| Splitting one deployment's queue if hundreds of coins make it slow | the build plan of 2026-11-08, in git history |
| A better agent harness than a window and a read tool: durable turns that survive a crash midway, and memory that is summarized rather than cut off. Look at pi, the coding agent in `badlogic/pi-mono`, for ideas | you, 2026-11-12 |

## Every feature, and what it still owes

What is built, how you reach it today, and which step finishes it. A row leaves when it owes nothing. Most of this works only through the API today: **step 9.1 brings the app over, and 9.2a to 9.2e give the remaining screens.** A test fails if a route of the API is missing from this table.

| Feature | How you reach it today | Still owes | Step |
|---|---|---|---|
| Sectors | `GET /sectors`, `POST /sectors`, `GET /sectors/:id`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`, `GET /sectors/:id/orbs` | a screen | 9.1 |
| Orbs | `POST /orbs`, `GET /orbs/:id`, `PATCH /orbs/:id`, `POST /orbs/:id/connect`, `POST /orbs/:id/archive`, `POST /orbs/:id/deposit`, `GET /orbs/:id/account`, `GET /orbs/:id/networks`, `POST /orbs/:id/networks/request` | a screen. Archiving an orb with trades open is refused today; the screen must list those trades and the strategies running there, and offer to close them, through the door's close or a `flatten` on the orb, before you archive. Archiving with no trades open still stops the strategies there, and the app asks first (decision 39) | 9.1, 9.2d |
| Treasury per sector, chains & transfers | `GET /wallet/providers`, `GET /sectors/:id/treasury/providers`, `POST /sectors/:id/treasury/providers/test`, `POST /sectors/:id/treasury/providers`, `GET /sectors/:id/treasury/providers/:sub`, `POST /sectors/:id/treasury/providers/:sub/health`, `GET /sectors/:id/treasury/orbs`, `POST /sectors/:id/treasury/export`, `POST /sectors/:id/treasury/withdraw`, `POST /sectors/:id/treasury/orb-to-orb`, `POST /sectors/:id/treasury/addresses/:sub/networks`, `GET /treasury/chains`, `PUT /treasury/chains/:id`, `POST /treasury/chains/:id/health` | the proof on a real chain: a mainnet-fork test against the real router, one real trade reconciled; a swap through Openfort and ZeroDev on a test network, and whether Openfort signs Solana (its SDK has `signData` and a Solana `sendTransaction`; declared only once a devnet signature is shown); a Solana swap on mainnet-beta through Orca | 12.3g, 12.3i |
| Threads installed per sector | `GET /sectors/:id/threads`, `POST /sectors/:id/threads/:sub/install`, `DELETE /sectors/:id/threads/:sub` | the sector's Threads screen (Worker 5, host-issues-threads M4) | host-issues-threads |
| Trades, each its mode's own JSON | `POST /missions`, `GET /missions`, `GET /sectors/:id/missions`, `GET /missions/:id`, `GET /missions/:id/bars`, `POST /missions/:id/close`, `POST /missions/:id/stop`, `POST /missions/:id/chat`, `GET /missions/:id/chat`, `POST /missions/:id/checkins`, `DELETE /missions/:id/checkins`, `POST /missions/:id/answer` | a mission as one pass of a strategy, with one scout and its own journal at `GET /missions/:id/journal`. A screen, with a frozen mark. `POST /missions` goes | 6.7a, 6.7b, 7.1, 9.2a, 9.5 |
| Issues and corrections | `GET /issues`, `GET /sectors/:id/issues`, `GET /issues/:id`, `POST /issues/:id/chat`, `POST /issues/:id/dismiss`, `POST /adjustments/:id/approve`, `POST /adjustments/:id/reject`, `POST /actions/:id/approve`, `POST /actions/:id/decline` | a screen, with reminders | 9.2c |
| Settling money by hand | `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`, `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off` | buttons on the issue's screen | 9.2c |
| Kill switch | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` | nothing: the kill screen's press, standing list and lift | — |
| Policy: limits, thresholds, dust, auto-approve | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy`, `GET /tradespace/policy`, `PUT /tradespace/policy`, tradespace policy screen (9.2f) | nothing | — |
| Installing and trusting a release | `GET /threads`, `POST /threads/:id/trust`, `POST /threads/:id/decline`, `GET /threads/:id/ui/:sub` | the install view: account sentence, reads, `hosts`, scan flags, updates that wait | 9.2d |
| A thread's page | `GET /threads/:id/docs`, `GET /threads/:id/assets` | README, CHANGELOG and icon read from the hash-checked files; the screen renders markdown without HTML or remote images. Still owes: images from the release's own files in a README | 9.2d, 12.8 |
| Revoking a release | `POST /threads/:id/revoke` | A revoke of a real position on the testnet | 9.6a |
| Secrets | `PUT /instances/:id/secrets/:sub`, `DELETE /instances/:id/secrets/:sub`, `GET /instances/:id/secrets`, `GET /instances/:id/consumers`, `POST /instances/:id/tools/:sub` | the app's own field asked for by a `connect` panel (13.4); `:sub` renamed `:name`, as `secrets.mdx` writes it; instance consumer view (wiring-inspector); `POST /instances/:id/tools/:sub` calls only an instance's own `manifest.tools` for a panel's `init` and `data-ask="tool:"`/`"download:"` (unified-thread-ui M1) and owes an end-to-end test against a running worker | 13.4 |
| Your price source | `GET /price_source`, `PUT /price_source` | nothing: the price-source screen, and the cleared-source sentence on revoke | — |
| Values and balances | `POST /sectors/:id/value`, `GET /sectors/:id/value`, `GET /orbs/:id/value`, `GET /orbs/:id/balances`, `GET /sectors/:id/figures` | nothing: the views in USD with `as_of` and coverage (8.1a) and the same sums at the door (8.1b) are built, and the dashboard's six figures draw them (9.2b) | — |
| The journal | `GET /sectors/:id/journal`, `GET /sectors/:id/stream`, `GET /missions/:id/journal`, `POST /journal/:id/feedback` | the mission on every entry, the story entries, a room per mission, and the journal as the scout's only memory. Truthful views over it | 6.7a, 6.7b, 8.1a |
| Strategies | `GET /templates`, `POST /templates`, `DELETE /templates/:id`, `POST /templates/check`, `GET /composer/order-schema`, `GET /market/bars`, `POST /templates/:id/chat`, `POST /templates/:id/copy`, `POST /templates/save-group`, `POST /templates/proposals/:entry/approve`, `POST /templates/proposals/:entry/reject`, `GET /deployments`, `POST /deployments`, `POST /deployments/preview-wiring`, `GET /deployments/:id`, `POST /deployments/:id/approve`, `POST /deployments/:id/decline`, `POST /deployments/:id/pause`, `POST /deployments/:id/resume`, `POST /deployments/:id/undeploy`, `POST /deployments/:id/chat`, `POST /deployments/:id/upgrade`, `POST /deployments/:id/upgrade/approve` | the composer: a tree of blocks, connections, selectors, the chart, and missions that explore and go live. No longer under one orb. A trade you ask for. Fitting. An exit that reads a room whose only publisher was revoked holds (composer rule 11). Screens, drawing undeploy's question from its refusal | 6.1a to 6.10b, 7.1, 7.2a, 7.2b, 7.3, 9.2e |
| The strategy's shapes | `packages/spec/schemas/` (the TypeScript in `packages/spec/types/` is made from it): the strategy file, connections, blocks, groups and the composer's call values, held by `bun test` in `packages/spec` | drawn by the studio (9.2e). Duplicate titles are now refused by `check` (6.4a); the rules only the zod source refused move with 6.6c: titles alike (6.4a) and an if's last branch (6.4b) are already the composer's, and a range's normal within its limit is 6.6b's check. The strategy file page "Settled" once decisions 1, 2, 3 and 17 are answered. Written as JSON Schema, with the TypeScript made from it (6.6c) | 6.6b, 6.6c, 9.2e |
| The bus's shapes | `packages/spec/schemas/` (`room`, `error`, `manifest`, the rooms, the tools, `journal`), with their TypeScript generated into `packages/spec/types/`, imported by host-old as `@agentix/spec`: the manifest, the market tools, the report, the statement, the asset list and the journal's writer types; the manifest's old bus fields gone, the spot order's own `type` and `stop_loss` inside the host, and host-old's own report and statement fields on the pages (6.2e) | the journal types still written in their old shape moved to the page's (6.7b, 6.7c, 6.8b). A room's message as one body in its shape, with no item ids, `last` or gaps (6.7e). Written as JSON Schema (6.6c) | 6.6c, 6.7b, 6.7c, 6.7e, 6.8b |
| The docs test themselves | `bun test` in `packages/spec`: `closure.test.ts` (checks 1, 2, 7 and 8, rule numbering, and every page's cases named), `examples.test.ts` (every JSON example in the reference checked against its schema), and a field snippet per shape in `docs/snippets/schema/` | the case files the Cases pages name, each written by the step its page names (6.3, 6.4b (built), 6.5, 6.6a, 6.7c, 6.7d, 9.2a, 12.3a); field tables beyond the tool pages made from snippets as their shapes gain the tables' words (each owning step) | 6.3, 6.5, 6.6a, 6.7c, 6.7d, 9.2a, 12.3a |
| The composer's crate | `packages/composer`: one `wasm32-unknown-unknown` module with every library the composer will use, `check` refusing a file its schema refuses with the block's number, its other calls as stubs, tree numbering and selector matching and save checks (6.4a), formulas with `$()`, the five list functions, the cost limit and the names each reads, and `threshold` (6.5), on one engine, vendored cel-core c0ae6f9 + chrono default-features off, with its type checker, every name typed from its schema, stores typed in the order they read each other with unsettled cycles refused, selector stores typed across the blocks found, comparisons mixing whole numbers and decimals exactly, and a module that imports nothing, checked at each build (6.3c), the connections read with the surface, their four names, the wake rules, `each` with `{ jobs }`, and the trade connection's checks (6.3), a whole-number literal above 2^53 refused (6.3), blocks and groups run over one pass of a mission with their seven states, `bound`, sets at commit, `no_return`, the catches, and the order and `if` checks at save (6.4b), stores written by `keep` within 16 values of 1 KB (raised to 64 values of 1 MiB, and a commit of up to 128 MiB, by decision 43's change in 6.6b), `on_pass` setting only `active`, the dead-end checks and the tree's limits (6.4c), structs made from the schemas, and `agx.json` with its four bindings; `cargo test` and `bun run build:composer` | vendored cel-core c0ae6f9 + chrono default-features off; moves to a released cel-core once PR 75 and the chrono change are upstream (a phase 12 step, written when both are released); a pass's holdings and in-flight, from the mission's door events, and the copies of a group under `each` (line rule 2) (6.6a); the door taking an `if`'s ask to close an old branch's trades (6.8a); the loop behind `load`, `take`, `next` and `answer` (6.6a, 6.6b); the agent channel's binding, named `agentix:agent` here, on its page (6.7d); run by the host in workerd, its manifest read, and the strategy cases run through the built module in `bun run test` (6.8b) | 6.6a, 6.6b, 6.7d, 6.8a, 6.8b, 12 |
| The law pages on the new design | `docs/reference/laws/state-machine.mdx` and `permutations.mdx`: missions that explore and go live, blocks with seven states, one scout with no state; `bun run state:check` | the new machines built, each held to its diagram: blocks (6.4b, built), the runtime's asks (6.6a, 6.6b), missions and the scout (6.7a to 6.7d); S1 to S13 and L1 to L3 checked on the real code by the simulator (11.1a to 11.1c) | 6.6a, 6.6b, 6.7a, 6.7b, 6.7c, 6.7d, 11.1a, 11.1b, 11.1c |
| Tests in the studio | `POST /tests`, `GET /tests`, `GET /tests/:id`, `POST /tests/:id/cancel`, `POST /deployments/:id/compare` | a test is the whole deployment, on one pair, in a sandbox: it becomes a replay through the composer. A screen | 6.10a, 8.2b, 9.2e |
| A host's insides | `GET /bus`, `GET /sandboxes`, `POST /orbs/:id/drills` | nothing: for authors and tests, so no screen | — |
| Outside assistants | nothing: the endpoint and `mcp.token` were removed by decision 46 (6.2d) | nothing | — |
| Agents' reads | every read-only tool on the orb and of each data thread, through `call`, as evidence cut at 64 KB, recorded as `agent.read` with its tool and input in the sector's journal (6.2d) | in the mission's journal with the answer, `agentix.journal`, and a tool to listen to a room (6.7b). Showing them in the views | 6.7b, 8.1a |
| `agx test` | `bun run agx test`, with `call` and `subscribe`: what answers, a room against its history, a `pure` tool twice (6.2d); orders through `call` as the door, and `fault-dex` on the kit (6.2e) | nothing: the report page draws a saved report | — |
| A thread's data | rooms and `call` in the host (6.2a); each data topic typed by its `body` schema, an untyped one refused at install and every item checked at publish, and a released room's body fixed, a changed one refused at install by name (6.3b); `agentix:thread`, with the rooms and tools a capability implies (6.2b); `paper-net`, `paper-net` and `binance-testnet` on the kit, its pushed bars held in a Durable Object, the host's readers on tools and its listeners on rooms, and a kit paper account speaking on the clock (6.2c); agents and `agx test` on the same two verbs, `sandboxes.read` and the MCP client gone (6.2d); every thread on the kit, test fixtures included, and the old subjects, the old kit, MCP, the address reads and the old manifest fields gone (6.2e) | nothing | — |
| A thread's store | `store`, a binding of its own: a thread's keys in `thread_store`, one store per thread, 100 MB (6.2c) | public data only, in the thread's own format; a version per key and one kit helper for candles (12.6d); read-only in a test (6.10a) | 6.10a, 12.6 |
| Outbound network | `hosts` in the manifest | showing them at install | 9.2d |
| Paper orbs | `mode: paper` | report what they can't tell you. Limit orders | 8.1a, 9.4b |
| Portfolio modes | `modes/`, and `trade` in a manifest. `spot` is built, and 16 others are specs; a trade per coin on a connection, a spot list of two checked through `each` (6.3) | A mode's test part: the test engine and the paper venue still simulate spot's fields, and `agx test`'s order checks speak spot. Showing a thread's modes at install (9.2d). Each mode as trading needs it, with its reads per kind (`marks`, `funding`, `sized_quotes`), `trade` gaining `mode` when a kind has two, its order types checked, and a kill's `flatten` for a mode that can't close at once, such as `stake` (12.1) | 6.10b, 9.2d, 12.1 |
| `binance-testnet` | shipped with Agentix, attached only when you make an orb on it | the rows in 9.6a and 9.6b. Whether a testnet thread ships to everyone, or moves to the store (decision 24, 9.6b). Its key typed through a `connect` panel (13.4) | 9.6a, 9.6b, 13.4 |
| Reconciliation | runs by itself; `POST /orbs/:id/adopt` takes in a foreign position (9.4a), with the adopt button on the issue's screen (9.2f) | nothing | — |

## Still open, and not tied to one feature

| What | How | Step |
|---|---|---|
| A thread that doesn't use the helper can send a statement's `as_of` wrongly | `agx test` catches one after it's heard (built in 3.3); nothing catches it sooner | — |
| 64 KB reply cap is a guess | nothing but the `instruments` tool has hit it, and it says it was cut | 10.2 |
| A thread that can read a key can send it anywhere | accepted, by your call: trust what you install | 12.5 |
| Dev mode with real keys | no rule, by your call | — |
| Threads calling threads | goes: no thread declares `calls`, and combining threads is a strategy's job (`docs/concepts/threads.mdx`). A thread listens only to the host's `clock.*` rooms, which is all any thread listens to today | 12.6 |
| A close priced from another orb's quote | the last-price cache copies one orb's quote into an asset-wide entry the door can fall back on (Astra, 2026-12-04, `trading/valuation.ts`); not about identity, so not in 12.6 | — |
| A stop firing, 30 real fills, the officer's real review, a lost reply, a reset | a longer live run | 9.6a and 9.6b |
| A bare `start_mission` | not built: a trade you ask for is a deployment you approve | 7.1 |
| Expectations | ranges on every order, drifts and misses in the journal, and comparing with the scout as a test | 8.2a and 8.2b |
| The issue entry and reminders | the issue's screen | 9.2c |
| An exit can't move a stop; no resting targets; adopting a foreign position; the door sends no limit order | exits that do more | 9.4a and 9.4b |
| No install screen | the install view | 9.2d |
| A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits | views, and the same sums in the door | 8.1a, 8.1b |
| Two owners, type casts, stored JavaScript blocks, the host stopping as a kill, the misnamed `reflex.ts` and "engine" | the move | 10.1d |
| Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox | optimise, with numbers | 10.2 |
| Wei in expressions, the wallet, transfers | wei in formulas (12.3b), and the live proofs. Built (2026-12-03): the treasury and its engines (12.3c), an orb's wallet (12.3d), named contracts (12.3f), the door's limits and "needs you" (12.3j), the signing pipeline (12.3a), the provider in the sandbox (12.3e), `hsk-chain` (12.3g), moving money (12.3h), a second engine (12.3i); `context/design/treasury.md` | 12.3b; 12.3g and 12.3i's live proofs |
| Lighthouse, the Solana guard, has no audit report we could find | decision 84 schedules removal in 12.9; the current adapters still contain both guards | 12.9 |
| The panel choices in decision 21 | yours, before 13.2 | 13.2 |
| The sweep's timer | stays: the fallback for what has gone quiet | — |
