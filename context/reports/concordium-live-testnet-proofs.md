# Concordium Trusted Agents Hackathon — Live Testnet Proofs

All transactions and verifications below were executed live on **Concordium Testnet** (`ccd:4221332d34e1694168c2a0c0b3fd0f27`) on **2026-12-09**.

## Live Hosted Services & Identity
- **Signal Provider Agent (x402 + Protocol-10 Sponsor):** `https://kelvinpraises--agentix-concordium-x402-signal-server.us-east.modal.run`
- **Live Agent Card (`/.well-known/agent-card.json`):** `https://kelvinpraises--agentix-concordium-x402-signal-server.us-east.modal.run/.well-known/agent-card.json`
- **Agent Card SHA-256 (pinned on-chain):** `9ca8cdec0e6e03f4da5daad7aaa2f7b048a2f7c4c1c8ae3934a0ad28373a710a`
- **CIS-8004 Token ID:** `#2156` (Contract `<12802,0>`)
- **Verified by Concordium Badge (Base58):** `JyP9VveBha7L2FZDbBKMB`
- **Live MCP Badge Verification (14/14 checks `true`, `badge_valid: true`):** `https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9VveBha7L2FZDbBKMB?network=testnet`

## Testnet Accounts (Public Addresses)
- **Signal Provider / Protocol-10 Sponsor / Merchant:** [`3CzgBZApUfFKxw6DTkNPrF61DTHdCp9ah7K2mdVTh7pybQFVeQ`](https://testnet.ccdscan.io/account/3CzgBZApUfFKxw6DTkNPrF61DTHdCp9ah7K2mdVTh7pybQFVeQ)
- **Demo Agentix x402 Buyer:** [`3TYnVU4Jtdxt9gWSqmZxiG3x8bnc2LckBj9z2ryK6Z5JdUXWX8`](https://testnet.ccdscan.io/account/3TYnVU4Jtdxt9gWSqmZxiG3x8bnc2LckBj9z2ryK6Z5JdUXWX8)

## Verified On-Chain Testnet Transactions (`testnet.ccdscan.io`)

| # | Component | Purpose | Tx Hash / CCDExplorer Link |
|---|---|---|---|
| 1 | **CIS-8 (`<12801,0>`)** | Bind Base EVM (`eip155:8453`) secp256k1 key via EIP-191 `ethereum-personal-sign` | [`c6ebf217b045...0825499d`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=c6ebf217b045e685302e3c9e128b050f7fa2b42a1805065cdb646ade0825499d) |
| 2 | **CIS-8 (`<12801,0>`)** | Bind Solana (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) Ed25519 key via `solana-ed25519` | [`645e36bc6c33...1a942c154`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=645e36bc6c334ea1358090134840747099e5b5359c84fb5d9cbcd771a942c154) |
| 3 | **CIS-8004 (`<12802,0>`)** | Mint canonical Agent Identity NFT (`token_id: 2156`, badge `JyP9VveBha7L2FZDbBKMB`) | [`2792a12f966e...6174643fa4`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=2792a12f966ee981c4cfaf3453aef7ad7c1660440b0ca161ed083b6174643fa4) |
| 4 | **CIS-8004 (`<12802,0>`)** | Anchor `/.well-known/agent-card.json` SHA-256 on-chain via `setAgentURI` | [`51a9d8ef3078...0c1895ebd`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=51a9d8ef3078679cd49cebdb3f4c6eba3e8211a0a64a457c717ecd10c1895ebd) |
| 5 | **x402 v2 + Protocol-10 Sponsored Tx** | Live `0.01 CCD` (`10000` microCCD) signal purchase (`0` gas paid by buyer, sponsored by `3Czg...`, settled in `7.12s` end-to-end) | [`bf67a150224a...e49dfe4c`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=bf67a150224a4af4d15ce9cfe77f20bd734b61fb5d1dec60e33ad5d2e49dfe4c) |
| 6 | **Agentix `workerd` Thread → x402 Protocol-10 E2E** | Live end-to-end purchase executed directly from inside Agentix's sandboxed `threads/concordium` `workerd` runtime via `POST /instances/1/tools/buy_signal` (`ETH long` signal + EU AI Act Art. 12 audit export SHA-256 `8af34537...`) | [`1a9ce0712ee9...cdc05308`](https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=1a9ce0712ee91d671d2181549db2bf621642aecdd0e2f7b9580aebfbcdc05308) |
