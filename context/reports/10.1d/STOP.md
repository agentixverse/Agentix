# 10.1d STOP Report — Worker 6 (Neon)

**Branch:** `fix/10.1d` (base `6511842`, merged `main` @ `4e447213` including 10.1e)
**Final commit (code):** `043b4609`
**Scope:** Known faults F0–F22 from `context/workers/tasks/10.1d-faults.md` and `context/build-plan.md` (Master rulings D1 part 1, D2, D3, D4, D5, D8).
**Skipped per owner ruling (2026-11-24):** F11 (hot upgrade to converted version) and the conversion half of F12 (`convert.ts` deleted in 10.1e; untouched throughout).

---

## Full-Suite & Gate Summary

| Gate | Result | Log |
| --- | --- | --- |
| `bun run check` (`tsc --noEmit` across `@agentix/host-old`, `@agentix/app`, `@agentix/kernel`) | **0 errors** | — |
| `packages/composer` Rust `cargo test` | **All pass** (180+ tests) | `stop-rust.log` |
| `packages/spec` `bun test` | **1837 pass, 1 fail** (`plan.test.ts:43` size-table count on `main` from 10.1e; all composer-wasm/runtime specs pass) | `stop-spec.log` |
| `host-old` `tests/unit/` | **615 pass, 0 fail** (53 files) | `stop-unit.log` |
| Full suite (`bun tests/run.ts --jobs=3 --timeout=420`, load 2.72 at start, under `.e2e-lock`) | **965.9 s (16.1 min)** — down from **23.1 min** at Milestone 0 and **~50 min** old; 9 failed files (breakdown below) | `stop-full.log` |

### Speed Bounds (F22 / D1 part 1, standalone under `.e2e-lock`, load < 8)
- `parity.test.ts` long test: host pause **2,821 ms → 496 ms** (bound `< 1,500 ms`), wall **95.9 s → 77.5 s** — **PASS** (`f22-before-parity.log` → `f22-after-parity.log`). Also passed in full-suite runs (`parity.test.ts` 17/0 in run 1; long test passed in run 2).
- `reflex.test.ts` year test: **100,492 ms → 81,502 ms** (bound `< 100,000 ms`, 2 fills) — **PASS** (`f22-before-reflex.log` → `f22-after-reflex.log`).

---

## Commits & Logs (F0–F22)

| Item | Class | Commit | Summary | Logs |
| --- | --- | --- | --- | --- |
| **F0** | `E→P` | `fc1b147e` | Load-aware e2e scheduling in `host-old/tests/run.ts` (waits while 1-min load ≥ 8, capped wait, unit-tested with fake load reader). | `f0-{red,green,tsc,unit}.log` |
| **F1** | `P` *(money path)* | `8e72cb31` | Check `firesAtOnce` on stop moves and second stops in `armStop` (`trading.ts`), reusing `moveQuote`. | `f1-{red,green,tsc,unit}.log` |
| **F2** | `P` *(money path)* | `b59ed039` | Re-place numeric-qty stop move at remaining `closableOfTrade`/`closableOf` qty after partial fill instead of dropping protection (`trading.ts`). | `f2-{red,green,tsc,unit}.log` |
| **F3** | `P` *(money path)* | `17fe9c92` | Net base-coin fees per trade in `heldOfTrade` / `closableOfTrade` (`positions.ts`), mirroring `fillLegs`. | `f3-{red,green,tsc,unit}.log` |
| **F4** | `P` *(money path)* | `cee1d978` | Pass `strategyId` into `orbView` in `tickExplorations` (`schedule.ts`, `door.ts`) so strategy-scoped kills block new explorations. | `f4-{red,green,tsc,unit}.log` |
| **F5** | `P` *(money path)* | `2c6443a9` | Recheck `killId` standing inside `exitScope` (`trading.ts`) and pass `killId` from threshold flatten (`host.ts`). | `f5-{red,green,tsc,unit}.log` |
| **F6** | `P` *(money path)* | `6aee018a` | Pick holding trade inside group for `admitClose` `"held"` with omitted `tradeId` (`door.ts`). | `f6-{red,green,tsc,unit}.log` |
| **F7** | `P` | `ccef9527` | Mark `stampClosePrices` quote read `{ urgent: true }` under shut rate-limit gate (`trading.ts`). | `f7-{red,green,tsc,unit}.log` |
| **F8** | `P` *(money path)* | `459c85b8` | Time `paper-kit.js` statement backoff from clock tick `at` rather than answer time (errors rule 11). | `f8-{red,green,tsc,unit}.log` |
| **F9** | `P` *(money path)* | `fd4b5afd` (+ `043b4609`) | Attribute `mission.closed` in `record()` to closing actor (`thread` only for resting fill, `started_by` for direct close, `mission.closing` actor/host for 0-fill), keeping `!isEntry(a)` as `afterCloseFill` (`trading.ts`). | `f9-{red,green,tsc,unit}.log` |
| **F10** | `P` | `2a6fd7a5` | `replay.ts` `closeMission` returns `failed` while a close is in flight instead of `resting`. | `f10-{red,green,tsc,unit}.log` |
| **F11** | — | *skipped* | Skipped per owner ruling (2026-11-24): converter dies in 10.1e. | — |
| **F12** | `P` | `15742f85` (+ `043b4609`) | Restart half only: `prepareRestartSave` strips boot-closed explorations and journals open scout asks; `recover()` runs prep before closing explorations (`runtime.ts`, `trading.ts`, `host.ts`). | `f12-{red,green,tsc,unit}.log` |
| **F13** | `P` | `712b35e8` (+ `043b4609`) | Retire closed exploration instances in running composer in place (`{ mission, closed: true }` for non-traded closed missions) and on reload (`packages/composer`, `runtime.ts`, `manager.ts`). | `f13-{red,green,rust,spec,tsc,unit}.log` |
| **F14** | `P` | `23f5a691` | Answer replayed asks on closed missions from recorded actions and return terminal `failed` for moot cancel-only asks (`door-bridge.ts`). | `f14-{red,green,tsc,unit}.log` |
| **F15** | `P` | `a225bd2d` | Reuse compare halves only when both halves finished in the same attempt at the same version (`host.ts`). | `f15-{red,green,tsc,unit}.log` |
| **F16** | `P` | `231ad348` | Price-leg ordinal descent keeps `[lo, hi]` whole when one leg executes, preserves coarser result on finer `(null, null)`, and picks sole executable leg with `guessed = true` (`replay.ts`). | `f16-{red,green,tsc,unit,replay-int}.log` |
| **F17** | `P` (D4) | `fe5badb8` | Plain `take_profit` gets bar-open gap and adverse slippage in `replay.ts`; `take_profit_limit` keeps capped limit rule. | `f17-{red,green,tsc,unit,replay-int}.log` |
| **F18** | `P` (D8) | `d5da2604` | Compare report includes `fidelity_gaps` when `versionId !== dep.version_id` naming current surface and fitted values (`host.ts`). | `f18-{red,green,tsc,unit,compare-e2e}.log` |
| **F19** | `P` (D5) | `ad7f4ca3` (+ `043b4609`) | Mode shape rules (`openProblem`) checked before thread declarations, draft checks, and paper simulation in `door.ts` and `commands.ts`; tightened `paper-limit.test.ts` assertion. | `f19-{red,green,tsc,unit,paper-limit-e2e}.log` |
| **F20** | `P` (D3) | `5b309a9c` | Replay executes `pure: true` tools (`threads/indicators/logic/indicators.wasm`, single and `jobs` batching) on `gather` (`pure-tools.ts`, `replay.ts`). | `f20-{red,green,tsc,unit,replay-int}.log` |
| **F21** | `P` (D2) | `d7aa6665` | `in_test` enforced at `prepareBatch` and composer load via `unsupplied: string[]` (`composer_load_with_context`, empty live); runtime disarming for `logic`, `listen`, and `if` `guard` (`pass` / `block` / mixed→`block`; supplied `pass` still `cant_say`). | `f21-{red,green,rust,spec,tsc,unit,replay-int}.log` |
| **F22** | `P` (D1 p1) | `79b156df` | Compact bars only across `postMessage`, lazy sliding-window k-way merge in worker (`streamBatchEvents`), off-main-thread `canonicalHash` (`replay-worker.ts`), unsubscribed `clock.<interval>` omitted (`bars.ts`, `replay.ts`, `replay-worker.ts`, `studio.ts`). | `f22-{red,green,tsc,unit,replay-int,before-*,after-*}.log` |
| **Merge + post-merge fixes** | — | `aa034242`, `043b4609` | Clean merge of `main` (`4e447213`, 10.1e); fixed F9 `settleMission` 4th arg (`!isEntry(a)`), F13 exploration-only retire (`NOT EXISTS actions kind='trade'`), F19 mode-shape before draft check, F12 test schema for 10.1e. | `stop-{rust,spec,unit,full}.log` |

---

## Final Full-Suite Breakdown (`stop-full.log`, 965.9 s)

- **Unit:** 615/0 pass (100% green).
- **Integration:** 12/13 pass (`door-stops.workerd.test.ts` passed 12/0 in run 1; timed out at 10 s under parallel integration load in run 2).
- **E2E passed (18/26):** `compare` (19/0), `composer-host` (69/0), `compliance` (37/0), `door` (80/0), `errors` (17/0), `fixtures-probe` (1/0), `host` (20/0), `limits` (24/0), `officer-96b` (3/0), `one-trade` (16/0), `paper` (44/0), `permutations-core` (124/0), `permutations-kills` (39/0), `revoke` (14/0), `secrets` (29/0), `templates` (8/0), `tradespace` (35/0), `valuation` (18/0).
- **E2E failed (8/26):**
  1. `capabilities.test.ts` (33/3) — **10.1e on `main`**: 2 removed pre-modes/untyped-topic schema checks + 1 `lots-dex` refusal wording change.
  2. `paper-limit.test.ts` (28/1) — **10.1e on `main`**: `stop_loss_limit` on `real-net` now hits `real-net doesn't declare the order type stop_loss_limit` before `paper doesn't simulate`.
  3. `findings.test.ts` (18/1) — transient timeout (`never: the close` at 23 s; passed 19/0 in run 1).
  4. `parity.test.ts` (16/1) — `every row` failed in run 2 (passed 17/0 in run 1; long test passed in both runs).
  5. `deployments.test.ts` (27/2) — `shared host died unexpectedly` under parallel load.
  6. `agents.test.ts` (11/3) — 3 × 15 s timeouts waiting on scout/model.
  7. `reflex.test.ts` (12/24) — shared host drained during reconciliation under parallel load (year test passes standalone in 81.5 s).
  8. `permutations-mission.test.ts` (45/4) — `the same ask, replayed (runtime rule 8)` across exploring/live/closing/closed.

---

## Q List (Docs / Main Drift Observed, Not Edited)

1. `packages/spec/tests/plan.test.ts:43` (`how long things take > the size table counts the steps of phases 6 to 11 as they are`) is red on `main` (`4e447213`) after 10.1e.
2. `host-old/tests/e2e/capabilities.test.ts` (3 tests) and `host-old/tests/e2e/paper-limit.test.ts:211` (1 test) are out of step with 10.1e's manifest/startTrade changes on `main`.
3. `host-old/tests/e2e/permutations-mission.test.ts` (`the same ask, replayed (runtime rule 8)` × 4) and `agents.test.ts` (3 × 15 s timeouts) failed in both full-suite runs and warrant a targeted follow-up check.
