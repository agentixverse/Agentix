# A sample strategy, as a tree, run for one bar

This is the take-home check on [the composer](../../../docs/concepts/composer.mdx): one strategy written the way it would be stored, and one bar of it run through the real parts we have. If a claim on that page can't be shown here, it's marked as not shown.

## The strategy, in plain words

Watch 12 coins against USDT on hourly bars. A coin is worth buying when it's above its 50-hour average (its trend) and this hour's volume is above its 20-hour average. Spend about 100 USDT on each, with a stop 2 ATRs under the price. Close it when it falls back under its 50-hour average.

**Hold at most two coins at once, and when there's room, take the strongest first,** strongest meaning the biggest rise over the last 20 hours.

## The strategy, as it's stored

A tree in [unist](https://github.com/syntax-tree/unist)'s shape: every node has a `type` and a `name`, a strategy and a cluster have `children`, and everything else is a field. A field is written one of four ways: a plain value is **fixed**; `{ "formula": "…" }` is **a formula**, in CEL; `{ "range": { min, max, pick, moves } }` is **a range**; `{ "open": true }` is **open**.

```json
{
  "type": "strategy",
  "name": "rotation",
  "interval": "1h",
  "needs": {},
  "values": {
    "budget": { "range": { "min": 50, "max": 150, "pick": "agent", "moves": "larger when most of the coins are trending up" } },
    "stop_atr": 2
  },
  "children": [
    {
      "type": "select",
      "name": "best-two",
      "of": "entry",
      "where": { "formula": "self.wants" },
      "by": { "formula": "close(0) / close(20) - 1" },
      "max": 2,
      "counts": "held"
    },
    {
      "type": "cluster",
      "name": "majors",
      "mode": "spot",
      "lane": "main",
      "lists": [
        ["binance:ETH", "binance:USDT"], ["binance:SOL", "binance:USDT"], ["binance:BNB", "binance:USDT"],
        ["binance:XRP", "binance:USDT"], ["binance:ADA", "binance:USDT"], ["binance:AVAX", "binance:USDT"],
        ["binance:LINK", "binance:USDT"], ["binance:DOT", "binance:USDT"], ["binance:ATOM", "binance:USDT"],
        ["binance:NEAR", "binance:USDT"], ["binance:ARB", "binance:USDT"], ["binance:OP", "binance:USDT"]
      ],
      "children": [
        { "type": "probe", "name": "trend", "code": { "formula": "close(0) > sma(close, 50, 1)" } },
        { "type": "condition", "name": "volume", "code": { "formula": "volume(0) > sma(volume, 20, 1)" } },
        {
          "type": "entry",
          "name": "buy",
          "trade": { "spot": { "side": "buy", "qty": { "formula": "budget / close(0)" }, "order_type": "market" } },
          "stop": { "formula": "close(0) - stop_atr * atr(14)" }
        },
        { "type": "exit", "name": "lost-trend", "when": { "formula": "close(0) < sma(close, 50, 1)" } }
      ]
    }
  ]
}
```

What each node does:

| Node | Type | What it does |
|---|---|---|
| `rotation` | strategy | runs every hour. `budget` is a range from 50 to 150 USDT, which the agent picks at each signal; `stop_atr` is fixed at 2 |
| `best-two` | select | of every `entry` under the strategy, keeps those that want to buy, scores each by its 20-hour change, and lets through as many as fit under 2 held |
| `majors` | cluster | spot, on the lane called `main`, over 12 lists. Every block in it runs once for each coin |
| `trend` | probe | above the 50-hour average |
| `volume` | condition | this hour's volume above the 20-hour average |
| `buy` | entry | a spot buy of `budget / close(0)` coins, at market, with its stop. It has no `when`, so it wants to buy when a probe fired and every condition passes |
| `lost-trend` | exit | closes what's open once the price is back under the 50-hour average |

## Run it

From the repo root, so Bun reads the repo's `.env` and finds Go:

```bash
cd context/samples/rotation && bun install && cd ../../..
bun run context/samples/rotation/run.ts
```

The first run builds `treecel/`, a small Go program, with Go's module cache only (`GOPROXY=off`), so nothing is downloaded.

## What one bar does

This is the real output, unedited:

```text
── 1. Selectors find nodes (unist-util-select) ───────────────────────────
  entry                          → buy
  cluster[name=majors] > exit    → lost-trend
  cluster[mode=spot] probe       → trend
  cluster:has(condition)         → majors
  select[max="2"]                → best-two

── 2. An edit by selector is many patches, applied all or none ───────────
  every entry's stop → [{"op":"replace","path":"/majors/buy/stop","value":{"formula":"close(0) - stop_atr * atr(14)"}}]
  applied 1
  max 3 and max -1 in one edit → refused, nothing changed: /best-two/max: max is a whole number, 0 or more
  best-two's max is still 2

── 3. A formula reads the tree by place (cel-go v0.33.2) ─────────────────
  root.majors.lane                                           = "main"
  root.majors.buy.stop.formula                               = "close(0) - stop_atr * atr(14)"
  root.majors.children.filter(b, b.type == "entry").size()   = 1
  root.majors.lists.size()                                   = 12
  root.children.exists(n, n.type == "select" && n.max == 2)  = true
  parent.lane                                                = "main"

── 4. One bar: every coin, every block (formulas on bars run in our reflex) 
  coin   held  trend  volume  wants  by (20-bar change)  qty (100 USDT)  stop
  ETH    yes   true   true    false      0.0821            0.7433      131.76
  SOL          true   true    true       0.1250            0.6230      156.88
  BNB          false  true    false     -0.0323            1.1598      84.71
  XRP          true   true    true       0.0370            0.8965      109.71
  ADA          false  true    false     -0.0626            1.3687      71.68
  AVAX         true   true    true       0.1099            0.6616      147.72
  LINK         true   true    true       0.0657            0.8176      120.06
  DOT          true   false   false      0.0028            0.9522      103.29
  ATOM         true   true    true       0.0533            0.8639      113.68
  NEAR         true   true    true       0.1624            0.5816      167.57
  ARB          false  true    false     -0.0196            1.0928      90.03
  OP           true   true    true       0.0823            0.7724      126.86

── 5. select best-two: of entry · where self.wants · by close(0)/close(20)-1 · max 2 
  candidates: 1 entry × 12 lists = 12
  where:      SOL, XRP, AVAX, LINK, ATOM, NEAR, OP
  by:         NEAR 0.1624 · SOL 0.1250 · AVAX 0.1099 · OP 0.0823 · LINK 0.0657 · ATOM 0.0533 · XRP 0.0370
  held:       1 (ETH)   room: 2 − 1 = 1

── 6. The door, in that order (made up here: it refuses NEAR) ────────────
  NEAR   refused: below the venue's minimum. The next in line takes its place
  SOL    goes: {"spot":{"assets":["binance:SOL","binance:USDT"],"side":"buy","qty":"0.623037","order_type":"market"}}, stop 156.88
  AVAX   not tried: best-two has no room
  OP     not tried: best-two has no room
  LINK   not tried: best-two has no room
  ATOM   not tried: best-two has no room
  XRP    not tried: best-two has no room

  held after this bar: 2 of 2
```

## What's real, and what's made up

| Part | Real or made up |
|---|---|
| Finding nodes by selector | **real**: `unist-util-select` 5.1.0 |
| Formulas on bars: the probe, condition, exit, `by`, `qty` and `stop` | **real**: our reflex, `cel_wasm`, the module the host runs today |
| Formulas that read the tree: `root.majors.lane`, `parent.children.exists(…)`, `self.wants` | **real**: cel-go v0.33.2, the version the reflex is built from, with `root`, `parent` and `self` declared as maps. The reflex itself doesn't declare them yet: that's M3a |
| Edits by selector, checked and applied all or none | **real**, as a small stand-in for JSON Patch: it does `replace` only |
| Ordering the select, with ties to tree order then list order | **real**, in the host's code |
| The bars | made up, seeded, so every run is the same |
| ETH already held, the agent picking 100 for `budget`, and the door refusing NEAR | made up, to show those paths |
| Live bars from a thread, the scout, the door's own `max` check, journaling | not shown: these are the host's, and need M3a |

## What this showed that the spec didn't say

1. **A selector's value that starts with a digit has to be quoted:** `select[max="2"]`, not `select[max=2]`, or the selector doesn't parse.
2. **Our addresses are by name, and JSON Pointer is by position.** `/majors/buy/stop` names nodes; a JSON Pointer into the stored tree is `/children/1/children/2/stop`. The host turns one into the other before a patch applies, as `pointerOf` does here, so you never write positions.
3. **The reflex has no named values when it evaluates:** they go into a formula when it's checked (`putValues` in `checker.go`). This sample puts them in as text first, to the same effect.
4. **cel-go's `sortBy` isn't stable** (`ext/lists.go:619` uses `sort.Slice`), so ordering stays in the host, where a tie is broken the same way every time.

## What this means for "only 2 out of many"

Twelve coins, one entry. Seven wanted to buy on this bar. The selector named the candidates, a CEL formula said which were in the running and how strong each was, and `max` left room for one, since ETH was held. The strongest, NEAR, was refused by the door, so SOL took its place. No node knows there are 12 coins except the cluster's `lists`, and changing 12 to 500 changes nothing else in the tree.
