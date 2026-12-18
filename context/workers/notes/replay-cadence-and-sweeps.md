# Worker 4 Notes — Phase 5: Replay Cadence, Preflight, Pinned Report Keys & Arbitrary Sweeps

## Now
**Milestone:** M1 [STOP] — **COMPLETE & VERIFIED** (waiting for Master review).
**Next Action:** STOP and report to Master (`d26fe141-4dbe-4882-82ef-9004bda956f7`).
**Uncommitted changes (Allowed Files only):**
- `packages/tradespace/src/strategy/studio/replay.ts`
- `packages/tradespace/src/strategy/studio/studio-helpers.ts` (new)
- `packages/tradespace/src/index.ts`
- `packages/tradespace/tests/replay-cadence.test.ts` (new)
- `context/workers/tasks/replay-cadence-and-sweeps.md`
- `context/workers/notes/replay-cadence-and-sweeps.md`

## Facts found
- **P0 cadence bug (`context/reports/astra-durable-harness-audit.md` §3-4, `packages/tradespace/src/strategy/studio/replay.ts:614-632`):**
  - `retireIfClosed` previously only checked `if (!hasMissionEvent && fileExplore !== "once")`, immediately opening `m${autoMissionId}` on mission close regardless of `explore.every`.
  - Live Composer (`packages/tradespace/src/strategy/composer/schedule.ts:132-165`) resolves `everyMs = clockMs(String(explore.every))` (`packages/kernel/src/clock.ts:8-11`) and skips starting a new mission while `now - last.created_at < everyMs`.
- **Callers of `replayBatch` / `replay.ts`:**
  - `packages/tradespace/src/strategy/studio/studio.ts:36,529,542` (`runQuickReplay`)
  - `packages/tradespace/src/strategy/studio/replay-worker.ts:3,32,44`
  - `packages/tradespace/tests/replay.test.ts:23,464,465`
  - `host/src/composition.ts:119,1092,1103` and `host/src/replay-worker.ts:6,15` (out of Allowed Files; untouched)
- **Who else is in this?**
  - **Scope:** `replayCosts` is per-cost-run isolated; `lastMissionStartedAt`, `missionOpen`, `nextExploreDueAt` are local to each `replayCosts` invocation.
  - **Units:** `clockMs` returns milliseconds (`1d` = `86_400_000`, `4h` = `14_400_000`, `15m` = `900_000`). Bar timestamps `bar[0]` and event timestamps `event.visible_at ?? event.time` are epoch ms.
  - **Cost:** `clockMs` is called once per `replayCosts` run. `hashReplayBars` streams bars into a single SHA-256 hash in O(N) with zero intermediate object allocations.
- **Unrelated pre-existing failure noted (NOT edited — outside Allowed Files):**
  - `packages/tradespace/tests/replay.test.ts:321` asserts `expect(applied.length).toBe(5)`, which now receives `6` due to Phase 2 adding `host/src/infrastructure/database/migrations/0006-agent-harness.ts`. All replay engine tests in `replay.test.ts` (tests 2, 3, 4) pass.

## Decisions and why
- Initialize `lastMissionStartedAt` to `batch.from ?? batch.bars[0]?.[0] ?? (batch.events?.[0] ? (batch.events[0].visible_at ?? batch.events[0].time) : 0)` when `m1` starts (`!hasMissionEvent`), never `0`.
- Advance `lastEventAt = Math.max(lastEventAt, at)` inside `openAutoMission(at)` so a mission scheduled at `t` (e.g. `16:00` on the final bar close) never places an order with a stale `lastEventAt` (`15:45`) that fills backwards in time on an already-opened bar.
- Pass finite `closedAt` into `retireIfClosed(bookMissionId, closedAt)` at every call site (`fireStopUnderBar` -> `closesAt` / `bar[0] + ms`, `fillAt` -> `bar[0]`, `closeMission` -> `lastEventAt`) so `walk(Number.POSITIVE_INFINITY)` never corrupts `lastMissionStartedAt`.
- Call `maybeOpenScheduledMission(t)` before and after event delivery in the `for (const event of events)` loop (only when `Number.isFinite(t)`), draining immediately when a new mission opens.

## Prove-Wrong Checks (M1)
1. **Stale `lastEventAt` look-ahead bug caught during `4h` test:** Opening `m5` at `t = 16:00` before updating `lastEventAt` (still `15:45`) caused `m5` to place a market buy with `notBefore = 15:45` and fill backwards in time on bar 63 (`15:45`)! Fixed by updating `if (at > lastEventAt) lastEventAt = at;` inside `openAutoMission(at)` in `replay.ts:632`. Verified in `tests/replay-cadence.test.ts` test #2 (`buys.every(b => b.mission <= 4)`).
2. **Venue `stop_loss` closing inside `walk(t)` (`fireStopUnderBar`) under `explore: { every: "4h" }`:** Added explicit test in `tests/replay-cadence.test.ts` proving stop-loss exits inside `walk(t)` still honor the `4h` cadence (4 missions, buys spaced `>= 4h`).
3. **Explicit recorded `missions` (`hasMissionEvent === true`) with `explore: { every: "1d" }` + `buildArbitrarySweepCandidates` boundary edges:** Added explicit tests proving (a) explicit `batch.missions` at `0h` and `2h` are NOT suppressed by `explore: { every: "1d" }`, (b) a strategy whose chosen numeric input sits at `min` still expands to 5 distinct bounded candidates, (c) unknown/non-numeric override throws, and (d) qty-only / zero-numeric-input strategies fall back cleanly without crashing.

## Tries
1. **Red test first (`/tmp/claude-501/w4-p5-red.log`):** `tests/replay-cadence.test.ts` — 2 pass, 2 fail (`explore: { every: "1d" }` opened 16 missions instead of 1; `explore: { every: "4h" }` opened 16 missions instead of <= 4). EXIT 1.
2. **After initial `replay.ts` fix (`/tmp/claude-501/w4-p5-green1.log`):** 3 pass, 1 fail — caught the stale `lastEventAt` look-ahead bug on `m5` at `16:00` filling at `15:45`. Fixed in `openAutoMission(at)`.
3. **Full M1 verify (`/tmp/claude-501/w4-p5-m1.log`):**
   - `tsc --noEmit`: EXIT 0 (0 errors).
   - `bun test`: 30 pass, 1 fail (`tests/replay-cadence.test.ts` 9/9, `schedule.test.ts` 2/2, `perp-door.test.ts` 3/3, `pnl.test.ts` 8/8, `limits.test.ts` 5/5, `replay.test.ts` 3/4 — only `replay.test.ts:321` fails due to pre-existing `expect(applied.length).toBe(5)` vs 6 after Phase 2 added `0006-agent-harness.ts`; untouched as outside Allowed Files).
