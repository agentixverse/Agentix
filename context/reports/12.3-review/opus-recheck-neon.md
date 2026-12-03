# 12.3 re-check of Neon's fixes (Opus, 2026-12-03)

## Re-run

| Check | Result | Log |
|---|---|---|
| packages/wallet tests + tsc | 36 pass, clean | opus-recheck-wallet.log |
| Anvil e2e + wallet sandbox (real anvil, prague) | 2 pass, 56 expects | opus-recheck-anvil.log |
| app tsc + all tests | 283 pass, clean | opus-recheck-app.log |
| host tsc | clean | opus-recheck-host-unit.log |
| host unit: sign-handler, limits, transfers, hsk-chain, wallet-binding, migrate | pass | opus-recheck-host-unit.log |
| host unit: rules.test.ts | **3 fail** (was green) | opus-recheck-host-unit.log |
| agx test threads/hsk-chain | 13 pass, 0 fail, 5 not checked | opus-recheck-agx.log |

Codex's claims 1-7 are fixed in substance, except the transfer double-posting half of claim 4.

## Still wrong

1. **One failed broadcast sticks the action forever.** `pipeline.ts`: the intent is stored as `signing` with its tx hash before `eth_sendRawTransaction`. If the send throws (RPC down, underpriced, nonce too low), the intent stays `signing` with its budget held. A retry or a boot recovery finds a `handleId`, reads no receipt, gets `pending`, and marks it `submitted`. Nothing ever re-sends the stored signed bytes or marks it failed. A transaction dropped from the mempool has the same outcome.
   Fix: when there is no receipt, look the tx up (`eth_getTransactionByHash`). If the node doesn't know it and the account's nonce is still at or below the tx's nonce, re-send the stored signed bytes (the same bytes, so it is safe). If the nonce has moved past it, mark it `failed` and release the budget.
2. **A retried transfer posts to the books twice.** `transfers.ts`: a retry with the same `transferId` finds the confirmed intent and returns success, and `fund`/`sweep`/`withdraw` then call `postTransferEntry` again. `books.post` has no uniqueness on `entry`.
   Fix: post only when this call moved the intent into `confirmed`, or make `transfer:<id>` unique in postings.
3. **Transfers post under the typed label, not the asset id.** `money.asset = input.asset`, which is "HSK" or a bare `0x…` address. The thread's statement uses `native:eip155:177` / `erc20:eip155:177:0x…`, so reconciliation sees two different coins.
4. **An engine transfer that times out is marked `failed` while it may still confirm.** `waitForEngineConfirmation` returns `pending`, and the code writes `failed` and throws. It should stay `submitted` for recovery.
5. **Native fills are booked at `min_out`, not at what arrived.** `decodeReceiptFill`: native HSK out (via `unwrapWETH9`) and native HSK in (router wraps it) emit no ERC-20 Transfer to or from the orb. So `received` falls back to `rec.minOut` and `spent` falls back to `amountIn`. Read the WHSK `Withdrawal(router, wad)` / `Deposit(router, wad)` events instead.
6. **Base-quantity buys overspend by the slippage.** The door sets `min_out = desired` and `max_in = expected × (1 + slippage)`. The thread swaps with `exactInputSingle(amountIn = max_in)`, so it always spends the maximum and buys about 1% more than asked. A base-quantity buy needs `exactOutputSingle(amountOut = desired, amountInMaximum = max_in)`, so the limits must say which side is exact.
7. **The fee can be journaled twice.** `getCallsStatus`, the pipeline's own finalize, and boot recovery each read the state, `await` the RPC, then journal if the state moved to terminal. Two calls that overlap both journal. Make it compare-and-set (`UPDATE … WHERE state NOT IN terminal`) and journal only when a row changed.
8. **The house-rules test is red (3).**
   - "confirmed or reverted" is spelled out in `sign-handler.ts` (twice), `transfers.ts` and `pipeline.ts`. Use the machine's set from `lifecycle/machines.ts`.
   - Casts went up from 347 to 348.
   - `Bun.sleep`/`setTimeout` in tests went up from 119 to 121.
9. **The Anvil test hard-codes `/Users/kelvx/.foundry/bin/anvil`.** Use `anvil` from PATH, and skip the test with a stated reason when it is missing.

## Not proven (needs the testnet spike)

- The Openfort path signs the tx and the 7702 authorization through `sign({ data: hash })`. Whether Openfort signs the raw hash or adds an EIP-191 prefix is unverified. Only the local engine ran on Anvil.
- Calibur's `execute(bytes32,bytes)` as a self-call, on HSK. The chain list still has no `delegate_contract` or `check_contract`, so live swaps are refused until 12.3a/12.3g deploy them.
- The QR encoder is hand-written (versions 1-6). It is tested against the ISO example. The `qrcode` package would be the standard tool.
