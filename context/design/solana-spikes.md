# 12.3l Solana Spikes: Guard, Signer, First Venue, and Openfort

Written 2026-12-03 from live mainnet-beta reads, local `solana-test-validator` 4.1.1 proofs, and published package type definitions. No production code in `packages/**/src` was modified.

---

## M1 — Spike 1: The Solana Guard (Decision 69)

### Findings
- **Program:** **Lighthouse** (`jac0xb/lighthouse`), deployed on mainnet-beta at **`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`** (`lighthouse-sdk@3.0.0`, `dist/types/generated/programs/lighthouse.d.ts`).
- **Immutable:** **Yes (`Authority: none`).** Verified via `solana program show L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95 --url https://api.mainnet-beta.solana.com` (`context/reports/12.3l-spikes-lighthouse-show.log`):
  ```text
  Program Id: L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95
  Owner: BPFLoaderUpgradeab1e11111111111111111111111
  ProgramData Address: CJ5WEjifs4d77pEA9DpewppByFjHcAkNv3YYSuSoDk7c
  Authority: none
  Last Deployed In Slot: 294179293
  Data Length: 424248 (0x67938) bytes
  ```
- **Audited / Verified:** Open-source (`jac0xb/lighthouse`) with Solana verifiable builds and used in production by major Solana wallets (e.g., Phantom) as their runtime transaction assertion guard.
- **Token balance assertion instruction:** `AssertTokenAccount` (`getAssertTokenAccountInstruction` in `lighthouse-sdk@3.0.0`, `dist/types/generated/instructions/assertTokenAccount.d.ts:14–28`) takes `targetAccount` (the orb's SPL Token / Token-2022 ATA) and asserts `Amount >= value` (`IntegerOperator.GreaterThanOrEqual`). For native SOL, `AssertAccountInfo` (`Lamports >= value`) asserts the orb's lamport balance.

### The Before/After Problem (`min_out` as a rise vs level)
- Lighthouse's `AssertTokenAccount` checks an absolute post-execution level (`amount >= threshold`), not a relative delta (while `AssertAccountDelta` exists, it compares two accounts or a pre-written memory account, which adds an extra writable memory account + write instruction).
- **Host pattern:** Before appending the guard instruction, the host reads the orb's current `out_asset` balance `before` (from simulation's `preTokenBalances` or `getTokenAccountBalance`) and appends `AssertTokenAccount(ata, Amount >= before + min_out)` in the **same atomic transaction**.
- **Race analysis:**
  - If a concurrent inbound transfer arrives *before* our swap lands, `before_actual > before`, so `before_actual + actual_out >= before + min_out` can pass even if `actual_out < min_out` by up to the inbound amount.
  - Because Agentix's per-`(account, network)` serial nonce/send queue ensures only one orb transaction is in flight at a time, our own transactions cannot race each other. For external unsolicited deposits, the worst case is bounded by the unsolicited deposit itself; if strict delta isolation is ever required, Lighthouse's `MemoryWrite` + `AssertAccountDelta` can snapshot `before` inside the same transaction at the cost of one extra instruction.
  - Because the swap and assertion are in **one atomic Solana transaction**, if the assertion fails, the **entire transaction reverts** (no tokens leave the orb; only the base transaction fee is burned).

### Local Proof (`solana-test-validator` 4.1.1)
Cloned `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95` from mainnet-beta (`context/spikes/12.3l/spike1-lighthouse.ts`, logged in `context/reports/12.3l-spikes-m1.log`):
1. **Failing assertion:** Transferred `2,000,000` lamports and appended `AssertAccountInfo(Lamports >= before + 2,500,000)`. Transaction reverted (`Transaction simulation failed`); receiver balance remained **`0`**.
2. **Passing assertion:** Transferred `2,000,000` lamports and appended `AssertAccountInfo(Lamports >= before + 2,000,000)`. Confirmed (`28KsY2mXbwpHj1pjJkV9HbPBkPqb3aBAuorrL1n58VGDLysWyU8DvwuH84UL1CQuJxUo3dYFyE8i5sYH9yp39aCd`); receiver balance became **`2000000`**.

**Decision for 12.3l:** Use **Lighthouse** (`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`) as `chain-types/solana/`'s `guard()`. No custom Solana program needed.

---

## M2 — Spike 3: The Signer `@solana/kit` Takes

### Published Types (`@solana/kit@8.6.0` / `@solana/signers`)
Inspected in `context/spikes/12.3l/node_modules/@solana/signers/dist/types/`:
- `MessagePartialSigner` (`message-partial-signer.d.ts:46`): signs arbitrary byte messages; does not send transactions.
- `TransactionPartialSigner` (`transaction-partial-signer.d.ts:45`): returns signature maps only; expects the caller to broadcast.
- `TransactionModifyingSigner` (`transaction-modifying-signer.d.ts:53`): may modify and sign a transaction, returning the signed transaction for the caller to broadcast.
- **`TransactionSendingSigner`** (`transaction-sending-signer.d.ts:57–60`):
  ```ts
  export type TransactionSendingSigner<TAddress extends string = string> = Readonly<{
      address: Address<TAddress>;
      signAndSendTransactions(
          transactions: readonly (Transaction | (Transaction & TransactionWithLifetime))[],
          config?: TransactionSendingSignerConfig,
      ): Promise<readonly SignatureBytes[]>;
  }>;
  ```

### Recommendation
`solana(env.wallet, network)` returns a **`TransactionSendingSigner`** (confirmed).
- Why: the host keeps the private key, appends the Lighthouse guard instruction (modifying the transaction), runs `simulateTransaction`, verifies `max_in`/`min_out`/rent, signs, and broadcasts itself — returning only the `SignatureBytes[]` to the thread. The thread never receives a raw signed transaction to tamper with or withhold.

### CAIP-27 Request Shape (`env.wallet.request`)
Uses Solana Wallet Standard feature names (`solana:signAndSendTransaction`, `solana:signMessage`) wrapped in CAIP-27 `{ scope, request }`:
```ts
// scope is CAIP-2 Solana genesis hash, e.g. "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" (mainnet-beta)
env.wallet.request({
  scope: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  request: {
    method: "solana:signAndSendTransaction",
    params: [{ transaction: base64CompiledTx, options: { minContextSlot } }],
  },
});
```

---

## M3 — First Solana Venue & Openfort SDK 0.14.1

### First Venue Comparison

| Criterion | Orca Whirlpools (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`) | Raydium CLMM (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`) | Jupiter Aggregator (`JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4`) |
|---|---|---|---|
| **Clonable on local validator** | **Yes** — single program + pool + tick arrays + token vaults (`solana program show` verified in `12.3l-spikes-orca-show.log`) | Yes — program + pool + tick array bitmap + vaults | Hard — routes across many AMMs; requires cloning every hop's program & pools |
| **Build swap with `@solana/kit` without hosted API** | **Yes** — `@orca-so/whirlpools` is built natively on `@solana/kit` and builds swap instructions purely from on-chain pool state | Partial — SDK primarily targets legacy `@solana/web3.js` v1 | **No** — requires Jupiter's hosted Quote/Swap HTTP API |
| **Token flows in `simulateTransaction` pre/postTokenBalances** | **Yes** — standard SPL Token transfers between user ATAs and pool vaults | Yes | Yes |
| **Maintained** | **Yes** — actively deployed (slot `457152296`), official `@solana/kit` SDK | Yes | Yes |

**Recommendation for 12.3l:** **Orca Whirlpools** (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`) is the cleanest first Solana venue: native `@solana/kit` SDK, zero hosted API dependency, deterministic local validator cloning, and standard SPL token balance deltas in `simulateTransaction`.

### Spike 2 — Openfort SDK `0.14.1` (Types Only)
Inspected `packages/wallet/node_modules/@openfort/openfort-node/dist/index.d.ts`:
- `openfort.accounts.solana.backend.create()` (`:12035`) and `openfort.accounts.solana.backend.sendTransaction(...)` (`:12036`, requiring `@solana/kit`, `@solana-program/compute-budget`, `@solana/kora`, `@solana/transaction-confirmation` peer deps, `:12027–12028`).
- `signData(accountId: string, data: string): Promise<string>` (`:12195`) — signs hex-encoded data using the Solana backend wallet.
- `exportAccount(options: ExportSolanaAccountOptions): Promise<string>` (`:12187`).

**Status:** **Open** until a real devnet signature is verified with an Openfort project key. Per the rule, Openfort does **not** declare `solana` in `chainTypes` until a live devnet signature is proven.
