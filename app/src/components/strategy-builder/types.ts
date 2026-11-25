/**
 * Live Strategy Builder domain types and schema-valid tree utilities.
 * Works with any real Agentix strategy JSON matching `packages/spec/schemas/strategy.schema.json`.
 */
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";

export type BuilderMode = "build" | "test" | "live";
export type BuilderTab = "details" | "reads" | "affects" | "activity" | "chat";
export type SpotOrderType = "market" | "limit" | "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit" | "oco";
export type TimeInForce = "gtc" | "ioc" | "fok";

export type BuilderSearch = {
  mode?: BuilderMode;
  block?: string;
  source?: string;
  mission?: number;
  tab?: BuilderTab;
  dev?: boolean;
  deployment?: number;
};

export type BuilderNav = {
  search: BuilderSearch;
  go: (next: Partial<BuilderSearch>) => void;
};

export type StrategyNode = {
  id: string;
  type?: "logic" | "listen" | "order" | "line" | "if" | "all";
  title?: string;
  tags?: string[];
  bound?: string | Record<string, unknown>;
  no_return?: boolean;
  each?: string;
  pass?: string;
  guard?: string;
  on?: string;
  notify?: boolean;
  asks_scout?: string;
  asks_user?: string;
  directions?: string;
  keep?: Record<string, string>;
  via?: string;
  fields?: Record<string, unknown>;
  ask?: { deadline?: string; catch?: unknown };
  on_pass?: [string, string, unknown][];
  expect?: Record<string, unknown>;
  children?: StrategyNode[];
};

export type StrategyConnection = Record<string, unknown>;

export type StrategyDoc = {
  agentix: 1;
  name: string;
  directions?: string;
  explore?: { every: string } | "once";
  connections: Record<string, StrategyConnection>;
  tree: StrategyNode;
};

export type ParsedNode = {
  id: string;
  number: string;
  pointer: string;
  parentId: string | null;
  parentType: string | null;
  isBranch: boolean;
  node: StrategyNode;
};

export const SPOT_ORDER_TYPES: { id: SpotOrderType; label: string; qualifiesStop: boolean; simulated: boolean }[] = [
  { id: "market", label: "Market", qualifiesStop: false, simulated: true },
  { id: "limit", label: "Limit", qualifiesStop: false, simulated: true },
  { id: "stop_loss", label: "Stop loss", qualifiesStop: true, simulated: true },
  { id: "stop_loss_limit", label: "Stop-loss limit", qualifiesStop: false, simulated: false },
  { id: "take_profit", label: "Take profit", qualifiesStop: false, simulated: false },
  { id: "take_profit_limit", label: "Take-profit limit", qualifiesStop: false, simulated: false },
  { id: "oco", label: "OCO (Stop + TP)", qualifiesStop: true, simulated: false },
];

/** Safely parse a template's `file` (JSON string or object) into a `StrategyDoc`. */
export function parseStrategyDoc(raw: unknown, fallbackName = "untitled-strategy"): StrategyDoc {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (obj && typeof obj === "object" && "tree" in obj && "connections" in obj) {
    const rec = obj as Record<string, unknown>;
    return {
      agentix: 1,
      name: typeof rec.name === "string" && rec.name ? rec.name : fallbackName,
      ...(typeof rec.directions === "string" ? { directions: rec.directions } : {}),
      ...(rec.explore ? { explore: rec.explore as StrategyDoc["explore"] } : { explore: { every: "1m" } }),
      connections: (rec.connections as Record<string, StrategyConnection>) ?? {},
      tree: (rec.tree as StrategyNode) ?? { id: "t_root", type: "line", title: "top", children: [] },
    };
  }
  return createStarterStrategy(fallbackName);
}

/** Walk `doc.tree` and compute canonical tree numbers (`1`, `1.2`, `1.3a`, `1.4·1`) and JSON pointers. */
export function walkStrategyTree(root: StrategyNode): ParsedNode[] {
  const out: ParsedNode[] = [];
  const visit = (node: StrategyNode, number: string, pointer: string, parentId: string | null, parentType: string | null, isBranch: boolean) => {
    out.push({ id: node.id || number, number, pointer, parentId, parentType, isBranch, node });
    const kids = node.children ?? [];
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]!;
      const childBranch = node.type === "if";
      const nextNum =
        node.type === "if"
          ? `${number}${String.fromCharCode(97 + i)}`
          : node.type === "all"
            ? `${number}·${i + 1}`
            : `${number}.${i + 1}`;
      visit(child, nextNum, `${pointer}/children/${i}`, node.id || number, node.type ?? null, childBranch);
    }
  };
  visit(root, "1", "/tree", null, null, false);
  return out;
}

/** Immutably update a single node by `id` in `doc.tree`. */
export function updateNodeInDoc(doc: StrategyDoc, nodeId: string, updater: (n: StrategyNode) => StrategyNode): StrategyDoc {
  const mapNode = (n: StrategyNode): StrategyNode => {
    const updated = n.id === nodeId ? updater(n) : n;
    if (!updated.children) return updated;
    let changed = updated !== n;
    const nextChildren = updated.children.map((c) => {
      const nc = mapNode(c);
      if (nc !== c) changed = true;
      return nc;
    });
    return changed ? { ...updated, children: nextChildren } : n;
  };
  return { ...doc, tree: mapNode(doc.tree) };
}

/** Extract the connection kind from a raw connection object. */
export function connectionKind(c: StrategyConnection): "room" | "function" | "value" | "trade" | "channel" | "unknown" {
  if ("room" in c) return "room";
  if ("function" in c) return "function";
  if ("value" in c) return "value";
  if ("trade" in c) return "trade";
  if ("channel" in c) return "channel";
  return "unknown";
}

/** Human-readable one-line summary of any block or group. Plain English by default; raw CEL when `dev` is true. */
export function describeNode(n: StrategyNode, dev = false): string {
  if (n.type === "order") {
    const f = n.fields ?? {};
    const side = String(f.side ?? "buy");
    const type = String(f.type ?? "market");
    const qtyExpr =
      f.qty === "held"
        ? "held"
        : f.quote_qty
          ? "quote spend"
          : typeof f.qty === "object" && f.qty && "cel" in f.qty
            ? String((f.qty as { cel: string }).cel)
            : String(f.qty ?? "");
    const trigExpr =
      typeof f.trigger_price === "object" && f.trigger_price && "cel" in f.trigger_price
        ? String((f.trigger_price as { cel: string }).cel)
        : "";
    if (dev) {
      return `${side.toUpperCase()} ${type.replace(/_/g, " ")} (${qtyExpr || "sized"})${trigExpr ? ` @ ${trigExpr}` : ""}${n.via ? ` via ${n.via}` : ""}`;
    }
    if (type === "stop_loss" || type === "stop_loss_limit") {
      if (/risk_atr|atr/i.test(trigExpr)) return "Protect with stop-loss (2× ATR)";
      return "Protect with resting stop-loss";
    }
    if (type === "oco") return "Protect with OCO stop-loss + take-profit";
    if (type === "take_profit" || type === "take_profit_limit") return "Take profit at target price";
    if (side === "buy") {
      if (/\/\s*2(\.0)?\b/.test(qtyExpr)) return "Buy half position at market";
      return "Buy full position at market";
    }
    if (side === "sell" && qtyExpr === "held") return "Sell entire position at market";
    return `${side === "buy" ? "Buy" : "Sell"} at ${type.replace(/_/g, " ")}`;
  }
  if (n.type === "logic") {
    if (n.asks_scout) {
      if (dev) return `Ask scout for ${n.asks_scout}${n.ask?.deadline ? ` (${n.ask.deadline})` : ""}`;
      return n.asks_scout === "go" ? "Ask AI scout before entering" : `Ask AI scout for ${n.asks_scout}`;
    }
    if (n.asks_user) {
      if (dev) return `Ask user for ${n.asks_user}${n.ask?.deadline ? ` (${n.ask.deadline})` : ""}`;
      return "Ask you to confirm before exiting";
    }
    if (!n.pass) return "Logic check";
    if (dev) return `When ${n.pass}`;
    const p = n.pass;
    if (/close\s*>\s*ema(\d+)/i.test(p)) {
      const m = p.match(/ema(\d+)/i);
      return `Wait until price is above ${m?.[1] ?? "50"}-bar EMA`;
    }
    if (/rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i.test(p)) {
      const m = p.match(/rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i);
      const val = m?.[1]?.replace(/\.0$/, "") ?? "35";
      return `Wait for dip (RSI below ${val})`;
    }
    if (/max_hold_ms/i.test(p)) return "Exit if trade stalls past max hold time";
    if (/\+\s*([0-9.]+)\s*\*\s*risk_atr/i.test(p)) {
      const m = p.match(/\+\s*([0-9.]+)\s*\*\s*risk_atr/i);
      const mult = m?.[1]?.replace(/\.0$/, "") ?? "3";
      return `Take profit at ${mult}× risk target`;
    }
    if (p.trim() === "true") return "Ready immediately";
    return `When ${p}`;
  }
  if (n.type === "listen") {
    if (dev) return `Listen on ${n.on ?? "room"}${n.pass ? ` when ${n.pass}` : ""}${n.notify ? " · notify scout" : ""}`;
    if (n.on === "quotes") return `Watch live quotes for sudden drop${n.notify ? " · alert scout" : ""}`;
    return `Watch ${n.on ?? "live feed"}${n.notify ? " · alert scout" : ""}`;
  }
  if (n.type === "if") return `Choose first matching branch (${n.children?.length ?? 0} branches)`;
  if (n.type === "all") return `Race ${n.children?.length ?? 0} parallel exit lanes`;
  if (n.type === "line") return `Run ${n.children?.length ?? 0} steps in order`;
  if (n.guard) {
    if (dev) return `Branch when ${n.guard}`;
    if (/atr.*<\s*0\.0(\d+)/i.test(n.guard)) {
      const m = n.guard.match(/<\s*0\.0(\d+)/i);
      return `When volatility is calm (< ${m?.[1] ?? "3"}%)`;
    }
    return `Branch when ${n.guard}`;
  }
  return "Fallback branch";
}

/** Find which connection names a node references. */
export function nodeConnections(n: StrategyNode, connKeys: string[]): string[] {
  const refs = new Set<string>();
  if (n.via && connKeys.includes(n.via)) refs.add(n.via);
  if (n.on && connKeys.includes(n.on)) refs.add(n.on);
  if (n.each && connKeys.includes(n.each)) refs.add(n.each);
  if (n.asks_scout && connKeys.includes(n.asks_scout)) refs.add(n.asks_scout);
  const text = JSON.stringify({ pass: n.pass, guard: n.guard, keep: n.keep, fields: n.fields });
  for (const key of connKeys) {
    const re = new RegExp(`\\b${key}\\b`);
    if (re.test(text)) refs.add(key);
  }
  return [...refs];
}

/** Pick the primary trade connection in a strategy file. */
export function primaryTradeConnection(doc: StrategyDoc): { key: string; thread: string; mode: string; assets: string[] } | null {
  for (const [key, c] of Object.entries(doc.connections)) {
    if (typeof c.trade === "string") {
      const assets = Array.isArray(c.assets) ? c.assets.map(String) : [];
      return { key, thread: c.trade, mode: typeof c.mode === "string" ? c.mode : "spot", assets };
    }
  }
  return null;
}

/** Pick the primary bar room interval in a strategy file (e.g. `1m`, `1h`). */
export function primaryBarInterval(doc: StrategyDoc): string {
  for (const c of Object.values(doc.connections)) {
    if (typeof c.room === "string") {
      const m = c.room.match(/\.bar\.([1-9][0-9]*[smhdw])$/);
      if (m) return m[1]!;
    }
  }
  return "1m";
}

/** Create a schema-valid starter strategy tailored to the first available trading thread/orb. */
export function createStarterStrategy(name = "sol-pullback", orb?: Orb, threads?: ThreadRelease[]): StrategyDoc {
  const attachedNames = (orb?.threads ?? []).filter((t) => t.state === "attached").map((t) => t.name);
  const installedTrading = (threads ?? []).filter((t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trading)).map((t) => t.name);
  const tradeThread =
    attachedNames.find((n) => n === "binance-testnet" || n === "paper-dex") ??
    installedTrading.find((n) => n === "paper-dex" || n === "binance-testnet") ??
    "paper-dex";
  const isBinance = tradeThread.includes("binance");
  const pair: [string, string] = isBinance ? ["binance:SOL", "binance:USDT"] : ["paper:sol", "paper:usdc"];

  return {
    agentix: 1,
    name: name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "sol-pullback",
    directions: "Buy SOL dips inside an uptrend. Size down when volatile. Exit on stop, target, stall, or sudden quote shock.",
    explore: { every: "1m" },
    connections: {
      bars: {
        room: `market.${tradeThread}.{assets}.bar.1m`,
        assets: [pair],
        last: 100,
        wake: "each",
      },
      ema50: {
        function: "indicators.ema",
        when: "bars",
        deadline: "2s",
        input: "{'real': bars.body.map(b, b.close), 'time_period': 50}",
      },
      rsi14: {
        function: "indicators.rsi",
        when: "bars",
        deadline: "2s",
        input: "{'real': bars.body.map(b, b.close), 'time_period': 14}",
      },
      atr14: {
        function: "indicators.atr",
        when: "bars",
        deadline: "2s",
        input: "{'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14}",
      },
      quotes: {
        room: `market.${tradeThread}.{assets}.quote`,
        assets: [pair],
        last: 5,
        wake: "each",
        in_test: "block",
      },
      risk_atr: {
        value: { type: "number" },
        set_by: "written",
        is: 2.0,
      },
      base_qty: {
        value: { type: "number", minimum: 0.1, maximum: 10 },
        set_by: "written",
        is: 1.0,
      },
      scout_size: {
        value: { type: "number", minimum: 0.5, maximum: 5 },
        set_by: "scout",
      },
      max_hold_ms: {
        value: { type: "number", exclusiveMinimum: 0, default: 86_400_000 },
        set_by: "open",
      },
      instruments: {
        value: {
          type: "object",
          properties: {
            tick: { type: "number" },
            scale: { type: "number" },
          },
          required: ["tick", "scale"],
        },
        set_by: "written",
        is: { tick: 0.01, scale: 100.0 },
      },
      venue: {
        trade: tradeThread,
        mode: "spot",
        assets: pair,
        modifiers: {
          out: [
            "data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': double(int(double(int(data.trigger_price / instruments.tick + 0.999999999)) * instruments.tick * instruments.scale + 0.5)) / instruments.scale} : data",
          ],
        },
      },
    },
    tree: {
      id: "sp_1",
      type: "line",
      title: "sol pullback",
      children: [
        {
          id: "sp_2",
          type: "logic",
          title: "uptrend",
          pass: "bars.body[0].close > ema50.body[0]",
        },
        {
          id: "sp_3",
          type: "logic",
          title: "pullback",
          pass: "rsi14.body[0] < 45.0",
          keep: {
            low: "bars.body[0].low",
            atr: "atr14.body[0]",
            at: "bars.body[0].time",
          },
        },
        {
          id: "sp_4",
          type: "logic",
          title: "scout check",
          asks_scout: "go",
          directions: "Confirm the SOL pullback entry inside the uptrend. Hold off if volatility looks disorderly.",
          ask: { deadline: "20s", catch: "up" },
        },
        {
          id: "sp_5",
          type: "if",
          title: "position sizing",
          children: [
            {
              id: "sp_6",
              title: "calm",
              guard: "$('#pullback')[0].store.atr / bars.body[0].close < 0.03",
              children: [
                {
                  id: "sp_7",
                  type: "order",
                  title: "buy full",
                  tags: ["buys"],
                  via: "venue",
                  bound: "once",
                  fields: {
                    side: "buy",
                    type: "market",
                    qty: { cel: "base_qty" },
                  },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  no_return: true,
                },
              ],
            },
            {
              id: "sp_8",
              title: "volatile",
              children: [
                {
                  id: "sp_9",
                  type: "order",
                  title: "buy half",
                  tags: ["buys"],
                  via: "venue",
                  bound: "once",
                  fields: {
                    side: "buy",
                    type: "market",
                    qty: { cel: "base_qty / 2.0" },
                  },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  no_return: true,
                },
              ],
            },
          ],
        },
        {
          id: "sp_10",
          type: "all",
          title: "manage",
          children: [
            {
              id: "sp_11",
              type: "order",
              title: "stop",
              tags: ["exits"],
              via: "venue",
              bound: "once",
              fields: {
                side: "sell",
                type: "stop_loss",
                qty: "held",
                trigger_price: {
                  cel: "$('#pullback')[0].store.low - risk_atr * $('#pullback')[0].store.atr",
                },
              },
              ask: { deadline: "30s", catch: { retry: 3 } },
              on_pass: [[".exits", "active", false]],
            },
            {
              id: "sp_12",
              type: "line",
              title: "target lane",
              children: [
                {
                  id: "sp_13",
                  type: "logic",
                  title: "target hit",
                  pass: "bars.body[0].close >= $('#pullback')[0].store.low + 3.0 * risk_atr * $('#pullback')[0].store.atr",
                },
                {
                  id: "sp_14",
                  type: "order",
                  title: "take profit",
                  tags: ["exits"],
                  via: "venue",
                  bound: "once",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
            {
              id: "sp_15",
              type: "line",
              title: "time lane",
              children: [
                {
                  id: "sp_16",
                  type: "logic",
                  title: "stalled",
                  pass: "bars.body[0].time - $('#pullback')[0].store.at >= max_hold_ms",
                },
                {
                  id: "sp_17",
                  type: "order",
                  title: "time exit",
                  tags: ["exits"],
                  via: "venue",
                  bound: "once",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
            {
              id: "sp_18",
              type: "line",
              title: "shock lane",
              children: [
                {
                  id: "sp_19",
                  type: "listen",
                  title: "price shock",
                  on: "quotes",
                  notify: true,
                  pass: "has(quotes.body[0].bid) && double(quotes.body[0].bid) < $('#pullback')[0].store.low - 1.5 * risk_atr * $('#pullback')[0].store.atr",
                  directions: "Explain the sudden quote drop relative to the pullback low.",
                },
                {
                  id: "sp_20",
                  type: "logic",
                  title: "confirm exit",
                  asks_user: "go",
                  ask: { deadline: "15m", catch: "end_group" },
                },
                {
                  id: "sp_21",
                  type: "order",
                  title: "shock exit",
                  tags: ["exits"],
                  via: "venue",
                  bound: "once",
                  fields: { side: "sell", type: "market", qty: "held" },
                  ask: { deadline: "30s", catch: { retry: 3 } },
                  on_pass: [[".exits", "active", false]],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}
