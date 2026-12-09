# Agentix × Concordium x402 Paid Signal Server & CLI (`deploy/concordium-x402`)

Self-contained Bun + TypeScript package (isolated from root Bun workspaces) providing:

1. **x402 v2 Paid Signal Server + Protocol-10 Sponsor Facilitator** (`src/server.ts`, `src/facilitator.ts`, `src/badge-gate.ts`, `src/signals.ts`)
2. **CIS-8 / CIS-8004 Testnet Registration CLI** (`src/register.ts`)
3. **EU AI Act Article 12 Read-Only Audit Exporter** (`src/audit-export.ts`)
4. **Scale-to-Zero Modal Deployment** (`modal_app.py`)

## Install, Typecheck, Test & Build

```bash
cd deploy/concordium-x402
bun install
bun run check
bun test
bun run build
```

> **Note:** `bun run build` bundles `src/{server,register,audit-export}.ts` into `dist/` with `--external @concordium/rust-bindings --external @grpc/grpc-js` to cleanly strip `@concordium/web-sdk@12.1.0`'s ESM type-only re-exports. Always run the compiled `dist/*.js` entrypoints.

## Run Paid Signal Server Locally

```bash
SPONSOR_WALLET_PATH=/path/to/sponsor.export \
MERCHANT_ACCOUNT=<50-char-concordium-address> \
SIGNAL_PRICE_MICRO_CCD=10000 \
PORT=8080 \
bun run start
```

Optional provider-badge settings (read at startup):
- `AGENT_CARD_PATH` or `AGENT_CARD_JSON`: the agent card, served byte-for-byte at `/.well-known/agent-card.json`. Unset means `404`. If both are set, `AGENT_CARD_JSON` wins. Invalid JSON, or JSON that is not an object, stops the server at startup.
- `PROVIDER_BADGE`: this provider's CIS-8004 badge. It is advertised on `/health` as `providerBadge` and used as the default `badge` for buyers who send none.
- `REQUIRE_BUYER_BADGE`: `true` (or `1`) rejects requests without `X-Agent-Badge` with `403`. The default, `false`, lets badge-less buyers buy signals.

Endpoints:
- `GET /health` — returns `{ ok, network, sponsor, payTo, priceMicroCcd, providerBadge, agentCardUrl }`; `providerBadge` and `agentCardUrl` are `null` until configured.
- `GET /.well-known/agent-card.json` — the configured card (`content-type: application/json`, CORS `*`, `cache-control: public, max-age=60`); `404` JSON when unconfigured.
- `GET /v1/signal?asset=ETH` — requires `X-Agent-Account` (buyer Concordium address). `X-Agent-Badge` (buyer CIS-8004 badge) is verified whenever it is sent (invalid → `403`) and is optional unless `REQUIRE_BUYER_BADGE=true`. Returns `402` with v2 `PAYMENT-REQUIRED` (`feePayer` + `nonce`), and `200` with `PAYMENT-RESPONSE`, live Kraken signal, `badge`, `badge_verified`, `provider_badge`, and a `testnet.ccdscan.io` link after Protocol-10 sponsored settlement.

## Register CIS-8 Keys & CIS-8004 Agent Identity (Testnet)

```bash
# Dry-run with freshly generated demo EVM + Solana keys
bun run dist/register.js --dry-run --generate-demo-keys

# Live Testnet mint + write agent-card.json (before hosting card)
bun run dist/register.js \
  --wallet /path/to/owner.export \
  --agent-uri https://agentixverse.tech/.well-known/agent-card.json \
  --generate-demo-keys \
  --skip-set-uri \
  --out ./agent-card.json

# After hosting agent-card.json, anchor final SHA-256 on-chain & verify badge
bun run dist/register.js \
  --wallet /path/to/owner.export \
  --agent-uri https://agentixverse.tech/.well-known/agent-card.json \
  --token-id <minted-token-id> \
  --out ./agent-card.json
```

## Export EU AI Act Article 12 Compliance Dossier

```bash
bun run dist/audit-export.js \
  --db ../../.data/agentix.db \
  --badge <base58-badge-address> \
  --out ./eu-ai-act-dossier.json
```

## Deploy to Modal (Scale-to-Zero)

1. Create the Modal secret `agentix-concordium-x402-secret` containing `SPONSOR_WALLET_EXPORT` (JSON string of your Testnet sponsor `.export` file), `MERCHANT_ACCOUNT`, and optionally `SIGNAL_PRICE_MICRO_CCD=10000`:
   ```bash
   uvx modal secret create agentix-concordium-x402-secret \
     SPONSOR_WALLET_EXPORT="$(cat /path/to/sponsor.export)" \
     MERCHANT_ACCOUNT="<50-char-concordium-address>" \
     SIGNAL_PRICE_MICRO_CCD="10000"
   ```
2. Deploy:
   ```bash
   uvx modal deploy deploy/concordium-x402/modal_app.py
   ```
