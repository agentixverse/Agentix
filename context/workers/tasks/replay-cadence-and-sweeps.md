# Task Card: Phase 5 — Replay Cadence, Preflight, Pinned Report Keys & Arbitrary Sweeps (`replay-cadence-and-sweeps`)

**Owner:** Worker 4
**Master:** `d26fe141-4dbe-4882-82ef-9004bda956f7`
**Status:** Dispatched (M1 -> STOP)

## Objective
Fix the reproduced P0 replay engine bug and provide clean, general-purpose studio replay helpers in `@agentix/tradespace` (100% disjoint from Phase 3's host/app work):
1. **Fix `explore.every` cadence bug in `packages/tradespace/src/strategy/studio/replay.ts:614-632`**: currently any `fileExplore !== "once"` immediately re-opens a new mission on close, so `explore: { every: "1d" }` produces the exact same 31 fills in 16 synthetic hours as `explore: { every: "15m" }`. Enforce true `explore.every` cadence matching live Composer (`packages/tradespace/src/strategy/composer/schedule.ts:132-138`) using `clockMs(explore.every)`.
2. **Add clean, pure studio helpers (`packages/tradespace/src/strategy/studio/studio-helpers.ts`, exported from `packages/tradespace/src/index.ts`)**:
   - `preflightStrategyReplay(...)`: explicit structured preflight returning `{ ok, errors, warnings }` before running a backtest (checks non-empty strategy, valid trade/entry steps, `explore` format, interval validity, bar count / partial history warning, unsupported rooms without `in_test`).
   - `buildReplayReportKey(...)`: deterministic `canonicalHash` key pinning ALL inputs that affect replay output — `sectorId`, `strategy`, `days`, `capitalUsdc`, `feeBps`, `slippageBps`, `delayMs`, `volumeShareBps`, `poolAddress`, `datasetHash` (hash of bar range `[firstAt, lastAt, count, firstClose, lastClose]` or full bars digest), and optional `sweepSpec`.
   - `buildArbitrarySweepCandidates(strategy, override?)`: works on ANY arbitrary `agentix: 2` strategy's declared numeric `inputs` (respecting `min`/`max`/`step` and explicit caller override `{ paramKey, values }`), instead of inferring 4 legacy preset archetypes!

## Required Reading (Read First)
- `context/reports/astra-durable-harness-audit.md` (§3 — exact `explore.every` reproduction and replay/sweep gaps)
- `packages/tradespace/src/strategy/studio/replay.ts` (especially lines 605-640 and 1830-1910)
- `packages/tradespace/src/strategy/composer/schedule.ts` (lines 108-173 — exact live `explore.every` + `clockMs` semantics)
- `packages/tradespace/src/strategy/studio/studio.ts`
- `packages/tradespace/tests/replay.test.ts` and `packages/tradespace/tests/schedule.test.ts`

## Allowed Files (STRICTLY DISJOINT FROM WORKER 3!)
- `packages/tradespace/src/strategy/studio/replay.ts`
- `packages/tradespace/src/strategy/studio/studio-helpers.ts` (new)
- `packages/tradespace/src/index.ts` (additive re-export of `studio-helpers.ts`)
- `packages/tradespace/tests/replay-cadence.test.ts` (new)
- `context/workers/notes/replay-cadence-and-sweeps.md`, `context/workers/tasks/replay-cadence-and-sweeps.md`
- **DO NOT touch** `host/**`, `app/**`, `packages/harness/**`, `deploy/**`, or `packages/demo-provisioner/**`.

## Invariants & Engineering Rules
1. **Red-then-green reproduction FIRST**:
   - Write a failing test in `packages/tradespace/tests/replay-cadence.test.ts` reproducing Astra's exact P0: run the same strategy over 16 hours of synthetic 15m (or 5m) bars with `explore: { every: "15m" }` vs `explore: { every: "1d" }` and assert `"1d"` produces strictly 1 mission (not 31 identical fills!) while `"15m"` produces multiple missions across the 16 hours. Verify it FAILS on the current code before editing `replay.ts`.
2. **Exact `explore` semantics in `replay.ts`**:
   - When `hasMissionEvent` is true (explicit recorded missions), preserve existing behavior untouched.
   - When `hasMissionEvent` is false:
     - `explore === "once"`: open `m1` at replay start, NEVER auto-open `m2`.
     - `explore` is `{ every: "<duration>" }` with valid `everyMs = clockMs(explore.every)` (`> 0`):
       - Track `lastMissionStartedAt` (initialized when `m1` starts — specifically at the first bar/event timestamp, NOT `0`, so `t - lastMissionStartedAt >= everyMs` is measured accurately from the start of the replay window!) and `missionOpen` (whether the current auto-mission is still open).
       - When a mission closes in `retireIfClosed`, DO NOT blindly open the next mission if `everyMs !== null` and `currentTime - lastMissionStartedAt < everyMs`! Instead mark `missionOpen = false` and set `nextExploreDueAt = lastMissionStartedAt + everyMs`.
       - During the event loop (before/after processing each event at time `t`, and inside `walk(t)` when bars advance if a stop closed the mission on a bar!), whenever `!missionOpen && nextExploreDueAt !== null && t >= nextExploreDueAt`, open `autoMissionId += 1`, set `lastMissionStartedAt = t`, `missionOpen = true`, `nextExploreDueAt = null`, and `take({ kind: "connection", id: \`m${autoMissionId}\`, connection: "mission", body: { mission: autoMissionId } })` + drain!
       - Also handle `explore` omitted / `null` (continuous mode — existing behavior: re-open immediately on close when `!hasMissionEvent`).
       - Verify ALL existing tests in `packages/tradespace/tests/` still pass with zero regressions!
3. **`buildArbitrarySweepCandidates(strategy, override?)`**:
   - If `override` provides `{ paramKey, values }` (non-empty finite numbers), validate `paramKey` exists in `strategy.inputs` (and is numeric), clamp/filter against `min`/`max` if declared, include current value, sort deduplicated values.
   - Otherwise, inspect `strategy.inputs` dynamically (excluding non-sweepable identifiers like `pair`, `order_usd`, `qty`, `size_usd`, `max_hold_ms` unless nothing else exists), pick the best numeric signal/trigger/risk input (respecting its `min`/`max`/`step` and `default`), and generate 5 sensible bounded candidate values around `default` (including `default`). Works on ANY arbitrary strategy — zero hardcoded 4-archetype switch!
4. **`buildReplayReportKey(...)`**:
   - Uses `canonicalHash` from `@agentix/kernel`.
   - Must change if ANY of: `sectorId`, `strategy`, `days`, `capitalUsdc`, `feeBps`, `slippageBps`, `delayMs`, `volumeShareBps`, `poolAddress`, `datasetHash`, or `sweep` changes!
   - Also export `hashReplayBars(bars: readonly Bar[]): string` so callers can compute a fast deterministic `datasetHash` from the bar series.
5. **Zero `Bun.sleep`, zero silent catches, zero commits/pushes.**

## Milestones

- [x] **M1 [STOP] — Fix `explore.every` Cadence in `replay.ts` + Pure Studio Helpers + Full Regression Suite**
  - Reproduce P0 failing test in `packages/tradespace/tests/replay-cadence.test.ts` first.
  - Fix `explore.every` cadence scheduling in `packages/tradespace/src/strategy/studio/replay.ts`.
  - Implement `packages/tradespace/src/strategy/studio/studio-helpers.ts` (`preflightStrategyReplay`, `hashReplayBars`, `buildReplayReportKey`, `buildArbitrarySweepCandidates`) and re-export from `packages/tradespace/src/index.ts`.
  - Complete tests in `packages/tradespace/tests/replay-cadence.test.ts`:
    1. `explore: { every: "1d" }` vs `explore: { every: "15m" }` over 16h bars (1d opens only 1 mission; 15m opens multiple missions).
    2. `explore: { every: "4h" }` over 16h bars opens missions spaced >= 4h apart (verifies timestamps of mission opens!).
    3. `explore: "once"` opens exactly 1 mission even after early stop/close.
    4. `explore` omitted keeps continuous re-open behavior.
    5. `buildArbitrarySweepCandidates` works on a custom non-archetype strategy (e.g., custom `bollinger_width` or `zscore_threshold` input) + explicit override respects `min`/`max` bounds.
    6. `buildReplayReportKey` produces distinct hashes when `delayMs`, `volumeShareBps`, or `datasetHash` changes.
    7. `preflightStrategyReplay` refuses invalid `explore`, missing bars, or unsupported intervals with structured errors.
  - **Verify (log to `/tmp/claude-501/w4-p5-m1.log`):**
    - `(cd packages/tradespace && bun run check && bun test)`
  - **STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).**
