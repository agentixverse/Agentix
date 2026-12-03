# 12.3 integration review (Opus, 2026-12-03)

## Verdict

Every test and type-check passes, but nothing is connected end to end. In the live host:
- the wallet provider is never constructed, so `env.wallet` answers "not configured";
- the signing pipeline is never called;
- the door's swap limits never reach the thread.

## What passed

| Check | Result |
|---|---|
| `packages/wallet` tests | 30 pass |
| `packages/wallet` type-check | clean |
| host-old wallet tests: sign-contracts, wallet-binding, treasury-host, treasury-transfers, chain-door-limits, hsk-chain | 27 pass |
| app treasury tests | 7 pass |
| host-old and app type-checks | clean |

## Blockers, in the order to fix

1. **The wallet provider isn't wired into the host.**
   - `createWalletProvider` is only called in tests.
   - `deps.walletProvider` is never passed in `host-old/src/composition/host.ts`.
   - So `host-old/src/sandbox/sandboxes.ts:300` answers 4100 "Wallet provider is not configured on this host".
2. **The signing pipeline is never called.** `createSigningPipeline` / `sign()` in `packages/wallet/src/pipeline.ts` has no caller in `host-old/src`. There is no `signHandler` that builds a `SignRequest` from:
   - the action;
   - its stored limits;
   - the chain list's check contract and delegate;
   - the release's `sign.contracts`.

   As a result, nothing applies `AgentixCheck`, the simulation, or the in/out checks.
3. **The door's limits never reach the thread.** `toThread` in `host-old/src/trading/trading.ts` (around line 872) sends `{ action_id, ...a.trade }` with no `limits`. `threads/hsk-chain/logic/worker.js:175` then falls back to `min_out = "0"`.
4. **`outDecimals` is the input coin's decimals.** In `host-old/src/trading/trading.ts:625`, `const outDecimals = inMoney.decimals;`. For an HSK (18) → USDT (6) swap, `min_out` is wrong by 10^12.
5. **"Needs you" has no way out.** At `trading.ts:651-653`, an action that needs you keeps the reason `needs_you:*` and stays `requested`. Nothing reads that reason: there is no route, no screen, no issue, and no approve path. A restart then fails it (door rule 19).
6. **`AgentixCheck` is optional in the pipeline.** In `pipeline.ts` (around line 433), a swap with limits but no `checkContract` is signed with no on-chain minimum and no allowance reset. When there are limits and no check contract, it must refuse.
7. **An action with no limits gets no in/out checks at all** (`pipeline.ts` step 7 is skipped). For a chain orb's trade, no limits must mean refusal.
8. **Closes skip `max_in`.**
   - `pipeline.ts` (around line 486) skips the outflow check when `isRiskReducing`.
   - Around line 544 the budget is unlimited for risk-reducing actions.
   - Treasury.md H6 says closes skip only the *size* limit. Door rule 13 says a close never sends more than its trade holds.
9. **`sign.contracts` names an address with no code.** In `threads/hsk-chain/agx.json`, `eip155:177:0x884509F555B4a8a5968a51C6a871583A7622C94d` has `eth_getCode` = `0x` on mainnet. USDC on HSK Chain is `0x054ed45810DbBAb8B27668922D110669c9D88D0a`.
10. **A made-up receipt.** At `host-old/src/sandbox/wallet-provider.ts` (around lines 368-386), when the sign handler returns a hash and no status, the provider invents a receipt: status 200, a zero block hash, `gasUsed 0x5208`. The thread is told the batch confirmed when it may still be pending. Use status 100 and real receipts from `eth_getTransactionReceipt`.

## Lesser

- **Host transfers bypass the pipeline's safety for sends.** In `host-old/src/wallet/transfers.ts` (around lines 352-410):
  - no stored intent before broadcast, so a crash and retry can send twice;
  - its own `pending` nonce, not the pipeline's per-account queue, so it can collide with a swap;
  - it waits only about 1 second for the receipt (HSK blocks take 2 seconds);
  - the fee and `l1Fee` aren't journaled.
- **A budget is never released.** In `pipeline.ts`, if `engine.prepare` throws, the reserved budget isn't released.
- **The final check runs too early.** In `pipeline.ts`, the kill, state and expiry checks run before the call waits in the nonce queue, not right before signing.
- **A failed user operation isn't journaled,** although it paid gas (`finalizeAndJournal` journals only confirmed or reverted).
- **Unknown typed data is allowed when no list is given.** `allowedTypedDataTypes` is optional in the provider; when it is missing, any typed data is let through.
- **Approvals are only loosely tied to a swap.** "Batch of 2 or more" lets an approve sit beside an unrelated allowed call. The simulation's approval-event check and the added reset mostly cover it.

## Not done (the spikes)

None of these has been run:
- 12.3c: Openfort on chain 133, retry, delegate, export.
- 12.3a: the atomic batch on testnet, simulation with a delegation override, gas measured.
- 12.3g: the router check, `AgentixCheck` deployed, a real trade.
- 12.3i: ZeroDev bundler on chain 177.

The chain list carries no check contract address and no delegate address.
