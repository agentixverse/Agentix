# 10.1e port plan: the `template(h, file)` helper, who uses it, and the native file each ported test needs

Worker 4, 2026-11-24. These are drafts for while the Master rules. Read-only toward `host-old/`: nothing in src or tests is changed, and nothing is committed.

- The helper: [`host-old/tests/fixtures/template.ts`](../../../host-old/tests/fixtures/template.ts). It becomes `host-old/tests/fixtures/template.ts`.
- The native file drafts: [`native/*.json`](native/). They become `host-old/tests/fixtures/strategies/*.json`.

## How the native drafts were made

I made each draft by running **today's** `convertTemplate` once, from a scratch script outside the repo, on exactly the blocks, entry, needs and values the test saves today. A ported test therefore runs the same strategy it runs now, and its expected numbers should not move. If one moves, the port changed the strategy, and that must be explained.

The converter's own marks still need tidying before the files land:

- `directions: "Converted from template."`: write each test's own sentence.
- **Named values.** Values become `val_<name>` with `set_by: "written"`. A sweep or a deployment value needs them as **`set_by: "open"`**, named `n`, `far`, `level` or `threshold`, with the template's value as the default. That is how a native file states a value you may change (deployments.mdx rule 3). This affects `studio-sweep`, `studio-level` and `replay-sweep`.
- **The tick (Q4 ruled: the host-fitted tick goes).** The `venue.modifiers.out` snap and the `instrument_tick` / `instrument_tick_places` open connections are in all 14 drafts, and they are removed. A file that needs a stop on the tick (`tie-engine`, `studio-tie-*`, the :1664/:1672 ports) gets the tutorial's author-written `instruments: { tick, scale }` value connection and its modifier instead. Files that never rest a stop off the tick drop the modifier altogether.
- Drafts with `allowNoStop`: `studio-always-*`, `studio-rising-exit` and `studio-two-up` have no stop. That is legal in a **test** (the studio already allows it). They must not be used through `deployFile`, which needs a stop at deploy, so a deploy test uses `strategyFor()` or one-trade.

## The helper's four calls

| Call | What it is for |
|---|---|
| `saveTemplate(h, file, {name, command_id})` | The raw route answer. For tests about the save itself (refusal by name, idempotent command). |
| `template(h, file, name?)` | A version holding `file`, saved once per host and file text. Throws, naming the refusal. For tests that only need *a* version. |
| `deployFile(h, file, {orb_id \| sector_id \| lanes}, extra)` | Saves the file as its own version and deploys it with `file`. The one deploy shape left after Q2. |
| `strategy(name)` and `on(file, thread, assets)` | Load a shared file, and point its trade connection and `market.` rooms at another thread and list. This is what `start-trade.ts` does to one-trade.json by hand today. |

## Files that will use the helper

**Scaffolding.** These swap the placeholder blocks template for `template(h, file)` with the file they already deploy.

| File:line | Now | After |
|---|---|---|
| `tests/fixtures/start-trade.ts:51-61, 64-68` | `templateFor` saves a placeholder blocks template | `template(host, file)` on the edited one-trade file. The `templateVersions` cache goes (the helper caches). |
| `e2e/deployments.test.ts:68-69` (`w.template(exit, extra, probe)`), `:679-682` | Placeholder blocks plus 6 deploys with no file | `template(h, file)`. The 6 no-file deploys (`:189`, `:418`, `:422`, …) become `deployFile` with `strategyFor()`-like files. Check each at port time for what it asserts about `trade`/`interval`. |
| `e2e/findings.test.ts:82-83` | `template(h, probe, exit, extra)` blocks | `template(h, file)`. Its one deploy already has a file. `:299` "the same broken logic block in two sectors" needs a file with a refused-at-run logic block (from its current `extra`). |
| `e2e/limits.test.ts:156` | Placeholder | `template(h, file)` |
| `e2e/one-trade.test.ts:71, :447` (direct `INSERT … blocks`), `:361` | Placeholder | The insert writes `file` (and `blocks` until 0043 drops it); `:361` uses `template(h, file)` |
| `e2e/templates.test.ts:48` | Placeholder | `template(h, file)` |
| `integration/indicators.workerd.test.ts:328` | Placeholder | `template(call, file)`. It deploys a native file already. |
| `unit/composer-deploy.test.ts:33` | Direct insert with blocks | The insert writes `file` |
| `unit/modes.test.ts:224` | `{ blocks: [], entry: {}, … }` given to `prepareBatch` | The file version `prepareBatch` takes after the change |
| `e2e/parity.test.ts:379` | Deploy with no file | `deployFile` with the parity row's file (below) |
| `e2e/reflex.test.ts:65-75` (`template`, `deploy`), `:134-135` (`recipe`) | Blocks, and deploys with no file | `template` and `deployFile` with the files below |
| `fixtures/permutations-harness.ts`, `fixtures/trading-world.ts` | Matched the template grep | Read at port time. If either saves blocks, it gets the same swap. |

## Each ported test and its native file

### e2e/reflex.test.ts: "templates" and "deploying"

| Test | Native file | What the port asserts |
|---|---|---|
| :79 a template needs an entry and an exit | `strategyFor()` without `t_buy` (no entry), and without `t_stop` (no exit) | Both save as `draft` (`templateState`'s file branch). Deploying either is refused 400 "still a draft". Today it is a 400 at save; the law moves to deploy, as state-machine.mdx `#template` says. |
| :87 a block that fails its checks is refused at save…; the same command twice is one template | `strategyFor()` with a `logic` pass reading an unknown name, one returning a number, and a selector naming nothing | Each is a 400 naming the composer's code (`cel.unknown_name`, a type code, a select code). Twice on one `command_id` gives 201 then 200, with the same `version_id`. The old cases `close(-1)`, `bars_held`, JS code and `position` in a probe have no native counterpart: their law is the composer's own check, proven in `packages/composer/tests`. Name that in the commit. |
| :136 a template states its values…, :156 your value wins…, a value nobody gave is refused | `studio-level` with `level` as `set_by: "open"`, default 1000000 | The default shows `source: "template"`; yours shows `source: "you"`; `values: { nobody: 1 }` is a 400 "has no open value called nobody" |
| :178 a deployment that would open with a sell is refused: spot can't short | `strategyFor()` with `t_buy.fields.side = "sell"` | 400 by the composer's order check against the spot mode, or by the door's `fit`. The words may change; the law stays. |

### e2e/reflex.test.ts: "the studio"

In every one, `runStudio` takes a `version_id` from `template(h, file)`, and `prepareBatch` reads `template_versions.file` (§4 (c) of the inventory).

| Test | Native file |
|---|---|
| :334 a test runs, is repeatable to the hash…; :571 leaves no row but its own; :595 a crash-cut test is failed at boot; :541 a year of one-minute bars | `studio-rising-exit` |
| :359 cost defaults; :369 a range gives one result per combination | `studio-always-always` |
| :384 delay and volume share; :422 can't spend what it doesn't have; :435 refuses what live refuses | `studio-always-never` (for :435, plus the sell variant from :178) |
| :398 a stop above a long's price is refused by name…, and the exit still closes | `studio-stop-above` |
| :413 a target closes on the close past it | `studio-target` (exit-line target, `targetKind` exit_line) |
| :458 a gate that reads what a test can't give is disarmed the way its need says | `studio-quote-pass`, `studio-quote-block`, and the same file with `in_test` removed. The removed one is refused, naming the connection, by `batchEvents` (Q9) in place of "doesn't say in_test". The gap words become per connection (inventory §4 (a)). |
| :473 a block can't read what its strategy didn't declare | Inline: `strategyFor()` plus a logic reading `quote.body[0].bid` with no `quote` connection, and one reading `news` with none. A 400 from `composerCheck` naming the unknown name. That replaces "needs has nothing with quotes: true". `live_only` has no native counterpart, so that case is deleted with its reason. |
| :483 a sweep runs one strategy over a range of a named value, ranked | `studio-sweep` with `n` and `far` as `open` |
| :507 a deployment fills a named value and pins approval to its values_hash | `studio-level` (`open`), via `deployFile` |
| :521 every need is met at deploy, or refused by name | Three inline files: a bar room `market.fault-dex.{assets}.bar.2w`, where `meetsRooms` refuses "2w bars, and nothing here offers it" (the inventory §4 gap); a data room on a topic nobody publishes, where `composerCheck` refuses `connection.missing_room`; and a `limit` order on a venue that doesn't declare it, where `meetsLane` refuses (already native). |
| :561 a coin held by one mission does not block another | `studio-two-up` (the `:224` template) |
| :615 with no block reading smaller bars, the test fetches them itself | `studio-tie-no-read` |
| :626 with 1m bars read by a block, the tie settles from the smaller bars | `studio-tie-1m-read` |

### unit/tie.test.ts (:113-:273)

`batchOf` takes a file. Its `convertTemplate` call becomes `strategy("tie-engine")`, or `JSON.stringify` of an inline file. Two cases change their file:

- :127 and :138 keep `tie-engine`. It has the stop and take profit resting, `targetKind: "take_profit"`.
- :154 "an off-tick stop formula is snapped onto the tick by the converted strategy's own modifier" becomes "by the strategy's own modifier". It is `tie-engine` with the stop formula off the tick. Its modifier reads the tutorial's `instruments` value (Q4 ruled).
- :213, :242, :273 already set `batch.file` to an inline native file. Only `batchOf`'s default changes under them.

### integration/replay.test.ts

| Test | Native file |
|---|---|
| :1119-:1239 cost ranges and sweeps (5 tests) | `replay-sweep` with `threshold` as `open`, default 3 |
| :1266 a venue declaring take_profit converts a standing target, so the tie descends on it | `tie-engine` (the target rests) |
| :1305 deployments keep the close-triggered exit line | **delete** (converter-only) |
| :1332 a tie won by an OCO target cancels its own sibling | Inline: tie.test :213's file shape (a stop and an oco) |
| :1385 an orb pinned to an older release decides the target by that release's manifest | `tie-engine` |
| :1614-:1672 converted tick (7 tests) | Q4 ruled: delete :1635, :1641, :1646, :1651 and :1657; port :1664 and :1672 to the tutorial's native `instruments` value plus its modifier. |

### e2e/composer-host.test.ts

- :1674 "the converted composer produces the recorded door-call sequence on recorded bars": the converter's output for its blocks and entry, made by the same method as the drafts. It gets its own draft when I port it: its inputs sit in the test body, around `:1696-:1720`. Its door-call sequence must not change. If it does, re-record `fixtures/reflex-door-sequence.json` and explain it.

### e2e/parity.test.ts and the parity reports

- The rows are made by `bench/parity-fixtures/generate.ts`, through `convertTemplate` with the synthetic stop. The port replaces its conversion with native files made the same way, keeping the stop: "close(0) * 0.0001, never reached". It then regenerates `tests/fixtures/parity-reports/*.json`. Every row's door answer must stay equal to its test answer. That is the law.
- :375 and :383 ("what a strategy needs"): `studio-tie-1m-read`'s shape for the other interval. For data, a data room on the parity thread's topic, with `in_test` for the live-only one.

### unit/fitting.test.ts

- :78-:105 use the legacy `trade`/`interval`. They become `deployFile` with one-trade's two `open` values missing. :421-:460 already prove that, so :78 and :91 are likely duplicates: delete them, and name them in the commit.
- :113-:152, :183-:262, :274-:404: read each at port time. Where a test deploys with no file, the same swap applies.

## What I didn't do

- I left the drafts as the converter wrote them. Q1 and Q4 are now ruled, so the tidying (`open` values, the tutorial's `instruments` value in place of the fitted tick, directions) is done when the files land in step 1.

## The Master's checks, folded in (2026-11-24)

- `studio.ts:220`'s `{assets}` expansion stays (native syntax). Only the `data_${role}` lookup goes.
- `studio.ts:385` fetches smaller bars only when the file has competing resting exits: an oco, a bracket, or a stop plus a take profit or limit sell. That is true of `tie-engine`, `studio-tie-*` and `replay-sweep`; the others fetch none.
- `meetsRooms` checks market rooms against the orb's **attached** release (it may be pinned older) and data rooms against the installed data threads. :521's "2w bars" case is the market half; add one pinned-older case.
- No test or src change, no run, no commit. The scratch script that made the drafts is outside the repo, in my session scratchpad.
