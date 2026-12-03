# Binance Testnet

Binance Spot on its testnet. The order book and prices are Binance's own testnet market, and the money is fake. Use it to see how a strategy behaves against a real matching engine before trading live.

## What it does with your account

It reads your Binance Spot testnet account and places orders on it with the key you give it. It can't withdraw, and the money there is fake.

## Setup

1. Sign in at testnet.binance.vision with GitHub.
2. Generate an HMAC API key. Copy the key and its secret.
3. Create an orb on Binance Testnet and paste both on its Connect screen.

Agentix keeps the key in its secret store. The thread can use it, but nothing reads it back.

## Markets and orders

| | |
|---|---|
| Instruments | spot |
| Order types | market, limit, stop loss, stop loss limit, take profit, take profit limit, OCO |
| Bars | 1m, 5m, 15m, 1h, 4h, 1d, 1w |
| History | 30 days |
| Quotes and depth | yes |
| Statement | balances, orders and fees |

## Addresses it reaches

- `https://testnet.binance.vision`, the testnet REST API
- `https://stream.testnet.binance.vision`, its live streams

## Limits

- Binance resets the testnet from time to time. Balances and open orders can disappear.
- Testnet liquidity is thin, so fills can be far from what live would give.

## Support

Binance Testnet ships with Agentix. Report problems on the Agentix issue tracker.
