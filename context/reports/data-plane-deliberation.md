# The data plane and modifiers: the master's deliberation

2026-11-15. Asked for by the manager on the owner's behalf. Nothing here is built or decided. Read against the plan at 51d0dd5 (decisions 42 and 51, step 6.7f) and the composer at 142de8f.

## The short answer

1. **C is the right shape, with four additions.** Without them it breaks things 6.6 just made correct.
2. **"Newest" is not enough for answers.** The runtime keeps matching every answer by its ask id; a block reads its own ask's answer, and a trade connection gives a list, newest first.
3. **Modifiers need three more rules:** they change numbers only on an order, they never touch the runtime's own record, and an entry is held until its stop is on the tick.
4. **Removing the scout's door path is safe, and it fixes a real fault.** The emergency path already exists: a kill on the mission.
5. **6.7f splits in two and lands before 6.8a.** 6.7b changes course. The other running lanes carry on.
6. **c606b7e: rewrite in place, don't revert.**

## The root

Today a block's requests leave to three hard-coded places (`to: door`, `to: scout`, `to: journal`), and three kinds of answer come back as their own event kinds. Only arriving room and tool data goes through a connection. The missing mechanism is one desk that everything crosses, in and out, with a ticket number on each item. Existing practice with the same shape: a trading desk's order tickets and execution reports matched by order id (FIX's ClOrdID), request and reply matched by a correlation id, and middleware on a message path. C is that desk. So C is mostly a renaming of what exists: the outbox entry already has `id`, `mission`, `block`, `to` and `body`, and `to` becomes the connection's name.

## 1. C, and the four additions it needs

**a. Each arriving way says how it is delivered: replaced, or queued.**
Runtime rule: door, agent, edit and mission events queue and are never merged or dropped; room data and ticks are held as the newest message and replaced. If answers "arrive as a room does", a fill can be replaced by the next one before a cycle reads it. The plane must keep both classes and name them per connection kind: rooms, values and the clock are replaced; the door's answers, the scout's answers and mission events are queued, one cycle each. This is also what keeps a test's replay deterministic (6.10a): the replay log is the queue of envelopes in order.

**b. Arrivals nobody asked for.**
A fill can come with no ask of the composer's behind it: a kill closing the trade, the user selling on the venue's website, reconciliation correcting a size. Today `door()` notes "no ask of a mission has that id" and drops it, so the mission's holding is wrong from then on. The trade connection's arriving way has to carry these, with the coin and no ask id, and the runtime's books have to count them. This matters more once the scout's path goes through a kill (section 4).

**c. Leaving modifiers run inside the pass, before the commit.**
Commit before send means what is saved is what is sent, and a resend after a restart is the same bytes under the same id. So the modified order is what goes into the outbox and the save. A modifier never runs after the commit and never in the host for the composer's own orders. "Asked → sent" is journaled in the same commit.

**d. The save check can't prove a modifier's output fits; the run check does.**
CEL's types can say "this is a number", not "this number is on a 0.01 tick" or "this fits an `anyOf`". The 6.3c bridge reads only single-`type` schemas today (the open question from the first bundle). So: at save, a type-level check; at run, the output is validated against the connection's JSON Schema (the composer already does this for a resolved order), and a miss means not sent, or can't say. The docs should say the save check is partial. The 6.3c gap should be fixed before 6.7f, since modifiers lean on that bridge.

Smaller points on C:
- **The envelope is the runtime's, not the block's.** Blocks keep reading `body`, `as_of` and `age`. `{ connection, way, id, time, body }` is what the event and the outbox carry.
- **`each`:** an arriving modifier runs once per message per coin, with that coin's names. Say so, and count it against the formula cost limit (decision 44); a 1,000-item list over 50 coins is the case to measure.
- **`scout`, `journal` and `mission` exist by default,** under fixed names, written into every saved file so nothing is hidden. Otherwise every strategy must declare three connections before it can report an error.
- **Ask ids** stay as they are (mission, block key, event, try). They don't hash the body, so a modifier doesn't change an id.

## 2. How a block reads an answer

Not through "newest" alone. Three facts from 6.6:
- One connection has several asks open at once: an entry, its stop, a take-profit, and one of each per coin under `each`.
- A fill is a running total per ask, and fills arrive after the block has passed.
- Holdings, what is in flight, and the no-stop report are worked out from every answer, matched by id.

So:
- **The runtime matches every answer by its ask id, in code, from the raw answer, before any modifier.** This is the record; a formula never rebuilds it. A modifier shapes only what blocks see.
- **A block reads the answer to its own ask,** as it does today.
- **A trade connection's three names give a list, newest first,** of this mission's answers on that coin, like every room after 6.7e. `body[0]` is the newest. How long the list is gets decided in 6.7f.

## 3. The modifier rules

Right as written: typed to the connection, pure, no memory, in file order, may read other connections, add-only on a door answer. Missing or unsafe:

1. **On an order, a modifier changes numbers only:** `price`, `trigger_price`, `qty`, `quote_qty`. Never `side`, `type`, the coin, or whether a stop is attached. The stop rule (overview.12) and the per-coin record are checked on the block's fields at save; a modifier that turns a sell stop into a buy would pass every one of those checks. The runtime compares before and after and refuses the order if anything else moved. Cheap and exact.
2. **Nothing the host states is changed.** Generalise "add, never change a fill": on the door's answers and on mission events a modifier may add fields only. No modifier changes the envelope.
3. **The runtime's own record skips modifiers.** `block.failed`, the no-stop report, `connection.missed` and "asked → sent" are written by the runtime. A journal modifier applies to what blocks write, never to these. Otherwise an author's formula can hide the report decision 50 guarantees.
4. **An entry is held until its stop, after the modifiers, is on the tick and the lot step.** This is the main risk in decision 42. A market buy has no price, so it passes the door. Its stop has a price from a formula, is off the tick, and is refused. The result is a held trade with no stop, the exact case decision 50 reports. The composer already checks, before an entry is sent, that its stop's price can be worked out. Extend that check: run the stop's modifiers and test the result against the pair's tick and lot step. The composer still snaps nothing; it refuses early, before the money moves.
5. **The door still sizes what it computes itself.** "Sell everything it holds" (an `if`'s close, a kill's flatten) has no number from the author; the door works out the size, on the lot step (door.13). That is not snapping the author's value. Decision 42 should say so, or closes break.
6. **A modifier that can't say:** arriving, its readers can't say this cycle. Leaving, the order isn't sent: an entry is blocked; an exit is held and, on a held trade, reported (decision 50 gets one more cause). A snap modifier reads the pair's tick from an `instruments` connection, so a stop then depends on that tool answering. The tick rarely changes: the last good answer must keep serving (the composer keeps it today), and the docs should say an exit never waits on a fresh one.
7. **No loops.** A modifier reads other connections as blocks see them, after their own modifiers. A modifier on A reading B whose modifier reads A is refused at save.
8. **Expectations measure against what was asked,** not what was sent, or a modifier hides its own slippage.
9. **Decision 28 needs restating.** `spend` was a built-in kind; with no built-ins, a market buy's amount to spend is either the venue's own field or the author's modifier. Say which.
10. **The scout edits modifiers as it edits blocks,** through the same checked edit, or not at all. Say which.

## 4. The scout's door path

Safe to remove, and better removed. Today a scout `close` or `arm_stop` goes to the door without passing the composer, so the mission's record of its asks and fills never sees it. After 6.6 the composer's holding comes only from its own door events, so a scout's direct close leaves the composer believing it still holds. Removing the path fixes that.

What replaces it, with no fourth thing:
- **The scout acts through blocks.** The owner's 2026-11-10 direction is already "a strategy offers its own tools to the scout". A close or an arm-stop is a block the strategy offers; the scout calls it through the scout connection; the order leaves through the trade connection, so the modifiers and the record apply.
- **When the composer is down, the kill switch.** It is a law, not part of a strategy, so the three-things rule holds. A `flatten` scoped to a mission already exists: it is a standing order, the door's sweep carries it out, and a crash only delays it. The composer can be down for real: once a commit is over the write limit it refuses from then on. Stops already rest at the venue, so what is lost while it is down is a close by judgment, and a mission kill covers that.
- **Two things to confirm first:** that the scout may raise a kill scoped to its own mission (overview.18 lets it close or reduce a trade, never flatten everything), and that the kill's fills reach the composer (1b above).

Risk left: a strategy that offers the scout no close block. Then the scout's only way out is the kill. The studio's templates should include the two blocks, and `check` could warn when a strategy with entries offers none.

## 5. The plan

Order: fix the 6.3c gap → 6.7f-1 → 6.7f-2 → 6.8a → 6.8b → 6.10a → 9.2e.

| Step | Change |
|---|---|
| 6.7a | None. Carry on. |
| 6.7b | Changes course: `close` and `arm_stop` as direct door calls are not built. The scout gets the strategy's offered blocks, and may raise a kill on its mission. Stop only that part if it has started. |
| 6.7c | None to the planning. Its states should name the mission connection as where they arrive. |
| 6.7d | Carry on. It must not invent a new shape for the scout's messages: it uses the event as it is, and 6.7f-1 renames it once. `scout_down` stays a fact of the cycle. |
| 6.7e | Carry on: it is the arriving half of the plane. Write the three names as every connection's, not a room's. |
| 6.7f-1 (new, spec only, small) | The data plane page: every crossing, its two ways, its schema, replaced or queued, what may not be changed, arrivals nobody asked for. The modifiers page with the rules above. The owner approves it before anything is built. |
| 6.7f-2 (build, large) | The envelope on the composer's event and outbox, with `to` and the event kinds becoming connections; the default connections; the modifier runner; the numbers-only and add-only checks; the stop-on-the-tick check before an entry. It touches `cycle.rs` `door()`, which three reviews just settled, so the 6.6 review tests are its regression suite. |
| 6.8a | The door refuses off the tick and off the lot step, and still sizes its own closes. "The door runs the modifiers for calls outside the composer" goes. Unasked fills reach the composer. The host is bound to the envelope once, here and in 6.8b, which is why 6.7f comes first. |
| 6.8b | The binding sends and reads envelopes. |
| 6.10a | A replay is the queue of envelopes; modifiers run in a test as live. |
| 9.2e | Three palettes: blocks, connections, modifiers. The snap reminder and helper. Templates carry the scout's close and arm-stop blocks. |

Decisions: 42 stays, with the two additions (the door sizes its own closes; an entry is held until its stop is on the tick). 51 is rewritten around the two ways. 28 is restated. New: the scout has no door path and its emergency path is a mission kill; `scout`, `journal` and `mission` are default connections; the delivery class of each way.

One thing to settle in the spec's first line: "blocks, connections and modifiers" needs to say where groups, bounds, catches, expectations and `directions` sit. I read them as parts of a block or of the file's header, not a fourth thing.

## 6. c606b7e

Rewrite in place.
- **Don't revert.** The commit before it (2dff282) has the built-in `tick`, `lot` and `spend`, which the owner rejected.
- **Keep:** decision 42's text and the tutorial stub. They match the owner's direction 4.
- **Rewrite:** decision 51, step 6.7f, and the data-plane stub. They predate the answers to Q1 to Q3: no journal or mission connection, no two ways, and 6.7f and 6.8a still say the host runs modifiers for the scout's door calls.
- Mark both stub pages "under discussion" until the owner approves 6.7f-1.

## What I did not check

I read the plan, the kill-switch page and the composer's code. I did not read 6.7a to 6.7e's reports or the agent-channel page, so the lane advice rests on the plan's step text. Nothing here was run.
