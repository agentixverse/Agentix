# Notes: m5a-live-http-e2e (Worker 3)

## Now
M1 done. STOP: reported to the Manager. Nothing running.

## What the test is
`threads/propstream/tests/e2e-live-arena.test.ts`:
- The real Arena: `Arena`, `openDb(":memory:")`, `Ed25519Auth` and `createHandler` from deploy/propstream/server, served on `Bun.serve({ hostname: "127.0.0.1", port: 0 })` and stopped in `afterEach`.
- Three real `createPropstream` instances, each with its own secrets and store. They use the **global fetch** (no `fetch` option passed). Every player request is signed by the thread's seed-derived Ed25519 key and verified by the server's own `Ed25519Auth`.
- The only doubles are the tape (`MockPriceTape`; the test pushes ticks, as the poller would) and Fiber (`MockFiberRpc`, the server's in-memory node).
  - Each thread's `FiberNode` is an adapter onto that same mock.
  - `sendPayment` pays the Arena's invoice from the node's channel, which also debits the balance.
  - `newInvoice` is `issuePlayerInvoice(node pubkey)`.
  - The clock is shared, so the signature timestamps stay inside the server's skew.
- Cool-off has no ticks yet, so the test pushes one before each thread call. Without it the thread correctly says venue_down (tape age is max_stale_ms + 1).

## Flow covered (test 1)
1. **A and B join.** Each makes a signed join, pays the Arena invoice over the shared Fiber, and makes a signed confirm. The view shows in_round, spent 0.6, ready. The DB's `entries` are `{player: the auth pubkey derived from each seed, node_pubkey: the Fiber pubkey}`.
2. **C is held.** Its channel holds 0.1 CKB, under the 0.6 buy-in.
   - The wallet is `paused_insufficient_funds`, nothing is spent, and auto-renew on `clock.1m` still doesn't join.
   - Only 2 Arena invoices ever exist.
   - C's trade returns `{state:"rejected", reason:"not_in_active_round"}` and is never sent.
3. **The round goes active.**
   - A goes long 3x on 10 SOL and B short 3x; both rest, then the next tick fills them.
   - The `status` serve passes the spec `Report` zod schema (filled at 100, long).
   - The `statement` serve passes the spec `Statement` schema, with a long position at leverage 3.
   - The price rises to 110, and A is ranked #1 and qualified.
4. **Settle.** A is owed the pool as claimable; nothing has been received yet.
5. **Pause, then resume.** A brand-new instance with A's same secrets and store wakes:
   - It has the same auth key and auto-claims over HTTP.
   - The node receives exactly the pool (1.2 CKB).
   - The view reads "Won · claimed", +0.6 CKB, #1, claimable 0.
   - A second `arena_status` plus `clock.1m` send nothing more.
6. **B lost.** The view shows "Finished" with state lost, -0.6 CKB, claimable 0, and B's node received nothing.

Test 2 proves the traffic really is on the wire: once the server is stopped, the same thread shows "isn't answering", and `quote` is `Says venue_down`.

## Contract findings
- **None.** Thread and server agreed on every route, body and shape. `src/` is unchanged.

## Evidence (/tmp/claude-501/)
- `bun test threads/propstream/tests/e2e-live-arena.test.ts`: 2 pass, 0 fail, 27 expects, EXIT 0 (`w3-m5a-e2e.log`). It passed on the first run, hence the checks below.
- `bun test threads/propstream/tests/propstream.test.ts`: 25 pass, 0 fail, 191 expects, EXIT 0 (`w3-m5a-propstream.log`).
- `tsc -p threads/propstream/tsconfig.json`: EXIT 0 (`w3-m5a-tsc.log`).
- The e2e file under the thread's settings, via a scratch tsconfig that extends it: EXIT 0 (`w3-m5a-tsc-e2e.log`). The first run gave TS5097, because the spec import had a `.ts` extension; fixed.

## Prove-wrong
1. **Is it really live HTTP?** Test 2: stopping the server turns the same thread's answers into "isn't answering" / venue_down. No fetch is injected anywhere in the file.
2. **Does the signature really get checked end to end?** Mutant: one extra space added to the signed message in `arena-client.ts`. The e2e fails at the first join (`w3-m5a-mutant-sig.log`). The original was restored and is byte-identical (`git diff --no-index` empty).
3. **"Pays once" is measured, not assumed.**
   - `fiber.received[A]` equals exactly the pool after the wake, and is unchanged after a second `arena_status` and a `clock.1m`.
   - `fiber.sendCalls.length` is unchanged after the wake.
   - B and the never-joined C received 0. Only A's and B's buy-in invoices exist.

## Note for the Manager
- `threads/propstream/tsconfig.json` (outside this card) includes only `tests/propstream.test.ts`. If the card's `tsc` command should cover the e2e file too, it needs `"tests/e2e-live-arena.test.ts"` added to `include`. I verified it separately with EXIT 0.

## Helper
Not called.
