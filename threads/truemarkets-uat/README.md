# True Markets UAT

True Markets spot trading on its UAT (test) environment, with simulated funds. Use it to run a strategy against True Markets' own API before going live there.

## What it does with your account

It reads your True Markets UAT account and places spot orders on it with the EC P-256 API key you give it. The money there is simulated.

## Setup

1. Sign in at uat.truemarkets.co and create an API key.
2. Download its `api-key.json`. It holds the key id and the private key.
3. Create an orb on True Markets UAT and paste the whole file on its Connect screen.

Agentix keeps the key in its secret store. The thread signs requests with it, and nothing reads it back.

## Markets and orders

| | |
|---|---|
| Instruments | spot |
| Order types | market, limit |
| Bars | 1m, 5m, 15m, 1h, 4h, 1d |
| History | 30 days |
| Quotes | yes |
| Statement | balances, fees and totals |

Its balances are listed under `truemarkets:` assets, the ledger where they sit.

## Addresses it reaches

- `https://api.uat.truemarkets.co`, the UAT API
- `https://uat.truemarkets.co`, the UAT site

## Limits

- Only market and limit orders: there are no stop orders at the venue.
- UAT data and balances can be reset by True Markets.

## Support

True Markets UAT ships with Agentix. Report problems on the Agentix issue tracker.
