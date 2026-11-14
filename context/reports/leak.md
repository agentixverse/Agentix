# Host tests leave no workerd and no temp folders

Worker's report. Nothing is committed: the manager commits. Shared host code changed (sockets, host stop, process exit, the fixture's shutdown), so the full serial run is the manager's call. This report runs only the affected files.

## Corrections to the first version

- "Each host removes its own socket folder on stop" was false. `stopAll()` removed the folder only when it was empty, and a SIGKILL'd host never reached it. Fixed below.
- "workerd ignores SIGTERM, so each sandbox stop costs 2 s" was wrong. A bare workerd exits at once on SIGTERM. The 2 s comes from something the sandbox holds open. See "Stop time" below.

## Cause

1. **Socket folders outlived their hosts.** Each host's socket folder sits in `/tmp`, because a run's temp folder path is too long for a socket path. `stopAll()` deleted it only if empty, so any leftover socket file kept it. A SIGKILL'd host ran no code at all.
2. **A stop that failed skipped its record and teardown, and the drain steps were not tested.** `host.stop()` ran `stopAll()` in a `finally`, but a throw still skipped `go("down")` and `teardown()`, so the database stayed open and the stop wasn't recorded.
3. **The fixture didn't match `main.ts`.** Its SIGTERM handler had no rejection handler, no exit hook and no grace timer, so the tests never ran the shutdown the app runs.
4. **The backstop didn't cover socket folders**, and the run's folder wasn't tied to the socket folders.

## Fix

| File | Change |
|---|---|
| `host-old/src/composition/shutdown.ts` (new) | `wireShutdown(host, drainMs)`: SIGINT and SIGTERM start one stop; a stop that fails exits 1; the grace timer bounds a slow stop; `process.on("exit")` calls `host.killWorkers()`. Both `main.ts` and the test fixture call it. |
| `host-old/src/main.ts` | Calls `wireShutdown(host, config.drainMs)`; its own handlers are gone. |
| `host-old/tests/fixtures/host.ts` | Calls `wireShutdown`. New env `FAIL_DRAIN`, which passes `beforeDrain` to `createHost`, a hook that makes the first drain step throw. |
| `host-old/src/composition/host.ts` | `Deps.beforeDrain` (a test seam, first step of a stop's drain). `stop()` catches a drain failure and still runs `stopAll()`, records the stop, tears down, then rethrows. |
| `host-old/src/sandbox/sandboxes.ts` | `socketFolderPath(dataDir)` is the single place that names a folder (no `mkdir`). `removeSocketFolder()` deletes this data folder's socket folder whole, but only if it is a real directory owned by us. `stopAll()` calls `killWorkers()` (one loop, shared with the exit hook) and then removes the folder. `reapOrphans()` removes it too, so the next boot clears a SIGKILL'd host's leftovers. |
| `host-old/tests/fixtures/tmp.ts` | The run's folder is `/tmp/agx-run-<pid>-…`, under 30 characters, so each host's socket folder goes inside it. The afterAll kills every `workerd serve` naming the run folder, reports any `agx-<12 hex>` socket folder still there, removes the run folder, and fails the run naming both. A dead run's folder, in `/tmp` or the old temp folder, is cleaned the same way at the start. |
| `host-old/tests/deployments.test.ts` | The afterEach checks each data folder's socket folder (`socketFolderPath`), reports and removes one still there, and removes the folder. New test: "a drain step that throws still stops every sandbox, records the stop as failed, and exits 1". |

### Ended value after a failed stop

`ended: "failed"`, with `reason: "the stop failed: <message>"`. It is the value a failed boot already writes, and the next boot reports it as `previous`. I chose it over `clean` (which would hide the failure) and a new value (the state machine has none). The state-machine doc still says `draining --> down: thread sandboxes stopped`. It does not yet cover a failed stop; the doc update is not in this step.

### Socket path length

Run folder `/tmp/agx-run-<pid>-<6 random>`: at most 26 characters, so the tmp folder is used for sockets. Socket path: 26 + `/agx-` + 12 + `/` + 16 + `.w` = 62 characters, under the 104 that macOS allows.

## Fail-first evidence

- Old behaviour (a failed drain skips the sandbox stop and the record), restored byte for byte after the run: the new test fails with `socket folder survived in …/agentix-dep-…: /tmp/agx-run-…/agx-…`. Its exit code was 1.
- Fixed: the test passes.
- Honest note: under the old behaviour the sandboxes were still killed, by the new exit hook. So the failing assertion is the socket folder, not the workers.

Probe, since deleted: a socket folder left in the run folder. Result: `socket folders outlived their host: agx-0123456789ab`, run exit 1, `/tmp` left with no `agx-run-*`. Probe, also since deleted, for a fake `workerd serve` under the run folder (earlier round): killed and the run failed.

## Stop time

**The 2 s was not workerd ignoring SIGTERM.** Measured with a bare workerd on a minimal config (`workerd` 2026-08-17, the build the repo uses):

| Case | Result |
|---|---|
| SIGTERM, no client | exit 0, at once |
| SIGTERM, one keep-alive client that had finished a request | exit 0, at once |
| SIGTERM, one client connected and sent nothing | still running after 6 s, needed SIGKILL |
| SIGTERM, a client that connected and then closed, before the signal | exit 1, after 0.01 s (the exit code is not explained yet) |
| SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGKILL | end by the signal's default action (status -2, -1, -3, -30, -9); no drain |

Sandbox stops, measured with a temporary log line in `stopNow` (removed, byte-identical after; the test fixture discards the host's stdout, so the host's own log can't be used):

| File | Stops | Stops that needed SIGKILL | Stop time |
|---|---|---|---|
| `deployments.test.ts` (13 tests) | 30 | 30 | 2002 to 2043 ms, median 2009 |
| `sandbox.test.ts` (45 tests) | 47 | 46 | median 2004 ms; one under 1 ms |
| `host.test.ts` (20 tests) | 0 | 0 | none |

Extrapolation: 77 stops in 166.9 s of test time, about 0.46 stops per second. Over host-old's 1,743.85 s full run (908 tests, from `context/reports/6.4c-full-run.txt`), that is about 800 stops. Each costs about 2 s of waiting, but I did not measure how much of the wall time that is, because stops overlap within a test. That share is the next thing to measure.

**Likely cause, not yet verified in the sandbox:** the host holds an idle connection to each sandbox (the kit link, opened by `connectKit`). workerd's SIGTERM drain waits for open connections, so the host's stop sits in the 2 s wait and then SIGKILL. The bare-workerd test reproduces this: an idle connected client holds the drain open. A fix would close the kit link and host server before SIGTERM, which is the next step, not this one.

**Which signal is graceful: SIGTERM.** It is the only one that gives a clean exit with status 0 in the test above, and the only one that drains. Sources, read as search summaries (I did not open workerd's code, and the first search turned up no direct source):
- [cloudflare/workerd PR #7244](https://github.com/cloudflare/workerd/pull/7244): cleanup on graceful shutdown, after the SIGTERM request drain.
- [cloudflare/workers-sdk PR #16413](https://github.com/cloudflare/workers-sdk/pull/16413): workerd waits for open request contexts during the SIGTERM drain. Its comment also says SIGKILL is used for ordinary Workers because waiting for HTTP connections isn't needed there.
- [cloudflare/workerd issue #8155](https://github.com/cloudflare/workerd/issues/8155): on SIGTERM a node stops accepting new connections and lets existing ones finish.

These match the measurements. A primary source (workerd's `serve` signal handling in its repository) still needs reading to confirm it. Open item.

## Runs

Every run after the fix, with the three leftover counts. `workerd` is `ps -axo command= | grep -c '[w]orkerd serve'`. `TMPDIR` counts are `find "$TMPDIR" -maxdepth 1` for `agentix-*` and `agx-run-*`. `/private/tmp` is `find /private/tmp -maxdepth 1 -name 'agx-*'` (`find /tmp` doesn't follow the symlink).

| Run | Result | Time | workerd | TMPDIR agentix-* | TMPDIR agx-run-* | /private/tmp agx-* |
|---|---|---|---|---|---|---|
| `deployments.test.ts`, run 1 | 13 pass, 0 fail | 49.96 s | 0 | 0 | 0 | 0 |
| `deployments.test.ts`, run 2 | 13 pass, 0 fail | 49.05 s | 0 | 0 | 0 | 0 |
| `sandbox.test.ts` | 45 pass, 0 fail | 88.83 s | 0 | 0 | 0 | 0 |
| `host.test.ts` | 20 pass, 0 fail | 25.30 s | 0 | 0 | 0 | 0 |
| `tsc --noEmit` (host-old) | exit 0 | | 0 | 0 | 0 | 0 |

Earlier in this step, the drain-fault test was run alone with the fix (1 pass), and with the old behaviour (1 fail, the socket folder assertion). Both are in the fail-first section.

## Not covered

- The exit hook, the grace timer, and the stop-error path are covered by one drain-fault test plus the backstop. A test for the grace timer would need a longer drain than the fixture allows.
- The other host test files (agents, capabilities, compliance, door, errors, findings, limits, parity, permutations, revoke, secrets, tradespace, valuation) were not run this step. The run backstop reports and fails any of them that leak.
- The closed-client SIGTERM exit status 1 is not explained.
- The state-machine doc does not yet cover a failed stop.

## Files

- `host-old/src/composition/shutdown.ts` (new)
- `host-old/src/composition/host.ts`
- `host-old/src/main.ts`
- `host-old/src/sandbox/sandboxes.ts`
- `host-old/tests/fixtures/host.ts`
- `host-old/tests/fixtures/tmp.ts`
- `host-old/tests/deployments.test.ts`
- `context/reports/leak.md` (this file)

## Review 1: the manager's full run (908 pass, 3 fail, 0 leftovers)

Only test files changed in this round: `tests/bus.test.ts`, `tests/door.test.ts`, `tests/permutations.test.ts`. No code under `src/` changed.

### 1. `bus.test.ts`: "a socket left by an earlier run is gone after start"

Cause: the test expected an empty folder. `reapOrphans()` removes the whole folder (the contract above), so `readdirSync` threw ENOENT. Fix: the test expects the folder gone.

### 2. `permutations.test.ts`: "host > GET /ready · draining" timed out at 20 s

Cause found, and fixed: the row sends SIGTERM in `inState()` to start the drain, and the test then sent a second SIGTERM before awaiting the exit. Under the shared `wireShutdown`, a second signal more than 1 s after the first exits 130 at once. Measured on the fixture with a 4 s job held open:

| Second SIGTERM after the first | Result |
|---|---|
| 0.8 s | the drain completes: exit 0, 4.0 s after the first signal |
| 2.0 s | exit 130 at 2.06 s; the job still running, so the drain is cut short |

The old fixture ignored a second signal, so the test never depended on it. Under load the gap falls on either side of 1 s, so the test's path varied. Fix: a `draining` row sends no second signal and waits for the exit its first signal started.

Not explained: the 20 s timeout itself. A quiet draining row takes about 4 s, and that is the held job: `queue.stop` waits for it. In an instrumented copy of the host (each drain step timed), 84 stops in one full run had `queue-stop` at 0.1 to 0.2 s for 77 of them, 0.8 s for one, and 4.0 s for the six that held a job. The four drain units took at most 91 ms together, and sandbox stops took at most 2.4 s (the 2 s SIGKILL wait). No hang was seen. The draining rows took 5 to 7 s when the machine was quiet or had eight CPU-bound loops running. One full run (277 s, against 137 s for an earlier run of the same file) took 13 to 16 s for the draining rows and 8 to 17 s for several others. I did not record the load average during that run. One instrumented full run, with load average near 11 (the Arc browser at 64% CPU and `syspolicyd` at 50%), failed 25 mission and kill tests as well. The 20 s budget is unchanged.

### 3. `(unnamed)`: "socket folders outlived their host: agx-d91bcb8affd8"

Reproduced in `tests/door.test.ts` before the fix: 27 pass, 24 fail, 19 errors under load, and the backstop error.

Cause: a test that times out (Bun's 5 s default) has its host killed by Bun before the test's `afterEach` runs. Bun prints `killed 1 dangling process` just before each timed-out test's line. A killed host never runs its stop, so the socket folder it made when a sandbox started stays. The `afterEach` killed the orphaned workers, found by `ps`, but not the folder.

Fix: after killing its workers, the `afterEach` removes each data folder's socket folder (`socketFolderPath`). The backstop is unchanged.

### 4. "killed 7 dangling processes"

Bun's test runner prints this. It kills a child process a test spawned that is still running when the test ends, and reports the count. In the door run each message came just before a timed-out test's line (22 messages). The 7 in your run is most likely the same thing, but I did not check which file printed it.

It does not hide the socket folder from the backstop: the backstop ran after and reported it. What it means is that the host was killed and nothing ran its stop. The backstop never sees workers that the door `afterEach` kills itself; see Open.

### Runs

Each run ended with leftovers counted: `workerd` is `ps -axo command= | grep -c '[w]orkerd serve'`; `/private/tmp agx-*` is `find /private/tmp -maxdepth 1 -name 'agx-*'`; `TMPDIR agentix-*` is `find "$TMPDIR" -maxdepth 1 -name 'agentix-*'`.

| Run | Result | Time | workerd | /private/tmp agx-* | TMPDIR agentix-* |
|---|---|---|---|---|---|
| `bus.test.ts`, run 1 | 34 pass, 0 fail | under 1 s | 0 | 0 | 0 |
| `bus.test.ts`, run 2 | 34 pass, 0 fail | 1 s | 0 | 0 | 0 |
| `door.test.ts`, run 1 | 49 pass, 1 fail | 289 s | 0 | 0 | 0 |
| `door.test.ts`, run 2 | 50 pass, 0 fail | 222 s | 0 | 0 | 0 |
| `permutations.test.ts`, run 1 | 210 pass, 0 fail | 218 s | 0 | 0 | 0 |
| `permutations.test.ts`, run 2 | 210 pass, 0 fail | 192 s | 0 | 0 | 0 |
| draining rows only (`-t draining`), run 1 | 6 pass, 0 fail | 67 s | 0 | 0 | 0 |
| draining rows only, run 2 | 6 pass, 0 fail | 47 s | 0 | 0 | 0 |
| `bun run check` (`tsc --noEmit`) | exit 0 | 5 s | 0 | 0 | 0 |

Neither door run had a backstop error. The one door failure, "a resting stop is cancelled before closing, so both can't fire", read `armed.actions` from a stop call's reply, which had no `actions`. I did not capture the body. It is a load-time failure, not a socket folder.

### Open

- The 20 s budget for the draining rows is unchanged. If it fails again under load, the choices are a larger budget or a shorter held job (`JOB_MS` 4000). Neither is done.
- The door `afterEach` kills orphaned workers silently, so the backstop only sees them when no test kills them. `deployments.test.ts` reports a leftover instead. Should door report too? I did not change it.
- Door's tests use Bun's 5 s default. Under load they time out, and a timeout is what starts the dangling kills.
- Before the fix, door's boot sometimes did not print `open` within 15 s (its last event was `recovered orbs still connecting`). Not investigated.

## Manager's review

Passed, committed. Review 1 (code): socket folders leaked (258 found), the fixture didn't share main.ts's shutdown, a failed stop skipped teardown, the kill loop was duplicated. All fixed in review 2: one `wireShutdown`, `killWorkers` used by both paths, a failed stop records `failed` and tears down, socket folders removed whole, and the run backstop fails a run that leaves a worker or a socket folder. The manager's full serial host-old run on review 2: 908 pass, 3 fail, 1,848.63 s, with 0 workerd, 0 `/tmp/agx-*` and 0 TMPDIR `agentix-*` left. The three failures were tests, fixed in "Review 1" above and proven by their files run twice. Open, carried to the next step: door.test.ts's 5 s default timeout under load and its one unexplained failure ("a resting stop is cancelled before closing"), and the permutations draining row's 20 s timeout, which wasn't reproduced. The next full run, after 6.6d, checks all three.

## Open: door's host did not open within 15 s during boot (not fixed)

Seen in an instrumented copy of door.test.ts, run alone while the machine was busy with other processes (not a deliberate load run). Three errors were `host didn't open` (door.test.ts, `host()` waits 15 s for `open`). The first two had no events at all. The third had events, and they stopped after recovery, with no `open`. Its last events were:

- `recovered` for issues, tests, `orbs still connecting`, then `fixture`
- then `host` state `down` about 25 ms later, with no `open`

So the host went down during boot. The two with no events printed nothing within 15 s, which may be slow startup under load. Its stderr was discarded, so the reason a host went down is unknown. The host logs a boot failure to stderr, not to its events, so this needs the stderr.

Runs since, with stderr captured to a file per data folder: not reproduced (one door run alone, one with permutations alongside, three in parallel). The next full run should keep that capture, so the first occurrence says why. Before the change, `host()` discarded stderr (`stderr: "ignore"`); that is still the case in `tests/door.test.ts`.
