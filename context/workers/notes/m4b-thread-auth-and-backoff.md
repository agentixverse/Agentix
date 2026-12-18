# Notes: m4b-thread-auth-and-backoff (Worker 3)

## Now
M1 done. STOP: reported to the Manager. Nothing running.

## Facts found
- **Server auth** (`deploy/propstream/server/src/http.ts:17-50`, read only):
  - Headers: `x-agx-key` (64 hex), `x-agx-timestamp` (ms, ±5 min), `x-agx-signature` (128 hex).
  - Signed message: `METHOD\npathname+search\nts\nbody`.
  - A signature is accepted once (replay guard).
  - A bad or missing signature gets 401 `{status:"rejected", reason:"unauthorized"}`.
  - The player is the verified key, never a body field.
- **Bun.build `external` doesn't match relative specifiers.** `"./fiber_wasm.js"` and `"./fiber_wasm_bg.wasm"` both fail with "Could not resolve", and the glob `*.wasm` fixes only the wasm. An `onResolve` plugin with an exact filter keeps both as imports. Tried in the scratchpad (`wasmext/try*.mjs`).
- The scan caught my first draft: `new URL(path, "http://arena")` put an undeclared address in the bundle. I replaced it with `path.split("?")[0]`.

## Decisions and why
- **Auth key:**
  - Derived as `SHA-256(seed ‖ "propstream:auth")`, wrapped with the RFC 8410 PKCS#8 prefix and imported as extractable.
  - The public half comes from the JWK `x` (base64url), so it is read the same way in Bun and workerd.
  - The PKCS#8 and seed buffers are zeroed after import. The private key lives only as a `CryptoKey`.
- **Booted** now carries `auth` in every state. The seed always exists, so the thread can sign even while Fiber is `fiber_not_built`.
- **Signing:**
  - `ArenaClient` signs exactly `SIGNED_ROUTES` and puts its own `player` (the auth public key) in `?player=` on status.
  - Bodies no longer carry `player`. Join sends `{ node_pubkey }` (the Fiber pubkey); confirm `{round_id, payment_hash}`; claim `{invoice}`.
  - A 401 becomes `Says unauthorized`.
- **Rule 11:**
  - One `backoff {until, delay}` per thread instance, read only by `clock.1m`.
  - `retry_after_ms` is capped at 5 min; with none, the wait is 1 s doubling to 60 s; it resets when a clock run succeeds.
  - Panel tools, trades, cancels and `clock.5s` store flushes never wait.
  - `run()` now returns `{view, failure}`, so the clock sees the real `Says`. Panel tools still never throw.
- **build.ts:** a `keepFiberExternal` plugin (`FIBER_MODULES = /^\.\/fiber_wasm(\.js|_bg\.wasm)$/`). The `external` list stays `["agentix:thread"]`, because Bun ignores relative entries there.

## Tries
- **Thread red** (`w3-m4b-red.log`): 16 pass, 9 fail, all for the right reasons (unsigned → 401, old bodies, no backoff).
- **First green:** 23/25. A test gap: the fake Arena lacked cancel, status and statement. Also a real issue: the build flagged `http://arena`. Both fixed, then 25/25.
- **agx-build red** (`w3-m4b-agx-build-red.log`): "Could not resolve". `external` with relative paths still failed, so I switched to the plugin; then 7/7.
- **tsc:** EXIT 2 from a `BufferSource` typing on `sign` and the test's `Parameters<…>[0]`. Fixed, then EXIT 0.

## Evidence (all logs under /tmp/claude-501/)
- `bun test threads/propstream/tests/propstream.test.ts`: 25 pass, 0 fail, 191 expects, EXIT 0 (`w3-m4b-test.log`, `w3-m4b-test-final.log`).
- `bun test host/tests/agx-build.test.ts`: 7 pass, 0 fail, EXIT 0 (`w3-m4b-agx-build.log`).
- `bun host/src/agx/cli.ts build threads/propstream`: EXIT 0, 16.0 KB, 0 blocking. The only flag is the local-dev Arena warning (`w3-m4b-build.log`).
- `packages/modes/node_modules/.bin/tsc --noEmit -p threads/propstream/tsconfig.json`: EXIT 0 (`w3-m4b-tsc.log`). Host tsc: no errors in agx files (`w3-m4b-host-tsc.log`).

## Prove-wrong
1. **Ed25519 in workerd:**
   - Bundled the real `wallet.ts` and ran `authKeyOf` under the repo's workerd (`packages/sandbox/node_modules/.bin/workerd test`, compat 2026-08-01).
   - PKCS#8 import, JWK export, sign, and raw-key verify (as the Arena does) all work. A tampered message fails verification.
   - The workerd public key equals Bun's for the same seed: `fcc139aa…1f58`. PASS, EXIT 0 (`w3-m4b-workerd-ed25519.log`). Files are in the scratchpad `wd-ed25519/`.
2. **Independent derivation:** node:crypto's own PKCS#8 → SPKI gives the identical public key (`w3-m4b-ed25519-independent.log`). So the prefix and the JWK-`x` path are right, not just self-consistent.
3. **Do the backoff tests guard anything?** Mutant with the `backoff.until` gate removed: the 2 Rule-11 tests fail (`w3-m4b-mutant-backoff.log`). Restored and green.
- Also covered by tests:
  - Every signed route passes the server's own `Ed25519Auth` with the derived key.
  - A body tampered after signing gets 401 → `Says unauthorized`.
  - The auth seed and fiber seed are absent from all outputs, the store, and every recorded Arena request.

## For Worker 4 (contract as the thread now sends it)
- `GET /api/arena/status?player=<auth pubkey hex>`: the query is part of the signed path only on signed routes; status is public.
- Signed POST bodies:
  - join `{node_pubkey}`
  - confirm `{round_id, payment_hash}`
  - claim `{invoice}`
  - trade `{action_id, "perp::isolated": {…}}`
  - cancel `{action_id, target}`
  - status `{action_id}`
  - statement: the spec input (`{}` or `{after}`)

## Owed
- Nothing new from this card. The wasm activation in `worker.ts` waits for the Modal build: the build side is now ready.

## Helper
Not called.
