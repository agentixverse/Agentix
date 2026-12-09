# Agentix

Local-first automated trading host, strategy studio, and wallet-custodied execution runtime. Strategies run as declarative `agentix: 2` trees inside a deterministic Rust→WASM engine (**Composer**), venue and data plugins (**threads**) run in isolated Cloudflare `workerd` V8 sandboxes, and every live trade executes directly from the orb's wallet with double-entry SQLite ledger reconciliation:

- **Solana Isolated Perpetuals — [Phoenix Eternal](threads/phoenix):** Native `perp::isolated` execution on Solana (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`, up to 25× leverage) with ring-fenced margin per isolated child subaccount, on-chain L2 orderbook & `Trader` PDA decoding, and atomic orb-signed Solana transactions (`solana-pipeline.ts`).
- **EVM Spot Swaps — [Uniswap v3 (Base & Arbitrum)](threads/uniswap):** Atomic swaps through **EIP-7702 (Uniswap Calibur)** with QuoterV2 pricing and CoinMarketCap DEX market data.
- **Concordium Trusted Agents & x402 Commerce — [Concordium Signals](threads/concordium) & [x402 Signal Server](deploy/concordium-x402):** Accountable agent-to-agent trading signals verified against Concordium's Hosted Agent Registry MCP (**CIS-8004** Agent Identity NFT + **CIS-8** cross-chain Base EVM & Solana key bindings), settled via **x402 v2** with **Protocol-10 gas-sponsored transfers** (`0` gas for buyers), and exportable as SHA-256-fingerprinted **EU AI Act Article 12** audit dossiers directly from the thread's bundled UI inside Agentix.

Try the hosted 3-day alpha demo at **[agentixverse.tech](https://agentixverse.tech)** (isolated per-browser KVM sandboxes on Cloudflare Workers + Modal).

## Architecture

| Area | Path | What it does |
| --- | --- | --- |
| **Web UI** | [`app/`](app) | React 19, Vite, TanStack Router & Query, Tailwind v4, React Flow strategy canvas, LuxAlgo Vela charts, `spot` & `perp::isolated` order/ledger views, Treasury & Guardrails screens. |
| **Host** | [`host-old/`](host-old) | Bun HTTP/SSE server, single SQLite (`agentix.db`) double-entry ledger & journal, Door risk/limit enforcement, reconciliation watchdogs, `bunqueue` jobs, `workerd` spawner, and EVM + Solana signing pipelines. |
| **Composer** | [`packages/composer/`](packages/composer) | Rust → zero-import `composer.wasm` runtime that checks and steps `agentix: 2` strategy trees and CEL expressions deterministically. |
| **Wallet & Signing** | [`packages/wallet/`](packages/wallet) | Local encrypted keychain signer (with pluggable provider adapters), **EVM** EIP-7702 Calibur batching ([`pipeline.ts`](packages/wallet/src/pipeline.ts)), and **Solana** Ed25519 / VersionedTransaction signing & simulation ([`solana-pipeline.ts`](packages/wallet/src/solana-pipeline.ts)). |
| **Spec & Kernel** | [`packages/spec/`](packages/spec), [`packages/kernel/`](packages/kernel) | Shared JSON schemas / Zod types (`spot`, `perp::isolated`), money arithmetic, state machines, and canonical hashing. |
| **Threads** | [`threads/`](threads) | Sandboxed `workerd` plugins: `phoenix` (Solana isolated perpetuals via Phoenix Eternal), `uniswap` (Base & Arbitrum v3 swaps + QuoterV2 + CoinMarketCap DEX bars), `concordium` (Concordium badge verification, Protocol-10 gas-sponsored x402 signal buyer, bundled panel UI, EU AI Act Art. 12 audit export), `chain-prices` (Kraken + DefiLlama USD quotes), `indicators` (237 TA-Lib tools compiled to WASM), `paper-net`, `binance-testnet`, `hsk-chain`, `truemarkets-uat`. |
| **Concordium x402 Provider & CLI** | [`deploy/concordium-x402/`](deploy/concordium-x402) | Hosted Concordium-verified Signal Provider Agent (`/.well-known/agent-card.json`, x402 v2 payment gate, Protocol-10 gRPC sponsor facilitator), plus CIS-8/CIS-8004 registration (`register.ts`) and read-only SQLite EU AI Act Art. 12 dossier exporter (`audit-export.ts`). |
| **Demo Provisioner & Deploy** | [`packages/demo-provisioner/`](packages/demo-provisioner), [`deploy/`](deploy) | Pure Web-Standard multi-tenant workspace provisioner (ECDSA P-256 browser-bound auth, SSE proxy, idle auto-pause & 3-day reaper) with Bun/systemd adapters and isolated Cloudflare Workers + D1 ([`deploy/cloudflare/`](deploy/cloudflare)) & Modal KVM ([`deploy/modal/`](deploy/modal)) deployment targets. |
| **Templates & Scripts** | [`templates/`](templates), [`scripts/`](scripts) | Starter `agentix: 2` strategies (`sol-pullback.json`, `concordium-signal-trader.json`), demo seeder, and local Base fork watcher. |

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

### Concordium Trusted Agents & x402 Signals

Install the [`concordium`](threads/concordium) data thread in any sector and open it from the sector sidebar to run its bundled sandboxed UI directly inside Agentix:

1. **Verify Provider Badge (CIS-8004 + CIS-8):** Calls Concordium's Hosted Agent Registry MCP (`/v1/check-badge/{badge}`) to confirm a verified human backs the external signal provider and that its live `/.well-known/agent-card.json` matches the on-chain SHA-256 hash — before spending a single microCCD.
2. **Buy Signal Now (x402 v2 + Protocol-10 Sponsored Tx):** Signs a Concordium V1 sponsored CCD transfer (`0.01 CCD`, `0` gas for the buyer) offline inside the `workerd` sandbox (`@noble/ed25519` + WebCrypto) using a dedicated platform spending wallet isolated from Orb trading funds. The signal provider co-signs as Protocol-10 sponsor, settles on Concordium Testnet, and returns a live market signal that publishes onto `data.concordium.signal` for Composer strategies ([`templates/concordium-signal-trader.json`](templates/concordium-signal-trader.json)).
3. **Export EU AI Act Article 12 Audit Dossier:** Downloads a deterministic, SHA-256-fingerprinted JSON compliance dossier covering the live Concordium badge verdict, x402 payment receipts, and `testnet.ccdscan.io` links with zero secret leakage.

**Live Concordium Testnet Proofs (`ccd:4221332d34e1694168c2a0c0b3fd0f27`):**

- **Live MCP Badge Check (`badge_valid: true`, 14/14 checks):** [`JyP9VveBha7L2FZDbBKMB`](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9VveBha7L2FZDbBKMB?network=testnet)
- **Live Signal Provider & Agent Card:** [`/.well-known/agent-card.json`](https://kelvinpraises--agentix-concordium-x402-signal-server.us-east.modal.run/.well-known/agent-card.json)
- **CIS-8 Base EVM Key Bind (`<12801,0>`):** [`c6ebf217b045...0825499d`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=c6ebf217b045e685302e3c9e128b050f7fa2b42a1805065cdb646ade0825499d)
- **CIS-8 Solana Key Bind (`<12801,0>`):** [`645e36bc6c33...1a942c154`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=645e36bc6c334ea1358090134840747099e5b5359c84fb5d9cbcd771a942c154)
- **CIS-8004 Agent Identity NFT (`<12802,0>`, Token `#2156`):** [`2792a12f966e...6174643fa4`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=2792a12f966ee981c4cfaf3453aef7ad7c1660440b0ca161ed083b6174643fa4)
- **CIS-8004 `setAgentURI` SHA-256 Anchor:** [`51a9d8ef3078...0c1895ebd`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=51a9d8ef3078679cd49cebdb3f4c6eba3e8211a0a64a457c717ecd10c1895ebd)
- **Protocol-10 Gas-Sponsored x402 Signal Settlement (`0.01 CCD`, `0` buyer gas):** [`bf67a150224a...e49dfe4c`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=bf67a150224a4af4d15ce9cfe77f20bd734b61fb5d1dec60e33ad5d2e49dfe4c)

## Common Commands

```bash
# Build & test threads (manifest, bundle scan, contract checks)
bun run agx build threads/concordium && bun run agx test threads/concordium
bun run agx build threads/phoenix && bun run agx test threads/phoenix
bun run agx build threads/uniswap && bun run agx test threads/uniswap

# Run unit tests & typechecks
bun run check
bun run test
cd app && bun test
bun test threads/concordium/tests/
cd deploy/concordium-x402 && bun run check && bun test
bun test packages/demo-provisioner/tests/

# Run end-to-end venue integration tests
cd host-old && bun test tests/integration/phoenix-local-e2e.test.ts
cd host-old && bun test tests/integration/uniswap-e2e-fork.test.ts
```
