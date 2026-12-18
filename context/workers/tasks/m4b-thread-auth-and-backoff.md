# Task Card: `m4b-thread-auth-and-backoff` (owner: Worker 3)

## Objective
Wire deterministic Ed25519 request signing (derived from `fiber_seed` in `env.secrets`), exact Arena contract alignment (`node_pubkey` on join, auth pubkey as `?player=`), Rule-11 `rate_limited` clock backoff, and `fiber_wasm` build externals in `host/src/agx/build.ts`.

## Reference (read-only)
- `/Users/kelvx/Dev/projects/hackathons/agentix/deploy/propstream/server/src/http.ts` (`Ed25519Auth` + `signRequest` lines 17-50: `x-agx-key`, `x-agx-timestamp`, `x-agx-signature` over `${METHOD}\n${pathname + search}\n${timestamp}\n${body}`)
- `/Users/kelvx/Dev/projects/hackathons/agentix/docs/reference/threads/errors.mdx` (Rule 11: clock backoff after `rate_limited`)

## Allowed files (strictly disjoint from Worker 4)
- `threads/propstream/src/`
- `threads/propstream/tests/propstream.test.ts` (keep `boot.capnp` and `boot.mjs` untouched)
- `host/src/agx/build.ts` (add `"./fiber_wasm.js"` and `"./fiber_wasm_bg.wasm"` to `external` list)
- `host/tests/agx-build.test.ts` (add test proving a worker importing `./fiber_wasm.js` + `./fiber_wasm_bg.wasm` builds cleanly with them kept external)
- Notes: `context/workers/notes/m4b-thread-auth-and-backoff.md`
- **Do NOT touch** `deploy/propstream/server/`, `packages/`, `app/`, `package.json`, or `bun.lock`.

## Milestones

- [x] **M1: Deterministic Ed25519 auth from `fiber_seed`, join `node_pubkey`, Rule-11 backoff, and `agx build` externals (STOP)**
  - **Deterministic Ed25519 auth keypair (`src/wallet.ts`):**
    - Derive 32-byte auth seed as `SHA-256(fiber_seed || "propstream:auth")`.
    - Wrap in standard RFC 8410 Ed25519 PKCS#8 prefix (`302e020100300506032b657004220420` + 32-byte seed) and import via `crypto.subtle.importKey("pkcs8", ..., { name: "Ed25519" }, true, ["sign"])` (verify WebCrypto works in BOTH Bun AND this repo's `workerd` — if `workerd` requires exporting SPKI/JWK to get raw 32-byte public key, derive raw 32-byte pubkey from `exportKey("jwk")` `x` base64url decode so it works identically in Bun and `workerd`!).
    - Verify the private auth key / seed NEVER appears in any tool output, store, or trade report.
  - **Signed Arena requests (`src/arena-client.ts` & `src/worker.ts`):**
    - Sign all authenticated routes (`/api/rounds/join`, `/api/rounds/confirm`, `/api/claim`, `/api/trade`, `/api/cancel`, `/api/status`, `/api/statement`) with `x-agx-key`, `x-agx-timestamp`, `x-agx-signature` matching `http.ts:17-50` (`${METHOD}\n${pathname + search}\n${timestamp}\n${body}`).
    - Pass `{ node_pubkey: fiberPubkey }` in `POST /api/rounds/join` body (and `?player=${authPubkeyHex}` on `GET /api/arena/status`).
    - Verify signature round-trip against the real `Ed25519Auth` verification logic in tests (red test first!).
  - **Rule-11 backoff (`src/worker.ts`):**
    - When `clock.5s` or `clock.1m` gets `Says { kind: "rate_limited", retry_after_ms? }`, back off routine Arena reads on subsequent clock ticks (using `retry_after_ms` capped at 5m, or 1s doubling to 60s, resetting on next success) without blocking panel tools or closes (`errors.mdx` rule 11). Test this with red test first!
  - **`host/src/agx/build.ts` externals:**
    - Add `"./fiber_wasm.js"` and `"./fiber_wasm_bg.wasm"` to `Bun.build` `external` array + add test in `host/tests/agx-build.test.ts`.
  - Run (logged to `/tmp/claude-501/w3-m4b-*.log`):
    - `bun test threads/propstream/tests/propstream.test.ts`
    - `bun test host/tests/agx-build.test.ts`
    - `bun host/src/agx/cli.ts build threads/propstream`
    - `packages/modes/node_modules/.bin/tsc --noEmit -p threads/propstream/tsconfig.json`
  - **Prove yourself wrong** (3 checks in notes, including verifying Ed25519 PKCS#8 import + sign + verify inside `workerd`!), tick M1, and **STOP + report to Manager** (`fcafb40f-8959-4db3-88f4-dce0f45bd5d2`).
