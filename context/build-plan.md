# Build plan: bring the code to the specs

The order of work, and only what's ahead. What's done is in [the build history](build-history.md), and how the code moves is in [the porting expectations](porting-expectations.md). This file is deleted once every line is done.

**Where we are:** steps through 3.2b, M1, 4.1a and M2a are done, and `spot` is the one built mode. On 2026-11-07 the model of what a strategy trades changed. It's in the docs as the target, and not yet in the code, so docs say so where they differ.

## The new model

- **Assets in a list, not a pair.** What you trade is a bounded, nested list of assets. Spot is `[base, quote]`. A spec says what each place means, how long each level is and how deep it goes.
- **A mode owns one position's list. A strategy owns how positions group.** Both use one small grammar. `[[ETH, USDC], [SOL, USDC]]` is two spot positions, and the strategy's `group` says whether they run alone, get ranked, or go together.
- **Orbs are lanes.** A deployment is a strategy running live, in a sector, not under an orb. It can work one lane or several.
- **A strategy is clusters.** A cluster has a lane, a mode, assets and blocks. Combining modes or orbs, such as a basis trade, is a strategy, never a spec of its own.
- **A backtest is a unit test of one cluster. Simulation is the full run.** Users cluster so that each part can be tested.
- **Funding is separate.** How an account is funded is a setting on the orb, not a mode.

## Issues raised, and how each is answered

| # | Issue | Answer | Step |
|---|---|---|---|
| 1 | `trade.sides` sat above every kind of trade, so a thread couldn't say "spot long, perp both" | **done:** one key per mode, each with its own settings | 3.2b |
| 2 | A deployment and a mission are shaped like spot: one `pair`, one `side`, one `qty`, in 279, 138 and 172 lines, and `one_open_mission_per_pair` in the database | **done (M2a, M2b):** lists everywhere, and a trade is its mode's own JSON, stored and sent whole. Nothing above `modes/` reads a side or a size | M2b |
| 3 | A `pair` is parsed above the thread, against the spec. `reflex/bars.ts` guesses `USDC` for a missing quote, and the split or replace is copied into several files | **done (M2a):** nothing above a thread parses a name; one set of helpers writes addresses and subjects | M2a |
| 4 | My modes spec mixed what you hold with how the account is funded. `portfolio::margin` isn't a trade, and `*::cross` is partly the same | **done in the docs:** funding is a setting on the orb, `portfolio` is one of its values, and `*::cross` draws on the pool | M1 |
| 5 | The same list can mean different things | **specced:** a mode owns the inner list, a strategy the outer one | M1 |
| 6 | Nothing stops a wrong list, such as `[x, y, z]` as spot | **done (M2a):** `readAssets`, at the door and in `agx test`. At install it waits for `trade` to carry `mode` | M2a |
| 7 | I proposed a composite spec such as `basis` | **dropped:** a composite is a strategy over lanes | C2 |
| 8 | The code puts a deployment under one orb (`deployments.orb_id`), though the state machine says it's fitted to a sector | it belongs to its sector, and hooks into lanes | M3b |
| 9 | One pair per deployment can't do a list, a ranking or linked positions, and 50 coins would be 50 approvals | one deployment holds many lists, with one approval. `each` first, then `rank` and `together` | M3b, C2 |
| 10 | My idea of a group of one-pair deployments | **dropped,** for issue 9's answer | — |
| 11 | "A test is the whole deployment" can't stretch to several modes and orbs | **specced:** a test covers one cluster, and simulation the whole | M4 |
| 12 | Clusters can depend on each other, which a unit test can't see | **specced:** `depends` is declared, with `in_test`, and the report says what it assumed | M4 |
| 13 | Simulation on the wall clock takes weeks for a slow strategy | accepted for now. The simulator can replay a whole strategy on a fake clock | 5.1 |
| 14 | The sandbox won't suit every mode: large data, and libraries workerd can't load | the engine moves out | M4 |
| 15 | The sandbox is also what stops a test holding up the door: a year takes 7 to 9 seconds | it goes to a Bun Worker or a child process, never the main thread | M4 |
| 16 | Blocks a thread contributes may be third-party code | **dropped, 2026-11-07:** a thread supplies data and never adds a block, so no third-party block code runs. Blocks read a thread's data by role, through `needs` ([the composer](../docs/concepts/composer.mdx#where-a-thread-comes-in)) | — |
| 17 | A full engine per mode would be mostly copies | one runner, and a mode brings its reads, fills and what accrues, or `test: null` | M4 |
| 18 | How much parity to keep | a test stops being the whole deployment and mirroring the UI. **The same money sums and the same door refusals stay** | M4 |
| 19 | Lending has rates and no bars, and an option has few | **specced:** a mode says what it serves | 3.6 |
| 20 | A block can't read an asset other than its own, such as BTC gating SOL | blocks name what they read | 4.1d |
| 21 | Several lists fire on one bar with a shared limit: today the earlier signal wins | safe, and arbitrary. The scout's batch is the better answer | 4.6 |
| 22 | `stake` can't close at once, and `flatten` assumes it can | an answer before `stake` is built | 3.6 |
| 23 | Retiring `pair` touches your words page, thread URLs and bus subjects. `market://ETH/USDC/ohlc` already reads as a list | **done (M2a):** a thread's `display`, and missions keep it to show | M2a |

**Your decisions, still open:**
- **How tests start a trade once `POST /missions` goes.** 35 calls in 12 test files use it. I recommend a route only `tests/fixtures/host.ts` adds, for tests about the door and missions.
- **Whether 3.5 waits.** I recommend yes, and it's placed in G below on that basis.

**The docs took my recommendation on parity,** keeping the same money sums and door refusals. Say if not.

## The changes still to make

2. **Code:** side and quantity under the mode, and each mode owning what it reads.
3. **Code:** a deployment with no orb of its own, and clusters on lanes. `each` first.
4. **Code:** the engine in a worker, with one runner, a mode's test part and a cluster as the unit.
5. **Code:** funding on the orb, once a mode needs it.
6. **Tests:** parity cut to the same sums and door refusals, and a table of good and bad lists per mode.
7. **Not building:** perps and other modes, until needed.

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
8. **It's written to last, and it lands in `host-old/` for now.** Name what will expand, and make adding one a single
   file and entry. The move to `packages/` and `host/` is R1, to [the porting expectations](porting-expectations.md):
   when a step shows something the move should fix, add it there.
9. **Every feature goes on [the ledger](#every-feature-and-what-it-still-owes).** A step adds what it
   built, how you reach it today, and what it still owes with the step that pays it, known gaps
   included. Nothing is owed "later": it names a step. A test fails on a REST route missing there.

## Plan for M3b: a strategy over lanes

<!-- On hold, 2026-11-07: strategies become a tree of blocks (docs/concepts/composer.mdx). M3a builds the tree first; this plan is rewritten on it as M3b. -->

**Why.** A deployment today is one row with one `orb_id`, one trade and one `last_bar` (`deployments` in [migrations.ts](../host-old/src/infrastructure/migrations.ts)). So a strategy can trade one list on one orb, 50 coins would be 50 deployments and 50 approvals, and archiving the orb stops the whole thing (`stopDeployments` in [commands.ts](../host-old/src/reflex/commands.ts)). [The strategies page](../docs/concepts/strategies.mdx#clusters-and-lanes) says a deployment belongs to its sector, and orbs are lanes its clusters run on.

**What will expand:** lanes (more orbs in one strategy), lists (more coins in one cluster) and groups (`each`, then `rank` and `together` in C2). Each should be one more row or one more entry, never a new kind of deployment.

**What already holds, and only needs a test:** a kill's target already carries both the orb and the strategy (`missionTarget` in [kills.ts](../host-old/src/trading/kills.ts)), so a kill on an orb stops only what trades there, and a kill on the strategy stops every lane. M3b adds the tests that prove it across two lanes.

### The shape

```text
deployment   sector, template version, interval, state, one approval
  cluster    its lane (an orb), its group, state: running or stopped
    trade    one per list: that list's trade, as its mode's JSON, and the last bar it ran
```

A probe runs once per list, as now. A signal's key gains the lane, `signal:<deployment>:<orb>:<list>:<bar>`, so the same list on two lanes is two signals.

### Decisions, with permutations

| # | Question | Options | Recommend, and why |
|---|---|---|---|
| D1 | Do templates get several clusters now? | **a.** No: a template stays one cluster of blocks, and a deployment runs it on one or more lanes. A template with clusters of different blocks, such as a basis trade, comes with C2. **b.** Yes: template versions gain `clusters`, each with its own blocks, entry and needs | **a.** Every built mode is spot, so two different clusters have no use yet, and perps are skipped. The done-when, a strategy on two lanes, is met. Clusters of different blocks go on the ledger with C2, where `together` and `depends` need them |
| D2 | Where does each list's trade live? | **a.** One row per list, under its cluster: its trade, whole, and its own `last_bar`. **b.** One JSON array on the cluster. **c.** One trade with no list, copied onto each list | **a.** Each coin needs its own size, since `qty` is in the coin, and each list's bars move on their own. **c** would make 1 ETH and 1 SOL the same trade |
| D3 | What `each` shares | **a.** One approval for the whole deployment, and one limit on how many it holds open at once, `max_open`, checked by the door. **b.** Only the approval, with limits left to sector policy | **a.** It's what the strategies and policy pages say: "at most 3 open" across 50 lists is the reason to group them |
| D4 | The tables | **a.** `deployments` loses `orb_id`, `trade` and `last_bar`. Two new tables, `clusters` and `cluster_trades`, owned by `reflex/commands.ts`. Migration 0023 rebuilds `deployments`, since SQLite can't drop a column a foreign key names, and turns each deployment into one cluster with one list. **b.** Keep `deployments.orb_id` as the first lane | **a.** One owner per table, and nothing half-moved |
| D5 | Archiving an orb | **Walked back, 2026-11-07, your call.** A deployment is a live strategy, so archiving an orb with trades open is refused, and you are told to close them first. The code already refuses (`requireNothingOpen` in `tradespace/orbs.ts`: "N open mission(s) depend on this"). What's missing is on the ledger under Orbs | — |
| D6 | The API | **a.** `POST /deployments { version_id, interval, lanes: [{ orb_id, trades: [ … ] }], values }`. The values hash covers every lane and trade. **b.** Keep `orb_id` and `trade` for one lane, and add `lanes` beside them | **a.** One shape. The app doesn't call it yet, and tests move to the new body |
| D7 | Checks at deploy | **a.** Each lane is checked on its own: its trading thread declares each trade's mode, the needs are met there, and every trade is one its mode can open. **b.** Check the first lane only | **a.** A lane that can't trade would fail on its first signal, after you approved it |
| D8 | A template's defaults | **a.** `values.trade` stays one trade, used when you give one list; a template's `assets` list stays the lists it may trade. **b.** Defaults become a lane list | **a.** A template belongs to every sector, and a lane is an orb, which is one sector's. Lanes are only ever given at deploy |

**Stays out:** clusters with different blocks, `depends`, `rank` and `together` (C2); a test of several clusters (M4 makes a test one cluster); fitting by the scout (U0's J).

### What changes

- `reflex/commands.ts`: `createDeployment`, the views, the values hash, `stopDeployments(orb)` stopping only that lane, `deploymentsReading` per lane.
- `reflex/reflex.ts`: the watched units become (deployment, cluster, list), with `last_bar` per list. Bars and quotes are wanted per list, as now.
- `reflex/winding.ts`: a deployment winds down when every cluster is stopped and nothing is open.
- `trading/door.ts` and `engine.ts`: `max_open` per deployment in the policy check, read inside the door's transaction.
- `tradespace/orbs.ts`: detaching a thread counts clusters on the orb, not deployments.
- `agents/scout.ts`: the signal carries its lane.
- `reflex/studio.ts`: a test's replay of recorded scout answers reads the new signal key.
- API, migration 0023, the rules test's table owners, and the docs: strategies, schema, state machine and words.

### Tests that must fail first

- A strategy on two lanes, approved once: each lane opens its own mission, and each signal names its lane.
- A kill on one orb stops entries on that lane only; a kill on the strategy stops both.
- `each` on three lists with `max_open: 2`: two open, and the third is refused by the door with that reason.
- Two lists in one cluster with different sizes keep their own sizes.
- A lane whose thread doesn't declare the trade's mode is refused at deploy, by name.
- The migration turns an old deployment, running, into one cluster with one list, and its bar history carries on.

**Done when:** those pass, the full suite and `agx test` on the testnet pass, and [the strategies page](../docs/concepts/strategies.mdx#clusters-and-lanes) marks lanes, lists and `each` as built.

## What's next, in order

Step numbers are kept, since docs and code cite them.

### A. The model

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| M3a | **The composer's tree** ([the composer](../docs/concepts/composer.mdx)): a strategy stored as a unist tree of strategy, clusters and blocks; addresses as JSON Pointer; every edit a JSON Patch the host checks; `unist-util-select` for selectors; formulas reading the tree through CEL (`parent`, `root`); the checker's reads drawn as arrows; a field bound as fixed, a formula, a range or open. `select` with `of`, `where`, `by` and `max`, held by the door too; one bar's fixed order; edits by selector, all or none. State read from facts (`open`, `bars_held`, `bars_since_exit`); cel-go's list functions turned on, with ordering in the host since `sortBy` isn't stable | `reflex/`, templates, API, migration | one entry on many lists with `select max: 2` holds at most two, the strongest by `by`, live and in a test, and a door refusal passes the slot to the next; a formula reading `root.<cluster>.<block>` runs live and in a test; a patch that breaks a rule is refused with its address; a loop of reads is refused; a selector edit changes every field it names | the composer page marks its first part built |
| M3b | **A strategy over lanes**, on the tree: a deployment belongs to its sector, each cluster names its lane, and `each` runs one rule on each list, with one approval and one shared limit. Archiving an orb with trades open stays refused | `deployments`, `reflex/`, `needs`, `commands.ts`, migration | a strategy on two lanes; a kill on an orb covers only its lane; a kill on the strategy covers both | [the strategies page](../docs/concepts/strategies.mdx) reads as built |
| M4 | **The engine moves, and a test becomes a unit**: out of the sandbox, into a Bun Worker or a child process, never the main thread. One runner: one clock, one report, one cluster at a time. A mode brings its reads, fills and what accrues, or says `test: null`, and goes only to simulation. Simulation is the full run, on the paper sector. `tests/parity.test.ts` keeps only the same sums and the same door refusals | `reflex/backtest-impl.ts`, `reflex/studio.ts`, `modes/` | a slow test can't delay a kill on the same host; today's reports come out the same; a dependency between clusters is declared, and the report says what it assumed | [A test](../docs/concepts/strategies.mdx#a-test) reads as built |

### B. Finish flow 07

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| 4.1b | **A trade you ask for**: `runs: "one_trade"`; your order ticket; an assistant's `ask_for_trade`; `POST /missions` goes. Its plan is rewritten on lists after M3b | `reflex/`, `api/` | a template with no exit is refused; a declined one sends nothing; its one mission's close stops it | the strategies page's section reads as built |
| 4.1c | **The scout fits**: `fitting`, the scout filling what's missing and picking the lanes, and asking it in words | `agents/scout.ts`, `reflex/commands.ts` | a value from the scout says so; scout off asks no agent | plan first |
| 4.1d | **The template folder**: a saved subtree reused by copy, one `add` patch; `threshold/` blocks, how an indicator is written and checked (roadmap open question 5), and a block reading an asset beyond its own, such as BTC gating SOL | `reflex/`, spec | plan first | plan first |

### C. Truthful views

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| 4.2 | **Flow 08**: views in USD, with units, `as_of` and coverage, from the books; a fill's USD value read from its price and time; a paper orb's report lists [what it can't tell you](../docs/threads/paper.mdx#what-it-cant-tell-you). **The same USD sums guard money:** the sector's reserve floor and tradespace-wide limits, in the door, which answers whether policy stands alone or sectors copy it (roadmap open question 1) | `trading/door.ts`, `api/` | a view with a missing price says so; a trade that would break the reserve floor is refused, in a test and live alike | roadmap |
| 4.3 | **The shadow**: each live deployment's test over the bars live saw, compared trade by trade, each difference named from the journal | `strategy/` | a kill, a no-go and a refusal each show as a named difference | the strategies page reads "built" |

### D. The app, and the first small live trade

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| U1 | **Port the app shell**, with `frame-src 'none'` on its pages. It comes here, ahead of the other panel steps, since 4.4 builds its screens inside it | `app/` | the UI runs against the real host | free disk space for the port session |
| 4.4 | **The app's trade screens**: from the old app's sidebar and chat screen: the Actions list with open issues pinned above trades, never folded into "more", a mark on the collapsed sidebar and the sector switcher; an issue's screen with Approve and Reject; the compliance officer's card and settings on Observatory → Agents; a frozen mark on a trade's row; each issue says how long it has been open, and grows more prominent after a set time, which is what reminds you; the install view with the `account` sentence and declared reads | `app/` | an issue in another sector shows on the switcher; a resolved issue leaves the top and stays in history; typing in the chat approves nothing | [What you see](../docs/threads/reconciliation.mdx#what-you-see) reads "built" |
| 4.4b | **The app's control screens**: what the API alone reaches today, from [the ledger](#every-feature-and-what-it-still-owes): the kill switch, policy, attaching extensions, revoking with what it waits on, your price source, outside assistants and their activity, and `agx test`'s report | `app/` | each action on a screen does what its route does, and shows what the journal then says; nothing here can lift what only code may lift | no ledger row still says 4.4b |
| 4.5 | **Exits that do more**: an auto exit can move a stop; the door can send a limit order; a target can rest at the venue as a bracket where the thread declares `brackets`; a test reads smaller bars, since two resting orders can tie inside one bar; taking a position Agentix never opened into a trade, which you approve | `reflex/`, `trading/`, spec | a stop only moves your way; a tie is read from smaller bars, and counted only when none exist | the strategies page's note drops these |
| 4.6 | **What the agents still can't do**: the scout judges one bar's signals as one batch, as the state machine's decision I says; check-ins you schedule with a manager; the scout asks you when a checklist line needs a person, once where and how long are specified; whether its ten seconds is a sector setting (roadmap open question 2) | `agents/`, spec | signals from one bar reach the scout together; silence on a question is a no-go | the agents page's note drops these |
| 4.7 | **Before a small live trade**: everything that has been saying "before a small live trade", in one place, on the testnet: 30 real fills for slippage and delay; the officer's real review, with a model; a stop firing; a real position revoked; a lost reply on the venue; a reset if one comes; the gate's waits and silence against what the venue does. It needs the reserve floor from 4.2 | `threads/binance-testnet`, `tests/live/` | each measured, with its number written down, or the small live trade waits | — |

### E. The move

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| R1 | **The move**, to [the porting expectations](porting-expectations.md), which say what must happen before, during and after: the composition pass you set for after the flows. `host-old/` moves into `packages/` and `host/` and is deleted. `reflex.ts` is named for what it is, and "engine" means one thing. **Goes with it:** the door minting actions and composition writing boots get their one owner; casts and ids finish the ratchet; support for JavaScript blocks already stored goes, since this rebuild has no such data to keep; the host stopping becomes a kill, or the spec stops saying so | `host-old/`, `packages/` | one owner per rule, by the existing rules test; no behaviour changes, so the tests don't change | `host-old/` is gone |
| R2 | **Optimise, with numbers**: from your direction to make things exist first: the full test suite's 12 to 17 minutes, a year's test against its 6.4 s, the bars parsed twice under real MCP, a large report's storage pause and read time, sandboxes that stay up to hear the clock, and one WebSocket per sandbox if 3.4's streams need it | measured first | a stated target for each, set from a measure | — |

### F. Proof

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| 5.1 | **The simulator**: the whole host on a fake clock and fake venues, driven by a seed | | | thousands of seeds checking S1–S13 |
| 5.2 | **Decide on Effect** from what the simulator finds | | | |

### G. When they are needed

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| 3.6 | **A mode when something needs it**: one at a time, each with its spec finished from a real venue, a running thread, its file, its money and its test part or `test: null`, then `agx test` and a real testnet. No order is set: you choose, as trading needs arise. A closed market seen live, so the translations in `tests/venue-shapes.test.ts` meet the real thing | `docs/modes/`, `modes/`, `threads/` | each mode added touches only what `docs/modes/overview.mdx` says it should | that mode's row says built |
| 3.5 | **Wrapping an MCP server someone else wrote**: a data thread that reads through one, with each read declared by hand, since its annotations can't be trusted. A small `agx mcp` bridge for assistants that only speak stdio | `threads/`, new package | an undeclared tool on the wrapped server is unreachable | — |
| C1 | **The first chain thread**: the wallet, transfers and signatures; whether it needs to call its network thread, as declared non-money tools on one orb; a transfer out through the door; money in expressions, since CEL has no number big enough for wei (roadmap open question 3); then bridges and lending | `threads/`, `trading/`, cel_wasm | [the wallet page](../docs/threads/wallet.mdx)'s rules; a threshold on a wei amount is exact | the wallet page reads "built" |
| C2 | **`together`**: positions that open and close together across lanes, such as an arbitrage or a basis trade, and baskets moving as one (roadmap open question 7). A statechart node, only if a strategy needs a state the facts can't say. (`rank` became `select`, in M3a.) Notifications beyond the app | spec first | its spec's rules | it stands on C1 for anything on-chain |
| L1 | **The AI review**, a further-out goal: before a release reaches the store and on every update, since a thread you trust holds your login. To decide when it is planned: what "continuously" means for bytes pinned by their hash, what happens when it is wrong, and who runs it. Today's scan is a handful of regex checks | new | — | — |

### H. Panels, last by your call

| # | Step | Reaches | Tests that must fail first | Done when |
|---|---|---|---|---|
| U0b | **Blitz inside GPUI**: one checked panel in a GPUI window, taking a real click to the same `logic.wasm`; layout time and crash behaviour measured. It can also change the design | scratch only | the same messages as the web | it works, or the plan's fallback is chosen |
| U2 | **Show a panel**: a paper-dex panel on an orb page, showing live prices, no logic. It is depth's first listener. **Your U0 decisions come before it starts:** J (a host name per panel) and K (WebKit), and C to I, each "not at first" unless you say otherwise, since this is the first step built on them | `app/`, host check and routes | the slot and ask permutations; a panel hears `market.<venue>.<pair>.depth` | U0, U1, your decisions |
| U3 | **Dashboard cards** beside native ones, in `sm`, `md`, `lg` | `app/` | the slot permutations | U2 |
| U4 | **Connect**: a `connect` panel asks, you type a key into the app's field, the orb goes `connected` | `app/`, orbs | the key never comes back | U2, 3.2 |
| U5 | **Buttons**: Buy becomes a request to the scout, approved on the app's screen | `app/` | a click only asks; no click, no trade | U2, 4.1b |
| U6 | **Panel logic**: `logic.wasm` on the web, in a Worker per panel | `app/` | hostile modules hit each limit, and the panel goes unwell alone | U2 |
| U7 | **The GPUI app**: the same panels, unchanged | new | the panel-against-interface permutations | U0b, U6 |

## Every feature, and what it still owes

What's built, how you reach it today, and which step finishes it. A row leaves when it owes nothing. Most of this works only through the API today: **U1 gives the shell, and 4.4 and 4.4b give the screens.**

| Feature | How you reach it today | Still owes | Step |
|---|---|---|---|
| Sectors | `GET /sectors`, `POST /sectors`, `GET /sectors/:id`, `PATCH /sectors/:id`, `POST /sectors/:id/archive`, `GET /sectors/:id/orbs` | a screen | U1 |
| Orbs | `POST /orbs`, `GET /orbs/:id`, `PATCH /orbs/:id`, `POST /orbs/:id/connect`, `POST /orbs/:id/archive`, `POST /orbs/:id/deposit` | a screen. Archiving an orb with trades open is refused today; the screen must list those trades and the strategies running there, and offer to close them, through the door's close or a `flatten` on the orb, before you archive. Archiving with no trades open still stops the strategies there: decide whether it should ask first | U1, 4.4 |
| Attaching extensions | `POST /orbs/:id/threads`, `DELETE /orbs/:id/threads/:sub` | a screen | 4.4b |
| Trades, each its mode's own JSON | `POST /missions`, `GET /missions/:id`, `POST /missions/:id/close`, `POST /missions/:id/stop`, `POST /missions/:id/chat`, `GET /missions/:id/chat` | a screen, with a frozen mark. `POST /missions` goes | 4.4, 4.1b |
| Issues and corrections | `GET /issues`, `GET /sectors/:id/issues`, `GET /issues/:id`, `POST /issues/:id/chat`, `POST /issues/:id/dismiss`, `POST /adjustments/:id/approve`, `POST /adjustments/:id/reject` | a screen, with reminders | 4.4 |
| Settling money by hand | `POST /orbs/:id/accept_balances`, `POST /missions/:id/accept_position`, `POST /orbs/:id/outside_care`, `POST /actions/:id/write_off` | buttons on the issue's screen | 4.4 |
| Kill switch | `GET /sectors/:id/kills`, `POST /sectors/:id/kill`, `POST /sectors/:id/lift` | a screen: press, see what stands and why, lift | 4.4b |
| Policy: limits, thresholds, dust, auto-approve | `PUT /sectors/:id/policy`, `PUT /orbs/:id/policy` | a screen. The reserve floor and tradespace limits | 4.4b, 4.2 |
| Installing and trusting a release | `GET /threads`, `POST /threads/:id/trust`, `POST /threads/:id/decline` | the install view: account sentence, reads, `hosts`, scan flags, updates that wait | 4.4 |
| Revoking a release | `POST /threads/:id/revoke` | a button with its `flatten` choice, and a view of what a `revoking` release is waiting on. A revoke of a real position on the testnet | 4.4b, 4.7 |
| Secrets | `PUT /orbs/:id/secrets/:sub`, `GET /orbs/:id/secrets` | the app's own field, asked for by a `connect` panel | U4 |
| Your price source | `GET /price_source`, `PUT /price_source` | a screen, and telling you when a revoke cleared it | 4.4b |
| Values and balances | `POST /sectors/:id/value`, `GET /orbs/:id/balances` | views in USD with `as_of` and coverage | 4.2 |
| The journal | `GET /sectors/:id/journal`, `GET /sectors/:id/stream` | truthful views over it | 4.2 |
| Strategies | `POST /templates`, `POST /deployments`, `GET /deployments/:id`, `POST /deployments/:id/approve`, `POST /deployments/:id/decline`, `POST /deployments/:id/pause`, `POST /deployments/:id/resume`, `POST /deployments/:id/undeploy` | a strategy as a tree of blocks: addresses, selectors, patches, the chart, ranges and state you program. No longer under one orb, with clusters on lanes. A trade you ask for. Fitting. The template folder. An exit that reads a topic whose only publisher was revoked holds. Screens, drawing undeploy's question from its refusal | M3a, M3b, 4.1b, 4.1c, 4.1d, 4.4 |
| Tests in the studio | `POST /tests`, `GET /tests/:id`, `POST /tests/:id/cancel` | a test is the whole deployment, on one pair, in a sandbox: it becomes a cluster's unit test, in a worker. A screen | M4, 4.4 |
| A host's insides | `GET /bus`, `GET /sandboxes`, `POST /orbs/:id/drills` | nothing: for authors and tests, so no screen | — |
| Outside assistants | `POST /mcp`, with the token in `mcp.token` | a screen: its token, what it read and raised. `toolsListChanged`, a stdio bridge. Asking for a trade | 4.4b, 3.5, 4.1b |
| Agents' reads | tools made from a manifest, recorded as `agent.read` | showing them in the views | 4.2 |
| `agx test` | `bun run agx test` | a page drawing the same report | 4.4b |
| Outbound network | `hosts` in the manifest | showing them at install | 4.4 |
| Funding on an orb | a spec only: every orb is `cash` today | built with the first mode that needs it | 3.6 |
| Paper orbs | `mode: paper` | report what they can't tell you. Limit orders | 4.2, 4.5 |
| Portfolio modes | `modes/`, and `trade` in a manifest. `spot` is built, and 16 others are specs | A mode's test part: the test engine and the paper venue still simulate spot's fields, and `agx test`'s order checks speak spot. A trade per list of a cluster. Each mode as trading needs it. Reads per kind (`marks`, `funding`, `sized_quotes`) moving to their mode. `trade` gaining `mode` when a kind has two. Order types checked per mode. Showing a thread's modes at install. A kill's `flatten` for a mode that can't close at once, such as `stake` | M3b, M4, 3.6, R1, 4.4 |
| `binance-testnet` | shipped with Agentix, attached only when you make an orb on it | the rows in 4.7. Whether a testnet thread ships to everyone, or moves to the store | 4.7, U4 |
| Reconciliation | runs by itself | adopting a foreign position | 4.5 |

## Still open, and not tied to one feature

| What | How | Step |
|---|---|---|
| A thread that doesn't use the helper can send a statement's `as_of` wrongly | `agx test` catches one after it's heard | 3.3, partly |
| 64 KB reply cap is a guess | nothing but `instruments://` has hit it, and it says it was cut | R2 |
| A thread that can read a key can send it anywhere | accepted, by your call: trust what you install | L1 |
| Dev mode with real keys | no rule, by your call | — |
| Threads calling threads | stays closed | C1 |
| A user-data stream | the old route is gone. Decide after 4.7's numbers | 4.7 |
| A stop firing, 30 real fills, the officer's real review, a lost reply, a reset | a longer live run | 4.7 |
| A bare `start_mission` for assistants | not built: it asks for a trade you approve | 4.1b |
| The shadow | per cluster now | 4.3 |
| The issue entry and reminders | the shell, then trade screens | U1, 4.4 |
| An exit can't move a stop; no resting targets; adopting a foreign position; the door sends no limit order | exits that do more | 4.5 |
| The scout's batch, check-ins, the scout asking you, its deadline | what agents still can't do | 4.6 |
| No install screen | the install view | 4.4 |
| A paper report doesn't list its gaps; a fill's USD value; reserve floor and tradespace limits | views, and the same sums in the door | 4.2 |
| Two owners, casts and ids, stored JavaScript blocks, the host stopping as a kill, misnamed `reflex.ts` and "engine" | the composition pass | R1 |
| Suite time, a slow open on a large `exchangeInfo`, bars parsed twice, large reports, one WebSocket per sandbox | optimise, with numbers | R2 |
| Wei in expressions, the wallet, transfers, bridges | a chain | C1 |
| U0's decisions J and K, and C to I | yours, before U2 | U2 |
| A testnet thread shipping to everyone | or the store | 4.7, U4 |
| A policy limit in another asset | refused when the policy is saved: policy limits are USD only, decided 2026-11-07. **Done (M2b)** | — |
| The sweep's timer | stays: the fallback for what has gone quiet | — |
| Older clients' `resources/subscribe` | not doing it | — |
