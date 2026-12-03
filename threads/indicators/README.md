# Indicators

237 technical indicators from TA-Lib 0.8.3, from RSI and MACD to Bollinger Bands and candlestick patterns. Each is a pure tool: the same bars in give the same numbers out.

## What it does with your account

Nothing. It is a data thread: it makes no orb, moves no money, and reaches no outside address. It only computes.

## Setup

Install it in a sector. Strategies and agents there can then call its tools, such as `indicators.rsi`.

## Using it

A strategy calls a tool with a series, and the answer is a series, newest first, so `rsi[0]` is the latest value:

```json
{ "id": "rsi", "kind": "call", "tool": "indicators.rsi",
  "input": { "real": { "cel": "bars.body.map(b, b.close)" }, "time_period": 14 },
  "as": "rsi" }
```

Tools with several outputs, such as `indicators.macd` or `indicators.bbands`, answer a list of objects: `macd[0].hist` is the latest MACD histogram.

Every tool's input and output are in the "What it can do" tab.

## Limits

- An indicator needs enough bars to warm up. Its first values are missing until then.
- It runs in WebAssembly in a sandbox, so a very long series takes a moment.

## Support

Indicators ships with Agentix. TA-Lib is BSD-licensed. Report problems on the Agentix issue tracker.
