# Wallets in folders: addresses, engines and networks

**The goal.** Any thread that trades on chains, EVM or Solana or later others, gets an address per chain type for its orb, held by the engine you chose, on the networks it needs. Agentix calls one spec'd set of wallet calls and never knows how an engine or a chain works inside.

Written 2026-12-03 from the owner's model (Master thread, runs 445 to 449) and the reviews by Astra and Neon. It replaces the "treasury wallet" shape built in 12.3c and 12.3d. Build steps: 12.3k (the layout, the plug points and routing, on EVM) and 12.3l (Solana as the second chain type).

## 1. The owner's model, five levels

1. **The Treasury: one top-level folder per sector.** Switching sector switches it, like missions. A paper sector has none.
2. **An orb's folder,** for each orb whose network thread uses the wallet.
3. **One address per chain type in the orb's folder, each with the engine you picked for it.** For example: the EVM address held by Openfort, the Solana address held in your keychain.
4. **Each address branches into networks.** On EVM the address is the same on every network: only the chain id and the node change (Ethereum, Base, HSK). Each network has its own gas reserve and balance.
5. **The orb's thread adds a network,** the way a website asks MetaMask with `wallet_addEthereumChain` (EIP-3085) — triggered from the orb/pair picker (`add_network`) or on demand when a trade needs an unapproved chain — and you approve it (Decisions 66 & 78). Approving never overwrites an existing host-configured node.

There is **no funding pot and no root address.** Money arrives at an orb's own address on a network, the way an exchange gives each account a deposit address. It leaves by Withdraw to your own address, or by orb-to-orb inside the sector.

### What this changes from today

| Today (12.3c, 12.3d) | After |
|---|---|
| A "treasury wallet" is an engine connection *and* an account with role `treasury` per chain type, the address Fund draws from (`treasury-service.ts`) | engine connections are a list of installed engines, per sector, with no address or balance. The root account is gone |
| An orb's account comes from the treasury wallet you pick, for the first chain of its thread only (`server.ts`, `signChains[0]`) | an orb gets one address per chain type its thread declares, each with the engine you pick for it |
| `treasury_accounts` and `wallet_allowlist` have no sector | both belong to a sector, checked by the host on every route |
| one gas reserve per account | one gas reserve per network |
| the door takes the thread's first chain and the first account (`resolveOrbChain`, `orbWalletAccountOf`, `LIMIT 1`) | the door takes the trade's network from the instrument, and the address for that network's chain type |
| `env.wallet` speaks EIP-1193 only | `env.wallet` takes a network with each request (CAIP-27's shape); `evm(env.wallet, network)` and `solana(env.wallet, network)` give each library what it expects |
| EVM code spread over `transfers.ts`, `pipeline.ts`, `wallet-provider.ts`, `chain-limits.ts` | one module per chain type, in `packages/wallet/src/chain-types/` |

## 2. Three plug points, each a spec

The owner's rule: an open end, a spec'd middle, and harmonized calls inside Agentix. Agentix knows each spec, never an engine's SDK or a chain's format.

### A chain type (`chain-types/evm/`, `chain-types/solana/`)

What differs between kinds of chain. Each module implements the same interface and registers under its CAIP-2 namespace (`eip155`, `solana`):

| Call | EVM | Solana |
|---|---|---|
| `parseAddress`, `formatAddress` | hex, checksummed | base58, never re-cased |
| `assetOf(name)` (the token for an asset name) | `native:<network>` is address(0), `erc20:<network>:<address>` | `native:<network>` is SOL, `spl:<network>:<mint>` |
| `buildTransfer` | native or ERC-20 transfer | SOL or SPL transfer, creating the receiver's token account when needed |
| `estimateFee` | gas price, `l1Fee` | compute units and priority fee |
| `guard(payload, limits)` | wraps with `AgentixCheck` | appends the assertion instruction (spike 1) |
| `simulate`, `verify` | `eth_simulateV1`, flows within `max_in`, at least `min_out` | `simulateTransaction`, token balance changes, rent counted |
| `submit`, `status`, `resend` | raw transaction, receipt, the same signed bytes | send, confirm, re-send while the blockhash is valid |
| `provider(network)` | the EIP-1193 object viem wraps | a signer `@solana/kit` takes (spike 3) |
| `checkNetwork(params)` | EIP-3085's fields | a cluster's name, node and genesis hash |

### An engine (`engines/`)

Where keys live. An engine never builds a transaction; it signs the payload its chain type built.

- **It says what it can hold, per chain type:** `chainTypes: { eip155: { accounts: ["eip7702"] }, solana: { accounts: ["keypair"] } }`, with custody and export as today.
- **`covers(chainType, network)` is asked of the connected engine at run time,** not read from a static list. ZeroDev's networks live in the connection's settings and depend on a bundler being there.
- **`createAddress(chainType, idempotencyKey)`, `sign(chainType, payload)`, and for an engine that sends itself `submit` and `status`.**
- **Everything it declares, it implements.** A conformance test calls each declared capability; Openfort today declares `signMessage`, `signTypedData` and Solana without implementing them.
- **No state shared between connections.** Each connection has its own client. Openfort today calls the SDK's global `configure(...)` before each request, so two connections with different keys can sign under each other's.

### A network (data, not code)

A row in the network list: its CAIP-2 id, chain type, name, node, native coin, explorer, and the chain type's guard settings (for EVM, `AgentixCheck`'s and the 7702 delegate's addresses; for Solana, the assertion program). Added by Agentix, by you, or proposed by a thread and approved by you.

### The harmonized calls, written once in `packages/wallet`

- `createOrbAddress(orb, chainType, engineConnection)`, `addNetwork(address, network, gasReserve)`;
- `send(action)`: check the action → `guard` → `simulate` → `verify` → reserve in `wallet_sends` → engine `sign` → store the signed bytes → `submit` → settle once;
- `transfer(from, to, asset, amount, network)`: ownership, the sector, the withdrawal list, the retry id, and posting to the books **with the gas as a fee leg**;
- `recover()` at boot, per chain type;
- reads: balances per network, and the deposit address and QR code per network.

## 3. How a request finds its key

The thread asks; the host routes; the thread never knows the engine.

1. The thread calls `env.wallet.request({ scope: "eip155:8453", request: { method: "wallet_sendCalls", params } })`, or uses `evm(env.wallet, "eip155:8453")`.
2. The host checks the network is approved for this orb, and that this release may sign on it (`sign.chains`), and refuses with `4100` otherwise, for reads as well as sends.
3. The network gives its chain type, the chain type gives the orb's address (one per chain type, enforced by a unique index), and the address gives its engine connection.
4. The door's action, the chain type's guard and simulation, the engine's signature, the chain type's submit.

## 4. Permutations

Each is a real failure, what happens, and the safe default.

| # | What happens | Answer |
|---|---|---|
| P1 | Two Openfort connections in two sectors sign at the same moment | each connection has its own client; a test runs both at once and checks each signature's account |
| P2 | A thread needs a network the address's engine can't serve (ZeroDev with no bundler on that network) | `covers` says no: the orb can't be made with that engine, and the reason names the engine and the network |
| P3 | A thread proposes a network with a node that lies in simulation | you approve the node you see; the on-chain guard still holds `min_out`, so a lying node can delay or refuse but not cost you the swap's money. A network with no guard deployed refuses swaps (`no_check_contract` today) |
| P4 | A thread asks about a network it was not approved for | `4100`, for reads too |
| P5 | One EVM address; gas only on HSK; a trade on Base | the gas reserve and the "low on gas" issue are per network; the door never trades below the reserve on that network |
| P6 | Sweeping an orb pays gas from the orb | the transfer posts the gas as a fee leg in the same entry, so reconciliation agrees (today it doesn't, and the orb is frozen as `unexplained_money`) |
| P7 | Orb-to-orb across sectors | refused |
| P8 | Making an orb fails after its address was created | every check runs before the engine is called; a failure after it releases the address row |
| P9 | The host restarts with sends pending on two EVM networks and one Solana | recovery is per chain type: EVM re-sends its stored bytes; Solana asks for the signature's status and re-sends while the blockhash is valid, else marks it failed |
| P10 | A first Solana buy of a token creates its token account (about 0.002 SOL of rent) | `verify` counts rent as an allowed outflow, and the SOL reserve covers it |
| P11 | A Solana transaction from a thread carries an extra instruction that drains SOL | simulation shows the outflow beyond `max_in`, refused; the assertion instruction fails it on chain too |
| P12 | You approve a buy of a token that has no price | decision 68 |
| P13 | An engine is down | an issue on every address it holds; reads still work through the network's node; sends are refused until it's back |
| P14 | You switch sector | the Treasury, the picker and the API show and accept only that sector's folders; another sector's id is refused |
| P15 | A kill freezes an orb | nothing signs, on any address or network of that orb |
| P16 | An orb is archived | its folder stays, read-only except Withdraw and orb-to-orb, so money always has a way out (treasury.md H11) |
| P17 | You want two engines for EVM on one orb | not allowed: one address per chain type per orb. Make a second orb |

## 5. Bugs found on 2026-12-03, fixed first in 12.3k

1. Transfers from an orb don't post the gas, so the next reconciliation freezes the orb (P6).
2. Openfort: one shared client (P1); claims Solana, `signMessage` and `signTypedData` without them.
3. Approving a trade on an unpriced token always fails at signing: decision 68.
4. Orb-to-orb doesn't check the sector (P7).
5. A failed orb creation leaves its address behind (P8).
6. The door takes the thread's first chain and the orb's first account, and one gas reserve per account.

## 6. What we don't get for free

| | A new network of a chain type we have | A new chain type |
|---|---|---|
| Address | the same, for plain and 7702 accounts; a 4337 account only where its factory is deployed | a new key type and address format |
| Gas | each network needs its own native coin | its own fee coin and rules (Solana rent) |
| Guard | `AgentixCheck` deployed on each network | its own guard (spike 1) |
| Simulation | the node must answer `eth_simulateV1` | its own call |
| Engine | 4337 needs a bundler there; Openfort needs the network | each engine must support the key type |

## 7. Unknowns, ranked by how much they decide

1. **The Solana guard.** An assertion instruction in the same transaction, checking the orb's token account rose by at least `min_out`: an existing audited, immutable program (Lighthouse is the candidate) or our own small program. Decides 12.3l's guard. Resolve first.
2. **Does Openfort sign Solana transactions?** Its SDK creates SVM backend wallets; signing them is unproven. Decides whether Openfort declares Solana.
3. **The Solana helper's shape:** the signer `@solana/kit` takes. Decides `solana(env.wallet, network)`.
4. **Which Solana venue is first.** Waits on you.

## 8. Existing data

Nothing on mainnet holds money yet (12.3g's trade is owed). The migration moves orb accounts into orb addresses under their orb's sector, makes one engine connection per sector from each treasury wallet those orbs used, and refuses to run while any `treasury` account holds a balance on a known network, so money is never stranded. Paper sectors get no engine connections.
