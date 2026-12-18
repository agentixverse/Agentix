# Notes: m3-propstream-thread (Worker 3)

## Now
M1 and M2 done. STOP: reported to the Manager. Nothing running.

## Facts found
- **Kit** (`packages/sandbox/src/kit/thread.js`): `thread({ tools, serves, on, onRooms })` returns `{ definition, fetch }`. `Says(message, { kind })` has four kinds. `on(room, body, env, error, at)`.
- **Bindings** (`bindings/host.ts`):
  - `env.store`: get/put/delete/list text.
  - `env.secrets`: get/put strings.
  - `THREAD_ENV` is a JSON binding.
- **Module loading:** the sandbox embeds every `logic/*.js` and `*.wasm` as a module by file name (`spawner/workers.ts:447`, `config.ts`). But `agx build` externalises only `agentix:thread`, and the scan blocks dynamic import. See "Activating the wasm" below.
- **Manifest rules found by running `Manifest.parse`:**
  - A tool has no `description` key; it lives in the input schema (as in indicators).
  - The thread description is at most 100 characters.
  - `perp::isolated` implies a `margin` tool, which is served.
  - `simulated` + `statement` makes the thread its own venue, so it serves trade, cancel, status and statement.
- **Spec shapes** (`packages/spec/schemas/tool.*`):
  - A trade input is `{ action_id, "perp::isolated": {…} }`.
  - A report needs `action_id` and `state`, and has `reason` for a rejection.
- **Sanitizer** (`host/src/threads-ui.ts` `checkPanelHtml` / `checkReleaseUi`): attribute selectors are only `[data-state=…]` and `[data-theme=…]`.
  - So a `data-if` element must not have a class that sets `display`, or the browser's `[hidden]` style loses. All 5 of mine are display-neutral.
- **Worker 4's Arena:** no `http.ts` yet (only `types.ts`, `tape.ts`, `perp-engine.ts`). I followed their conventions: shannons and USD as decimal strings, and the phase names.
- **Bun honours the thread's `tsconfig` `paths`:** `agentix:thread` resolves to the real kit file. The tests therefore use the real `Says` and `thread()`, with no mock.

## Arena contract this thread assumes (for Worker 4 / Manager to align)
| Call | Body | Answer |
|---|---|---|
| `GET /api/arena/status?player=<pubkey>` | — | `ArenaStatus` (src/types.ts): round `{id, phase, phase_ends_at, buy_in_shannons, players}`, player `{joined, rank, equity, return_pct, trades, qualified}` or null, `last_result {round_id, outcome, delta_shannons, placement}` or null, `claimable_shannons`, `tape_age_ms`, `max_stale_ms` |
| `POST /api/rounds/join` | `{player}` | `{round_id, invoice, amount_shannons}` |
| `POST /api/rounds/confirm` | `{player, round_id, payment_hash}` | `{joined}` |
| `POST /api/claim` | `{player, invoice}` | `{paid_shannons, payment_hash, round_id}` |
| `POST /api/trade` | `{player, action_id, "perp::isolated": {…}}` | a spec trade report |
| `POST /api/cancel` | `{player, action_id, target}` | a report |
| `POST /api/status` | `{player, action_id}` | a report. **Not in m2's route list: needed by the `status` serve** |
| `POST /api/statement` | `{player, after?}` | spec statement |
| `POST /api/{instruments,quote,bars,mark,funding,margin}` | the spec tool input | the spec tool output |

- Error contract: 4xx `{status:"rejected", reason}`; 5xx or unreachable is `venue_down`; 429 is `rate_limited`.
- Market reads are POST with the spec input, not GET query strings.
- Player identity is the Fiber node pubkey. Request auth is not wired; m2 says it is pluggable. Owed.

## Activating the wasm (2 lines, after `uvx modal run deploy/modal/build_fiber.py`)
1. `threads/propstream/src/worker.ts` (last lines):
   `import * as fiberWasm from "./fiber_wasm.js"; import fiberModule from "./fiber_wasm_bg.wasm";`
   and `createPropstream({ fiber: () => fiberFromWasm(fiberWasm, fiberModule) })`.
2. `host/src/agx/build.ts` (outside this card): `external: ["agentix:thread", "./fiber_wasm.js", "./fiber_wasm_bg.wasm"]`.
- Until then the release runs with `fiber: () => null`. The wallet shows `fiber_not_built` and nothing is paid (tested).

## Decisions and why
- **Panel tools never throw.** Trouble lands in `has_error` / `error_message`, because the panel shows it in a banner. **Serves do throw** `Says` (errors.mdx).
- **The budget defaults to 0** (`PROPSTREAM_BUDGET_CKB` unset), so a thread with no budget set spends nothing.
- **Spend is counted before `send_payment`** and given back only on a definite `failed`. A crash mid-payment can't free budget for a second pay.
- **Wallet amounts:** spendable = the largest single ready channel, not the sum, because one payment rides one channel. The fee reserve defaults to 0.01 CKB.
- **CKB key:** derived as SHA-256(seed ‖ "propstream:ckb"), so one secret restores both keys.
- **Invoice amount check:** an Arena invoice whose amount isn't the round's buy-in is refused before paying.
- **Store:** one snapshot plus numbered deltas; compaction runs every 20. A delta that can't be written forces a full snapshot next time (nothing lost).
- **The view-model has one key list** (`VIEW_KEYS`). All 5 tools' output schema is generated from it; a test enforces that keys and types match.

## Tries
- **Manifest:** first parse failed: tool `description` key and description length. Fixed.
- **Red** (`w3-m3-red.log`):
  - The first run failed at load, because `mock.module` made the kit import itself. Dropped the mock; paths resolve to the real kit.
  - The second run: 15 pass, 4 fail (3 missing panels, plus 1 wrong test assertion about compaction timing, now fixed to "snapshot + deltas = whole store").
- **Green:** 19 pass, 0 fail, 165 expects (`w3-m3-test.log`, `w3-m3-test-final.log`).
- **Build:** EXIT 0, 0 blocking. The only flag is the local-dev warning for 127.0.0.1:4949 (`w3-m3-build.log`).
- **tsc:** first EXIT 2, from a readonly tuple in the test double; widened. Then EXIT 0 (`w3-m3-tsc.log`).

## Prove-wrong
1. *Do the money-guard tests guard anything?* Mutant with the `shortfall` check removed from `join`: 4 tests fail (`w3-m3-mutant-guard.log`). Restored and re-run green.
2. *Can the seed leak?* By grep, the seed reaches only `secrets.put`, `ckbKeyOf` and `node.start`. The test serialises every tool output, a trade report and the whole store, and finds neither the seed nor the derived CKB key.
3. *Is the sanitizer test real?* Tampered copies of orb.html are refused by the real `checkPanelHtml`: onclick, `url()`, a bad `data-ask`, and a `[hidden]` selector (`w3-m3-sanitizer-neg.log`).

## Owed (named, not done)
- Rule-11 backoff on `clock.1m` Arena calls after `rate_limited`.
- Request auth to the Arena.
- `/api/status` on the server.
- State writes are last-writer-wins (no store version), which is fine for one isolate per thread instance.
- `logic/worker.js` is a build output that `agx build` wrote into the thread folder.

## Helper
Not called.
