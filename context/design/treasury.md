# The treasury: wallets, engines, and the wallet's contract

2026-12-02. Status: **proposed, reviewed three times.** This note reviews the wallet plan in the Master thread, lists the holes it left open, weighs fixes for each, and records the fix chosen. It has been through three reviews:

| Review | Runs |
|---|---|
| Neon with Opus | 391 to 394 |
| Opus | 395 |
| Neon, then Astra | 396 to 399 |

A fourth review, Neon then Astra then Opus (runs 403 to 405), added H20 and H21 and corrected H1, H3, H6, H9 to H12.

The build steps are 12.3a and 12.3c to 12.3j in `context/build-plan.md`. The decisions they assume are 56 to 64.

## The goal, in one line

On a chain, an agent trades money you own. The door gates every action, kill levels stop it, and the books reconcile. Agentix runs the account but never owns it: you can always take the money out, even if Agentix or a key provider goes away.

## What the reviewed plan got right, and keeps

- One place in the Observatory where you create a wallet and pick its engine. Each orb gets its own account from that wallet.
- **The engine is a plugin**, a module that matches one contract.
  - Openfort is the first engine.
  - ZeroDev must fit the same contract with no change outside `engines/`.
- **A thread receives a standard EIP-1193 provider.** Existing viem or ethers code then works by replacing one line, its local private-key account.
- **Reads go to the host's node. Signing goes through one pipeline:**
  1. check the action;
  2. check the kill switch;
  3. simulate;
  4. compare what it adds and removes with the action;
  5. sign and send;
  6. journal it.
- `eth_sign` and `eth_signTransaction` are refused. Typed data is signed only for types we can decode.
- An archived orb keeps its account and its balance, and can still be swept.
- **The wallet signs and sends,** so what lands is what was simulated, and an ERC-4337 user operation can be sent at all.
- **Code layout:** the core goes in `packages/wallet`, and its routes and migrations are wired into `host-old/src/`. That is the live host: `bun run dev` runs `host-old/src/main.ts`. Phase 10 moves it later.

## Facts checked for this note

Each fact was run or read on 2026-12-02.

| Fact | How it was checked | Result |
|---|---|---|
| HSK Chain answers `eth_simulateV1` with transfer tracing | 1 HSK → USDT through HSKSwap's router `0x56d1…fBf5`, from an empty address funded only inside the simulation | out 1 HSK, in 0.080167 USDT, nothing else touched |
| viem's `simulateCalls({ traceAssetChanges: true })` gives the same answer | viem 2.58.8 (MIT), the same swap | native −1, USDT +0.080152 |
| `eth_simulateV1` runs each call as its own transaction | how the method works, raised in Astra's review | Storage kept for one transaction (EIP-1153) is cleared between calls, so a check that uses it must be simulated as **one** call: the encoded batch itself |
| MetaMask's "Estimated changes" method | `@metamask/transaction-controller` 74.6.0 (MIT), `getBalanceChanges` | It simulates, finds which tokens moved from transfer events, then reads `balanceOf` before and after. It runs on MetaMask's hosted service, for the chains MetaMask chose |
| HSK Chain has the ERC-4337 contracts | `eth_getCode`, on mainnet and testnet | EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` on both. v0.6 on mainnet. No v0.8 |
| HSK Chain accepts EIP-7702 transactions | `eth_estimateGas` with `type: 0x4` | the estimate is returned, `0xb52e` |
| HSK Chain supports storage kept for one transaction (EIP-1153) | `eth_call` running `TSTORE` then `TLOAD`, on mainnet and testnet (Astra) | returns `0x2a` on both |
| What a swap costs on HSK Chain | the receipts of the last four HSKSwap swaps on the HSK/USDT pool (Opus and Astra), and one older transaction (Astra) | the swaps: 112k to 236k gas at about 500 gwei, 0.056 to 0.118 HSK each, with `l1Fee` 0.004% to 0.05% of the total. The older transaction, at a far lower gas price: `l1Fee` 96% of its total. So the share swings with the gas price, and each receipt's own figures are used |
| Openfort's backend account | `@openfort/openfort-node` 0.14.1 (MIT), `index.d.ts` and `index.mjs` | `signTransaction(TransactionSerializable)`, `sign({ hash })` for any hash, `signMessage`, `signTypedData`. **Account creation:** the high-level `createAccount` drops the idempotency key, while the low-level `createBackendWallet(body, options)` sends it as `X-Idempotency-Key`. **Export:** the high-level export decrypts the key inside Node (`decryptExportedPrivateKey`), while the low-level `exportPrivateKey(id, …)` returns it sealed. **Delegation:** `update` asks Openfort's API, for a chain id, to make a "Delegated Account" record, and the API names the delegate (default `CaliburV9`). `sendTransaction` then signs the authorization's hash with `sign({ hash })` and sends through Openfort's transaction intents |
| A known 7702 delegate on HSK Chain | `eth_getCode` at Calibur's address `0x000000009B1D0aF20D8C6d0A44e162d11F9b8f00`, mainnet and testnet | nothing there. Whether Openfort's API serves chain 177, and which delegate it would name, is unproven |
| HSKSwap's router and quoter | their verified ABIs on Blockscout (Astra) | `SwapRouter` has `exactInputSingle` and `exactInput`, with `amountOutMinimum` and `deadline`. `QuoterV2` has `quoteExactInputSingle` |
| The standard wallet methods | `@metamask/api-specs` 0.15.0 (Apache-2.0) | 55 methods, and 6 multichain methods |
| An open router for wallet methods | `@metamask/eth-json-rpc-middleware` 26.0.1 (ISC), `createWalletMiddleware` | Hooks for each signing method, each given the asker's origin. No EIP-5792 methods |
| "Vault" as a word | `docs/reference/glossary.mdx`, the "Retired" table | dropped |
| The thread call times out | `host-old/src/trading/trading.ts`, `callTimeout = deps.callTimeoutMs ?? 10_000` | a `trade` call to a thread has 10 seconds |

## The holes, ranked by how much each threatens the goal

Each hole lists the fixes considered and marks the one chosen.

### H1. A swap's guaranteed minimum can't be left to the thread or to a simulation

**What goes wrong.**
- The simulation shows what a swap returns *now*. What protects you when it lands is the minimum written into the transaction, and the thread writes that. A thread that writes `0` passes the balance check, then gets sandwiched.
- A floor worked out off-chain fails two ways:
  - it reverts valid sells into the native coin, because gas is taken from the balance before the calls run and only the unused part is refunded after;
  - it gets *weaker* if a deposit lands in the same block, which can hide a bad swap.
- `balanceOf` can't read the native coin at all.

**Fixes considered.**
1. Decode each router's calldata for its minimum. This fails on any protocol we haven't written a decoder for.
2. A floor worked out off-chain, checked at the end of the batch. Rejected, for the reasons above.
3. Our own EIP-7702 delegate contract with the check built in. Rejected:
   - a delegate controls the whole address, so a bug loses everything;
   - an address can delegate to only one contract at a time, and Openfort's `update` points it at Openfort's own.
4. **Chosen: a separate check contract, `AgentixCheck`**, that holds no funds and no rights.
   - The batch runs, in order:
     1. `snapshot(token)`;
     2. the thread's calls;
     3. `approve(spender, 0)` for each approval in the batch;
     4. `assertAllowanceZero(token, spender)` for each, since some tokens return `false` instead of reverting, so a reset can silently fail;
     5. `assertMinDelta(token, minDelta)`.
   - **The snapshot:**
     - it lasts one transaction (EIP-1153);
     - it is keyed by account and token, with a separate "set" flag, because zero is a valid balance;
     - it is cleared when read;
     - `token = address(0)` means the native coin;
     - it is taken after gas has been charged, so gas can't make it revert.
   - It works inside any account that runs a batch atomically: an audited 7702 delegate (H21), or ZeroDev's Kernel.
   - The host adds `AgentixCheck`, fixed per chain in the chain list. It is checked separately from the thread's `sign.contracts`, which apply only to the thread's own calls.
   - `minDelta` comes from the door (H17), never from the thread.
5. **A chain orb is only ever created on an account that runs batches atomically.** Plain accounts aren't offered for chain trading, so every swap, closes included, carries the check (decision 59).

**Simulation.** The wallet simulates the encoded batch as **one** call, with the account's code set to its 7702 delegation in the state override when it isn't delegated yet, so the check itself is simulated.

**Built in** 12.3a. The contract is deployed in 12.3g. Decision 59.

### H2. The simulation trusts whichever node answers it

**What goes wrong.** If the thread's node, or a misconfigured one, answers the simulation, the balance check can be faked.

**Chosen.**
- A chain list in the treasury. For each CAIP-2 chain, you pick the nodes, and a health check proves each answers `eth_simulateV1`.
- The wallet simulates and sends only through those nodes. Threads read through the same nodes via their provider, and may still fetch their declared `hosts` for data such as indexers.
- Later: two nodes must agree before a large signature. Noted, not built.

**Built in** 12.3c.

### H3. Approvals don't show as balance changes, and an approval on its own is left open

**What goes wrong.**
- `approve` moves no balance.
- A script that approves in one transaction and swaps in the next leaves the allowance open if the swap never comes.
- A separate reset transaction afterwards can fail under a freeze, an outage or empty gas.

**Fixes considered.**
1. Allow a standalone approval and reset it later. Rejected, for the reasons above.
2. **Chosen:**
   - An approval is signed automatically only *inside* a batch that also spends it: `wallet_sendCalls([approve, swap])`.
   - The approval must be for the exact amount, to a contract in `sign.contracts` (H4).
   - The wallet adds `approve(spender, 0)` and `assertAllowanceZero` to that same batch, before the final balance check (H1).
   - A standalone `approve` transaction is refused, with a message saying to send it in one batch with its swap. That is about three lines changed in a two-transaction viem script.

The wallet reads `Approval`, `ApprovalForAll` and Permit2 approval events in the simulation.

**Built in** 12.3a and 12.3e.

### H4. Nothing says which contracts a thread may call

**Chosen.**
- The manifest declares `sign.contracts`: CAIP-10 addresses on the chains in `sign.chains`.
- They are shown at install, as `hosts` are.
- The wallet refuses any call target or approval spender outside the list.
- A release that changes the list waits for your trust.

**Built in** 12.3f.

### H5. One address is one orb

**Chosen.**
- One network thread per *chain*, for example `hsk-chain`, carrying that chain's exchanges as routes inside it, with their routers in `sign.contracts`.
- One orb, one address. Never shared: reconciliation can't split one balance between two orbs.

**Built in** 12.3d and 12.3g.

### H6. Kills and closes must always be signable

**Chosen.**
- These skip the size limit:
  - a close;
  - a kill's `flatten` sell;
  - a sweep to your own treasury wallet.
- They never skip the link to their action, the simulation, the contract list or the on-chain check.
- "Risk-reducing" is judged from the simulated changes: only the position's coin goes out, and only its quote coin or the native coin comes in.
- **A close's least-out (decision 64):**
  1. It comes from your price source with the slippage rule.
  2. If the source can't price the coin now, the door uses the last price it saw within 15 minutes, with double the slippage.
  3. If there is none, the close is blocked and becomes an issue naming the coin and why. A kill's `flatten` keeps retrying it, as it does when an exchange is down.

  A close never waits for size.

Source: `door.mdx` rule 4; `kill-switch.mdx` rule 6.

**Built in** 12.3j and 12.3a.

### H7. Gas runs out exactly when you need to get out

**Chosen.**
- Each chain orb keeps a gas reserve in the native coin, set when it is created. On HSK Chain the default is 1 HSK, enough for about ten plain swaps at the measured 0.06 to 0.12 HSK each. The default is re-measured on a swap that carries `AgentixCheck` (12.3a's spike), since the check adds gas.
- The door leaves the reserve out of what the orb holds for trading.
- Running low raises an issue to you.
- There is no automatic top-up (decision 60).

**Built in** 12.3d and 12.3j.

### H8. Fees and wrapping in the books

**Chosen.**
- A transaction's fee is `gasUsed × effectiveGasPrice + l1Fee`, read from that transaction's own receipt, or a user operation's `actualGasCost`. The `l1Fee` share swings from under 0.1% to 96% with the gas price, so it is never estimated.
- A reverted transaction still pays, and is journaled.
- Sponsored gas is recorded as zero to the orb, with the sponsor named.
- Wrapping HSK as WHSK is a change of form, valued one to one.
- Reconciliation checks the thread's statement against balances read from the chain list's node.

**Built in** 12.3a and 12.3g.

### H9. Sending twice, and two calls racing one action

**What goes wrong.**
- If the host crashes after the engine accepted a send but before the host recorded it, a retry sends again.
- Two concurrent calls can spend one action's budget twice.

**Chosen.**
1. Before calling the engine, the wallet, in one database transaction:
   - reserves the amount against the action's remaining budget;
   - writes the send intent, keyed by a hash of the action id, the chain and the calls.
2. The engine prepares and signs, and returns a lookup id **before anything leaves**: a transaction's hash from its signed bytes, or a user operation's hash, which can be computed before it is submitted. The wallet stores it.
3. Then the host or the engine submits.
4. On restart, an intent with no outcome is asked about by that stored id. It is never sent again with different calls (`wallet.mdx` rule 4).
5. A send whose id only exists after the vendor accepts it (Openfort's transaction intents) isn't used for automatic signing until a test shows that repeating it with the same key returns the same transaction.
6. One nonce queue per account and chain (wallet rule 2).

**Built in** 12.3a.

### H10. Engines send in two different ways

**What goes wrong.**
- Openfort's own `sendTransaction` covers only Openfort's chains.
- ZeroDev has no transaction bytes or hash before its bundler includes the operation.
- A contract built around `signTransaction` would force ZeroDev to change the pipeline.

**Chosen: one engine contract, always in two steps:** `prepare(calls, check) → { id, payload }`, stored, then `submit(payload)`, then `status(id)`. Who submits is chosen per chain by the engine's description. Both take the list of calls and the check from H1.

| Way to send | Engines | `prepare` returns | Submitted by |
|---|---|---|---|
| `broadcast: "host"` | local, Openfort | signed bytes; the id is the transaction hash | the host, to the chain list's node |
| `broadcast: "engine"` | ZeroDev | a user operation signed with the local owner key; the id is its hash | the engine, to its bundler; looked up by `eth_getUserOperationReceipt` |

The pipeline carries both paths from 12.3a, so 12.3i adds ZeroDev with no change outside `engines/`.

**Built in** 12.3c and 12.3a.

### H11. "You own it" with a remote key

**What goes wrong.** With Openfort, each key sits in Openfort's secure enclave, and every orb's key is separate.

**Chosen.**
- Each engine's description declares `custody` (`local`, `remote-tee` or `remote-mpc`) and `export`. The treasury shows both.
- **Backup covers every key.** Creating the treasury wallet asks for its backup, and so does each new orb.
- **Openfort's export is end-to-end encrypted** to a key the *browser* makes. It uses the low-level `exportPrivateKey(id, …)`, never the high-level helper, which decrypts inside Node. The host passes along a sealed copy it can't read, and no plain key ever appears in an API response. The local engine exports under a passphrase.
- **The same way out for every engine:** "Sweep everything to my address".
- An engine that fails its health check raises an issue on every orb it holds.
- Later: a local recovery key on an EIP-7702 account. Noted, not built.

**Built in** 12.3c, 12.3d and 12.3h.

### H12. A new release would inherit signing

**Chosen.**
- The wallet signs only for a release you trusted, identified by its hash.
- It signs and sends only inside the call the door made to the thread for that action: the binding carries the call's id, and nothing outside that call can sign.
- Reads, and the status of the orb's own batches, are allowed at any time for a trusted release on its orb, so the thread's statements and balance reads keep working.
- A release that changes `sign.contracts` or `sign.chains` waits for your trust.

**Built in** 12.3e.

### H13. Prices for USD limits on chain tokens

**Chosen.** Price with the door's own price source (decision 23). A token it can't price is never treated as zero; the door decides at admission that the action needs you.

**Built in** 12.3j.

### H14. Money between the treasury and an orb

**Chosen.**
- The treasury wallet is not an orb and keeps no books.
- Funding an orb is a deposit on it, and a sweep back is a withdrawal, each named by the transfer's id.
- Only you do this (decision 25).
- The host builds these transfers itself, checked against your allowed addresses, **not** against a thread's `sign.contracts`. A token no thread ever declared can still be swept out.

**Built in** 12.3h.

### H15. Paper sectors and tests must never reach the wallet

**Chosen.** The wallet refuses a request from a paper sector or a test. A paper orb also refuses `transfer` (`tools/transfer.mdx` rule 2), so transfers are tested on real wallets on a local Anvil chain.

**Built in** 12.3a and 12.3h.

### H16. ZeroDev on HSK Chain is unproven

**Chosen.** The ZeroDev engine lists only chains where its bundler answers. 12.3i proves the contract on a chain ZeroDev serves.

**Built in** 12.3i.

### H17. The door, not the thread, sets a chain swap's limits

**What goes wrong.** If the thread reports "the action's minimum", the thread sets its own check. A thread's own quote is no better: an understated quote lowers the minimum.

**Chosen.**
- When it admits an action on a chain orb, the door writes its limits: `{ chain, account, recipient, in_asset, max_in, out_asset, min_out, expiry, exact }`. `exact` is `in` (spend exactly `max_in`) or `out` (a buy sized in the coin bought: get exactly `min_out`, spending at most `max_in`).
- They are priced with **your price source** and a slippage rule, 1% unless you set another (decision 63). Decision 22 uses the same 1% margin.
- The wallet checks the simulation and the on-chain check against these limits only.

**Built in** 12.3j.

### H18. A human can't be waited for in the middle of a call

**What goes wrong.** The door gives a thread's `trade` call 10 seconds (`trading.ts`). If the wallet waited for your approval inside that call, the action would time out into `unknown`.

**Fixes considered.**
1. Save pending approvals and lengthen the timeout. This leaves actions half-sent while you decide.
2. **Chosen: decide "needs you" at the door, at admission, before `sent`.**
   - The door knows the size, whether every token has a price, and your limits.
   - It uses the auto-approve setting the policy already has.
   - The wallet's only answers mid-call are "matches" or "refused".
   - Right before sending, the wallet checks again the kill switch, the action's state and its expiry.

**Built in** 12.3j and 12.3a. Decision 62.

### H19. The treasury wallet needs addresses too

**What goes wrong.** Funding, sweeping and the receive QR code need the treasury wallet's own addresses, and an orb-only table has nowhere to put them.

**Chosen.** One table, `wallet_accounts(id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at, released_at)`:
- `role` is `treasury` or `orb`;
- `orb_id` is empty for the treasury's own accounts.

**Built in** 12.3c.

### H20. Native HSK and wrapped WHSK are traded differently

**What goes wrong.** The router trades WHSK. A swap that promises native HSK but checks the WHSK balance, or the reverse, passes or fails for the wrong reason.

**Chosen.**
- The door's limits name the coin exactly: native HSK is `address(0)`, WHSK is its token address.
- **Paying out native HSK:** `multicall([exactInputSingle(recipient = router), unwrapWETH9(min_out, orb)])`, checked on the native balance.
- **Paying out WHSK:** a plain `exactInputSingle(recipient = orb)`, checked on WHSK.
- **Paying in native HSK:** the router wraps it from the transaction's value.
- 12.3g tests both directions against the real router.

**Built in** 12.3g.

### H21. Which 7702 delegate, on HSK Chain

**What goes wrong.**
- Openfort's own path asks its API for a delegate per chain, and the default is Uniswap's Calibur. Nothing is at Calibur's known address on HSK Chain, and whether Openfort's API serves chain 177 is unproven.
- Writing our own delegate is refused (H1).

**Chosen.**
- 12.3c's spike asks Openfort's API for chain 133 and 177.
- If it names a delegate that is deployed there, the delegate is used.
- If not, an audited delegate (Calibur first) is deployed on HSK Chain by its published deterministic deployment. The wallet signs the authorization itself with `sign({ hash })` and the host sends the type-4 transaction.
- The spike checks the account's code points to **that** delegate, and that one batch passes and one reverts.

**Built in** 12.3c and 12.3a.

## The name of the place: Treasury

| Option | Verdict |
|---|---|
| Vaults | Refused: a retired word in the glossary |
| Keyring | Too narrow: it names keys, but a remote engine holds no key on your machine, and a card has none |
| Wallet | Clashes with "the wallet", the signer |
| Accounts | Clashes with the glossary's "orb: one account where money sits" |
| Capital | A word for money itself, not a place you open |
| Reserve | Clashes with the existing "reserve floor" |
| **Treasury** | **Chosen.** In a firm, the treasury holds the accounts, cards and wallets, and funds the desks. Here the desks are orbs |

- The route is `/observatory/treasury`.
- You create **wallets** there, and later **cards**.
- `treasury_accounts.kind` is `wallet` now and `card` later.
- **The screen:**
  - wallet cards, each showing its engine, custody and export badges, health, total and chains;
  - a wallet's page, with addresses and a receive QR code, its orbs with Fund and Sweep, limits, allowed addresses, and backup;
  - the chain list, with each node's simulation health.

## Decisions this note assumes (56 to 64 in the build plan)

| # | Assumed |
|---|---|
| 56 | The place is the Treasury. "Vault" stays retired |
| 57 | The wallet signs and sends |
| 58 | Keys live in the engine you choose, shown as a badge, and each key is backed up |
| 59 | A chain orb is only created on an account that runs batches atomically (EIP-7702 or ERC-4337), and every swap's batch carries `AgentixCheck`. Plain accounts aren't offered for chain trading |
| 60 | No automatic gas top-up |
| 61 | ZeroDev gets one owner key per orb |
| 62 | "Needs you" is decided by the door at admission, never by the wallet in the middle of a call |
| 63 | The door sets a chain swap's limits from your price source with 1% slippage, unless you set another |
| 64 | A close with no price now uses the door's last price within 15 minutes at double the slippage; with none, it is blocked and becomes an issue, and a kill keeps retrying it |

## Sources

- The reviews: Master thread runs 391 to 405.
- `docs/reference/threads/bindings/wallet.mdx`, `docs/reference/laws/door.mdx` rules 4, 9 and 12, `docs/reference/laws/kill-switch.mdx` rule 6, `docs/reference/threads/tools/transfer.mdx` rule 2, `docs/reference/laws/reconciliation.mdx`, `docs/reference/glossary.mdx`, `host-old/src/trading/trading.ts`.
- npm packages read directly: `@metamask/transaction-controller` 74.6.0, `@metamask/api-specs` 0.15.0, `@metamask/eth-json-rpc-middleware` 26.0.1, `viem` 2.58.8, `@openfort/openfort-node` 0.14.1.
- Runs against `https://mainnet.hsk.xyz` (chain 177) and `https://testnet.hsk.xyz` (chain 133) on 2026-12-02.
