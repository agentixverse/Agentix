# Phoenix Eternal Thread

Agentix thread for isolated perpetual futures on Solana via Phoenix Eternal (`EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih`).

## Capabilities

- **Instruments**: Dynamic on-chain discovery from `GlobalConfiguration` and `PerpAssetMap` PDAs (`perp` markets settled in USDC).
- **Market Data**: Live orderbook top-of-book (`quote`, `quotes`) and L2 depth (`depth`) decoded directly from on-chain `Orderbook` accounts via `env.wallet`.
- **Statement**: Reads parent (`subaccountIndex = 0`) and isolated child (`subaccountIndex = 1..8`) `Trader` PDAs, reporting total equity (`parent + sum(child)`) and open isolated positions.
- **Trade (`perp::isolated`)**: Orb-signed atomic isolated market opens (`RegisterTrader` + `SyncParentToChild` + `ReallocTrader` if needed, `TransferCollateral`, `PlaceMarketOrder`) and `reduce_only` market closes (`PlaceMarketOrder(ReduceOnly)` + `TransferCollateralChildToParent`).

## Build & Test

```bash
bun run agx build threads/phoenix
bun run agx test threads/phoenix
```
