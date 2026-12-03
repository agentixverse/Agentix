# replay-v2 — notes (Worker 5)

## S1. Map (read-only)

Sources: `git diff host-old/tests/fixtures/strategies/*.json` (v1 = HEAD, v2 = working tree).
`SL` = studio-level.json, `PN` = parity-news.json, `TE` = tie-engine.json. "v1 :n" = line in `git show HEAD:<file>`; "v2 :n" = line in the working-tree file.

### v1 → v2 mapping table

| v1 | v2 | Example |
|---|---|---|
| `"agentix": 1` | `"agentix": 2` | SL v1 :2 → v2 :2 |
| `explore` | unchanged (`{ "every": d }` or `"once"`, strategy-file.mdx:15) | SL v2 :5 |
| `connections.venue: { trade: "<net>", mode, assets }` | `uses.main: { orb: "<net>" }` + `inputs.pair: { schema: { type: "assets", mode }, by: "fixed", default: [base, quote] }` | SL v1 :20-22 → v2 :8-10, :13-23 |
| `connections.venue.modifiers.out` (tick-snap CEL) | **dropped**; no v2 form in the fixtures | SL v1 :27 → gone |
| `connections.instruments: { value, set_by: "written", is }` | **dropped**; no v2 form in the fixtures | SL v1 :40-57 → gone |
| `connections.<x>: { value: { type, default }, set_by: "open" }` | `inputs.<x>: { schema: { type }, by: "deploy", default }` | SL v1 :34-38 → v2 :25-31 |
| `connections.bars: { room: "market.<net>.{assets}.bar.1m", assets: [[b, q]], last, wake }` | `rooms.bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last, wake }` | SL v1 :10 → v2 :33-41 |
| a data room on a thread | `uses.<h>: { thread: "<name>" }` + `rooms.<r>.from: "<h>"` | PN v2 :12-13, :40 |
| `type: "line"` | `kind: "line"` | SL v1 :65 → v2 :46 |
| `type: "logic", pass: "<cel>"` | `kind: "wait", if: "<cel>"` | SL v1 :70-72 → v2 :51-53 |
| `type: "order", via: "venue", bound: "once", fields: {...}` | `kind: "call", tool: "main.trade", input: { spot: { assets: { cel: "pair" }, ...fields } }`; `bound` dropped | SL v1 :76-80 → v2 :57-66 |
| `ask: { deadline, catch: { retry: N } }` | `deadline`, `retries: N` on the call | SL v1 :87-90 → v2 :63-64 |
| (entry order) | `tags: ["entry"]`, `as: "entry"` | SL v2 :59, :77 |
| `qty: "held"` (stop) | `qty: { cel: "entry.qty" }` | SL v1 :108 → v2 :97 |
| `type: "all"` guard of resting orders | **flattened**: sibling calls with `as: "stop_ord"` / `"target_ord"`, then `kind: "wait", if: "stop_ord.state == 'filled' (or target_ord…)"` | SL v1 :96 → v2 :79-110; TE |

### The inline docs in `host-old/tests/integration/replay.test.ts` (33 + `:1546`)

| # | Line | Builder | v1 extras beyond the table | Tests |
|---|---|---|---|---|
| 1 | 22 | `strategy(trigger)` (via `batchFor`) | attached `stop_loss` in fields, `catch: "up"` | the 3 "replay (R3)" tests; "the host keeps answering…"; "cancelling a replay settles its report"; "an entry refused by policy carries the bare engine reason". It is also the base `file` of every `batchFor` spread that does not override `file`. |
| 2 | 158 | `threeOrderStrategy()` | `catch: "up"` | "buy, stop, exit in sequence…"; "fills carry the batch's recorded mission id" |
| 3 | 209 | inline | `catch: "up"` | "a stop armed mid-bar still fires inside that bar" |
| 4 | 240 | inline | `catch: "up"` | "the second mission's realized does not include the first mission's dust cost" |
| 5 | 330 | inline | `catch: "up"` | "a standalone stop sells only its fitted quantity, not the whole position" |
| 6 | 357 | inline | `catch: "up"` | "a quantity-limited exit leaves the sellable residue open, not dust" |
| 7 | 384 | inline | attached `stop_loss`, `catch: "up"` | "the terminal filled uses the instrument's quantity precision" |
| 8 | 424 | inline | `scout: { channel: "scout" }` | "unmatched labels journal and scout asks apart" |
| 9 | 442 | inline | attached `stop_loss` | "an entry placed at T0+60s fills at T0+60s, like priced()" |
| 10 | 463 | inline | — | "a stop armed mid-bar fires inside its containing bar, at the bar's close" |
| 11 | 497 | inline | `sma: { function, when, deadline, input }` gather; attached `stop_loss` | "a gather that returns a buy commit produces fills" |
| 12 | 528 | `zeroQty` | — | "a stop larger than the position is refused at admission…; a zero-quantity stop is never answered done" |
| 13 | 547 | `oversized` | — | (same test as #12) |
| 14 | 568 | inline | — | "the mission alias is resolved by the ask's mission" |
| 15 | 602 | inline | — | "a stop armed in the final bar fires at its close" |
| 16 | 629 | inline | — | "a bar's volume cap is not replenished by a second fillAt on the same bar" |
| 17 | 665 | inline | `scout: { channel }` | "same-timestamp scout rows are replayed in journal seq order across different causes" |
| 18 | 716 | inline | `all` of two lines, attached `stop_loss`, `on_pass` | "a stop from mission 8 is refused when mission 7 is the one holding" |
| 19 | 754 | inline | — | "an off-lot standalone stop is refused, not floored" |
| 20 | 779 | inline | attached `stop_loss` | "an attached stop cannot sell before its entry fills" |
| 21 | 806 | inline | `all`, attached `stop_loss`, `on_pass` | "recorded mission 1's stop is refused when mission 7 holds (no fallback to raw ask.mission)" |
| 22 | 842 | inline | — | "an excess-precision stop quantity is refused, never rounded" |
| 23 | 864 | inline | — | "a standalone stop is refused when allowed.stop is false" |
| 24 | 886 | inline | — | "a second stop is refused when the resting one already reserves the quantity" |
| 25 | 907 | inline | attached `stop_loss` | "an attached trigger off the tick is refused at entry, not rounded" |
| 26 | 928 | inline | attached `stop_loss` | "an attached stop never backdates past the first partial fill" |
| 27 | 952 | `twoStopStrategy(kind, qty, trig)` | `all`, attached `stop_loss`, `on_pass` | "a market sell from mission 1 is refused when mission 7 holds (no openMission shortcut)"; "a branch close from mission 1 naming trade '1' is refused, never guessed (Link boundary)" |
| 28 | 1022 | inline | — | "two valid stops both rest: the remainder is admitted and not dropped" |
| 29 | 1048 | inline | attached `stop_loss` | "an excess-precision market-exit quantity is refused, not thrown" |
| 30 | 1075 | inline | — | "a stop armed after the final bar closed never fires on it (late-visible final bar)" |
| 31 | 1277 | inline | `type: "oco"` with nested `stop_loss` / `take_profit` | "a tie won by an OCO target cancels its own sibling, not the stand-alone stop armed before it" |
| 32 | 1353 | `heldStop(trigger)` | `qty: "held"` | tests in describe '9.4d a resting exit sized "held"…' |
| 33 | 1390 | `tree(exits)` | `"held"` exits | tests in describe '9.4d a "held" exit over a resting stop…' |
| 34 | 1546 | `nativeStrategy("snap-stop")`, then `doc.connections.instruments.is = …` and `t_guard.children[0].fields…` | instruments + modifier | describe "a stop on the tick…": "the stop rests on the tick, rounded up, for what is held, and fires", and the rest of that describe |

All of them also use `catch: "up"` unless the row says otherwise. Every doc uses `bound: "once"`, `via: "venue"` and `explore: "once"`.

### Batches (about 5 each, cheapest first)

- **B1** (the card's S2): #2 :158, #3 :209, #4 :240. Only plain flags.
- **B2:** #5 :330, #6 :357, #10 :463, #12 :528, #13 :547.
- **B3:** #14 :568, #15 :602, #16 :629, #19 :754, #22 :842.
- **B4:** #23 :864, #24 :886, #28 :1022, #30 :1075.
- **B5 (attached stop; needs F2 answered):** #1 :22, #7 :384, #9 :442, #20 :779, #25 :907, #26 :928, #29 :1048.
- **B6 (needs F3/F4/F5 answered):** #18 :716, #21 :806, #27 :952, #31 :1277, #11 :497.
- **B7 (scout; needs F6):** #8 :424, #17 :665.
- **Last (needs F7/F8):** #32 :1353, #33 :1390, #34 :1546, and the pinned-release test (it must reject on `take_profit`).

### Flags: v1 ideas with no fixture-backed v2 form

- **F1 `catch: "up"`.** The fixtures only show `catch: { retry: N }` → `retries: N`. What does `"up"` become? Proposal: leave out `retries` and only carry the deadline. Needs your OK.
- **F2 Attached bracket: `fields.stop_loss: { trigger_price }` on the entry order.** protection.mdx:19/:211 says a "bracket attachment on entry" exists, but neither the fixtures nor the docs give its field shape. Is it `input.spot.stop_loss: { trigger_price }`? This affects 7 + 3 docs, and the tests are *about* attached stops, so flattening them into a separate stop call would change their meaning.
- **F3 `type: "oco"` with nested `stop_loss` / `take_profit`** (:1277). No fixture form. codes.mdx:71 names `oco` as an order type, without a shape.
- **F4 `on_pass: [[selector, "active", false]]`** (:716, :806, :952). No v2 form found in the fixtures or the docs.
- **F5 `type: "all"` with two concurrent `line` children** (:716, :806, :952). The fixtures flattened `all` into sequential calls plus a `wait`, which only works for resting guards. v2 has `groups/all.mdx`. I would use `kind: "all"` as-is. Please confirm.
- **F6 `scout: { channel: "scout" }`.** The docs say `uses.scout: { thread: "scout" }` (agent-channel.mdx:14), but no fixture shows it. Those two tests also build a `surface` keyed by the old room name.
- **F7 `qty: "held"` → `{ cel: "entry.qty" }`.** The fixtures did this, but "held" means the *whole position*, and the 9.4d tests (:1353, :1390) are exactly about "held". `entry.qty` is not the same meaning once there are partial fills or two entries. Is there a v2 `held`?
- **F8 `instruments` and `venue.modifiers.out`** (:1546, the snap-to-tick describe). The v2 fixtures dropped both outright, including snap-stop.json, whose `directions` still say "snapped … by its own modifier". With no v2 form, those tests can't keep their meaning: STOP case per the card.
- **F9 Gather connection `sma: { function: "paper-dex.sma", when, deadline, input }`** (:497). No fixture form. Is it a `call` on `uses.<thread>` with `as: "sma"`? Its `surface.rooms` is also keyed by the old room string.
- **F10 (fixture, not mine).** tie-engine.json's target `qty` changed from `{cel:"1.0"}` to `{cel:"entry.qty"}` in the rewrite. The values happen to be equal there, but it is a meaning change in the fixture. Noting it only.

- S4: "an off-lot standalone stop is refused, not floored" — red: owed to Worker 4 (off-lot floor), replay.ts:1116 passes false (door.mdx rule 4).
