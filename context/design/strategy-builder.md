# The strategy builder: design for the mockup

From the Manager, 2026-11-24, approved by the owner as "a good starting point". This is a mockup to react to, not the real build: fake data, no host calls. Edits come after the owner sees it.

## The owner's rules

- The old strategy screens (probe picker, strategy blocks, compile approval) are gone. This is rebuilt "in the same spirit but 100000000x better" (see memory: old app UI is the base, with the strategy-screens exception).
- **A non-developer never sees JSON.** It's visual first. The JSON editor is a Developer toggle, off by default.
- It's designed backwards from what the user ideally wants: *"I say what I want in plain words. I see exactly what it will do with my money before it does it. I approve once. When it acts, I see why. When I want a change, I say so."*
- An agent never clicks the screen. Every view has an address (a deep link to a block and a tab), so the agent can point the user at it.

## The references (in `context/reports/ui-refs/` in the main checkout; not in git)

| File | What we take |
|---|---|
| `Screenshot_…reader.books.webp`, Trading Hub "Structure Mapping" | The **chart explains itself**: a callout in plain words on each entry, stop, target and skipped signal |
| `original-02548e….webp`, Process Engine | **Cards with one big live number**, an error % and a health bar. Preview / Edit / Debug tabs. A right panel with Activity, Statistics and Chat |
| `original-0870e4…`, `5789db…`, `ea4aee….webp`, CO2 Sankey | **Agent proposals as floating "Insight" cards** (Later / Review). **A funnel** of bars → passed → trades → wins. KPI tiles with sparklines along the bottom |
| `original-2c7044….mp4`, Instrumental Workflows | **Nodes edited in place**: toggles, dropdowns, steppers and a live mini-chart inside each node |
| `original-a42c74….mp4`, Robodog | **Live mode as a map**: missions move like vehicles along the flow; a list on the left with status chips; clicking one opens a panel with actions and a timeline of stops |

## The screen

```text
┌ ← SOL pullback   [Build │ Test │ Live]        Ask the agent ✦   Pause   Kill ⛔ ┐
│ Max loss/trade ≈1.8% · stop on every trade ✓ · needs: all connected ✓        │
├─ MISSIONS ───┬──────────────── THE FLOW (canvas) ──────────────┬─ DETAILS ────┤
│ ● #41 in 1.5 │ [Trend ↑ ]──▶[Dip: RSI<35▾]──▶[Size: scout 0.5–5]│ Stop         │
│   +2.1%      │  close>EMA50   ▁▃▅ live          ↓               │ ──────────── │
│ ○ #40 closed │                    ┌── calm ──▶[Buy full]       │ Sells all I  │
│ ○ #39 skipped│                    └─ wild ──▶[Buy half]        │ hold if SOL  │
│   "RSI 41"   │  ┌─[Stop 2×ATR]──┬─[Target 3×]┬─[48h]┬─[News]┐  │ falls to     │
│              │  │  ⬤ #41 here    │            │      │       │  │ $21.42       │
│              │  └───────────────┴────────────┴──────┴───────┘  │ Activity·Chat│
│              │ ╭ ✦ Insight: widen stop → +18% wins  [Later][Review] ╮        │
├──────────────┴─ CHART: SOL 1h, annotated ─────────────────────┴──────────────┤
│  ▁▂▃▅▆▅▃ ◀ "Dip: RSI 32"  ▲ buy  ─ ─ stop 21.42 ─ ─  ★ target  "skipped: news" │
├─ Win rate 54% ▁▃▅ │ Trades 41 │ Avg P&L +0.9% │ Max drawdown −6% │ Funnel ▸  ┤
└──────────────────────────────────────────────────────────────────────────────┘
```

## The strategy it shows (fake data)

**Buy SOL dips inside an uptrend.** The structure is a line of steps:

1. **Trend:** `close > EMA50`.
2. **Dip:** `RSI14 < 35`. It keeps the low, the ATR and the time.
3. **Size:** the scout picks 0.5–5.
4. **Buy:** an `if` with two branches: calm (ATR/close < 3%) buys full, otherwise it buys half. The buy is `no_return`.
5. **Manage:** an `all` of four exits racing:
   - **stop:** `held`, at low − 2×ATR, resting
   - **target hit:** close ≥ low + 6×ATR, then a market sell
   - **stalled:** after 48 h, a market sell
   - **bad news:** a listen on the news score < −0.5, then you say go, then a market sell

   Each exit's `on_pass` switches the other exits off (`.exits`).

Its sources are bars 1h (room), ema50, rsi14 and atr14 (functions on the indicators thread), news (a data room, `in_test: pass`), size (a scout value), max hold (an open value) and the venue (trade, with a snap-to-tick `out` modifier). The file is the JSONC example the Manager gave the owner. Write it as plain JSON in the mockup's fake data, so the Developer toggle shows the real shape.

## Behaviour to mock

1. **Modes:** Build, Test and Live change what the cards' numbers mean:
   - Build: the formula's value now (true, false or can't say)
   - Test: runs, passes and fills from a replay
   - Live: state badges (idle, listening, waiting, passed, spent, locked, failed, can't say)
2. **Cards** read as sentences with in-place controls:
   - "RSI below [35 ▾]"
   - "Stop [2.0 ×] ATR under the dip's low"
   - "Hold at most [48 h ▾]"

   Changing one updates the chart lines and the details panel.
3. **Groups** draw as frames:
   - a `line` as steps with arrows
   - an `if` as labelled branches
   - an `all` as parallel lanes marked "race"
4. **Click anything** (a card, a source chip or a mission) and the details panel opens:
   - a header: the sentence, number and type
   - tabs: **Details** (fields with "explain" lines), **Reads** (values now), **Affects** (what it switches off or locks), **Activity** (trace), **Chat** (ask the agent about this block)
5. **Chart** (recharts or SVG over fake 1h candles): the entry, stop line, target line and time limit, with callouts in plain words. Dragging the stop line changes the stop card's number.
6. **Insight card:** "Widen stop to 2.5×ATR: +18% win rate in test", with Later and Review. Review shows a before → after diff of the card.
7. **Live:**
   - Mission tokens sit on the cards they're at, and one animates along the flow.
   - The missions list sits on the left with status chips.
   - Clicking a mission gives its trade, P&L, actions (Close, Move stop, Pause) and a timeline of the blocks it passed.
8. **The risk strip** on top and the **KPI tiles** with sparklines along the bottom.
9. **Developer toggle:** the JSON of the selected block, in the details panel, read-only in the mockup.
10. **Every view has an address:** the URL holds the selected block and tab (`?block=stop&tab=reads`).
