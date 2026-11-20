# Notes: plan-11.1a   (owner: Worker 5)

## Now
Milestone: P1 STOP. Next action: wait. Uncommitted: context/reports/11.1a.md and this notes file. Open questions: the catch-up of Bun.sleep into the refusal test is a recommendation. Helper not called.

## Facts found
- HEAD `1229017`. Counts below are match counts, not file counts.

host-old/src:
- Date.now 96: sectors.ts 1, orbs.ts 2, shutdown.ts 2, studio.ts 3, adjustments.ts 11, releases.ts 1, paper-kit.js 1, commands.ts 3, host.ts 7, reconcile.ts 4, sandboxes.ts 14, paper-core.js 2, secrets.ts 1, composer-spawn.ts 3, agx/test.ts 16, journal.ts 1, rooms.ts 1, tools.ts 1, database.ts 1, bus.ts 1, gate.ts 1, declared.ts 2, trading.ts 3, clock.ts 1, valuation.ts 2, door.ts 2, manager.ts 1, runtime.ts 4, door-bridge.ts 1, schedule.ts 2, reads.ts 1.
- new Date( 1: adjustments.ts:367, formatting an instant it was given.
- Math.random 2: composer-spawn.ts 1, paper-core.js 1.
- crypto.random 2: trading.ts 1 (randomUUID), bus.ts 1 (randomUUID). The build plan's bus.ts:156 and :214 are past the end of the file. The id is bus.ts:82.
- setTimeout 8: blocks.ts 1, paper-core.js 2, shutdown.ts 1, kit.ts 2, tools.ts 2.
- setInterval 7: studio.ts 1, clock.ts 1, sandboxes.ts 1, trading.ts 2, host.ts 2.
- performance.now: none.
- Bun.sleep 10: sandboxes.ts 2, host.ts 1, scout.ts 1, trading.ts 1, agx/test.ts 1, composer-spawn.ts 2, journal.ts 1, queue.ts 1. The done-when's rg does not name Bun.sleep.
- Other chance, not in the card's patterns: ids.ts uses crypto.randomUUID (packages). token.ts:17 getRandomValues. secrets.ts:30 and :83 randomBytes. agx/test.ts:7 randomBytes for a master key and :413 for an action id. blocks.ts:70 is sha256, not chance.

packages (src, dist noted):
- harness/src/runner.ts Date.now 2 (the hourly budget, :42 and :44).
- kernel/src/ids.ts crypto.randomUUID 1 (:12).
- tradespace cel_wasm/load.ts setTimeout 1 (:44, a zero yield until the wasm is ready).
- cel_wasm/dist/wasm_exec.js: Date.now 1, setTimeout 1, performance.now 3. Vendored Go runtime.
- No SystemTime or Instant::now under packages/**/src/**/*.rs.

threads:
- Date.now 21: binance-testnet/logic/worker.js 12, market.js 3, paper-dex/logic/worker.js 3, market.js 3.
- Math.random 1: binance-testnet/logic/worker.js.
- setTimeout 1: binance-testnet/logic/worker.js.
- new Date(, crypto.random, setInterval, performance.now: none.

host/src: none of these calls. queue.ts, token.ts and composition.ts are empty stubs whose Today lines point at host-old.

- kernel/src/clock.ts is `export {}`. Its note names this step. startClockRooms already takes an optional now and still defaults to Date.now, and its timer is setInterval (clock.ts:32, :60).
- createHost takes Deps and does not take a clock (host.ts:53-75, :93). createQueue is bunqueue only (queue.ts:17). bunqueue is not installed in host-old/node_modules, so spike 2 is still the builder's.
- Composer has no wall clock. Runtime rule 10 is already the clock room (runtime.mdx:135).
- Old host: Date.now 11, new Date( 78, setTimeout 3, setInterval 2, Math.random 0, crypto.random 0. One randomUUID in a seed script. No clock module. The setInterval is an SSE heartbeat (trade-stream-service.ts:125).

## Decisions and why
- When to stop: the ladder, copied from the handbook:

- **One try** is one change plus one test run.
- **Tries 1 and 2** on a problem: fix it yourself, and log each try with its exact error in Tries.
- **Try 3 fails:** call your helper (below), apply its advice, and log it.
- **Still failing after the helper's advice:** **stop.** Report to the manager with every try, the helper's answer and the error. Never make a fourth guess.
- **Stop at once, and ask the manager, when:**
  - the card and the docs disagree, or a rule reads two ways (the helper may advise; the manager decides);
  - the work needs a file the card doesn't name, or a package installed;
  - the only way to green you can see is a shortcut (below).
- **A milestone marked STOP:** report, then wait.

- The refusal test scans host-old as well as host and packages. Otherwise it passes while 96 calls remain. Written as Q1.
- Bun.sleep is a wait and joins the test. new Date(at) formats a given instant and stays. Written as Q2.
- Secrets, tokens, and the CLI's master key stay on the system source. Action ids and bus ids move to Chance. Written as Q3.
- Threads stay on their own clock. Spike 1 is expected to say workerd cannot be set from outside. Written as Q4.
- The wasm yield is not a timed wait. Written as Q5.
- No helper call.

## Tries
- P1: no code change. No test run. bunqueue is not on disk, so its timers were not read.

## Helper
- not called.

## Lessons
- Lesson (plan-9.5): name a planned migration, never number it. This step has no migration.
- Lesson (plan-7.2b): give the helper only the question template.
