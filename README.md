# Agentix

Local-first automated trading host, strategy studio, and wallet-custodied execution runtime. Strategies run as declarative `agentix: 2` trees inside a deterministic Rust→WASM engine (**Composer**), venue and data plugins (**threads**) run in isolated Cloudflare `workerd` V8 sandboxes, and every live on-chain swap on **Uniswap v3 (Base & Arbitrum)** executes atomically through **EIP-7702 (Uniswap Calibur)** with an on-chain **EIP-1153** post-condition guard and double-entry SQLite ledger reconciliation.

## Architecture

| Area | Path | What it does |
| --- | --- | --- |
| **Web UI** | [`app/`](app) | React 19, Vite, TanStack Router & Query, Tailwind v4, React Flow strategy canvas, LuxAlgo Vela charts, Treasury & Guardrails screens. |
| **Host** | [`host-old/`](host-old) | Bun HTTP/SSE server, single SQLite (`agentix.db`) double-entry ledger & journal, Door risk/limit enforcement, reconciliation watchdogs, `bunqueue` jobs, `workerd` spawner, and wallet signing pipeline. |
| **Composer** | [`packages/composer/`](packages/composer) | Rust → zero-import `composer.wasm` runtime that checks and steps `agentix: 2` strategy trees and CEL expressions deterministically. |
| **Wallet & Guard** | [`packages/wallet/`](packages/wallet) | Pluggable wallet providers (**Local Keychain**, **Openfort**, **ZeroDev Kernel 4337**), EIP-7702 Calibur batching, and [`AgentixCheck.sol`](packages/wallet/contracts/AgentixCheck.sol) (EIP-1153 `tstore`/`tload` min-output & zero-allowance assertions). |
| **Spec & Kernel** | [`packages/spec/`](packages/spec), [`packages/kernel/`](packages/kernel) | Shared JSON schemas / Zod types, money arithmetic, state machines, and canonical hashing. |
| **Threads** | [`threads/`](threads) | Sandboxed `workerd` plugins: `uniswap` (Base & Arbitrum v3 swaps + QuoterV2 + GeckoTerminal bars), `chain-prices` (Kraken + DefiLlama USD quotes), `indicators` (237 TA-Lib tools compiled to WASM), `paper-net`, `binance-testnet`, `hsk-chain`, `truemarkets-uat`. |
| **Templates & Scripts** | [`templates/`](templates), [`scripts/`](scripts) | Starter `agentix: 2` strategies (`sol-pullback.json`), demo seeder, `AgentixCheck` deployer, and local Base fork watcher. |

## Prerequisites

- [Bun](https://bun.sh) (`1.4+`)
- [Foundry](https://book.getfoundry.sh) (`anvil`, `cast`, `forge`) — required for local Base fork demos and fork E2E tests
- [Rust](https://rustup.rs) (`wasm32-unknown-unknown`) — only if rebuilding `packages/composer`

## Quickstart

```bash
bun install
```

Start the host and web app in two terminals:

```bash
# Terminal 1: Agentix host (http://127.0.0.1:4848)
bun run dev:host

# Terminal 2: Web UI (http://localhost:3000)
bun run dev:app
```

### Demoing Uniswap on a Local Base Mainnet Fork ($0 risk)

Run the Base Prague fork watcher in a third terminal alongside `dev:host` and `dev:app`:

```bash
# Terminal 3: Base mainnet Prague Anvil fork + AgentixCheck + auto-funder
bun run dev:base-fork
```

`dev:base-fork` forks Base mainnet (`eip155:8453`) with `--hardfork prague`, deploys `AgentixCheck.sol`, points `eip155:8453` in `.data/agentix.db` to `http://127.0.0.1:8545`, sets `price_source = chain-prices`, and watches `orb_addresses` to auto-fund any Base/Uniswap orb with `5 ETH + 10,000 USDC` (pass `--auto-accept` to skip clicking *Accept balances* in the UI). Pressing `Ctrl+C` stops Anvil and restores Base's RPC to `https://mainnet.base.org`.

### Real Base Mainnet

Deploy `AgentixCheck.sol` once to Base mainnet and record it in `chains.check_contract`:

```bash
bun run scripts/deploy-agentix-check.ts --rpc https://mainnet.base.org --private-key <0x...> --db .data/agentix.db --chain eip155:8453
```

## Common Commands

```bash
# Build & test a thread (manifest, bundle scan, live contract checks)
bun run agx build threads/uniswap
bun run agx test threads/uniswap

# Run unit tests
bun run test
cd app && bun test

# Run the full-stack Base + Arbitrum Prague fork E2E swap & reconciliation test
cd host-old && bun test tests/integration/uniswap-e2e-fork.test.ts
```
