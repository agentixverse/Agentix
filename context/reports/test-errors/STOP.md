# test-errors: STOP report (Worker 6, 2026-11-24)

Branch fix/test-errors, worktree agentix-test-errors, base ec77267. Nothing is committed: 78 tracked files changed
(+1956 / -470), plus two new files: `host-old/src/modes/triggers.ts` and `host-old/tests/unit/studio-interval.test.ts`.
Sol is no longer a gate (owner ruling, 2026-11-24). No Sol retries or check-ins are left: none survived the restart.

## Tiers now

| Tier | Result | Log |
|---|---|---|
| tsc | 0 errors | tsc.log |
| unit | 570 / 0 | unit-final.log |
| Rust composer (all) | 180 / 0 | rust-all.log |
| integration door-stops.workerd | 10 / 0 | (earlier run) |
| e2e | see below, one file at a time, load < 8 | sf-*.log, *-green.log |

## e2e: what the sweep's 33 reds turned out to be

| File | Sweep | Now | Class | Evidence |
|---|---|---|---|---|
| compare | 5 | 19/0 | T: the stop at 120.0 sat above fault-dex's 100–120 tape, so stop-loss.mdx's "it would fire at once" refuses it. It is now 101.0, which rests (closes from T0: 103.82, 104.70, 116.06), then fires when bar 4 dips to 100.20 | compare-green.log |
| deployments | 2 | 28/0, 3 of 3 runs | E: timing. The sweep ran it at load 5.87 | deployments-trace.log |
| door | 3 | 80/0 | T: fixture. fault-dex quotes $1, so its "fires when asked" signal moved from trigger "1" (at the price: refused) to "0.99" (rests, fires on the later ask). The refusal is not weakened | door-green.log |
| paper-limit | 1 | 29/0 | T: my own earlier over-tightening. Two rows of spot overview's "Refused when" fit a buying oco on paper, and the docs don't rank them, so the test accepts either named refusal (still stricter than main's `>= 400`). **Q below** | paper-limit-green.log |
| parity | 2 | 16/1 | USD limit: E (passes alone). Long test: known red, P (below) | parity-trace.log |
| reflex | 7 | studio 20/1 alone | The templates save check, the thresholds tests, and the shared-host drain that fails everything after them all fail on main too (main: 32 fails). Studio ties, coin-held and last-N pass alone: knock-ons. Year test: known red, P (below) | reflex-trace.log, bm-reflex.log, reflex-studio.log |
| agents 4, findings 2, permutations 5, revoke 1 | 12 | — | Pre-existing: the same tests fail on main | bm-*.log |
| findings "two sectors cant_say" | 1 | 3 of 3 alone | E: timing | m3-cantsay.log |

## Rust asks_user bisect

Both tests were red from the commit that added them (f681b4e, 9.5). With only `packages/composer` checked out, they
fail at f681b4e, b3040f2, 5c332c8, 0686fa8, f1e308a and 934d1c9 (rust-asks-bisect.log), and the case file hasn't
changed since. Cause: since 6.7i the mission keeps a block by its stable id when it has one (`tree::key`), and the case's
block is `n_1_1`, so `state("1.1")` read the default, Idle. **T**: the test reads `state("n_1_1")` (group schema: "the
node's stable id, unique in the file"). 2/0.

Also in Rust: my earlier count bump in `cases.rs` (4 → 5) was wrong. `strategy-tie.json` is a 9.4b replay scenario
with no strategy in it, so the test now skips files whose cases carry no strategy, and the count is 4 again.

## Known reds left (P, on the 10.1d ledger, to the Master)

- parity "the host keeps answering while a long test runs": host pause 1.5–4.0 s against a 1.5 s bound (structured
  clone of 1,051,200 events 1,429 ms; canonicalHash 206; batchEvents 143; JSON 274). Design: build the events in the worker.
- reflex "a year of one-minute bars runs in one sandbox, and fast": about 0.5 s per simulated day; 110 s today against
  the 100 s bound (it was 3 min at higher load). strategies.mdx promises seconds.

## Q list (not built here)

1. paper-limit: when an entry is both an oco that buys and a type paper doesn't simulate, which refusal names it?
   Spot overview "Refused when" lists both and doesn't rank them.
2. strategies.mdx line 178: stale Note about 6.10a (docs drift; docs not edited).
3. Ledger (b): composer and replay honour `in_test` for every strategy. Today only the converter maps a template's.
4. Ledger: indicators (sma, highest, bars_held, close(n) lookback), with the two dropped sweep asserts.

## Review note: money-path changes

Each row: file, what changed, the rule it follows, and the test that proves it.

| File | Change | Rule | Proved by |
|---|---|---|---|
| `src/modes/triggers.ts` (new) | `firesAtOnce` / `ticketFiresAtOnce`: a sell stop must sit below the price now, and a sell take profit above it (mirrored for a buy). It checks each oco leg and compares decimals exactly | stop-loss.mdx, take-profit.mdx, oco.mdx "Refused when": "it would fire at once" | `tests/integration/door-stops.workerd.test.ts` "a sell stop at or above the price now is refused when armed"; e2e reflex studio "a stop above a long's price is refused by name…" |
| `src/trading/engine.ts` | `firesAtOnce` removed and moved to triggers.ts, so side names stay in `src/modes/` | rules.test ratchet (side names only in modes) | unit `rules.test.ts` |
| `src/trading/trading.ts` | `armStop`, on a first arm with nothing resting: reads the quote urgently and refuses a wrong-side trigger (`Refused("policy")`). No quote: not refused, because the venue refuses it itself. Moving a stop and the cancel's instrument reads are urgent | same as above; errors.mdx gate table: "a close, a cancel, a stop: Never" held back | door-stops.workerd "moving a stop reads the instrument urgently…" and the refusal test; e2e errors 17/0; door 80/0 |
| `src/reflex/replay.ts` | (1) The stop-arm runs the same trigger check before the lock pools, so a test refuses as live does. (2) `unitsOf` uses `decimalText(q)`: the composer's 1e-12 numbers broke `BigInt(String(q))`, and every buy was refused | (1) as above, plus strategies.mdx "it refuses what live refuses"; (2) the live door-bridge's `unitsOf` does the same | (1) reflex studio stop test; (2) reflex year test: fills > 0, refused [] (its speed bound is the known red) |
| `src/composer/convert.ts` | `readsOfCode` (new); `t_levels` passes on `target > 0`; quote reads are `double(…)` behind a `has(…)` guard; `inTest` maps a gate's `in_test` (pass → true, block → false); a stop or target reading a quote → ConversionRefused | strategies.mdx tests table (in_test; "No past … refused, by name"); quote schema (bid/ask string or null) | reflex studio "a gate that reads what a test can't give is disarmed the way its need says…", "every need is met at deploy, or refused by name", "a test runs, is repeatable to the hash…" |
| `src/reflex/studio.ts` | `createTest` refuses an interval the thread doesn't serve, by name, with no row; `batchEvents` keys `last` by room name with `{assets}`, and reads `barIv` only from `.bar.<iv>` rooms; `matchInTest` scans the quote reads | strategies.mdx: "No past, and nothing said: the test is refused, by name" | unit `studio-interval.test.ts` 2/0; unit `batch-events.test.ts` "a room written with {assets}…" 7/0; reflex gate test |
| `src/reflex/commands.ts` | `fitDeployment` takes `interval`; `matchAtDeploy` matches the reads each block and level makes | strategies.mdx: every need is met at deploy, or refused by name | reflex "every need is met at deploy…" (2w bars: deploy 400, by name) |
| `src/api/server.ts` | POST /templates derives each block's reads and calls `requireDeclared`, so a quote no need declares is refused at save; POST /deployments passes `interval` | codes.mdx `cel.unknown_name`; strategies.mdx (Q2 ruling) | reflex studio "a block can't read what its strategy didn't declare" |
| `src/threads/kit/paper-kit.js` | Statement backoff: waits `min(retry_after_ms, 5 min)` when the venue says how long, else 1 s doubling to 60 s; resets on an answer. It never holds back fills or stop ticks | errors.mdx rule 11; conformance.mdx rule 7 | unit `backoff.test.ts` 5/0; e2e errors "doubling" (gaps [1,2,4] s) |

The rest of Bundle A (door-bridge, reconcile, paper-core, figures, door.ts `recordAdopted`, expectations, machines,
winding, wasm.ts, packages/tradespace) is unchanged since `bundleA-r5.diff`, which Opus approved in r3–r5 before the
owner's rule. The full diff is in the worktree.

## Test-only changes this session (T)

compare.test (stop at 101.0), door.test and fault-dex worker.js (fire signal "0.99"), paper-limit.test (either named
refusal), composer tests/asks_user.rs (stable id), tests/cases.rs (strategy files only).
