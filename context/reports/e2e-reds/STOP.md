# e2e-reds: STOP report (Worker 6, 2026-11-24)

Branch `fix/e2e-reds`, worktree `/Users/kelvx/Dev/projects/hackathons/agentix-e2e-reds`, base `a524de6`. Nothing is committed: 7 tracked files changed (+53 / -15). No reviewer subagents were started; the scheduled check-in task (`scheduled-task:889f708c-d432-4d6e-8341-d237511a0906`) has been deleted.

## Tiers now

| Tier | Result | Log |
|---|---|---|
| tsc (`bunx tsc --noEmit`) | 0 errors (EXIT 0) | `context/reports/e2e-reds/final-tsc.log` |
| unit (`bun test tests/unit/`) | 570 / 0 (1943 expects, 15.22s, EXIT 0) | `context/reports/e2e-reds/final-unit.log` |
| e2e (all 6 touched files, one at a time, load < 8) | 259 / 0 total (see table below) | `context/reports/e2e-reds/final-*.log`, `r3-findings.log`, `r1-agents.log` |

## e2e: all 12 pre-existing reds resolved (plus 1 latent race caught on re-run)

| File | Before | Now | Class | Evidence & fix | Log |
|---|---|---|---|---|---|
| `permutations-core.test.ts` | 3 fail | 124 / 0 (32.71s) | **P** (money views) | `GET /orbs/:id/balances` returned `503` when the host ran no threads. Per `valuation.mdx` rule 2 and `permutations.mdx`, it now returns `200` with every asset unpriced and the reason (`server.ts:685-687`, `figures.ts:197-199`). | `final-permutations-core.log` |
| `permutations-kills.test.ts` | 1 fail (+ 2 latent race on re-run) | 39 / 0 (206.24s) | **P** (1, above) + **T** (latent race) | Fixed `read balances · recovering` via the `server.ts`/`figures.ts` fix above. On re-run, `kills > arm a stop · no kill` and `sector reduce` raced with `startTrade`'s initial `0.5` resting stop: `trigger_price: "0"` moved the stop down and was rightly refused `409` under `laws/door.28`. Updated `permutations-kills.test.ts:47` to `trigger_price: "0.75"` (valid both as a first arm below `fault-dex`'s `$1` quote per `stop-loss.mdx` and as a move up above `0.5` per `laws/door.28`). | `final-permutations-kills.log` |
| `permutations-mission.test.ts` | 1 fail | 49 / 0 (317.03s) | **T** | `archive its orb · exploring` built its exploration from a lost request (an entry in flight, where `409` is required by `state-machine.mdx`). Now uses `x:reject-ok` (venue rejects, action fails, mission stays exploring) and waits for `block.failed` (`order.door_refused`). | `final-permutations-mission.log` |
| `revoke.test.ts` | 1 fail | 14 / 0 (49.62s) | **T** | A revoking release is not `installed` (`state-machine.mdx`), so a new deploy is refused `400` (`codes.mdx` `connection.missing_trade`), which upholds `trust.mdx` rule 1. Asserts the `400` and that no mission starts; unused `expectNoExploration` import removed. | `final-revoke.log` |
| `findings.test.ts` | 2 fail | 19 / 0 (48.44s) | **T** | Four earlier tests on the shared host deployed `explore: { every: "1s" }` strategies (including hanging `x:hang-ok` and immediate-fill `x:ok-ok`) and never undeployed them. Under `composer/missions.mdx` rules 3 & 9, those deployments kept spawning new missions every second (~88–92 missions by deployment 11), starving later tests on `shared`. `deploy()` now tracks deployments approved on `shared` and `afterEach` undeploys them (`POST /deployments/:id/undeploy` with `{ close: true }`). | `r3-findings.log` |
| `agents.test.ts` | 4 old + 1 teardown | 14 / 0 (44.42s) | **T** | The 4 old reds passed on fresh wasm. The remaining teardown failure (`socket folders outlived their host`: 2 `agx-c-*` dirs) matched `door.test.ts`'s G6: `agents.test.ts` SIGKILLs 2 hosts (`:213`, `:235`) in its own `host()` helper, so their composers never ran graceful stop. Tracked stdout events per host and cleaned logged `agx-c-<10 hex>` dirs only when `proc.signalCode !== null` (graceful `SIGTERM` hosts remain untouched so real leaks still fail `tmp.ts`). | `r1-agents.log` |

## Review note: money-path changes

| File | Change | Rule | Proved by |
|---|---|---|---|
| `host-old/src/api/server.ts:685-687` | In `GET /orbs/:id/balances`, when `api.valuation()` is null (no threads running), instead of throwing `503`, calls `createMoneyViews({ db, price: async () => { throw new NoValue("the host isn't running threads, so nothing can be priced"); } }).orbBalances(orb.id)` so the route answers `200` with every holding present and marked `unpriced` with that reason. | `docs/reference/laws/valuation.mdx` rule 2 ("every holding is answered, priced or unpriced with the reason"); `docs/reference/laws/permutations.mdx` (`read balances` on a created orb / recovering host is `200`). | `tests/e2e/permutations-core.test.ts` (124/0), `tests/e2e/permutations-kills.test.ts` (39/0). |
| `host-old/src/trading/figures.ts:195-199` | In `createMoneyViews().orbBalances()`, moved `const quote = await deps.price(...)` inside the `try` block so a `NoValue` thrown by `deps.price` is caught by the existing `NoValue` handler and recorded on the holding's `unpriced` field, while non-`NoValue` errors still rethrow. | `docs/reference/laws/valuation.mdx` rule 2. | `tests/e2e/permutations-core.test.ts` (124/0), `tests/e2e/permutations-kills.test.ts` (39/0), `tests/unit/` (570/0). |

## Test-only changes (T)

- `host-old/tests/e2e/findings.test.ts` (+11/-1): undeploy strategies started on `shared` in `afterEach` (`composer/missions.mdx` rules 3 & 9).
- `host-old/tests/e2e/agents.test.ts` (+14/-7): clean logged `agx-c-*` composer socket dirs for SIGKILLed hosts in `afterEach` (matching `door.test.ts` G6).
- `host-old/tests/e2e/permutations-kills.test.ts` (+3/-1): `"arm a stop"` uses `trigger_price: "0.75"` instead of `"0"` (`stop-loss.mdx`, `laws/door.28`).
- `host-old/tests/e2e/permutations-mission.test.ts` (+13/-0): `archive its orb · exploring` uses `x:reject-ok` (`state-machine.mdx`).
- `host-old/tests/e2e/revoke.test.ts` (+8/-4): asserts `400 connection.missing_trade` on deploy against a revoking release and no mission started (`state-machine.mdx`, `codes.mdx`, `trust.mdx` rule 1).

## Known reds left untouched (per brief)

- The two known speed reds (`parity` long test pause and `reflex` 1-year replay speed) are left for 10.1d as instructed.
