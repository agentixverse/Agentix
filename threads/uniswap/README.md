# Uniswap

Spot swaps across **Base** (`eip155:8453`) and **Arbitrum One** (`eip155:42161`) via Uniswap v3 `SwapRouter02`.

## Capabilities

- **Assets (`assets`)**: Curated Uniswap token list (`https://tokens.uniswap.org`) with synthesized native `ETH`, cached lazily for 24 hours in `env.store`.
- **Instruments (`instruments`)**: Validates same-chain spot pairs on Base and Arbitrum (direct pools + 2-hop via WETH9).
- **Market data (`quote`, `quotes`, `bars`)**: On-chain `QuoterV2` quotes when connected to an orb wallet, plus GeckoTerminal OHLCV bars cached in `env.store`.
- **Statement (`statement`)**: Single `Multicall3.aggregate3` balance snapshot per approved chain.
- **Trading (`trade`, `status`, `cancel`)**: `SwapRouter02.multicall(deadline, [...])` with exact-in/exact-out single-hop and 2-hop routing, native ETH wrap/unwrap, and CAS order tracking.

## Build

```bash
cd threads/uniswap && bun install
cd ../.. && bun run agx build threads/uniswap
```
