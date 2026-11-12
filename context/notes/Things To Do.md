# Things to do

Every item that was here on 2026-11-11 is struck off below, with where it went. Live work is in [the build plan](../build-plan.md), and nothing new should be kept here.

## Went into the build plan

- ~~The scout filling in missing values; picking the orb for you~~ → step 7.2
- ~~A trade you ask for; removing `POST /missions`~~ → step 7.1
- ~~The market thread holds its data reliably in its own store, with no tape in the platform~~ → step 6.2
- ~~Find all calls that wait in a row and make them run together~~ → step 10.2
- ~~Tricks to speed things up~~ → step 10.2, each against a measurement
- ~~Find all the implicit state machines~~ → step 10.1
- ~~Find every rule the app relies on but doesn't enforce~~ → step 10.1
- ~~One trade per list~~ → lifted in step 6.8: many trades on a coin
- ~~Missing bars~~ → step 6.2: a reader that misses items is told it has a gap
- ~~Restart safety~~ → step 6.6: save before send
- ~~The scout's time budget~~ → step 6.7: every question to the scout has a time limit, and a late answer is a no
- ~~A documentation manifest for threads, as strict guidelines~~ → the Reference tab's Threads section, and the tutorial in step 6.2
- ~~Clear the temporary folder on startup~~ → step 6.2
- ~~The tradespace should have a crypto wallet~~ → step 12.3
- ~~Whether the tradespace policy stands alone~~ → step 8.1
- ~~The list of gaps on a paper report~~ → step 8.1
- ~~Slippage and delay always use fixed defaults~~ → step 9.6: thirty real fills
- ~~A stop and an exit in one bar: the stop always goes first~~ → step 9.4: read smaller bars
- ~~Dollar limits count the quote coin as exactly one dollar~~ → step 8.1
- ~~Shorts need no coins, since margin and borrowing aren't modelled~~ → step 12.1, with the first mode that borrows
- ~~Limits checked against the middle of the quote or the ask~~ → decision 22
- ~~Your price source must quote against US dollars itself~~ → decision 23
- ~~Turn backend state machines into actors~~ → step 10.1 finds them; the composer already runs as one actor per deployment

## Already done

- ~~Pause and wind-down~~: built in step 4.1a
- ~~Paper sectors must make threads use their paper side, or not work at all~~: built. On a paper orb every money call stops before the thread
- ~~Put the threads in the orb; the network thread controls the others~~: built. An orb has one network thread, and extensions attach under it
- ~~Standards for threads~~: written, as the Reference tab's Threads section
- ~~One standard for money~~: done. Money is always an amount, an asset and its decimals
- ~~Write the thread manifest, version 2~~: written, as the manifest reference page
- ~~Move from spec to code: paper-dex, paper-net, the door~~: built
- ~~Drills, and reconciliation reading the statement~~: built in step 2.2
- ~~The far-off-fill check~~: built in step 2.5
- ~~`effect` on the trade tool~~: removed everywhere in the spec on 2026-11-11
- ~~The six holes in the thread spec~~: filled on 2026-11-11

## Answered

- ~~How are we doing listen, notify and publish? A message broker or our own?~~: our own router, inside the host. Rooms and tools are its two verbs
- ~~The door~~: its own page, and one way in for everything
- ~~Who sets the scout's deadline~~: the block that asks sets it
- ~~Whether venue threads must publish fees and slippage~~: fees are optional in the statement, and slippage is measured from your own fills
- ~~What the x402 thread buys~~: dropped. There are no payment threads

## I couldn't place these. Say if they still matter

- "Slot passing"
- "Check the hackathon path against the spec": the credit desk demo, and naming the slice it needs
- "Employ abstract thinking"
