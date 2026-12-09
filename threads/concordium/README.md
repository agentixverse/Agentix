# Concordium Signals Data Thread

Verifies the Concordium badge of a signal provider, then buys its trading signals over Concordium x402 v2 (one sponsored CCD transfer per signal). Each purchase checks the provider live on the Concordium Agent Registry before any payment, and a published signal carries that verified badge.

## Platform wallet
- `buyer_account`, `buyer_private_key`: the thread's own spending account and its Ed25519 key. Required to buy. The key never appears in a panel, a tool output, or the audit file.
- `buyer_badge` (optional): the buyer's own CIS-8004 badge, sent as `X-Agent-Badge` only when set.
- `signal_asset` (optional, default `ETH`).
- `provider_badge` (optional): replaces the badge the signal server advertises on `/health`.

## Published room
- `data.concordium.signal`: `{ asset, bias, confidence, price, badge, badge_verified, payment_tx_hash, explorer_url, reason }`. `badge` is the provider's badge, and this thread verified it on Concordium, so `badge_verified` is `true`.

## Tools
- `signal_status`: the panel's view (provider and wallet state, the latest paid signal). Pays nothing.
- `verify_provider`: checks the provider's badge on Concordium now and caches the verdict. Pays nothing.
- `buy_signal`: verifies the provider, buys one signal over x402, and publishes it.
- `export_audit`: the EU AI Act Article 12 Compliance Dossier as `concordium-eu-ai-act-audit.json`, with a `dossier_sha256` anyone can recompute. It lists the live provider verdict, the buyer's public account, and every stored receipt.
- `check_badge`, `verify_key`, `verify_agent_card`: registry checks.
- `latest_signal`: the latest cached signal.

`signal_status`, `verify_provider` and `buy_signal` all return the same flat view-model, which matches every `data-bind`, `data-state` and `data-if` key in `ui/main.html`.

## Panels
- `main` (opens on `signal_status`): verify the provider, buy a signal, platform wallet, export the audit.
- `connect`: the platform wallet setup. Its button asks the app for the credentials form.

## Clock
While the platform wallet is connected, `clock.1m` runs one purchase cycle per minute. Each cycle verifies the provider and pays for a signal.

## Build & Test
```bash
bunx tsc --noEmit                                   # from threads/concordium
bun test threads/concordium/tests/
TMPDIR=/tmp bun run agx build threads/concordium    # scan: 0 flags
TMPDIR=/tmp bun run agx test threads/concordium
```
