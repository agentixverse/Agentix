# Build plan

**What is ahead, and only that.** What is done is in [the build history](build-history.md). The composer's design is in the docs, starting at [the composer](../docs/concepts/composer.mdx), and every item left on it is in [its todo](composer/todo.md). How the code moves at the end is in [the porting expectations](porting-expectations.md). This file is deleted once every step is done.

## Where we are

| | |
|---|---|
| Built | everything through step 3.4, plus 3.2b, 3.2c, 4.1a, M1, M2a and M2b. `spot` is the one built mode, and it has traded on the Binance testnet |
| Next | phase 6, the composer |
| Not in the code yet | the 2026-11-07 model, and the 2026-11-10 composer design. The docs still describe the design before the composer |

## How the steps are numbered

**A phase is a number, and a step is a number inside it.** The history holds phases 0 to 5 and the lettered steps of their time. This plan starts at 6 and runs in build order.

| Phase | Is | Steps |
|---|---|---|
| 6 | [The composer](#6-the-composer) | 6.1 to 6.10 |
| 7 | [Strategies: finish flow 07](#7-strategies-finish-flow-07) | 7.1 to 7.3 |
| 8 | [Truthful views](#8-truthful-views) | 8.1, 8.2 |
| 9 | [The app, and the first small live trade](#9-the-app-and-the-first-small-live-trade) | 9.1 to 9.6 |
| 10 | [The move](#10-the-move) | 10.1, 10.2 |
| 11 | [Proof](#11-proof) | 11.1, 11.2 |
| 12 | [When they are needed](#12-when-they-are-needed) | 12.1 to 12.5 |
| 13 | [Panels, last by your call](#13-panels-last-by-your-call) | 13.1 to 13.7 |

Steps were renumbered on 2026-11-10. [The old numbers](#the-old-step-numbers) are at the end.

## What we are building to

- **Assets in a list, not a pair.** What you trade is a bounded, nested list of assets. Spot is `[base, quote]` ([assets](../docs/modes/assets.mdx)).
- **A mode owns one position's list.** A trade is its mode's own JSON ([modes](../docs/modes/overview.mdx)).
- **A deployment belongs to its sector, not to an orb.** A strategy reaches an orb through a connection to its trading thread ([connections](../docs/reference/composer/connections.mdx)).
- **A strategy is a tree of blocks.** Three blocks in three groups, with no clusters ([blocks](../docs/reference/composer/blocks/overview.mdx)).
- **Data moves by two verbs.** `subscribe` to a room, or `call` a tool. Indicators are a data thread's tools ([rooms and tools](../docs/reference/threads/rooms/overview.mdx)).
- **A strategy explores, and a run is live.** The policy caps trades per run and per day ([the interface](../docs/reference/composer/interface.mdx)).
- **A test is a replay.** The same composer, fed the same events, gives the same trades ([the harness](../docs/reference/composer/harness.mdx)).
- **Funding is separate.** How an account is funded is a setting on the orb, not a mode ([funding](../docs/modes/funding.mdx)).

## Decisions waiting on you

| Decision | Where | My recommendation |
|---|---|---|
| The composer's own decisions | the Decide items in [its todo](composer/todo.md) | each item says what the files assume |
| How tests start a trade once `POST /missions` goes: 35 calls in 12 test files use it | step 7.1 | a route only `tests/fixtures/host.ts` adds, for tests about the door and missions |
| Whether wrapping someone else's MCP server waits | step 12.2 | yes; it is placed in phase 12 on that basis |
| Parity between a test and live | step 6.10 | the docs keep the same money sums and the same door refusals. Say if not |
| Decisions J and K on panels, and C to I | before step 13.2 | each "not at first" unless you say otherwise |

## How each step is done

1. **Failing tests first.** Each rule the step adds gets a test that fails on the code before it.
2. **Prove the test guards it.** Remove the rule, and its test must fail.
3. **Change behind the existing seam.** The old functions keep their names while their insides
   change, so the existing tests keep guarding everything else (Fowler's "branch by abstraction").
4. **Ratchet the old style down.** A test counts `as` casts and spelled-out state lists, and the
   count may never rise. Each step replaces the casts in the code it touches.
5. **Everything green:** tests, `tsc`, `state:check`, `docs:check`.
6. **Flip the docs:** the spec's "not built" note becomes "built".
7. **One commit per step.**
8. **It's written to last, and it lands in `host-old/` for now.** Name what will expand, and make adding one a single
   file and entry. The move to `packages/` and `host/` is step 10.1, to [the porting expectations](porting-expectations.md):
   when a step shows something the move should fix, add it there.
9. **Every feature goes on [the ledger](#every-feature-and-what-it-still-owes).** A step adds what it
   built, how you reach it today, and what it still owes with the step that pays it, known gaps
   included. Nothing is owed "later": it names a step. A test fails on a REST route missing there.

## The steps

### 6. The composer

Each step has its design in a file and its work in a section of the todo. The todo lists what to do, what to decide and what to check.

| # | Step | Design and todo | Reaches | Proved by | Done when |
|---|---|---|---|---|---|
| 6.1 | **The docs first**: the specs are rewritten (2026-11-11). Left: your approval of [the strategy file](../docs/reference/composer/strategy-file.mdx) and of [the code layout and API](composer/layout.md); the three older law pages | [how to read the spec](../docs/reference/conventions.mdx) · [docs to rewrite](composer/todo.md#docs-to-rewrite) | `docs/reference/threads/rooms/overview.mdx`, `docs/reference/threads/manifest.mdx`, `docs/concepts/composer.mdx`, `strategies.mdx`, `agents.mdx`, `door.mdx`, `policy.mdx` | `docs:check` | each doc in the todo's "Docs to rewrite" is done |
| 6.2 | **Rooms and tools**: `subscribe` and `call`; a room carries a list of items with ids; the thread kit `agentix:thread` with `onRooms` and `on`; clock rooms; every built read becomes a tool; the gateway as the only MCP server | [rooms and tools](../docs/reference/threads/rooms/overview.mdx) · [todo 1](composer/todo.md#1-rooms-and-tools) | `threads/`, the sandbox, the bus, `agx test` | a reader that misses items knows it has a gap; a publish to an undeclared room is refused; a `pure` tool answers the same twice; a room's stream agrees with its `history` tool | no URL and no MCP is left inside a thread |
| 6.3 | **Connections**: value, room and function, each with a JSON Schema; the four names; the wake rules; `each` | [connections](../docs/reference/composer/connections.mdx) · [todo 2](composer/todo.md#2-connections) | the composer | a shape that doesn't fit is refused when drawn; a short list makes a block say can't say | [connections](../docs/reference/composer/connections.mdx) reads as built |
| 6.4 | **Blocks**: `logic`, `listen`, `order` in `line`, `if`, `all`; bindings, properties, states, stores, tags, selectors and `set` | [blocks](../docs/reference/composer/blocks/overview.mdx) · [todo 3](composer/todo.md#3-blocks) | the composer | an `enter` with no way out is refused; a store is written only by its block; `set(".buys", "active", false)` reaches every tagged block | [blocks](../docs/reference/composer/blocks/overview.mdx) reads as built |
| 6.5 | **CEL**: the Rust `cel` crate, `$("…")`, the three checks and the cost count | [CEL](../docs/reference/composer/cel.mdx) · [todo 4](composer/todo.md#4-cel) | the composer | a guard that returns a number is refused at save; a formula over its cost is refused with the number | [CEL](../docs/reference/composer/cel.mdx) reads as built |
| 6.6 | **The harness**: one cycle at a time through seven steps, gathering every input before the tree runs once; commit before send; instances; open asks with deadlines; the checks at every edit, the trace | [the harness](../docs/reference/composer/harness.mdx) · [todo 5](composer/todo.md#5-the-harness) | the composer | a replayed event sends nothing twice; a restart between commit and send still sends; the same events give the same trades | [the harness](../docs/reference/composer/harness.mdx) reads as built |
| 6.7 | **The agent channel and the interface**: notify, ask and error; the four tools; the schedule rule; the sidebar's three signs; the policy's caps on trades per run and per day | [the agent channel](../docs/reference/composer/agent-channel.mdx), [the interface](../docs/reference/composer/interface.mdx) · [todo 6](composer/todo.md#6-the-agent-channel), [todo 7](composer/todo.md#7-the-interface) | the composer, `agents/`, `trading/door.ts`, `app/` | a late answer is a no; a `fill` out of bounds is refused; the schedule starts nothing while one is exploring; a trade past the cap is refused by the door | [the agent channel](../docs/reference/composer/agent-channel.mdx) and [the interface](../docs/reference/composer/interface.mdx) read as built |
| 6.8 | **The host's part**: more than one trade per coin; reconciliation adding up trades per coin; `sectors.scout_on` goes; each flat strategy moved over as one `line`; `stepBar`, the host loop and `cel_wasm` removed; the ten bugs of 2026-11-07 checked | [the composer's rules](../docs/concepts/composer.mdx) · [todo 8](composer/todo.md#8-the-host) | `host-old/`, migration | three entries on one coin are three trades, and reconciliation raises no false kill; an old deployment runs on the composer unchanged | the host runs no strategy logic |
| 6.9 | **A strategy over more than one orb**, on the composer: a deployment belongs to its sector, a block trades on the orb its connection names, with one approval. Archiving an orb with trades open stays refused | plan first, on the composer | plan first | a strategy on two orbs; a kill on an orb covers only that orb; a kill on the strategy covers both | [the strategies page](../docs/concepts/strategies.mdx) reads as built |
| 6.10 | **A test is a replay**: the same composer fed recorded events, never on the host's main thread. A mode brings its reads, fills and what accrues, or says `test: null`, and goes only to simulation. Simulation is the full run, on the paper sector. `tests/parity.test.ts` keeps only the same sums and the same door refusals. Where a long replay runs is decided in its plan | [the harness, "Cases"](../docs/reference/composer/harness.mdx#cases) · plan first | plan first | a slow test can't delay a kill on the same host; today's reports come out the same | [A test](../docs/concepts/strategies.mdx#a-test) reads as built |

**What 6.9 already has, from the plan written before the composer:**

- A deployment belongs to its sector and has one approval, however many orbs it trades on.
- A kill's target already carries both the orb and the strategy (`missionTarget` in [kills.ts](../host-old/src/trading/kills.ts)), so a kill on an orb stops only what trades there. It needs a test across two orbs.
- Archiving an orb with trades open stays refused (`requireNothingOpen` in `tradespace/orbs.ts`).
- Each orb is checked at deploy: its trading thread declares each trade's mode, and every trade is one its mode can open.
- A shared limit is the policy's: trades per run and per day, checked by the door.

### 7. Strategies: finish flow 07

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 7.1 | **A trade you ask for**: `runs: "one_trade"`; your order ticket; an assistant's `ask_for_trade`; `POST /missions` goes. Its plan is rewritten on the composer after phase 6 | `api/`, the composer | a template with no exit is refused; a declined one sends nothing; its one mission's close stops it | the strategies page's section reads as built |
| 7.2 | **The scout fits**: `fitting`, the scout filling every value left open and picking the orbs, and asking it in words | `agents/scout.ts`, the composer | a value from the scout says so; a strategy with no scout asks no agent | plan first |
| 7.3 | **The template folder**: a saved subtree reused by copy. (An indicator is a data thread's tool, and a block reading another asset is a second connection: both are phase 6.) | the composer, spec | plan first | plan first |

### 8. Truthful views

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 8.1 | **Flow 08**: views in USD, with units, `as_of` and coverage, from the books; a fill's USD value read from its price and time; a paper orb's report lists [what it can't tell you](../docs/reference/threads/paper-venue.mdx#what-it-cant-show). **The same USD sums guard money:** the sector's reserve floor and tradespace-wide limits, in the door, which answers whether policy stands alone or sectors copy it (roadmap open question 1) | `trading/door.ts`, `api/` | a view with a missing price says so; a trade that would break the reserve floor is refused, in a test and live alike | roadmap |
| 8.2 | **The shadow**: each live deployment's test over the bars live saw, compared trade by trade, each difference named from the journal | `strategy/` | a kill, a no-go and a refusal each show as a named difference | the strategies page reads "built" |

### 9. The app, and the first small live trade

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 9.1 | **Port the app shell**, with `frame-src 'none'` on its pages. It comes here, ahead of the other panel steps, since 9.2 builds its screens inside it | `app/` | the UI runs against the real host | free disk space for the port session |
| 9.2 | **The app's trade screens**: from the old app's sidebar and chat screen: the Actions list with open issues pinned above trades, never folded into "more", a mark on the collapsed sidebar and the sector switcher; an issue's screen with Approve and Reject; the compliance officer's card and settings on Observatory → Agents; a frozen mark on a trade's row; each issue says how long it has been open, and grows more prominent after a set time, which is what reminds you; the install view with the `account` sentence and declared reads | `app/` | an issue in another sector shows on the switcher; a resolved issue leaves the top and stays in history; typing in the chat approves nothing | [What you see](../docs/reference/laws/reconciliation.mdx#what-you-see) reads "built" |
| 9.3 | **The app's control screens**: what the API alone reaches today, from [the ledger](#every-feature-and-what-it-still-owes): the kill switch, policy, attaching extensions, revoking with what it waits on, your price source, outside assistants and their activity, and `agx test`'s report | `app/` | each action on a screen does what its route does, and shows what the journal then says; nothing here can lift what only code may lift | no ledger row still says 9.3 |
| 9.4 | **Exits that do more**: an auto exit can move a stop; the door can send a limit order; a target can rest at the venue as a bracket where the thread declares `brackets`; a test reads smaller bars, since two resting orders can tie inside one bar; taking a position Agentix never opened into a trade, which you approve | `reflex/`, `trading/`, spec | a stop only moves your way; a tie is read from smaller bars, and counted only when none exist | the strategies page's note drops these |
| 9.5 | **What the agents still can't do**: the scout judges one bar's signals as one batch, as the state machine's decision I says; check-ins you schedule with a manager; the scout asks you when a checklist line needs a person, once where and how long are specified; whether its ten seconds is a sector setting (roadmap open question 2) | `agents/`, spec | signals from one bar reach the scout together; silence on a question is a no-go | the agents page's note drops these |
| 9.6 | **Before a small live trade**: everything that has been saying "before a small live trade", in one place, on the testnet: 30 real fills for slippage and delay; the officer's real review, with a model; a stop firing; a real position revoked; a lost reply on the venue; a reset if one comes; the gate's waits and silence against what the venue does. It needs the reserve floor from 8.1 | `threads/binance-testnet`, `tests/live/` | each measured, with its number written down, or the small live trade waits | — |

### 10. The move

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 10.1 | **The move**, to [the porting expectations](porting-expectations.md), which say what must happen before, during and after: the composition pass you set for after the flows. `host-old/` moves into `packages/` and `host/` and is deleted. `reflex.ts` is named for what it is, and "engine" means one thing. **Goes with it:** the door minting actions and composition writing boots get their one owner; casts and ids finish the ratchet; support for JavaScript blocks already stored goes, since this rebuild has no such data to keep; the host stopping becomes a kill, or the spec stops saying so | `host-old/`, `packages/` | one owner per rule, by the existing rules test; no behaviour changes, so the tests don't change | `host-old/` is gone |
| 10.2 | **Optimise, with numbers**: from your direction to make things exist first: the full test suite's 12 to 17 minutes, a year's test against its 6.4 s, the bars parsed twice under real MCP, a large report's storage pause and read time, sandboxes that stay up to hear the clock, and one WebSocket per sandbox if 3.4's streams need it | measured first | a stated target for each, set from a measure | — |

### 11. Proof

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 11.1 | **The simulator**: the whole host on a fake clock and fake venues, driven by a seed | — | — | thousands of seeds checking S1–S13 |
| 11.2 | **Decide on Effect** from what the simulator finds | — | — | — |

### 12. When they are needed

No order is set inside this phase: each waits for a need.

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 12.1 | **A mode when something needs it**: one at a time, each with its spec finished from a real venue, a running thread, its file, its money and its test part or `test: null`, then `agx test` and a real testnet. No order is set: you choose, as trading needs arise. A closed market seen live, so the translations in `tests/venue-shapes.test.ts` meet the real thing | `docs/modes/`, `modes/`, `threads/` | each mode added touches only what `docs/modes/overview.mdx` says it should | that mode's row says built |
| 12.2 | **Wrapping an MCP server someone else wrote**: a data thread that reads through one, with each room and tool declared by hand, since its annotations can't be trusted. A small `agx mcp` bridge for assistants that only speak stdio | `threads/`, new package | an undeclared tool on the wrapped server is unreachable | — |
| 12.3 | **The first chain thread**: the wallet, transfers and signatures; whether it needs to call its network thread, as declared non-money tools on one orb; a transfer out through the door; money in expressions, since CEL has no number big enough for wei (roadmap open question 3); then bridges and lending | `threads/`, `trading/`, the composer's CEL | [the wallet page](../docs/reference/threads/bindings/wallet.mdx)'s rules; a threshold on a wei amount is exact | the wallet page reads "built" |
| 12.4 | **`together`**: positions that open and close together across orbs, such as an arbitrage or a basis trade, and baskets moving as one (roadmap open question 7). Blocks for ladders and scaling in. (Ranking is a `logic` block, in phase 6.) Notifications beyond the app | spec first | its spec's rules | it stands on 12.3 for anything on-chain |
| 12.5 | **The AI review**, a further-out goal: before a release reaches the store and on every update, since a thread you trust holds your login. To decide when it is planned: what "continuously" means for bytes pinned by their hash, what happens when it is wrong, and who runs it. Today's scan is a handful of regex checks | new | — | — |

### 13. Panels, last by your call

| # | Step | Reaches | Proved by | Done when |
|---|---|---|---|---|
| 13.1 | **Blitz inside GPUI**: one checked panel in a GPUI window, taking a real click to the same `logic.wasm`; layout time and crash behaviour measured. It can also change the design | scratch only | the same messages as the web | it works, or the plan's fallback is chosen |
| 13.2 | **Show a panel**: a paper-dex panel on an orb page, showing live prices, no logic. It is depth's first listener. **Your U0 decisions come before it starts:** J (a host name per panel) and K (WebKit), and C to I, each "not at first" unless you say otherwise, since this is the first step built on them | `app/`, host check and routes | the slot and ask permutations; a panel hears `market.<venue>.<pair>.depth` | U0, 9.1, your decisions |
| 13.3 | **Dashboard cards** beside native ones, in `sm`, `md`, `lg` | `app/` | the slot permutations | 13.2 |
| 13.4 | **Connect**: a `connect` panel asks, you type a key into the app's field, the orb goes `connected` | `app/`, orbs | the key never comes back | 13.2, 3.2 |
| 13.5 | **Buttons**: Buy becomes a request to the scout, approved on the app's screen | `app/` | a click only asks; no click, no trade | 13.2, 7.1 |
| 13.6 | **Panel logic**: `logic.wasm` on the web, in a Worker per panel | `app/` | hostile modules hit each limit, and the panel goes unwell alone | 13.2 |
| 13.7 | **The GPUI app**: the same panels, unchanged | new | the panel-against-interface permutations | 13.1, 13.6 |

## Issues the steps still answer

Raised when the model changed on 2026-11-07. The ones already closed are in [the history](build-history.md#issues-from-the-2026-11-07-model-change-closed).

| # | Issue | Answer | Step |
|---|---|---|---|
| 8 | The code puts a deployment under one orb (`deployments.orb_id`), though the state machine says it's fitted to a sector | it belongs to its sector, and reaches each orb through a connection | 6.9 |
| 9 | One pair per deployment can't do a list, a ranking or linked positions, and 50 coins would be 50 approvals | the coins are written on a connection, with one approval. A group with `each` runs once per coin, and a `logic` block ranks. Linked positions wait | phase 6, 12.4 |
| 11 | "A test is the whole deployment" can't stretch to several modes and orbs | **specced:** a test is a replay of recorded events through the same composer; simulation is the whole run | 6.10 |
| 12 | Parts of a strategy can depend on each other, which a test of one part can't see | answered by issue 11: a replay runs the whole tree | 6.10 |
| 13 | Simulation on the wall clock takes weeks for a slow strategy | accepted for now. The simulator can replay a whole strategy on a fake clock | 11.1 |
| 14 | The sandbox won't suit every mode: large data, and libraries workerd can't load | open again: the composer is wasm in workerd, so where a long replay runs is decided in 6.10's plan | 6.10 |
| 15 | The sandbox is also what stops a test holding up the door: a year takes 7 to 9 seconds | a replay never runs on the host's main thread | 6.10 |
| 17 | A full engine per mode would be mostly copies | one composer, and a mode brings its reads, fills and what accrues, or `test: null` | 6.10 |
| 18 | How much parity to keep | a test stops being the whole deployment and mirroring the UI. **The same money sums and the same door refusals stay** | 6.10 |
| 19 | Lending has rates and no bars, and an option has few | **specced:** a mode says what it serves | 12.1 |
| 20 | A block can't read an asset other than its own, such as BTC gating SOL | a second connection: any block reads any connection by name | phase 6 |
| 21 | Several lists fire on one bar with a shared limit: today the earlier signal wins | safe, and arbitrary. The scout's batch is the better answer | 9.5 |
| 22 | `stake` can't close at once, and `flatten` assumes it can | an answer before `stake` is built | 12.1 |

## Every feature, and what it still owes

What's built, how you reach it today, and which step finishes it. A row leaves when it owes nothing. Most of this works only through the API today: **9.1 gives the shell, and 9.2 and 9.3 give the screens.**

| Feature | How you reach it today | Still owes | Step |
|---|---|---|---|
| Sectors | `GET /sectors`, `POST /sectors`, `GET /sectors/:id`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`, `GET /sectors/:id/orbs` | a screen | 9.1 |
| Orbs | `POST /orbs`, `GET /orbs/:id`, `PATCH /orbs/:id`, `POST /orbs/:id/connect`, `POST /orbs/:id/archive`, `POST /orbs/:id/deposit` | a screen. Archiving an orb with trades open is refused today; the screen must list those trades and the strategies running there, and offer to close them, through the door's close or a `flatten` on the orb, before you archive. Archiving with no trades open still stops the strategies there: decide whether it should ask first | 9.1, 9.2 |
| Attaching extensions | `POST /orbs/:id/threads`, `DELETE /orbs/:id/threads/:sub` | a screen | 9.3 |
| Trades, each its mode's own JSON | `POST /missions`, `GET /missions/:id`, `POST /missions/:id/close`, `POST /missions/:id/stop`, `POST /missions/:id/chat`, `GET /missions/:id/chat` | a screen, with a frozen mark. `POST /missions` goes | 9.2, 7.1 |
| Issues and corrections | `GET /issues`, `GET /sectors/:id/issues`, `GET /issues/:id`, `POST /issues/:id/chat`, `POST /issues/:id/dismiss`, `POST /adjustments/:id/approve`, `POST /adjustments/:id/reject` | a screen, with reminders | 9.2 |
| Settling money by hand | `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`, `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off` | buttons on the issue's screen | 9.2 |
| Kill switch | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` | a screen: press, see what stands and why, lift | 9.3 |
| Policy: limits, thresholds, dust, auto-approve | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy` | a screen. The reserve floor and tradespace limits | 9.3, 8.1 |
| Installing and trusting a release | `GET /threads`, `POST /threads/:id/trust`, `POST /threads/:id/decline` | the install view: account sentence, reads, `hosts`, scan flags, updates that wait | 9.2 |
| Revoking a release | `POST /threads/:id/revoke` | a button with its `flatten` choice, and a view of what a `revoking` release is waiting on. A revoke of a real position on the testnet | 9.3, 9.6 |
| Secrets | `PUT /orbs/:id/secrets/:sub`, `GET /orbs/:id/secrets` | the app's own field, asked for by a `connect` panel | 13.4 |
| Your price source | `GET /price_source`, `PUT /price_source` | a screen, and telling you when a revoke cleared it | 9.3 |
| Values and balances | `POST /sectors/:id/value`, `GET /orbs/:id/balances` | views in USD with `as_of` and coverage | 8.1 |
| The journal | `GET /sectors/:id/journal`, `GET /sectors/:id/stream` | truthful views over it | 8.1 |
| Strategies | `POST /templates`, `POST /deployments`, `GET /deployments/:id`, `POST /deployments/:id/approve`, `POST /deployments/:id/decline`, `POST /deployments/:id/pause`, `POST /deployments/:id/resume`, `POST /deployments/:id/undeploy` | the composer: a tree of blocks, connections, selectors, the chart, explorations and runs. No longer under one orb. A trade you ask for. Fitting. The template folder. An exit that reads a room whose only publisher was revoked holds. Screens, drawing undeploy's question from its refusal | phase 6, 6.9, 7.1, 7.2, 7.3, 9.2 |
| Tests in the studio | `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel` | a test is the whole deployment, on one pair, in a sandbox: it becomes a replay through the composer. A screen | 6.10, 9.2 |
| A host's insides | `GET /bus`, `GET /sandboxes`, `POST /orbs/:id/drills` | nothing: for authors and tests, so no screen | — |
| Outside assistants | `POST /mcp`, with the token in `mcp.token` | the gateway as the only MCP server, in front of `subscribe` and `call`. A screen: its token, what it read and raised. `toolsListChanged`, a stdio bridge. Asking for a trade | 6.2, 9.3, 12.2, 7.1 |
| Agents' reads | tools made from a manifest, recorded as `agent.read` | the same two verbs as everyone. Showing them in the views | 6.7, 8.1 |
| `agx test` | `bun run agx test` | checks for rooms and tools. A page drawing the same report | 6.2, 9.3 |
| A thread's data | reads by URL, published subjects, and MCP inside each thread | rooms and tools, with the new kit | 6.2 |
| The scout before an opening | `sectors.scout_on`, and `judge()` at the door | the scout speaks only when a block asks, over the channel | 6.7, 6.8 |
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
| The scout's batch, check-ins, the scout asking you, its deadline | what agents still can't do | 9.5 |
| No install screen | the install view | 9.2 |
| A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits | views, and the same sums in the door | 8.1 |
| Two owners, casts and ids, stored JavaScript blocks, the host stopping as a kill, misnamed `reflex.ts` and "engine" | the composition pass | 10.1 |
| Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox | optimise, with numbers | 10.2 |
| Wei in expressions, the wallet, transfers, bridges | a chain | 12.3 |
| U0's decisions J and K, and C to I | yours, before 13.2 | 13.2 |
| A testnet thread shipping to everyone | or the store | 9.6, 13.4 |
| A policy limit in another asset | refused when the policy is saved: policy limits are USD only, decided 2026-11-07. **Done (M2b)** | — |
| The sweep's timer | stays: the fallback for what has gone quiet | — |
| Older clients' `resources/subscribe` | not doing it | — |

## The old step numbers

Docs, code and tests were moved to the new numbers on 2026-11-10. The history keeps the numbers of its own steps.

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
