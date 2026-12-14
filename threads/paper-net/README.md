# Paper Network

A practice account with made-up prices. Use it to try a strategy end to end, from the first signal to the last fill, before any real money is involved.

## What it does with your account

It makes a paper account inside Agentix. Orders on it are simulated, and no money is real. It reaches no outside address: everything happens on your machine.

## Setup

Nothing to set up. Create an orb on Paper Network and it is ready. Deposit paper money from the orb's page.

## Markets and orders

| | |
|---|---|
| Instruments | spot |
| Order types | market, limit, stop loss |
| Bars | 1m, 5m, 15m, 1h, 4h, 1d, 1w |
| History | up to 10 years of generated bars |
| Quotes | yes |

## How fills work

Prices are generated, so they move like a market but follow no real one. A market order fills at the next price. A limit or stop order rests until the price reaches it, then fills at that price.

## Limits

- Prices are not real, so a result here says how your strategy behaves, not what it would earn.
- No fees, no slippage beyond the generated price, and no partial fills.

## Support

Paper Network ships with Agentix. Report problems on the Agentix issue tracker.
