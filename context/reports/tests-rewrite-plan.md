# Host Test Suite Rewrite Plan (P1)

**Author:** Worker 7 · **Phase:** P1 (read-only analysis & plan) · **Baseline commit:** `2049de6` (`context/reports/test-baseline-2026-11-22.txt`) · **Date:** 2026-11-22 · **Mode:** No product code or test files were edited; no tests were run on this loaded host (2–9 concurrent `bun test` processes observed from other workers).

---

## Executive Summary

Today's `host-old/tests/` suite (62 files, ~1,510 tests) takes **~50–60 minutes serially** (`host-old/tests/timings.json` sums to **2,823.0 s / 47.05 min** across just 31 of the 62 files, before 31 newer files including `composer-host`, `one-trade`, `paper-limit`, `replay-fixtures`, and `templates`). The root causes are structural, not incidental:

1. **Zero sharing (`0 / 62` files use `beforeAll`):** A single suite run spawns **358 subprocess hosts** (`bun run fixtures/host.ts` / `src/main.ts`) and **192 additional in-process `workerd` worlds** (`tradingWorld`, `createSandboxes`, `testThread`, `startProgram`, `spawnComposer`) = **550 total workerd/host lifecycles**. Every `workerd` stop stalls for `STOP_WAIT_MS = 2_000 ms` (`host-old/src/sandbox/sandboxes.ts:56,475`) because the kit WebSocket holds `workerd` open (`context/reports/10.2.md:13,30`).
2. **129 sleeps/timers in `*.test.ts`** (122 `Bun.sleep` + 7 `setTimeout`) plus 200 ms polling loops and a 3,000 ms `stableFor` stall in `host-old/tests/fixtures/start-trade.ts:88,104,119-120`, even though `GET /sectors/:id/stream` (SSE, `host-old/src/api/server.ts:211-238`) and `rooms.watch()` (`host-old/src/infrastructure/rooms.ts:244`) already exist.
3. **Leaked concurrent hosts & teardown bugs:** `errors.test.ts:11-15` and `permutations.test.ts:16-22` never stop any of their 17 hosts until `afterAll`; `trading-world.ts:191` never calls `await trading.stop()` before `db.close()`; `shutdown.ts:18-21`'s 15 s grace timer races `host.ts:465,472,483` and exits before `removeSocketFolder()` (`sandboxes.ts:736`), tripping `tests/fixtures/tmp.ts:71`.
4. **Pure & route tests trapped inside full subprocess hosts**, plus `replay-fixtures.test.ts:28-90` re-parsing a **509 MB** JSON file (`fixtures/parity-reports/sandbox.long.json`) **5 separate times** (~2.55 GB `JSON.parse`).

**Target outcome (with zero product changes and zero fakes in `src/`):**
- Split the suite into **3 tiers** (`tests/unit/`, `tests/integration/` [2a pure in-process + 2b in-process `workerd`], `tests/e2e/`).
- Reduce subprocess host boots from **358 → ~35–45** (~88% reduction) via compatible shared-host pools (`beforeAll`/`afterAll`), and drop in-process `workerd` lifecycles from **192 → ~45–55** (~72% reduction) via shared worlds.
- Replace polling sleeps with race-free **SSE (`GET /sectors/:id/stream`)**, **`rooms.watch()`**, and **stdout lifecycle events**, tagging the small residual set of true time-subject assertions with `// clock-11.1a:` for instant virtual time once step 11.1a lands.
- Enable **process-per-file parallelism** (`host-old/tests/run.ts` with LPT scheduling, bounded Tier 3 concurrency `C=3` locally, `--shard=k/N` in CI), cutting full-suite wall time from **~50–60 min → ~2.0–3.0 min local** (**< 1.0 min** on 4-shard CI) while preserving **100%** of old tests, **100%** of `// proves:` rules (118 unique in `host-old/`, 107 host-old-only), and keeping every real product bug red.

---

## 1. Map of Today's Suite (`host-old/tests/`, 62 Files)

### 1.1 Suite Totals & Sources

- **Baseline results (`context/reports/test-baseline-2026-11-22.txt`, commit `2049de6`):** 1,173 pass, 125 fail across 61 files + `tests/permutations.test.ts` timed out / no summary (212 tests passed in `context/workers/gate-6.8-review1.txt:33`) → **~1,510 total tests**. Note: the machine was heavily loaded during that run (up to 10 `bun test` processes), so many timeouts/leaks in the 125 failures are load-induced (see §4.3 triage).
- **Wall times:** `host-old/tests/timings.json` (recorded in step 6.2e run 10 under `--parallel=8` on 8 cores / 8 GB RAM, `context/reports/6.2e.md:57,60`) covers 31 files summing to **2,823.0 s (47.05 min)**. The 31 newer files added after Nov 13 are marked `untimed` with observed baseline failure durations (`≥Xs`) or estimated ranges where applicable.
- **Rules coverage (`packages/spec/tests/rules.ts`):** 653 total docs rules; 288 unique proved across the repo (888 mentions); **118 unique proved in `host-old/`** (189 mentions); **107 unique proved ONLY in `host-old/`**.

### 1.2 All 62 Test Files

> **Legend:** `Sub Boots` = subprocess `Bun.spawn` host boots (`fixtures/host.ts` / `src/main.ts`). `In-Proc Workerd` = in-process `tradingWorld` / `createSandboxes` / `sandboxesWithKit` / `testThread` / `startProgram` / `spawnComposer` / `createHost` lifecycles. `Sleeps` = `Bun.sleep` + `setTimeout` call sites in the file. `Target Tier` = `T1` (`unit/`), `T2a` (`integration/` no workerd), `T2b` (`integration/` real workerd, no host subprocess), `T3` (`e2e/` full host subprocess + workerd).

| File | Tests | Baseline (P / F) | Sub Boots | In-Proc Workerd | Sleeps | Wall Time | `// proves:` (unique rules) | Target Tier |
|---|---:|---|---:|---:|---:|---:|---|---|
| `tests/agents.test.ts` | 15 | 4 / 11 | 11 | 0 | 6 | 158.3s (`timings.json`) | 5 (`threads/rooms/journal.{7,10,13,15,16}`) | Split (`T2a` + `T3`) |
| `tests/agx.test.ts` | 42 | 42 / 0 | 0 | 44 | 1 | 196.6s (`timings.json`) | 1 (`threads/tools/bars.7`) | Split (`T2a` + `T2b` + `T3`) |
| `tests/answer.test.ts` | 9 | 9 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 1 (`composer/agent-channel.10`) | `T1` |
| `tests/batch-events.test.ts` | 6 | 6 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/binance-orders.test.ts` | 20 | 20 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/binance.test.ts` | 41 | 41 / 0 | 0 | 0 | 0 | 0.1s (`timings.json`) | 0 | `T1` |
| `tests/books.test.ts` | 91 | 91 / 0 | 0 | 0 | 0 | 0.6s (`timings.json`) | 0 | `T1` |
| `tests/bus.test.ts` | 35 | 35 / 0 | 0 | 0 | 2 | 0.5s (`timings.json`) | 21 (`threads/rooms/overview.{1,7,10,…}`) | `T1` |
| `tests/capabilities.test.ts` | 36 | 33 / 3 | 13 | 0 | 1 | 23.4s (`timings.json`) | 6 (`threads/manifest.2`, `threads/kit/*`) | Split (`T1` + `T2a` + `T3`) |
| `tests/capped.test.ts` | 8 | 8 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/checkins.test.ts` | 7 | 7 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/close-part.test.ts` | 14 | 14 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/compliance.test.ts` | 37 | 32 / 5 | 30 | 0 | 8 | 157.8s (`timings.json`) | 0 | Split (`T2a` + `T3`) |
| `tests/composer-deploy.test.ts` | 16 | 16 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/composer-host.test.ts` | 48 | 47 / 1 | 1 | 13 | 3 | untimed (est. ~35–50s) | 0 | Split (`T1` + `T2b` + `T3`) |
| `tests/composer-user-ask.test.ts` | 1 | 1 / 0 | 0 | 1 | 0 | untimed (est. ~3–5s) | 1 (`composer/agent-channel.10`) | `T2b` |
| `tests/composer-versions.test.ts` | 4 | 2 / 2 | 0 | 3 | 0 | untimed (est. ~8–12s) | 0 | `T2b` |
| `tests/copy.test.ts` | 21 | 21 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/deployments.test.ts` | 27 | 27 / 0 | 23 | 0 | 5 | 46.2s (`timings.json`) | 0 | Split (`T1` + `T2a` + `T3`) |
| `tests/door-stops.test.ts` | 8 | 8 / 0 | 0 | 8 | 1 | untimed (est. ~25–35s) | 14 (`laws/door.27`, …) | `T2b` (shared world) |
| `tests/door.test.ts` | 79 | 72 / 7 | 14 | 40 | 4 | 256.3s (`timings.json`) | 0 | Split (`T1` + `T2b` + `T3`) |
| `tests/engine.test.ts` | 7 | 7 / 0 | 0 | 0 | 0 | 0.1s (`timings.json`) | 3 (`laws/door.28`, …) | `T1` |
| `tests/errors.test.ts` | 17 | 6 / 11 | 17 | 0 | 10 | 121.8s (`timings.json`) | 0 | `T3` (shared host) |
| `tests/expectations.test.ts` | 33 | 33 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 4 (`laws/policy.8`, `blocks/order.12`, …) | `T1` |
| `tests/findings.test.ts` | 20 | 9 / 11 | 23 | 0 | 4 | 167.8s (`timings.json`) | 0 | Split (`T2a` + `T3`) |
| `tests/fitting.test.ts` | 31 | 31 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/foreign-adopt.test.ts` | 4 | 4 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 1 (`laws/reconciliation`) | `T2a` |
| `tests/gateway.test.ts` | 16 | 16 / 0 | 0 | 14 | 0 | 13.6s (`timings.json`) | 0 | `T2b` (shared world) |
| `tests/gone.test.ts` | 2 | 2 / 0 | 0 | 1 | 3 | untimed (est. ~4–6s) | 5 (`composer/overview.13`, …) | `T2b` |
| `tests/host.test.ts` | 20 | 19 / 1 | 28 | 0 | 5 | 63.8s (`timings.json`) | 0 | `T3` (shared + crash) |
| `tests/indicators.test.ts` | 5 | 3 / 2 | 0 | 4 | 2 | untimed (est. ~15–20s) | 0 | Split (`T1` + `T2b` + `T3`) |
| `tests/journal-rooms.test.ts` | 20 | 20 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 6 (`threads/rooms/journal.{2,3,5,…}`) | `T1` |
| `tests/kills.test.ts` | 50 | 50 / 0 | 0 | 0 | 0 | 3.3s (`timings.json`) | 10 (`laws/kill-switch.{4,6,10,…}`) | `T1` |
| `tests/limits.test.ts` | 24 | 20 / 4 | 6 | 8 | 7 | 49.6s (`timings.json`) | 0 | Split (`T1` + `T2a` + `T3`) |
| `tests/machine.test.ts` | 2 | 2 / 0 | 0 | 0 | 0 | 0.1s (`timings.json`) | 0 | `T1` |
| `tests/migrate.test.ts` | 21 | 21 / 0 | 0 | 0 | 0 | 0.6s (`timings.json`) | 1 (`threads/rooms/journal.14`) | `T1` |
| `tests/missions.test.ts` | 4 | 4 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/modes.test.ts` | 20 | 19 / 1 | 0 | 0 | 0 | 0.2s (`timings.json`) | 0 | `T1` |
| `tests/money-views.test.ts` | 10 | 10 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/officer-96b.test.ts` | 3 | 3 / 0 | 3 | 0 | 1 | untimed (est. ~15–20s) | 2 (`laws/reconciliation.{4,5}`) | `T3` (shared host) |
| `tests/one-trade.test.ts` | 16 | 15 / 1 | 3 | 0 | 6 | ≥65.7s (1 fail alone) | 0 | Split (`T1` + `T3`) |
| `tests/outbound.test.ts` | 22 | 22 / 0 | 0 | 6 | 0 | 15.9s (`timings.json`) | 0 | `T2b` (shared world) |
| `tests/paper-dex-tape.test.ts` | 2 | 2 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/paper-limit.test.ts` | 29 | 22 / 7 | 9 | 0 | 8 | untimed (est. ~45–60s) | 0 | Split (`T1` + `T3`) |
| `tests/paper.test.ts` | 44 | 30 / 14 | 36 | 0 | 10 | 203.2s (`timings.json`) | 1 (`threads/tools/bars.7`) | Split (`T1` + `T3`) |
| `tests/parity.test.ts` | 17 | 14 / 3 | 17 | 0 | 13 | 304.2s (`timings.json`) | 0 | Split (`T1` + `T2a` + `T3`) |
| `tests/permutations.test.ts` | 212 | TIMEOUT (212 in 6.8) | 17 | 0 | 3 | 253.3s (`timings.json`) | 0 | Split (`T2a` + `T3`) |
| `tests/reflex.test.ts` | 37 | 14 / 23 | 38 | 0 | 5 | 501.4s (`timings.json`) | 3 (`laws/kill-switch.8`, `bars.7`, `items.2`) | Split (`T1` + `T2a` + `T3`) |
| `tests/replay-fixtures.test.ts` | 4 | 0 / 4 | 0 | 0 | 0 | ≥51.4s (4/4 timeout) | 0 | `T1` (single-parse cache) |
| `tests/replay.test.ts` | 37 | 37 / 0 | 0 | 0 | 2 | untimed (est. ~5–15s) | 0 | `T1` |
| `tests/revoke.test.ts` | 14 | 7 / 7 | 11 | 0 | 2 | 90.5s (`timings.json`) | 2 (`9.3 Q5` waiting notes) | Split (`T1` + `T3`) |
| `tests/rules.test.ts` | 10 | 3 / 7 | 0 | 0 | 0 | 0.2s (`timings.json`) | 0 | `T1` |
| `tests/sandbox.test.ts` | 48 | 48 / 0 | 0 | 44 | 10 | 102.1s (`timings.json`) | 29 (`threads/kit/*`, `threads/rooms/*`) | `T2b` (shared worlds) |
| `tests/secrets.test.ts` | 29 | 29 / 0 | 6 | 6 | 0 | 25.2s (`timings.json`) | 0 | Split (`T1` + `T2b` + `T3`) |
| `tests/take-profit.test.ts` | 4 | 4 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 5 (`composer/blocks/order.6`, `modes/spot/*`) | `T2a` |
| `tests/template-proposals.test.ts` | 17 | 17 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/templates.test.ts` | 8 | 8 / 0 | 8 | 0 | 1 | untimed (est. ~30–40s) | 0 | `T2a` |
| `tests/testnet-96a.test.ts` | 8 | 8 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 13 (`laws/door.{18,22}`, `kill-switch.9`, …) | `T1` |
| `tests/tie.test.ts` | 12 | 12 / 0 | 0 | 0 | 0 | untimed (<1s est.) | 0 | `T1` |
| `tests/tradespace.test.ts` | 35 | 35 / 0 | 43 | 0 | 6 | 60.7s (`timings.json`) | 0 | Split (`T2a` + `T3`) |
| `tests/valuation.test.ts` | 18 | 18 / 0 | 1 | 0 | 0 | 5.2s (`timings.json`) | 0 | Split (`T1` + `T2a` + `T3`) |
| `tests/venue-shapes.test.ts` | 13 | 13 / 0 | 0 | 0 | 0 | 0.1s (`timings.json`) | 0 | `T1` |
| **TOTAL (62 files)** | **~1,510** | **1,173 / 125 + 1 TO** | **358** | **192** | **129** | **2,823s (31 files) / ~50–60m all** | **118 unique (107 host-old-only)** | **34 T1, 10 T2, 18 Split/T3** |

> **Note on `// proves:` syntax:** `packages/spec/tests/rules.ts:38` matches `/\/\/ proves: ([^\n]+)/g` across `host-old/**/*.test.ts`. Several newer files (`door-stops.test.ts`, `engine.test.ts`, `gone.test.ts`, `kills.test.ts`, `revoke.test.ts`, `take-profit.test.ts`) embed `// proves:` inside test titles or trailing prose; P2 must preserve the exact comment strings so `rules.ts`'s `proved()` set never shrinks.

### 1.3 Top 15 Slowest Files Ranked

| Rank | File | Wall Time (`timings.json`) | Tests | Sub Boots | In-Proc Workerd | Sleeps | Primary Bottleneck |
|---:|---|---:|---:|---:|---:|---:|---|
| 1 | `tests/reflex.test.ts` | **501.4 s** | 37 | 38 | 0 | 5 | 38 sequential subprocess hosts (`:75-86`) + `Bun.sleep(8000)` (`:281`) + pure template/CEL validation tests booting full hosts (`:101-120`) |
| 2 | `tests/parity.test.ts` | **304.2 s** | 17 | 17 | 0 | 13 | 17 hosts + 14-row serial `startTrade`/`runTest` matrix (`:96-120`) + 112 s year-long sandbox cancellation test (`:370-400`, `Bun.sleep(2500)` + 20,000-iter poll) |
| 3 | `tests/door.test.ts` | **256.3 s** | 79 | 14 | 40 | 4 | 14 subprocess hosts + 40 `tradingWorld` workerd boots (`:124-142`) + `trading-world.ts:191` timer leak |
| 4 | `tests/permutations.test.ts` | **253.3 s** *(TIMEOUT)* | 212 | 17 | 0 | 3 | All 17 hosts kept alive simultaneously until `afterAll` (`:16-22`), then stopped serially (`17 × 2s = 34s`); hundreds of cells repeating `startTrade` |
| 5 | `tests/paper.test.ts` | **203.2 s** | 44 | 36 | 0 | 10 | 36 subprocess hosts (`:61-86`, card estimated 16) + wall-clock sleeps (`:207,222,245`) + pure `fill.js` unit tests mixed in (`:88-130`) |
| 6 | `tests/agx.test.ts` | **196.6 s** | 42 | 0 | 44 | 1 | 44 full `testThread()` workerd runs (incl. 24 in `test.each(CASES)` at `:126`) × (`hearMs: 3000` on broadcast fails + 2s workerd stop) |
| 7 | `tests/findings.test.ts` | **167.8 s** | 20 | 23 | 0 | 4 | 23 subprocess hosts (`:75-84`) + `Bun.sleep(2500)`/`:285` + crash `kill()` leaking sockets (`:15-26,63`) |
| 8 | `tests/agents.test.ts` | **158.3 s** | 15 | 11 | 0 | 6 | 11 subprocess hosts + `Bun.sleep(1500)` (`:30,308`) + `Bun.sleep(600)` ×2 + `Bun.sleep(60_000)` hang mock (`:40`) + `startTrade` polls |
| 9 | `tests/compliance.test.ts` | **157.8 s** | 37 | 30 | 0 | 8 | 30 subprocess hosts (`:94-119`, card estimated 16) × 4 `cpSync`s + `clock.1s` baseline wait + `Bun.sleep(4000)`/`:263`, `Bun.sleep(2000)` ×2 |
| 10 | `tests/errors.test.ts` | **121.8 s** | 17 | 17 | 0 | 10 | **All 17 hosts leaked alive until `afterAll`** (`:11-15`) + `Bun.sleep(8000)`/`:260`, `Bun.sleep(3500)`/`:121`, `Bun.sleep(1300)` ×4 |
| 11 | `tests/sandbox.test.ts` | **102.1 s** | 48 | 0 | 44 | 10 | 44 in-process `createSandboxes` worlds (`:87,549`), each spawning fresh workerd + paying 2 s `STOP_WAIT_MS` teardown |
| 12 | `tests/revoke.test.ts` | **90.5 s** | 14 | 11 | 0 | 2 | 11 subprocess hosts (`:63-86`) + `startTrade` 200 ms polling (`:76`) + sequential `afterEach` stop (`:23-28`) |
| 13 | `tests/host.test.ts` | **63.8 s** | 20 | 28 | 0 | 5 | 28 subprocess hosts (`:19-64`), including route 401/404 checks booting fresh hosts + `afterEach` `SIGKILL` without `exited` await (`:12-15`) |
| 14 | `tests/tradespace.test.ts` | **60.7 s** | 35 | 43 | 0 | 6 | 43 subprocess hosts (`:19-56`) mostly testing pure CRUD, idempotency, token auth, and release validation |
| 15 | `tests/limits.test.ts` | **49.6 s** | 24 | 6 | 8 | 7 | 6 subprocess hosts + 8 `tradingWorld` boots + 23 `startTrade` calls + `Bun.sleep(4_000)` (`:169`) |

*(Just outside Top 15 / untimed heavy files added since Nov 13: `one-trade.test.ts` ≥65.7 s on baseline fail + 3 boots; `replay-fixtures.test.ts` ≥51.4 s on 4/4 timeouts parsing 509 MB ×5; `paper-limit.test.ts` est. ~45–60 s with 9 boots + 8 sleeps; `deployments.test.ts` 46.2 s with 23 boots; `composer-host.test.ts` est. ~35–50 s with 1 host + 13 composer workerd; `templates.test.ts` est. ~30–40 s with 8 boots for 2 read/check routes.)*

---

## 2. Suspected Slow & Flaky Paths (with `file:line` & Cost)

| # | Path / Anti-Pattern | Concrete Evidence (`file:line`) | Estimated Suite Cost & Flake Mechanism |
|---|---|---|---|
| **P1** | **Per-test subprocess host boot + `STOP_WAIT_MS = 2_000`** | Zero `beforeAll` across 62 files; 358 subprocess boots (`tradespace.test.ts:19` ×43, `reflex.test.ts:75` ×38, `paper.test.ts:61` ×36, `compliance.test.ts:94` ×30, `host.test.ts:19` ×28, `deployments.test.ts:99` ×23, `findings.test.ts:75` ×23, `errors.test.ts:56` ×17, `parity.test.ts:26` ×17, `permutations.test.ts:52` ×17). `sandboxes.ts:56,475` waits 2,000 ms on every `SIGTERM`→`SIGKILL` because the kit WS holds workerd open (`10.2.md:13,30`). | **~28–35 min.** Every sequential host boot pays ~1.5–3 s (Bun + SQLite + migrations + bunqueue + release scan + workerd boot) + **2.0 s** stop wait. Inside ONE shared host, `sandboxes.ts:731` runs `Promise.all([...live.values()].map(stop))`, paying 2.0 s ONCE in parallel instead of 35× serially. |
| **P2** | **Leaked hosts kept alive until `afterAll` + broken teardown** | `errors.test.ts:11-15` (17 hosts live at once until `afterAll`); `permutations.test.ts:16-22` (17 hosts live at once, then stopped *serially* in `for` loop = 34 s); `tradespace.test.ts:13-16` & `host.test.ts:12-15` (`SIGKILL` without `await p.exited`); `trading-world.ts:191-192` (`close()`/`kill()` omit `await trading.stop()`, leaving `trading.ts:1147` sweep timer running against closed DB); `capabilities.test.ts:229-233` (breaks out of `proc.stdout` loop → pipe-fill deadlock hazard). | **~4–6 min + primary cause of load flakes.** By test 15 of `errors.test.ts` / `permutations.test.ts`, 15+ Bun hosts + 30+ workerd sandboxes + 15 clock loops starve CPU/RAM until `until()` times out (`never: live`, `never: unverified`, 600 s `permutations` timeout). |
| **P3** | **`tmp.ts:71` "socket folders outlived their host" & missed composer sockets** | Three causes: (a) `shutdown.ts:18-21` grace timer (`drainMs + 5_000` = 15 s) exits `1` BEFORE `host.ts:465` (`drainMs` 10 s) + `host.ts:472` (`queue.stop` 10 s) + `host.ts:483` (`sandboxes.stopAll()` → `removeSocketFolder()` at `sandboxes.ts:736`); `process.on("exit")` (`shutdown.ts:33`) only calls `killWorkers()`. (b) Crash tests calling `SIGKILL` (`agents.test.ts:115`, `findings.test.ts:63`, `reflex.test.ts:63`) never remove `socketFolderPath(dir)` (unlike `door.test.ts:55-59`). (c) `sandboxes.ts:138` falls back to `/tmp` if `tmpdir().length >= 30`, and `tmp.ts:59` ignores composer's `agx-c-*` socket dirs (`composer-spawn.ts:106`). | **Primary cause of `unnamed` suite failures** (`findings`, `reflex`, `agents`, `one-trade` 65.7 s stall at `one-trade.test.ts:274-301`, `paper` in `gate-6.8-review1.txt:28`). |
| **P4** | **129 fixed sleeps + 200 ms `start-trade.ts` polling & 3 s stall** | 129 calls across tests: `Bun.sleep(25)` ×28, `(500)` ×11, `(1500)` ×9, `(300)` ×9, `(600)` ×6, `(200)` ×6, `(2500)` ×5, `(1300)` ×4, `(8000)` ×3 (`errors.test.ts:260`, `reflex.test.ts:281`, `tradespace.test.ts:44`), `(4000)` ×2 (`compliance.test.ts:263`, `limits.test.ts:169`), `(3500)` (`errors.test.ts:121`). `start-trade.ts:65` fetches `GET /threads` every call; `:88,104,120` poll `/journal` & `/missions` every 200 ms; `:119` stalls **15 × 200 ms = 3,000 ms** on every mission stuck in `exploring` (including `block.failed` refusals in `parity.test.ts:109`!). `agx.test.ts:11,118-120` waits `hearMs: 3000` on missing broadcasts. | **~5–8 min direct wait time + high load flakiness** (fixed sleeps like `Bun.sleep(1300)` in `errors.test.ts:87,106,141,156` fail whenever the host misses one `clock.1s` tick under load). |
| **P5** | **Pure & route tests coupled to full subprocess hosts** | `reflex.test.ts:101-120` (boots 2 hosts for 400 template/CEL validation); `templates.test.ts:89-105` (8 full `CONNECT=real` hosts for `GET /templates` & `POST /templates/check`); `tradespace.test.ts` (43 hosts for CRUD/auth/validation); `paper.test.ts:88-130`, `paper-limit.test.ts:1-99`, `limits.test.ts:60-130`, `capabilities.test.ts:1-201`, `one-trade.test.ts:1-260`, `valuation.test.ts:1-180`, `secrets.test.ts:1-170`, `parity.test.ts:305-339`. | **~6–8 min** spent booting workerd/hosts to execute millisecond SQLite/pure assertions. |
| **P6** | **509 MB JSON re-parsed 5 times in `replay-fixtures.test.ts`** | `host-old/tests/fixtures/parity-reports/sandbox.long.json` is **509 MB** (out of 510 MB total). `replay-fixtures.test.ts:28,34,52,67,82,90` calls `JSON.parse(readFileSync(...))` across all 29 fixtures **5 separate times** (~2.55 GB parsed), exceeding Bun's 5 s default test timeout on all 4 tests (`6.9s + 15.4s + 18.9s + 10.3s = 51.4 s`, 0/4 pass). | **~51 s + 4 deterministic timeouts.** Single cached load (or streaming/lazy field check) cuts this to ~3–5 s. |
| **P7** | **Repeated 1.8 MB `cpSync(threads)` ×350+ & serial `gate.sh`** | `threads/` is 1.8 MB (incl. 277 KB `threads/indicators/agx.json`). Copied via `cpSync(..., { recursive: true })` inside every `world()`/`setup()` (~350+ times = **~630 MB** copied per run). `context/workers/bin/gate.sh:5` runs `for f in tests/*.test.ts` serially; previous `--parallel=8` (`6.2e.md:56-60`) failed with `ENOSPC` and 51 hosts refusing connection on 8 cores / 8 GB RAM because unshared files fanned out 100+ processes simultaneously. | **~1–2 min disk I/O + 0× parallelism** (running serially prevents 3–4× multi-core speedup). |

---

## 3. The New Structure (Heart of the Plan)

### 3.1 Three Tiers (Separating Host Subprocess from the `workerd` Boundary)

Following our code audit and GPT Sol's structural review, we separate the **OS host subprocess / `bunqueue` boundary** from the **`workerd` sandbox boundary**. Many tests do not need a host subprocess (`Bun.spawn`) or `bunqueue`, yet still need real `workerd` to prove sandbox/kit/venue fidelity.

| Tier | Folder | Runtime & Dependencies | Target Speed | What Belongs Here (and Why) |
|---|---|---|---|---|
| **Tier 1: Unit** | `tests/unit/*.test.ts` | Zero subprocesses, zero `workerd`, zero HTTP servers, zero disk I/O (`new Database(":memory:")` + `migrate(db)`), zero `Bun.sleep`. | **5–50 ms/file** (~3 s total for ~35 files) | Pure math (`fill.js`, valuation, fees, tie-breaking, engine caps, modes, expectations, binance order formatting), manifest/schema validation, SQLite migrations & constraints (`books`, `kills`, `journal-rooms`, `migrate`, `fitting`, `copy`, `checkins`, `close-part`, `composer-deploy`, `template-proposals`, `money-views`, `rules`), in-process Rust/CEL WASM replay (`replay`, `replay-fixtures` with single-parse cache), `bus`/`rooms` unit tests, pure `testnet-96a` request/metric checks, plus pure sections extracted from `paper`, `paper-limit`, `limits`, `capabilities`, `valuation`, `secrets`, `one-trade`, `reflex`, `deployments`, `parity`, `revoke`, `composer-host`. |
| **Tier 2a: Integration (In-Process, No `workerd`)** | `tests/integration/*.test.ts` | In-process `serve()` (port `0`) + real `createTrading` / `createRooms` / `createBus` / `createOfficer` / `createMissionScouts` / `reconcile` + `:memory:` SQLite + programmable `fake-venue.ts` (`Sandboxes` test double in `tests/fixtures/` only) + scripted `model-server.ts`. **No `Bun.spawn`, no `bunqueue`, no `workerd`.** | **50–400 ms/file** (~6–10 s total) | HTTP route CRUD/auth/serialization & multi-module orchestration where the venue/model can be supplied cleanly: `take-profit`, `foreign-adopt`, `templates` (all 8 cases, 8 boots → 0), `tradespace` CRUD/auth/token/connect (33 of 35 cases), `limits` host caps/policy routes, `capabilities` non-workerd install/door policy checks, `deployments` pause/resume/undeploy state transitions, `compliance` posting/issue/day-close/review bookkeeping & scripted officer decisions, `agents` journal privacy/paging/scout decision/reflection/once-per-event tests, `reflex` template/deployment validation & controlled-read replay, `parity` SQLite measured-costs & controlled-input calculations, `permutations` sector/auth/manifest/admission matrix cells (`admitEntry` + `serve()`), `agx` folder/manifest preflight errors. |
| **Tier 2b: Integration (In-Process + Real `workerd`, No Host Subprocess)** | `tests/integration/*.workerd.test.ts` | In-process `createSandboxes` / `sandboxesWithKit` / `tradingWorld` / `startProgram` / `testThread` with **real `workerd`** and **shared worlds per compatible `describe`**. **No `Bun.spawn`, no `bunqueue`.** | **2–15 s/file** | Boundary tests that MUST execute real `workerd` (never faked!) without needing the full host subprocess: `sandbox` (exploits 16 F01–F04, 07 F01 — shared worlds cut 44 → ~6 worlds), `outbound` (real egress filtering — 6 → 2 worlds), `gateway` (real kit tool surface & 64 KB cap — 14 → 3 worlds), `agx` direct `testThread()` conformance (keep real workerd for kit/rooms/offline/paper/secrets/hangs/cleanup; group non-broadcast checks with tight `hearMs`), `door` in-process workerd invariants + fuzzer (`tradingWorld` shared per compatible group, preserving all seeds & independent venue book), `door-stops` (8 → 1 shared `tradingWorld`), `composer-host` (`startProgram` cases), `composer-user-ask`, `composer-versions`, `gone`, `indicators` (TA-Lib WASM in workerd), `secrets` workerd storage/isolation cases. |
| **Tier 3: E2E (Full Host Subprocess + Real `workerd`)** | `tests/e2e/*.test.ts` | Real subprocess `bun run fixtures/host.ts` (or `src/main.ts`) + real `bunqueue` + real `workerd` + real OS signals, using **shared hosts per compatible group (`beforeAll`/`afterAll`)** via `tests/fixtures/test-host.ts`. | **5–45 s/file** (except `parity` year-long sandbox cancellation ~15–25 s) | Full-stack, crash/reboot, signal, queue-durability, and end-to-end boundary proofs: `host` (SIGINT/SIGTERM/SIGKILL, lockfile, `bunqueue` durability, `main.ts` boot), `agx` CLI subprocess exit codes & JSON file output, `paper` & `paper-limit` (real `paper-core.js` inside workerd + drills + spend buys), `parity` (real door-vs-studio matrix + long-test responsiveness & cancel), `reflex` (real SSE, post-restart broadcasts, flatten recovery, studio queue/no-second-DB), `errors` (real workerd error kinds, rate-limit gates, rubbish replies), `revoke` (real release revocation stopping running workerd), `door` crash/reboot & boot-fencing groups, `findings` (Flows 01–05 crash/scope/archive/kill regressions), `permutations` (host lifecycle, real connect, pinned-worker, flatten/kill execution cells), `one-trade` HTTP explore-once, `officer-96b` real reconciliation review, `compliance`/`agents`/`deployments`/`capabilities`/`limits`/`tradespace`/`secrets`/`valuation`/`composer-host`/`indicators` E2E smoke & crash/restart proofs. |

### 3.2 Sharing & Host-Global State Isolation Checklist

Sharing one host per file (`beforeAll`/`afterAll`) eliminates ~88% of subprocess boots and turns N sequential 2 s `STOP_WAIT_MS` stalls into ONE parallel `Promise.all` (`sandboxes.ts:731`) at `afterAll`. **However, fresh sectors and orbs do NOT isolate everything in `host-old/src/`.** Every shared-host group MUST obey this audited **Isolation Compatibility Checklist**:

| Shared / Global Resource | Where (`file:line`) | Rule for Shared-Host Pools |
|---|---|---|
| Unique `command_id` across every table | `host-old/src/infrastructure/migrations.ts:52` | `TestHost` generates globally unique `command_id`s per call (`w7-${pid}-${seq++}`), never hard-coded `"sector-cmd-1"`. |
| Shared agent runner hourly budget | `host-old/src/composition/host.ts:194`, `agents/runner.ts:27` | One runner serves scouts, fitting, templates, and compliance; its hourly budget is host-wide. Tests that set `AGENTIX_MODEL` unset, test `AGENT_BUDGET` exhaustion, or alter `AGENTIX_SCOUT_MS` get a **dedicated host**. |
| Live tradespace exposure cap | `host-old/src/trading/trading.ts:656` | Reads exposure across **all** active live sectors. Tests setting `PUT /tradespace/policy` or testing live tradespace caps get a **dedicated host** (never pooled with other live-sector tests). |
| Global `price_source`, `thread_registry` & `thread_store` | `host-old/src/trading/valuation.ts`, `sandbox/sandboxes.ts:96,485` | `PUT /price_source`, release revocation/tampering, and `thread_store` (`(thread, key)`) are host-global. Release-mutating tests (`revoke`, byte-tamper) use a dedicated host; shared hosts set `price_source` once in `beforeAll` or reset cleanly. |
| Global list / `/bus` / `/sandboxes` assertions | `host-old/src/api/server.ts:593` | Assertions checking exact counts on `/sandboxes`, `/bus`, `/templates`, or `/tests` either filter to the test's own `sector_id`/`orb_id`/`deployment_id` or run on a dedicated host. |
| Background clock rechecks & active orbs | `host-old/src/composition/host.ts:359` | Clock rechecks keep visiting every connected orb on a shared host. To prevent RAM creep in 30-test files (`paper`, `reflex`, `compliance`), tests either (a) archive/close their orb (`POST /orbs/:id/archive`) in `afterEach`, (b) reuse one shared orb with unique pairs (`x:ok-ok1`, `x:ok-ok2`, …) or reset `thread_storage` after closing missions, or (c) cap pool size at **8–12 tests per shared host** (`describe`-scoped pools). |
| Scripted fake model server | `agents.test.ts:17`, `compliance.test.ts:19` | A late background LLM turn from test N can consume test N+1's script! Run pooled cases serially, drain/wait for the test's terminal journal entry (`scout.said` / `issue.said` / `issue.failed`) before resetting scripts, and support per-sector routing keys in `model-server.ts`. |
| Process-wide `seenBars`, `onBrokenRule`, failpoints, `bunqueue` | `expectations.ts:740`, `host.ts:171`, `packages/kernel/src/broken.ts:13`, `fail.ts:19`, `queue.ts:67` | (a) Tests calling `measureBarLate` use unique `(room, barClose)` per test so `seenBars` never suppresses a later case. (b) Never run two `createHost()` instances in the same OS process (`bunqueue` singleton + process-wide `onBrokenRule` handler). (c) Failpoint tests always run in their own subprocess. |

### 3.3 Unified Fixture Builders (`host-old/tests/fixtures/`)

All 18 copy-pasted `boot()`/`world()`/`until()`/`afterEach()` helpers collapse into clean, single-purpose builders in `host-old/tests/fixtures/` (**zero fakes in `src/`**):

1. **`tests/fixtures/test-host.ts` (Tier 3 shared-host harness):**
   - Spawns `fixtures/host.ts` (or `src/main.ts`) with `AGENTIX_PORT="0"`, `AGENTIX_DRAIN_MS="1500"` (unless overridden by drain tests — keeps `shutdown.ts:18-21` grace timer at `6.5 s` > `1.5 s` drain + `2.0 s` `STOP_WAIT_MS`, eliminating grace-timer socket leaks!), always drains `stdout` continuously (fixing `capabilities.test.ts:229`), captures `stderr` tail on crash.
   - Exposes `call()`, `freshSector()`, `freshOrb()`, `stream(sectorId)`, `waitStdout(pred)`, `killHard()` (explicitly marks intentional crash so teardown checks recovery first and then removes `socketFolderPath(dir)`), and `stop()` (asserts `stopHost` succeeded AND exit code `0`, checks `sandboxPids(dir)` == `[]`, checks BOTH `socketFolderPath(dir)` AND any `agx-c-*` composer sockets before cleanup).
2. **`tests/fixtures/threads-bundle.ts` (zero-copy threads directory):**
   - Builds one cached directory per process with symlinks to immutable `threads/<name>` and `tests/fixtures/*-threads/<name>` (eliminating ~350 × 1.8 MB = ~630 MB of `cpSync` I/O per run). Only tests mutating release bytes on disk copy the single mutated thread folder.
3. **`tests/fixtures/in-process.ts` + `tests/fixtures/fake-venue.ts` (Tier 2a builder):**
   - Mirrors `take-profit.test.ts:24-80` and `foreign-adopt.test.ts:35-80`: wires `:memory:` SQLite + `migrate(db)` + `createRooms` + `createBus` + `relayJournal` + `createTrading` + optional `serve({ port: 0 })` + optional `createOfficer` / `createMissionScouts` against `fake-venue.ts` (a typed in-process `Sandboxes` double supporting scripted quotes, fills, resting stops, statements, delays, and error kinds). **Strictly under `tests/fixtures/`.**
4. **`tests/fixtures/model-server.ts`:**
   - One shared `Bun.serve({ port: 0 })` OpenAI-compatible scripted server for `agents`, `compliance`, and `officer-96b` with deterministic per-test script queues, request logs, and clean `drain()`/`reset()`.
5. **`tests/fixtures/trading-world.ts` (Tier 2b workerd-door fixture, fixed):**
   - Fix `close()`/`kill()` (`trading-world.ts:191-192`) to call `await trading.stop()` (`trading.ts:1147`) BEFORE `await sb.stopAll()` and `db.close()` so the sweep timer never fires on a closed DB. Add `freshSector()` / `freshOrb()` helpers so `door.test.ts` and `door-stops.test.ts` can share a `tradingWorld`.
6. **`tests/fixtures/wait.ts` & upgraded `tests/fixtures/start-trade.ts`:**
   - See §3.4 below.

### 3.4 Event-Driven Waiting & Clock Pinning (Fixed Sleeps Go)

Every polling loop and fixed sleep is replaced by the right synchronization primitive for the state it awaits:

1. **Journal entries in Tier 3 — Race-free `SectorStream` (`GET /sectors/:id/stream`, `server.ts:211-238`):**
   - Because `followJournal()` (`journal.ts:347`) snapshots `MAX(seq)` when the stream opens and `server.ts:220` synchronously enqueues `: connected` while attaching both `journal.{sector}` and `journal.{sector}.{mission}` listeners:
     1. Record baseline `seq` (or subscribe before issuing the command).
     2. Open SSE with an `AbortController` and read until `: connected`.
     3. Issue the HTTP action.
     4. Wait for matching journal entry on SSE (with `/sectors/:id/journal?after=<seq>` catch-up if checking pre-existing entries or reconnecting, deduplicated by `seq`).
     5. **Always `abort()` / cancel the SSE reader in `finally`** before stopping the host so no test waits on EOF.
2. **Journal & room events in Tier 2 — `rooms.watch` / `joinJournal` (NEVER overwrite `onAppended`):**
   - `host-old/src/trading/journal.ts:66-69` stores only **one** listener per `Database` in `tails` (`WeakMap<Database, () => void>`), which `relayJournal()` (`journal.ts:223`) already owns!
   - Therefore, Tier 2 waiters subscribe via `joinJournal(rooms, ...)` + `rooms.watch("journal.{sector}.{mission}", ...)` (multi-subscriber, microtask-fast, zero sleeps) and read committed rows from `db`. Direct `onAppended` is reserved exclusively for bare-DB fixtures without `relayJournal`.
3. **Host lifecycle events — stdout JSON event waiter:**
   - Standardize the zero-sleep `waitStdout(pred, timeoutMs)` pattern already proven in `host.test.ts:43-48` (`listening`, `host:open`, `connect-called`, `job-started`, `sandbox-reaped`).
4. **Non-journaled DB row transitions — bounded `GET` waiter:**
   - Orb `connected` (`orbs.ts:224`) and studio test `done`/`failed`/`cancelled` (`studio.ts:507`, `server.ts:419`) update SQLite rows directly without writing journal entries. Keep a single shared `waitUntil(fn, what, { timeoutMs, intervalMs: 15 })` exclusively for those non-journaled transitions (and for `tradingWorld` checks), never ad-hoc `while` loops scattered across 18 files.
5. **Upgrade `tests/fixtures/start-trade.ts`:**
   - Cache `GET /threads` per host via `WeakMap<Host, ...>` (matching `templateVersions` at `start-trade.ts:21`).
   - Subscribe to `SectorStream` instead of polling `/journal` & `/missions` every 200 ms (`start-trade.ts:88,104,120`).
   - Replace the blind `stableFor >= 15` (`3,000 ms` stall at `start-trade.ts:119`) with an explicit check for `block.failed` / `refused` / `mission.closed` or an explicit `expectExploring: true` option when the test intentionally hangs a venue reply!
6. **Time-subject assertions & 11.1a `Clock` readiness:**
   - `packages/kernel/src/clock.ts` is currently `export {}` (step 11.1a is planned in `context/reports/11.1a.md`, not yet landed).
   - Every test whose subject *is* elapsed time (rate-limit backoff in `errors.test.ts`, trade delay in `paper-limit.test.ts`, scout timeout in `agents.test.ts`, silence timeout in `compliance.test.ts`, "never a second exploration" in `one-trade.test.ts`) gets tightened to minimal valid env intervals (`SWEEP_MS`, `REFLEX_MS`, `GATE_MAX_MS`, `AGENTIX_SCOUT_MS`) and tagged `// clock-11.1a:` so once 11.1a lands, Tier 2 cases switch directly to `clock.advance(ms)` (0 ms wall time). Note per `11.1a.md` Q4: `workerd` keeps its own `Date.now()`, so Tier 3 workerd-clock assertions retain minimal real waits until 11.1b moves threads in-process.

### 3.5 Isolation & Parallel Execution (Local + Sharded CI)

Why files failed in parallel previously (`context/reports/6.2e.md:56-60`):
- **Not port collisions** (hosts already pass `AGENTIX_PORT="0"` and mock servers use `port: 0`), **but**: (1) `bunqueue` embedded mode (`host-old/src/infrastructure/queue.ts:15,67`, `node_modules/bunqueue/dist/client/manager.js:34`) uses a process-global singleton rejecting a second DB path in the same process; (2) `tmp.ts:52` mutates process-global `process.env.TMPDIR`; (3) unshared files fanned out 100+ Bun + workerd processes on 8 cores / 8 GB RAM causing OOM/connection-refused/ENOSPC; (4) `tmp.ts:59` missed `agx-c-*` composer sockets and any `/tmp` fallback when `tmpdir().length >= 30`.

**New isolation guarantees (process-per-file parallelism):**
1. **Short private temp root per OS process (`tests/fixtures/tmp.ts`):** Change prefix from `agx-run-${process.pid}-` (up to 27 chars on 7-digit PIDs) to `agx-${process.pid}-` (max 21 chars, always `< 30` chars so `sandboxes.ts:138` NEVER falls back to shared `/tmp`).
2. **Complete leak detector (`tests/fixtures/tmp.ts:56-72`):** Scan BOTH `agx-[0-9a-f]{12}` (ordinary sandboxes) AND `agx-c-[0-9a-f]{10}` (composer sandboxes, `composer-spawn.ts:106`) plus `workerd serve ${run}/` processes. Remove dead-PID folders at startup as today.
3. **Ephemeral loopback ports everywhere:** `AGENTIX_PORT="0"`, `Bun.serve({ hostname: "127.0.0.1", port: 0 })`. Zero hardcoded ports.
4. **Unique absolute `dataDir` per host:** Reuse a `dataDir` *only* inside an intentional crash/reboot or lock-contention test, keeping identical absolute spelling and `TMPDIR` across the reboot (since `socketFolderPath` hashes the path string, `sandboxes.ts:138`).
5. **Tiered parallel & sharded runner (`host-old/tests/run.ts`, zero external deps):**
   - **Stage 1 (Tier 1 `tests/unit/`):** Run all ~35 unit files in one `bun test tests/unit/` invocation (~2–3 s).
   - **Stage 2 (Tier 2 `tests/integration/`):** Spawn `bun test <file>` processes with bounded concurrency `C2 = 4` (2a files finish in <1 s; 2b workerd files LPT-ordered).
   - **Stage 3 (Tier 3 `tests/e2e/`):** Spawn `bun test <file>` processes ordered **Longest Processing Time first (LPT)** from `tests/timings.json` with bounded concurrency **`C3 = 3`** on an 8-core / 8 GB local machine (keeping active `workerd` count around ~8–15 instead of 100+).
   - **CI sharding:** `bun tests/run.ts --shard=1/4` partitions files by LPT bin-packing across `N` CI runners using `timings.json`. Supports `--tier=unit|integration|e2e|all`, `--jobs=N`, `--update-timings`, and writes a `gate.sh`-compatible summary log.

### 3.6 Folder Layout, Naming & Tier Selection Rubric

```text
host-old/tests/
  unit/                     # Tier 1: pure logic & :memory: SQLite (<100ms/file)
  integration/              # Tier 2a: in-process serve()/trading + fake-venue (*.test.ts)
                            # Tier 2b: in-process + real workerd (*.workerd.test.ts)
  e2e/                      # Tier 3: full subprocess host + real workerd (shared host/file)
  fixtures/
    tmp.ts                  # Preload: /tmp/agx-<pid>-* + ordinary & composer socket leak check
    test-host.ts            # Single Tier 3 shared-host harness
    in-process.ts           # Single Tier 2a in-process host/API/trading builder
    fake-venue.ts           # Programmable in-process Sandboxes double (tests-only!)
    model-server.ts         # Shared scripted OpenAI-compat server
    wait.ts                 # SectorStream (SSE), rooms.watch waiter, stdout waiter, bounded GET
    threads-bundle.ts       # Zero-copy symlinked threads dir cache
    host.ts                 # Subprocess host entry (existing)
    start-trade.ts          # Upgraded (SSE + cached /threads + explicit exploring option)
    stop.ts                 # Graceful stop helper (existing)
    trading-world.ts        # Fixed (awaits trading.stop() before db.close()) + freshSector/Orb
    *-threads/, venues/, parity-reports/
  live/                     # Existing live testnet helpers (not *.test.ts)
  spec-as-built/            # Existing frozen spec snapshots
  coverage-map.json         # Frozen baseline + old → new coverage map
  coverage-map.test.ts      # Tier 1 automated verifier for map & // proves: integrity
  run.ts                    # Tiered LPT parallel + CI-sharded runner
  timings.json              # Per-file LPT scheduling weights
```

**How a new test picks its tier (3-question checklist):**
1. *Can it prove its rule using pure functions, WASM in-process, or `:memory:` SQLite with no HTTP server and no `workerd`?* → **`tests/unit/<topic>.test.ts`** (Tier 1).
2. *Does it need HTTP routing/auth, multi-module orchestration, or real `workerd` sandboxes — without needing a subprocess host, `bunqueue`, or OS signals?* → **`tests/integration/<topic>.test.ts`** (Tier 2a, no workerd) or **`tests/integration/<topic>.workerd.test.ts`** (Tier 2b, real workerd).
3. *Does it specifically test OS signals, crash/reboot durability, `bunqueue`, `main.ts` boot, or full-stack host+workerd E2E behavior?* → **`tests/e2e/<topic>.test.ts`** (Tier 3, reusing `TestHost` in `beforeAll` unless it mutates host-global state per §3.2).

**Tooling compatibility check:**
- `bun test` discovers `tests/**/*.test.ts` recursively by default.
- `packages/spec/tests/rules.ts:35` globs `host-old/**/*.test.ts` (recursive — works automatically).
- `host-old/tests/rules.test.ts:96` globs `host-old/tests/**/*.ts` (recursive — all fixtures must continue importing `@agentix/kernel` and `@agentix/spec` via `index.ts` only).
- `context/workers/bin/gate.sh:5` currently globs `tests/*.test.ts` (**non-recursive!**) — flagged in §7 for manager approval to update to `tests/**/*.test.ts` or `bun tests/run.ts`.

---

## 4. The Four Non-Negotiable Rules (Mechanically Enforced)

### 4.1 Old → New Coverage Map (`host-old/tests/coverage-map.json`)
- Generated in **M0** before any test file moves or changes.
- Records every single old test (`oldFile`, `oldTitle`, `proves: string[]`, `baseline: "pass" | "fail" | "timeout"`), mapped to (`newFile`, `newTitle`, `tier`, `status: "mapped" | "kept_red_bug" | "dropped"`, `reason?`).
- Verified automatically on every milestone by `tests/unit/coverage-map.test.ts`:
  1. Every old test entry resolves to an existing `newFile` + matching test title (or has an explicit `dropped` reason approved in review).
  2. Running `proved()` from `packages/spec/tests/rules.ts` still reports **100% of the 118 unique `host-old/` rules** (and all 107 host-old-only rules).
  3. Zero silent test deletions or unmapped splits.

### 4.2 No Product Changes — Real Bugs Stay Red
- Hard gate on every P2 milestone: `git diff -- host-old/src packages/ threads/ docs/` MUST be empty.
- No test expectation is altered to make a failing product test pass. Any test failing due to a real product/ratchet defect stays red, is tagged `status: "kept_red_bug"` in `coverage-map.json`, and is listed in the final P2 report.

### 4.3 Baseline Frozen into the Map (+ Initial Triage of the 125 Failures)
- Every test's exact status from `context/reports/test-baseline-2026-11-22.txt` (1,173 pass, 125 fail, 1 file timeout) is frozen in `coverage-map.json`.
- Any test that moves from baseline `fail` → `pass` after rewrite gets an explicit `redToGreenReason` (`load_timeout`, `host_leak_starvation`, `socket_leak_grace_timer`, `replay_fixtures_509mb_timeout`) for the Master's P3 comparison.
- **Initial triage of the 125 baseline failures (from `test-baseline-2026-11-22.txt`):**
  - **Likely real product/ratchet bugs (~15 tests — fast deterministic failures, MUST stay red):**
    - `tests/rules.test.ts` (7 fail, 6–22 ms: ratchet side-names, casts > 133, live CEL grep)
    - `tests/modes.test.ts` (1 fail, 7.3 ms: `spot opens with a buy, and simulates market and stop, not limit`)
    - `tests/composer-versions.test.ts` (2 fail, 144–237 ms: `F1 sort note`, `R2 F3 lane venue: orb 1 has no attached thread paper-dex`)
    - `tests/composer-host.test.ts` (1 fail, 248 ms: `door bridge > sell of everything whose stop settles later`)
    - `tests/door.test.ts` (2 fast fails, 50–52 ms: `what's committed on an orb` spend buy tests)
    - `tests/indicators.test.ts` (1 fast fail, 300 ms: `deployment gathers sma through host tool router`)
    - `tests/host.test.ts` (1 fail, 1,089 ms: `401 without token, then 404` — verify on quiet run!)
  - **Likely deterministic harness timeout (4 tests):**
    - `tests/replay-fixtures.test.ts` (4/4 fail, 6.9–18.9 s each — 509 MB JSON parsed 5× past Bun's 5 s default timeout).
  - **Likely load / host-leak / socket-leak flakes (~106 tests + `permutations` timeout):**
    - `reflex` (23), `paper` (14), `agents` (11), `errors` (11), `findings` (11), `paper-limit` (7), `revoke` (7), `compliance` (5), `door` crash/boot (5), `limits` (4), `capabilities` (3), `parity` (3), `indicators` (1), `one-trade` (1, 65.7 s socket survivor), `permutations` (600 s timeout). Each will be confirmed one-by-one on a quiet machine in P2 before rewriting!

### 4.4 No Fakes in `src/`
- `fake-venue.ts`, `in-process.ts`, `model-server.ts`, `test-host.ts`, `wait.ts`, `threads-bundle.ts` live exclusively under `host-old/tests/fixtures/`. `host-old/src/` never gains test switches, mocks, or shortcuts.

---

## 5. Order of Work (P2 Milestones, ~1 Hour Each)

Every milestone leaves the full suite runnable, logs before/after times (measured 1 file at a time on a quiet machine), updates `coverage-map.json`, and keeps `git diff -- host-old/src packages/ threads/ docs/` empty.

| Milestone | Scope | Files Touched | Expected Wall-Time Cut | Done Gate |
|---|---|---|---|---|
| **M0** (~45m) | **Freeze baseline & coverage guard** | `tests/coverage-map.json`, `tests/unit/coverage-map.test.ts` | 0 s (safety net) | Every old test + all 118 `// proves:` rules recorded; guard test green. |
| **M1** (~1h) | **Core fixtures & runner** | `fixtures/{tmp,test-host,threads-bundle,wait,in-process,fake-venue,model-server,trading-world,start-trade}.ts`, `tests/run.ts` | 0 s (additive) | Probe tests verify SSE race-free `: connected`, forced-stop abort, `agx-c-*` leak detection, `trading-world` stop; existing suite still runs. |
| **M2** (~1h) | **Tier 1 move + `replay-fixtures` fix + `errors`/`permutations` leak stopgap** | 34 pure files → `tests/unit/`, single-parse cache in `replay-fixtures.test.ts`, fix `afterEach` stop in `errors` & `permutations` | `replay-fixtures` 51 s → ~4 s; `errors` & `permutations` stop starving | All 34 Tier 1 files run in < 5 s total; `rules.ts` `proved()` count unchanged. |
| **M3** (~1h) | **#1 slowest: `reflex.test.ts`** | Split pure template/CEL → `unit/reflex.test.ts`, controlled replay/thresholds → `integration/reflex.test.ts`, shared-host SSE/studio/crash → `e2e/reflex.test.ts` | **501.4 s → ~25 s** | Before/after logged; shuffled order passes; 3 `// proves:` preserved. |
| **M4** (~1h) | **#2 slowest: `parity.test.ts`** | Split SQLite costs & pure calc → `unit/parity.test.ts`, shared-host door-vs-studio matrix (SSE `start-trade`) + long-test cancel → `e2e/parity.test.ts` | **304.2 s → ~35 s** | Before/after logged; year-long cancel test isolated & verified. |
| **M5** (~1h) | **#3 slowest: `door.test.ts` + `door-stops.test.ts`** | Pure arithmetic/committed → `unit/door.test.ts`, shared `tradingWorld` (fixed `trading.stop()`) → `integration/door.workerd.test.ts` & `door-stops.workerd.test.ts`, crash/reboot/fencing → `e2e/door.test.ts` | **~285 s → ~25 s** | All fuzzer seeds + independent venue book + 14 `// proves:` preserved; 2 spend-buy product bugs kept red. |
| **M6** (~1h) | **#4 slowest: `permutations.test.ts`** | Move CRUD/auth/manifest/admission cells → `integration/permutations.test.ts` (`serve()` + SQLite); shared-host pools + scoped lifecycle hooks → `e2e/permutations.test.ts` | **253.3 s (TO) → ~25 s** | All 212 cells mapped; live `permutations.mdx` mission table + "no new action" replay assertion preserved. |
| **M7** (~1h) | **#5 slowest: `paper.test.ts` + `paper-limit.test.ts`** | Extract `fill.js`/limit-bar pure tests → `unit/paper.test.ts`; shared-host per-orb pools + SSE waiters → `e2e/paper.test.ts` & `e2e/paper-limit.test.ts` | **~255 s → ~25 s** | 36+9 host boots → 3–4 shared hosts; `bars.7` proved. |
| **M8** (~1h) | **#6 slowest: `agx.test.ts` + #11 `sandbox.test.ts` + `gateway` + `outbound`** | Preflight → `integration/agx.test.ts`; workerd conformance (`testThread` with fast `hearMs` where broadcast not tested) → `integration/agx.workerd.test.ts`; CLI subprocess → `e2e/agx.test.ts`; shared worlds in `sandbox`/`gateway`/`outbound.workerd.test.ts` | **328.2 s → ~55 s** | All 29 `sandbox` + 1 `agx` `// proves:` preserved; zero workerd/socket leaks. |
| **M9** (~1h) | **#7 `findings.test.ts` + #10 `errors.test.ts` + #12 `revoke.test.ts`** | Shared-host pools (dedicated only for SIGKILL/release-revoke/GATE_MAX_MS), SSE waiters, socket cleanup on intentional crashes | **380.1 s → ~45 s** | All crash-recovery checks verified before cleanup; `revoke` `// proves:` preserved. |
| **M10** (~1h) | **#8 `agents.test.ts` + #9 `compliance.test.ts` + `officer-96b.test.ts`** | Split bookkeeping/journal/decision tests → `integration/{agents,compliance}.test.ts` (real officer/scout + `model-server.ts`); shared-host E2E & crash tests → `e2e/` | **~335 s → ~35 s** | 30+11+3 boots → ~6 hosts; 7 `// proves:` preserved; model script drain verified. |
| **M11** (~1h) | **#13 `host.test.ts` + #14 `tradespace.test.ts` + #15 `limits.test.ts` + `deployments` + `templates` + `capabilities` + `secrets` + `valuation`** | Move route/CRUD/validation/policy/store tests → `unit/` & `integration/`; keep signals/lockfile/keychain/workerd E2E in `e2e/` with shared hosts | **~300 s → ~35 s** | 43 `tradespace` + 28 `host` + 23 `deployments` + 13 `capabilities` + 8 `templates` boots → ~12 hosts total. |
| **M12** (~1h) | **Remaining newer files + parallel soak & `timings.json` refresh** | `composer-host`, `composer-user-ask`, `composer-versions`, `gone`, `indicators`, `one-trade`, `foreign-adopt`, `take-profit`; run full `tests/run.ts` (`--jobs=3`), reverse-order soak on shared pools, regenerate `timings.json`, verify `coverage-map.test.ts` & `packages/spec/tests/rules.test.ts` | **~130 s → ~30 s** | Full suite green (minus listed `kept_red_bug` items) in **~2–3 min** local; zero leaked workers/sockets. |

---

## 6. Expected Gains (Concrete Numbers)

### 6.1 Whole Suite Summary

| Metric | Before (Today) | After Rewrite (Projected) | Gain |
|---|---:|---:|---|
| Subprocess host boots (`Bun.spawn`) | **358** | **~38** | **-89%** |
| In-process `workerd` worlds | **192** | **~50** | **-74%** |
| Fixed sleeps / polling loops in `*.test.ts` | **129** (+ `start-trade.ts`) | **~12–18** *(all `// clock-11.1a:` time-subject waits)* | **-86% to -91%** |
| Disk copied per run (`cpSync` `threads/`) | **~630 MB** | **< 10 MB** *(symlink bundle)* | **-98%** |
| `replay-fixtures` JSON parsed | **~2.55 GB** (509 MB ×5) | **~510 MB** (cached 1×) | **-80%** |
| **Total serial sum (all 62 files)** | **~3,100–3,600 s (~50–60 min)** | **~340–420 s (~5.7–7.0 min)** | **~8–10× faster serially** |
| **Local parallel wall time (`--jobs=3` on T3)** | N/A *(serial only; `--parallel=8` failed)* | **~120–180 s (2.0–3.0 min)** | **~18–25× faster wall time** |
| **CI 4-shard wall time (`--shard=k/4`)** | N/A | **~45–60 s (< 1.0 min)** | **~50–60× faster CI** |
| **Tier 1 unit feedback loop (`tests/unit/`)** | N/A *(mixed into 62 flat files)* | **~2–4 s** (~700+ tests) | Instant inner loop |

*(Additional compounding upside after P2: when step 10.2 M7's quiesce protocol removes the 2.0 s `STOP_WAIT_MS` stall and step 11.1a's `Clock` replaces the remaining `// clock-11.1a:` waits, local full-suite wall time will drop further to **~60–90 s**.)*

### 6.2 Top 15 Slowest Files (+ Key Untimed Heavy Files), Before vs. After

| # | File | Before | After (Serial Est.) | Reduction | How |
|---:|---|---:|---:|---:|---|
| 1 | `reflex.test.ts` | 501.4 s | **~25 s** | **20×** | 38 hosts → 3 shared + Tier 1/2a split; drop `Bun.sleep(8000)`; SSE waiters |
| 2 | `parity.test.ts` | 304.2 s | **~35 s** | **8.7×** | 17 hosts → 2 shared; SSE `start-trade` (cuts 14× 3 s stalls); year-cancel test dominates (~18–22 s) |
| 3 | `door.test.ts` | 256.3 s | **~22 s** | **11.7×** | 14 hosts + 40 `tradingWorld` → 2 shared `tradingWorld` + 3 crash hosts; fix `trading.stop()` |
| 4 | `permutations.test.ts` | 253.3 s *(TO)* | **~25 s** | **10×** | CRUD/admission → Tier 2a (`serve()`); 17 leaked hosts → 3 scoped shared hosts |
| 5 | `paper.test.ts` | 203.2 s | **~18 s** | **11.3×** | 36 hosts → 2 shared hosts (per-orb isolation) + pure `fill.js` → Tier 1; SSE |
| 6 | `agx.test.ts` | 196.6 s | **~30 s** | **6.6×** | Preflight → Tier 2a; tight `hearMs` on non-broadcast cases; parallelizable workerd batching |
| 7 | `findings.test.ts` | 167.8 s | **~20 s** | **8.4×** | 23 hosts → 3 shared + dedicated crash hosts; SSE waiters; drop `Bun.sleep(2500)` |
| 8 | `agents.test.ts` | 158.3 s | **~15 s** | **10.5×** | 11 hosts → 2 E2E hosts + Tier 2a real scout/journal/model-server; drop 1.5 s/60 s sleeps |
| 9 | `compliance.test.ts` | 157.8 s | **~18 s** | **8.8×** | 30 hosts → 2 E2E hosts + Tier 2a bookkeeping/officer; drop `Bun.sleep(4000/2000)` |
| 10 | `errors.test.ts` | 121.8 s | **~18 s** | **6.8×** | Fix 17-host leak → 2 shared hosts; SSE + tightened `GATE_MAX_MS`/`retry_after_ms` |
| 11 | `sandbox.test.ts` | 102.1 s | **~15 s** | **6.8×** | 44 `createSandboxes` worlds → ~6 shared worlds (same real `workerd` isolation!) |
| 12 | `revoke.test.ts` | 90.5 s | **~12 s** | **7.5×** | 11 hosts → 3–4 hosts (release revocation needs fresh release) + Tier 1 DB state + SSE |
| 13 | `host.test.ts` | 63.8 s | **~15 s** | **4.3×** | 28 hosts → ~8 hosts (share API/auth/refusal host; keep dedicated crash/signal/lock hosts) |
| 14 | `tradespace.test.ts` | 60.7 s | **~5 s** | **12×** | 43 hosts → Tier 2a `serve()` (~1 s) + 2 crash-recovery E2E hosts (~4 s) |
| 15 | `limits.test.ts` | 49.6 s | **~6 s** | **8.3×** | 6 hosts + 8 worlds → Tier 1 engine + Tier 2a `serve()` + 1 shared E2E host |
| — | *Untimed: `one-trade.test.ts`* | ≥65.7 s *(fail)* | **~6 s** | **~11×** | Pure in-memory → Tier 1; 3 hosts → 1 shared host; fix grace-timer socket leak |
| — | *Untimed: `replay-fixtures.test.ts`* | ≥51.4 s *(4 TO)* | **~4 s** | **~13×** | Single-parse cache for 509 MB `sandbox.long.json` instead of 5× re-parse |
| — | *Untimed: `paper-limit.test.ts`* | ~50 s est. | **~10 s** | **~5×** | Pure bar/quote math → Tier 1; 9 hosts → 1 shared host |
| — | *Untimed: `deployments.test.ts`* | 46.2 s | **~10 s** | **4.6×** | 23 hosts → Tier 1/2a winding + 2 shared E2E hosts |
| — | *Untimed: `templates.test.ts`* | ~35 s est. | **~0.3 s** | **~100×** | 8 full hosts → Tier 2a in-process `serve()` (0 workerd!) |

---

## 7. Risks & Open Questions for the Manager

### 7.1 Key Risks & Mitigations

1. **False green from over-demoting to Tier 2a fakes:** If a test asserts real `workerd` transport, kit framing, `paper-core.js`, `composer.wasm`, or crash recovery, faking `Sandboxes` would erase the bug-finding boundary. *Mitigation:* Tier 2b explicitly keeps real `workerd` in-process (no fakes!), and every demotion to Tier 2a is audited in `coverage-map.json` + spot-checked by injecting a deliberate fault in a disposable checkout (per GPT Sol's confirmation step 3).
2. **State bleed across pooled Tier 3 tests:** Host-global state (`runner` hourly budget, live tradespace exposure, `price_source`, `thread_store`, `seenBars`, late fake-model turns) could cause order-dependent flakes. *Mitigation:* Enforce §3.2 Isolation Compatibility Checklist and run every shared-host file both forward and in reverse/shuffled order during its P2 milestone.
3. **Bun forced-disconnect SSE cancellation:** `host.stop()` calls `server.stop(true)` (`host.ts:414`), which force-closes SSE connections; whether Bun runs `ReadableStream.cancel` on forced disconnect needs a 1-test runtime probe in M1. *Mitigation:* `SectorStream` always aborts via `AbortController` in `finally` before `host.stop()`.
4. **Baseline noise on the 125 failures:** Because the 2026-11-22 baseline ran under 10 concurrent `bun test` processes, some failures in `capabilities`, `limits`, `compliance`, `paper`, or `host` may be real bugs rather than load flakes. *Mitigation:* Before rewriting each file in P2, run the untouched original file **once alone on a quiet machine** and record its quiet baseline result alongside the frozen 2026-11-22 result so no real bug is ever masked.

### 7.2 Open Questions for Manager Decision (Before P2 Starts)

| # | Question | Options / Recommendation |
|---|---|---|
| **Q1** | **`context/workers/bin/gate.sh:5` is non-recursive (`tests/*.test.ts`).** Moving tests into `tests/unit/`, `tests/integration/`, `tests/e2e/` means `gate.sh` won't see nested files unless updated. | **(Recommended)** Update `gate.sh` to glob `tests/**/*.test.ts` (or invoke `bun tests/run.ts --jobs=3` with the same output format). Alternative: keep flat `tests/*.test.ts` with naming prefixes (`unit-*.test.ts`, `int-*.test.ts`, `e2e-*.test.ts`) if you don't want `gate.sh` touched. |
| **Q2** | **509 MB `tests/fixtures/parity-reports/sandbox.long.json`:** Single-parse caching in `replay-fixtures.test.ts` cuts 51.4 s → ~4 s (still ~3–4 s to parse 509 MB once, and needs a 15 s test timeout instead of Bun's 5 s default). | **(Recommended)** Keep the fixture file untouched (honoring "no fixture data loss") and add single-parse caching + explicit 15 s timeout in `replay-fixtures.test.ts`. Confirm whether keeping `sandbox.long.json` untouched is preferred. |
| **Q3** | **Interaction with in-flight steps 10.2 (quiesce) and 11.1a (`Clock`):** Will either land on `main` before P2 starts? | **(Recommended)** P2 proceeds independently of both (our shared hosts + SSE waiters deliver ~15–25× gains even with `STOP_WAIT_MS = 2_000` and wall clock), while tagging residual time waits `// clock-11.1a:` so 11.1a can plug in cleanly later. |
| **Q4** | **Default `host-old/package.json` `"test"` script:** Should `bun run test` invoke `bun tests/run.ts` (tiered + `--jobs=3`) once P2 finishes, or keep `bun test` and add `"test:fast"` / `"test:parallel"`? | **(Recommended)** Keep `bun test` working cleanly (discovers all tiers recursively), and add `test:unit`, `test:integration`, `test:e2e`, and `test:parallel` (`bun tests/run.ts`) in `host-old/package.json`, switching default `"test"` only after Master's P3 review passes. |
| **Q5** | **Quiet baseline re-check of the 20 failing files in P2 M0:** May Worker 7 run the 20 baseline-failing files one at a time once other workers finish (before editing any test) to separate true product bugs from the Nov 22 load flakes? | **(Recommended)** Yes — running just those 20 files once on a quiet machine at M0 freezes an exact quiet truth table alongside `test-baseline-2026-11-22.txt`, ensuring 100% accuracy on Rule 2 ("real bugs stay red"). |

---

## 8. Helper Audit Record (GPT Sol 6.2 Medium)

Consulted GPT Sol 6.2 medium (`codex` / `gpt-6.2-sol`, `reasoningEffort: medium`) on four structural edges (shared-host global state leaks, SSE & in-process event waiters, `tmp.ts:71` socket/cross-process isolation, and Tier 1/2/3 fidelity boundaries). Thread: [Review tests-rewrite P1 architecture edges](t3-thread://v2/cde082a3-b327-4a77-9e0e-d90bdbb8f994/thread:delegated-task:command%3Amcp%3A13146911-77e7-4c4b-bb6d-8b09d9ea4c5c%3Adelegate-task%3Aw7-tests-rewrite-p1-arch-review-1).

Key edges surfaced by the helper and folded directly into §3–§7 above:
- `host.ts:194` / `runner.ts:27` host-wide agent hourly budget, `trading.ts:656` cross-sector live tradespace exposure, `sandboxes.ts:96,485` `thread_store`/no-orb reuse, `host.ts:171`/`broken.ts:13` process-wide `onBrokenRule`, `fail.ts:19` failpoints, and late model turns consuming the next test's script (`agents.test.ts:17`, `compliance.test.ts:19`).
- `trading-world.ts:191` missing `await trading.stop()` (`trading.ts:1147`), leaving the sweep timer running after `db.close()`.
- `composer-spawn.ts:106` `agx-c-*` socket directories missed by `tmp.ts:59`, plus non-journaled row transitions (`orbs.ts:224` `connected`, `studio.ts:507` `done`/`failed`/`cancelled`).
- Separating Tier 2a (no workerd) from Tier 2b (in-process real workerd, no host subprocess) to preserve boundary fidelity across `door`, `sandbox`, `agx`, `gateway`, `outbound`, and `composer-host`.
