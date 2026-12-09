# Agentix

Local-first automated trading host, strategy studio, and wallet-custodied execution runtime. Strategies run as declarative `agentix: 2` trees inside a deterministic Rust→WASM engine (**Composer**), venue and data plugins (**threads**) run in isolated Cloudflare `workerd` V8 sandboxes, and every live trade executes directly from the orb's wallet with double-entry SQLite ledger reconciliation:

- **Solana Isolated Perpetuals — [Phoenix Eternal](threads/phoenix):** Native `perp::isolated` execution on Solana (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, up to 25× leverage) with ring-fenced margin per isolated child subaccount, on-chain L2 orderbook & `Trader` PDA decoding, and atomic orb-signed Solana transactions (`solana-pipeline.ts`).
- **EVM Spot Swaps — [Uniswap v3 (Base & Arbitrum)](threads/uniswap):** Atomic swaps through **EIP-7702 (Uniswap Calibur)** with QuoterV2 pricing and CoinMarketCap DEX market data.

Try the hosted 3-day alpha demo at **[agentixverse.tech](https://agentixverse.tech)** (isolated per-browser KVM sandboxes on Cloudflare Workers + Modal).

## Architecture

| Area | Path | What it does |
| --- | --- | --- |
| **Web UI** | [`app/`](app) | React 19, Vite, TanStack Router & Query, Tailwind v4, React Flow strategy canvas, LuxAlgo Vela charts, `spot` & `perp::isolated` order/ledger views, Treasury & Guardrails screens. |
| **Host** | [`host-old/`](host-old) | Bun HTTP/SSE server, single SQLite (`agentix.db`) double-entry ledger & journal, Door risk/limit enforcement, reconciliation watchdogs, `bunqueue` jobs, `workerd` spawner, and EVM + Solana signing pipelines. |
| **Composer** | [`packages/composer/`](packages/composer) | Rust → zero-import `composer.wasm` runtime that checks and steps `agentix: 2` strategy trees and CEL expressions deterministically. |
| **Wallet & Signing** | [`packages/wallet/`](packages/wallet) | Local encrypted keychain signer (with pluggable provider adapters), **EVM** EIP-7702 Calibur batching ([`pipeline.ts`](packages/wallet/src/pipeline.ts)), and **Solana** Ed25519 / VersionedTransaction signing & simulation ([`solana-pipeline.ts`](packages/wallet/src/solana-pipeline.ts)). |
| **Spec & Kernel** | [`packages/spec/`](packages/spec), [`packages/kernel/`](packages/kernel) | Shared JSON schemas / Zod types (`spot`, `perp::isolated`), money arithmetic, state machines, and canonical hashing. |
| **Threads** | [`threads/`](threads) | Sandboxed `workerd` plugins: `phoenix` (Solana isolated perpetuals via Phoenix Eternal), `uniswap` (Base & Arbitrum v3 swaps + QuoterV2 + CoinMarketCap DEX bars), `chain-prices` (Kraken + DefiLlama USD quotes), `indicators` (237 TA-Lib tools compiled to WASM), `paper-net`, `binance-testnet`, `hsk-chain`, `truemarkets-uat`. |
| **Demo Provisioner & Deploy** | [`packages/demo-provisioner/`](packages/demo-provisioner), [`deploy/`](deploy) | Pure Web-Standard multi-tenant workspace provisioner (ECDSA P-256 browser-bound auth, SSE proxy, idle auto-pause & 3-day reaper) with Bun/systemd adapters and isolated Cloudflare Workers + D1 ([`deploy/cloudflare/`](deploy/cloudflare)) & Modal KVM ([`deploy/modal/`](deploy/modal)) deployment targets. |
| **Templates & Scripts** | [`templates/`](templates), [`scripts/`](scripts) | Starter `agentix: 2` strategies (`sol-pullback.json`), demo seeder, and local Base fork watcher. |

## Prerequisites

- [Bun](https://bun.sh) (`1.4+`)
- [Foundry](https://book.getfoundry.sh) (`anvil`, `cast`, `forge`) — required for local Base fork demos and EVM fork E2E tests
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

### Trading Solana Perpetuals on Phoenix Eternal

Install the `phoenix` thread inside a live sector, connect a Solana wallet in Treasury (or generate a local Ed25519 wallet), and create a `phoenix` orb. Agentix discovers active `perp` markets directly from Phoenix Eternal's on-chain `GlobalConfiguration` and `PerpAssetMap` PDAs, tracks parent + isolated child subaccount equity, and executes atomic `perp::isolated` opens (register/sync/collateral transfer + market order) and `reduce_only` closes.

### Demoing Uniswap on a Local Base Mainnet Fork ($0 risk)

Run the Base Prague fork watcher in a third terminal alongside `dev:host` and `dev:app`:

```bash
# Terminal 3: Base mainnet Prague Anvil fork + auto-funder
bun run dev:base-fork
```

`dev:base-fork` forks Base mainnet (`eip155:8453`) with `--hardfork prague`, points `eip155:8453` in `.data/agentix.db` to `http://127.0.0.1:8545`, sets `price_source = chain-prices`, and watches `orb_addresses` to auto-fund any Base/Uniswap orb with `5 ETH + 10,000 USDC` (pass `--auto-accept` to skip clicking *Accept balances* in the UI). Pressing `Ctrl+C` stops Anvil and restores Base's RPC to `https://mainnet.base.org`.

## Common Commands

```bash
# Build & test threads (manifest, bundle scan, contract checks)
bun run agx build threads/phoenix && bun run agx test threads/phoenix
bun run agx build threads/uniswap && bun run agx test threads/uniswap

# Run unit tests & typechecks
bun run check
bun run test
cd app && bun test
bun test packages/demo-provisioner/tests/

# Run end-to-end venue integration tests
cd host-old && bun test tests/integration/phoenix-local-e2e.test.ts
cd host-old && bun test tests/integration/uniswap-e2e-fork.test.ts
```
