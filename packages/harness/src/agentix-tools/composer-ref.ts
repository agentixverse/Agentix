export type ComposerRefTopic =
  | "all"
  | "structure"
  | "nodes"
  | "cel"
  | "rooms"
  | "inputs"
  | "protection"
  | "examples";

const SECTIONS: Record<Exclude<ComposerRefTopic, "all">, string> = {
  structure: [
    "## agentix: 2 Top-Level Strategy Structure",
    "- `agentix`: `2` (required integer literal)",
    "- `name`: lowercase kebab-case identifier (e.g. `bonk-rsi-reversion`)",
    "- `directions`: concise plain-English description of entry, protection, and exit",
    "- `explore`: `\"once\"` or `{ \"every\": \"1h\" }` (cadence for reopening missions after completion)",
    "- `uses`: map of alias -> `{ \"orb\": \"<thread>\" }` or `{ \"thread\": \"<thread>\" }` (e.g. `main: { orb: \"coingecko\" }`, `indicators: { thread: \"indicators\" }`)",
    "- `inputs`: map of parameter names -> `{ schema, by: \"fixed\" | \"deploy\", default }`",
    "- `rooms`: map of room alias -> `{ from, room, assets, last, wake }`",
    "- `tree`: root Composer node (max 500 nodes total, max depth 16, every node `id` unique)",
  ].join("\n"),

  nodes: [
    "## Nine Composer Node Kinds (`tree`)",
    "Every node requires `id` (unique string) and `kind`; optional `title`, `tags`.",
    "1. `line` — sequential group: `{ id, kind: \"line\", state?, each?, children: Node[] }`",
    "2. `all` — parallel join (all children must complete): `{ id, kind: \"all\", state?, each?, children: Node[] }`",
    "3. `race` — parallel race (first child to finish wins, cancels siblings): `{ id, kind: \"race\", state?, each?, children: Node[] }`",
    "4. `if` — conditional branch: `{ id, kind: \"if\", if: \"<CEL>\", then: Node[], else?: Node[] }`",
    "5. `watch` — reactive handler on a room while sibling race runs: `{ id, kind: \"watch\", on: \"<roomAlias>\", if?: \"<CEL>\", children: Node[] }`",
    "6. `wait` — suspend until CEL condition is true: `{ id, kind: \"wait\", if: \"<CEL>\", commit?: true }`",
    "7. `let` — bind immutable local variables: `{ id, kind: \"let\", values: { name: \"<CEL>\" } }`",
    "8. `set` — update mutable `state` variables declared on an enclosing group: `{ id, kind: \"set\", values: { key: \"<CEL>\" } }`",
    "9. `call` — invoke an exchange/thread action: `{ id, kind: \"call\", tool: \"<alias>.<verb>\", input: {...}, as?, try?, deadline?, retries?, commit? }`",
  ].join("\n"),

  cel: [
    "## CEL Expressions & Tool Inputs",
    "- Conditions (`wait.if`, `if.if`, `watch.if`), `let.values`, `set.values`, and `state` initializers are CEL strings.",
    "- Inside `call.input`, wrap dynamic CEL expressions as `{ \"cel\": \"<expr>\" }`.",
    "- Bar series access (most recent bar is index 0): `bars.body[0].close`, `bars.body[0].high`, `bars.body[0].low`.",
    "- Pure indicator calls: `indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': 14})[0]`.",
    "- Multi-input indicators (e.g. ATR): `indicators.atr({'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14})[0]`.",
    "- System clock: `sys.now` (epoch ms). Order state: `stop_ord.state == 'filled'`, `entry.price`, `entry.qty`, `entry.at`, `stop_ord.handle`.",
    "- Mutable group state: `state.<key>` (declared in an enclosing group's `state: { <key>: \"<CEL>\" }`).",
    "- Reserved prefixes (do not shadow): `sys`, `scout`, `user`, `journal`.",
  ].join("\n"),

  rooms: [
    "## Market Data Rooms (`rooms`)",
    "- Subscribe to OHLCV bars via `market.{assets}.bar.<interval>` (supported intervals depend on the orb, e.g. `5m`, `15m`, `1h`, `4h`, `1d`).",
    "- Example:",
    "  `\"bars\": { \"from\": \"main\", \"room\": \"market.{assets}.bar.1h\", \"assets\": [\"pair\"], \"last\": 60, \"wake\": \"each\" }`",
    "- `last` MUST be greater than the maximum indicator lookback + 1 (e.g. `last: 60` for RSI(14), `last: 100` for EMA(50)).",
    "- `wake`: `\"each\"` | `{ \"every\": \"1h\" }` | `{ \"all\": \"1h\" }`.",
  ].join("\n"),

  inputs: [
    "## Strategy Inputs (`inputs`)",
    "- Asset pair input: `{ schema: { type: \"assets\", mode: \"spot\" }, by: \"fixed\", default: [\"spl:bonk\", \"spl:usdc\"] }`",
    "- Numeric/integer inputs: `{ schema: { type: \"number\" | \"integer\", minimum?, maximum?, exclusiveMinimum?, exclusiveMaximum? }, by: \"fixed\" | \"deploy\", default: <value> }`",
    "- Use `by: \"fixed\"` for signal parameters and `by: \"deploy\"` for sizing (`qty`, `base_qty`) and timeouts (`max_hold_ms`).",
  ].join("\n"),

  protection: [
    "## Venue Protection & Exit Cleanup Pattern",
    "- Always protect spot entries with a venue `stop_loss` order immediately after entry (`main.trade` with `spot.type = \"stop_loss\"`, `side = \"sell\"`, `qty = { cel: \"entry.qty\" }`, `trigger_price = { cel: \"stop\" }`, `as: \"stop_ord\"`).",
    "- Race exits: `race` containing `wait` on `stop_ord.state == 'filled'`, take-profit/indicator exit `wait`, and `max_hold_ms` timeout `wait` (plus optional `watch` for trailing `main.amend`).",
    "- Cleanup `if` (`stop_ord.state != 'filled'`): `call` `main.cancel` (`try: true`, `input: { handle: { cel: \"stop_ord.handle\" } }`) followed by `main.close` (`spot: { assets: { cel: \"pair\" }, fraction: 1.0 }`).",
  ].join("\n"),

  examples: [
    "## Minimal Verified `agentix: 2` Example",
    "```json",
    JSON.stringify(
      {
        agentix: 2,
        name: "sol-rsi-dip",
        directions: "Buy 1h SOL/USDC when RSI(14) < 32 with 6% venue stop-loss and 10% take-profit.",
        explore: { every: "1h" },
        uses: { main: { orb: "coingecko" }, indicators: { thread: "indicators" } },
        inputs: {
          pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["spl:sol", "spl:usdc"] },
          rsi_entry: { schema: { type: "number", minimum: 10, maximum: 50 }, by: "fixed", default: 32 },
          stop_pct: { schema: { type: "number", exclusiveMinimum: 0, maximum: 0.5 }, by: "fixed", default: 0.06 },
          tp_pct: { schema: { type: "number", exclusiveMinimum: 0, maximum: 1.0 }, by: "fixed", default: 0.1 },
          qty: { schema: { type: "number", minimum: 0.1 }, by: "deploy", default: 1.0 },
        },
        rooms: {
          bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 60, wake: "each" },
        },
        tree: {
          id: "root",
          kind: "line",
          children: [
            {
              id: "entry_wait",
              kind: "wait",
              if: "indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': 14})[0] < rsi_entry",
            },
            {
              id: "entry_buy",
              kind: "call",
              tags: ["entry"],
              tool: "main.trade",
              deadline: "30s",
              retries: 3,
              input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "qty" } } },
              as: "entry",
            },
            {
              id: "levels",
              kind: "let",
              values: {
                stop: "entry.price * (1.0 - stop_pct)",
                target: "entry.price * (1.0 + tp_pct)",
              },
            },
            {
              id: "place_stop",
              kind: "call",
              tags: ["stop"],
              tool: "main.trade",
              deadline: "30s",
              retries: 3,
              input: {
                spot: {
                  assets: { cel: "pair" },
                  side: "sell",
                  type: "stop_loss",
                  qty: { cel: "entry.qty" },
                  trigger_price: { cel: "stop" },
                },
              },
              as: "stop_ord",
            },
            {
              id: "exits",
              kind: "race",
              children: [
                { id: "stop_filled", kind: "wait", if: "stop_ord.state == 'filled'" },
                { id: "target_hit", kind: "wait", if: "bars.body[0].close >= target" },
              ],
            },
            {
              id: "cleanup",
              kind: "if",
              if: "stop_ord.state != 'filled'",
              then: [
                { id: "cancel_stop", kind: "call", tool: "main.cancel", try: true, input: { handle: { cel: "stop_ord.handle" } } },
                {
                  id: "close_pos",
                  kind: "call",
                  tags: ["exit"],
                  tool: "main.close",
                  deadline: "30s",
                  retries: 3,
                  input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    "```",
  ].join("\n"),
};

export function getComposerReference(topic: ComposerRefTopic = "all"): string {
  if (topic === "all") {
    return [
      SECTIONS.structure,
      SECTIONS.nodes,
      SECTIONS.cel,
      SECTIONS.rooms,
      SECTIONS.inputs,
      SECTIONS.protection,
    ].join("\n\n");
  }
  return SECTIONS[topic];
}
