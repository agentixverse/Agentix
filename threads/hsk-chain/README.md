# HSK Chain (`hsk-chain`)

Spot trading thread for **HSK / USDT** on HashKey Chain mainnet (`eip155:177`) via **HSKSwap** (Uniswap v3 fork).

## Capabilities

- **Custody:** `wallet` — signs through `env.wallet` (`evm(env.wallet)`) using EIP-5792 `wallet_sendCalls`.
- **Market data:** reads `slot0()` from the HSKSwap WHSK/USDT 0.3% pool (`0x4ff515761864e7838b0adb8b5b2b8b7a068905dc`) and aggregates OHLCV bars from Blockscout Swap logs (`https://hsk.blockscout.com`).
- **Trading:** market swaps via SwapRouter (`0x56d15cF00b5D853D6eE4CbB1463E6DAD2899fBf5`) using the door's `min_out` and `expiry`:
  - **WHSK / USDT**: atomic `wallet_sendCalls([approve, exactInputSingle])`.
  - **Native HSK out**: atomic `wallet_sendCalls([approve, multicall([exactInputSingle(recipient=router), unwrapWETH9(min_out, orb)])])`.
  - **Native HSK in**: `exactInputSingle` with `value: max_in`.
- **Statement:** reads native HSK, WHSK, and USDT balances from the orb's wallet address.
