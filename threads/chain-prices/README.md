# Chain Prices (DefiLlama)

USD quotes for chain assets (EVM chains and Solana) so Agentix can value holdings across chains. Canonical majors (ETH, USDC, USDT, BTC, ARB, SOL) are priced from Kraken's live top-of-book; everything else comes from DefiLlama's keyless coins API. It moves no money and holds no account.

## What it does with your account

Nothing. This is a data thread: it has no wallet, no deposits, and no orders. It only reads public prices.

## Setup

Nothing to set up. No API key is needed; both Kraken's public ticker and DefiLlama's `coins.llama.fi` prices endpoint are keyless.

## Markets and orders

Tools:

- `quote({ assets: [asset, "fiat:usd"] })` — one USD quote: `{ bid, ask, bid_size, ask_size, as_of, closed }`. Kraken majors return the real book bid/ask (sizes `null`); DefiLlama assets return `bid == ask` (it publishes a single price).
- `quotes({ lists: [[asset, "fiat:usd"], ...] })` — batch quotes: `{ items: [{ assets, quote } | { assets, error }] }`. Kraken majors batch in one call, the rest in one DefiLlama call.

Canonical majors are matched by exact contract address (never by symbol) and priced from Kraken (`ETHUSD`, `USDCUSD`, `USDTUSD`, `XBTUSD`, `ARBUSD`, `SOLUSD`): native ETH on Ethereum/Optimism/Unichain/Base/Arbitrum plus canonical WETH9, USDC on Ethereum/Optimism/Base/Arbitrum/Solana, USDT on Ethereum/Optimism/Arbitrum, cbBTC/WBTC as BTC, Arbitrum ARB, and native SOL.

Supported CAIP-2 networks: `eip155:1` (ethereum), `eip155:10` (optimism), `eip155:130` (unichain), `eip155:177` (hsk), `eip155:8453` (base), `eip155:42161` (arbitrum), `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (solana). Asset ids: `native:eip155:<id>`, `erc20:eip155:<id>:<0xaddr>`, `native:solana:…`, `spl:solana:…:<mint>`. Example: `quote({ assets: ["erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "fiat:usd"] })`.

## Addresses it reaches

- `https://api.kraken.com` — Kraken public ticker (`GET /0/public/Ticker?pair=…`), top-of-book for canonical majors.
- `https://coins.llama.fi` — DefiLlama coins API (`GET /prices/current/<keys>`), fallback and long-tail assets.

## Limits

- Only `fiat:usd` quotes are served; other quote currencies are refused.
- Prices with DefiLlama `confidence < 0.8`, non-positive or missing prices are refused rather than guessed.
- Canonical WETH9 quotes can lag native ETH quotes on DefiLlama; when the WETH quote is older than 45s and the native ETH quote is fresher and within 2%, the fresher native price is used. Kraken majors bypass this entirely (live book, fresh to the second).
- If Kraken errors or omits a pair, that asset falls back to DefiLlama.
- No history, no trading.

## Support

Chain Prices ships with Agentix. Report problems on the Agentix issue tracker.
