# Composer todo

**The one place for everything left: to do, to decide, to check.** It is grouped by component, in the same order as the files.

| Mark | Means |
|---|---|
| Do | decided; only the work is left |
| Decide | needs your answer. The page is written on the answer shown, so it reads whole |
| Check | a claim nobody has tested yet |

## 1. Rooms and tools

[Rooms and tools](../../docs/reference/threads/rooms/overview.mdx)

- [ ] **Do.** The manifest: `rooms`, `tools`, `listens`, `calls`, and the install checks.
- [ ] **Do.** Write the kit, `agentix:thread`: `onRooms`, `on`, `publish`, `subscribe`, `call`, on one entry of the worker's socket.
- [ ] **Do.** The clock rooms the host offers.
- [ ] **Do.** Turn each built read into a tool: the statement, instruments, an action's status, bars, quotes. The door, reconciliation and both threads use them.
- [ ] **Do.** Allow many jobs in one call, with the answer order required.
- [ ] **Do.** `agx test`: a room's stream agrees with its `history` tool; a `pure` tool gives the same answer twice.
- [ ] **Do.** The gateway as the only MCP server.
- [ ] **Do.** The one error shape, with the host's own `invalid` and `timeout`.
- [ ] **Decide.** `visible_at` on an item: when the thread could first know it. I added it so a replay can't see the future; the old spec had it on data items.
- [ ] **Decide.** A tool is named `<thread>.<tool>`, such as `binance.bars`.
- [ ] **Decide.** A tool is one of three: it moves money (only the door calls it), it is `pure`, or it only reads now. The old rule had only the first two.
- [ ] **Decide.** How long a room's list may get. The file says: the longest `last` among the listeners now, up to the room's `max`.
- [ ] **Decide.** Is a room's `history` tool required? Without one a gap can't be filled.
- [ ] **Check.** A thread that stays awake to hold a venue's socket, as a Durable Object with `preventEviction`.
- [ ] **Check.** The bytes of long lists on busy rooms.

## 2. Connections

[Connections](../../docs/reference/composer/connections.mdx)

- [ ] **Do.** The three kinds of connection, each with a JSON Schema; fixed, open and range bindings become value connections.
- [ ] **Decide.** Where the coins are written, and what runs once per coin. The file says: on the connection, with `each` on a group.
- [ ] **Decide.** What happens to a running strategy when a thread update changes a room's body.
- [ ] **Check.** One call per bar to an indicator thread is affordable. Measure it with a toy thread.

## 3. Blocks

[Blocks](../../docs/reference/composer/blocks/overview.mdx)

- [ ] **Do.** Replace `enter`, `exit` and `stop` with one order block, decided 2026-11-11. Its fields are the mode's order spec ([the spot order](../../docs/reference/modes/spot/order.mdx)); it offers only the types the connected thread declares; every field may be a value or a formula. Blocks, the strategy file, the composer page, the harness examples and `layout.md` still say three blocks.
- [ ] **Do.** A spec that is a standard order becomes a block. A spec that is data stays a connection, referenced from a `logic` block.
- [ ] **Decide.** The spot order's shape: one shape, seven types, attachments. It is a first pass for you to judge.
- [ ] **Do.** `set` as a block's effect, and tags on blocks.
- [ ] **Do.** Every part that can grow declares a max; the harness lists the reachable states at edit and refuses a dead end.
- [ ] **Decide.** Three rules for `set`: two blocks setting one property in the same step; a block switched off while `waiting`; a loop of sets.
- [ ] **Decide.** Do no-return and drain become plain `set` effects? Both are "when X passes, switch these off".
- [ ] **Decide.** May the agent change a running strategy? The file says: only a field bound to a range you approved.
- [ ] **Do.** Write three or four real strategies as [strategy files](../../docs/reference/composer/strategy-file.mdx) before freezing the shape.
- [ ] **Decide.** The strategy file's shape. It is a draft.
- [ ] **Do.** Update the sample page, `context/samples/composer/index.html`, to one cycle with a gather step.
- [ ] **Check.** 50 copies of a group's state under `each`.
- [ ] **Check.** `selectors` and `cssparser` build to wasm and run in workerd. Taken as true on 2026-11-11; the first build shows it.

## 4. CEL

[CEL](../../docs/reference/composer/cel.mdx)

- [ ] **Do.** The three checks: names, a dry run, the answer's type.
- [ ] **Do.** The cost count at save.
- [ ] **Do.** Register `$("…")`, literal strings only.
- [ ] **Check.** `cel` is fast enough for 50 coins on 1m bars. Run its benchmarks and one of our formulas.
- [ ] **Check.** Where Rust `cel` differs from cel-go. No list exists; test each formula moved over.

## 5. The harness

[The harness](../../docs/reference/composer/harness.mdx)

- [ ] **Do.** The seven steps, with commit before send.
- [ ] **Do.** The table of open asks: the id rule, and the deadline on each.
- [ ] **Do.** The checks at every edit.
- [ ] **Do.** The trace line per block per step.
- [ ] **Decide.** What happens when the mailbox fills. The page says: waiting messages of one room merge into the newest, since its list repeats what the others carried; a `door`, `agent` or `edit` event is never merged or dropped.
- [ ] **Do.** The gather step: each function connection called and waited for, up to its deadline, before the tree runs.
- [ ] **Decide.** A function's default deadline. The page's example uses 2 seconds.
- [ ] **Do.** Instances: one per exploration or run, each with its own block states and stores, all on one mailbox.

## 6. The agent channel

[The agent channel](../../docs/reference/composer/agent-channel.mdx)

- [ ] **Do.** The four tools, each call as a mailbox event.
- [ ] **Decide.** The scout's data tools under two verbs. The file says: each `pure` tool passed through under its thread's name, plus one `listen(room, last)`.
- [ ] **Decide.** Notifies sent while the scout is down: kept or lost.

## 7. The interface

[The interface](../../docs/reference/composer/interface.mdx)

- [ ] **Do.** The journal belongs to a mission, decided 2026-11-11 ([the journal room](../../docs/reference/threads/rooms/journal.mdx)). Put `mission_id` on every entry as a column of its own; today it sits inside `content` or `cause` (`host-old/src/infrastructure/migrations.ts:154`).
- [ ] **Do.** A mission is one pass of a strategy: `exploring`, `live`, `closing`, `closed`, on one id, and it can hold several trades. Today a mission is one trade.
- [ ] **Do.** The narrative entry types: `mission.live`, `block.notified`, `block.asked`, `block.failed`, `scout.said`, `scout.answered`, `user.feedback`, each with its schema.
- [ ] **Do.** The rooms `journal.<sector>.<mission>` and `journal.<sector>`.
- [ ] **Do.** The mission's journal as a transcript in the app, read-only once closed, as the old Action Room was (`agentix-retarded/app/src/routes/_main/actions/$actionId.tsx`).
- [ ] **Do.** `GET /missions/:id/journal`, beside the chat routes.
- [ ] **Do.** One store, decided 2026-11-11: the journal is the agents' memory. Remove the framework's `Memory` and its `memory.db` (`host-old/src/agents/runner.ts:18`); hand the model its conversation built from the mission's journal on each call; write the model's text, each tool call and each result as entries from the harness. No log tool.
- [ ] **Check.** That Mastra runs with no memory and no storage of its own when the messages are passed in on each call. If it can't, give it a storage adapter that reads and writes the journal.
- [ ] **Check.** How long a mission's journal may get before the conversation built from it needs cutting or summarising, and where the summary is kept: as an entry.
- [ ] **Do.** One scout per mission, decided 2026-11-11: the manager goes, and the agent that explored stays with the mission once it is live. Old host: `agents/managers.ts`, the `managers` table, and `manager` as who started an action. The scout gets close and arm-stop once its mission is live.
- [ ] **Do.** `docs/reference/laws/state-machine.mdx`, `permutations.mdx` and three project pages still name a manager; tests read the first two against the old host.
- [ ] **Do.** `docs/reference/laws/state-machine.mdx` and `permutations.mdx` still describe a mission as one trade with `opening`.
- [ ] **Do.** The schedule rule: start an exploration only when none of the strategy's is still exploring.
- [ ] **Do.** A policy rule, max trades per run, enforced by the door.
- [ ] **Do.** The sidebar's three signs, decided by the sign of the realized result.
- [ ] **Do.** Show the composer's messages, the scout's tool calls and their results in the scout's conversation.
- [ ] **Do.** Policy rules for trades per day and money out, which also stop new explorations.

## 8. The host

Work the composer needs outside itself. The rules behind it are on [the composer](../../docs/concepts/composer.mdx) page.

- [ ] **Do.** `effect` goes, decided 2026-11-11: no order is marked open, close or stop. The door works out from the fills and the order's side whether it adds to what is held. The old host still carries `effect` on every action (`trading/trading.ts:368`); it goes with the old host, and the new door is built without it.
- [ ] **Do.** Lift one trade per coin: the index `one_open_mission_per_position` (`infrastructure/migrations.ts:567`) and the door's busy check (`trading/engine.ts:135`).
- [ ] **Do.** Reconciliation adds up every trade on a coin before comparing with the venue. Today it replaces (`reflex/reconcile.ts:75`), which would raise false "foreign position" kills.
- [ ] **Do.** A close never sells more than its own trade holds; several stops on a coin never lock more than is held.
- [ ] **Do.** `sectors.scout_on` goes: `tradespace/sectors.ts`, the API field (`api/server.ts:48`), the column. Old deployments take their sector's setting as their own.
- [ ] **Do.** Move each flat strategy over as one `line`, so today's deployments run on the composer before anything new does.
- [ ] **Do.** New journal types for signals and for the agent's picks.
- [ ] **Do.** `Mode.sized`: turning a number into the mode's quantity, just before the door.
- [ ] **Do.** Remove, once the composer runs: `stepBar` (`host-old/src/reflex/step.ts`), the host loop in `reflex/reflex.ts`, `packages/tradespace/src/strategy/reflex/cel_wasm/`, `treecel/`, and `context/samples/rotation/run.ts`.
- [ ] **Check.** Ten bugs found on 2026-11-07. Nobody has confirmed since which are still there.

  | # | Bug | Where |
  |---|---|---|
  | H1 | `latestBars` is shared across deployments, so the scout can see another deployment's bars | `reflex/reflex.ts:263, 299, 239` |
  | H2 | exits are judged on the deployment's coins, not the trade's | `reflex/reflex.ts:189, 307` |
  | H3 | `stopDeployments` doesn't raise the `wound_down` kill | `reflex/commands.ts:69-72`, `reflex/winding.ts:31` |
  | H4 | a rejected resting stop tries `resting → failed`, which is illegal | `lifecycle/machines.ts:53`, `trading/trading.ts:161` |
  | H5 | two identical `command_id`s at once give a raw SQLite error | `trading/trading.ts:612-628` |
  | H6 | `wanted()` ignores `fitted.reads` | `reflex/reflex.ts:447` |
  | H7 | `recover()` scans every signal ever recorded | `reflex/reflex.ts:483` |
  | H8 | `fitting` is never entered | `reflex/commands.ts:261` |
  | H9 | `load.ts` and the README lag `main.go` | |
  | H10 | `judge()` says yes when no scout exists | `reflex/reflex.ts:238` |

## 9. The spec and its tests

[How to read the spec](../../docs/reference/conventions.mdx) · [the files and API](layout.md)

- [ ] **Decide.** The files and the five calls in [layout.md](layout.md).
- [ ] **Do.** `packages/spec/schemas`: item, message, error, thread manifest, strategy. Done: `spot.order.schema.json`, with every example on the spot pages checked against it.
- [ ] **Do.** Case files: a strategy, events in, steps expected out, the rules each proves.

## Across all of them

- [ ] **Decide.** The v1 cut. It is the "In v1" table on each page.

### Docs to rewrite

Done on 2026-11-11: rooms and tools, the thread spec, the composer, strategies, agents, the door, policy, the kill switch, words, and the seven composer pages.

**The reference is being rebuilt on Diátaxis, decided 2026-11-11:** four tabs (Tutorials, How-to guides, Explanation, Reference); the reference grouped by thing, one page per thing, facts only; each mode's spec under Reference; overviews and gists in Explanation. Done so far: the tabs, and `reference/modes/spot/`. Left: split `threads/spec.mdx` into manifest, capabilities, rooms, tools, kit, bindings, errors and conformance; move the composer pages under `reference/`; move the gists out of reference pages.

| Doc | Change left |
|---|---|
| `docs/reference/laws/state-machine.mdx` | it still names the reflex, signals and one mission per coin |
| `docs/reference/laws/schema.mdx`, `docs/reference/laws/permutations.mdx` | the same, where they name a cluster or a signal |
| `docs/reference/threads/paper-venue.mdx`, `docs/reference/laws/reconciliation.mdx`, `docs/reference/threads/panels.mdx` | reads by URL become tools; reconciliation adds up trades per coin |
| `docs/project/thread-ui-plan.mdx` | a panel's `reads` become rooms and tools |
| `packages/README.md` | a place for the composer and for `spec/` |
| The older reference pages | moved to the fixed layout as each is next changed |

### Later, not v1

| Note | From |
|---|---|
| A strategy exposes its own tools to the agent | you, 2026-11-10 |
| Pre and post hooks on the agent's input | you, 2026-11-10 |
| Take and adapt `cel-core`'s checker if `cel`'s own doesn't ship | you, 2026-11-10 |
| A text view of a strategy that you can edit, on `rowan` | 2026-11-11 |
| A private room per deployment. Held off on 2026-11-10: `subscribe` and `call` are enough for now | you, 2026-11-10 |
| Blocks for ladders, scaling in, two trades together | the 2026-11-08 plan |
| Handing a trade from one branch to another | the 2026-11-08 plan |
| Splitting one deployment's mailbox if hundreds of coins make it slow | the 2026-11-08 plan |
