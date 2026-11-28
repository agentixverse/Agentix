/**
 * Live Strategy Builder domain types and schema-valid tree utilities.
 * Works with any real Agentix strategy JSON matching `packages/spec/schemas/strategy.schema.json`.
 */
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import solPullbackTemplate from "../../../../templates/sol-pullback.json";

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
  type?: "logic" | "listen" | "order" | "line" | "if" | "all" | "race";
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
  let?: Record<string, string>;
  via?: string;
  fields?: Record<string, unknown>;
  update?: { on: string; when: string; fields: Record<string, unknown> };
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
          : node.type === "all" || node.type === "race"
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
    if (type === "close") {
      return qtyExpr === "held" ? "Close entire position" : `Close position (${qtyExpr || "sized"})`;
    }
    if (type === "stop_loss" || type === "stop_loss_limit") {
      if (n.update) return "Protect with venue trailing stop-loss";
      if (/risk_atr|atr/i.test(trigExpr)) return "Protect with stop-loss (2× ATR)";
      return "Protect with resting stop-loss";
    }
    if (type === "oco") return "Protect with OCO stop-loss + take-profit";
    if (type === "take_profit" || type === "take_profit_limit") return "Take profit at target price";
    if (side === "buy") {
      if (/\?/.test(qtyExpr)) return "Buy at market (size down when volatile)";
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
    if (/close\s*>\s*ema(\d+)/i.test(p) && /rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i.test(p)) {
      const ema = p.match(/ema(\d+)/i)?.[1] ?? "50";
      const rsi = p.match(/rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i)?.[1]?.replace(/\.0$/, "") ?? "45";
      return `Wait for uptrend (> ${ema}-bar EMA) and dip (RSI < ${rsi})`;
    }
    if (/close\s*>\s*ema(\d+)/i.test(p)) {
      const m = p.match(/ema(\d+)/i);
      return `Wait until price is above ${m?.[1] ?? "50"}-bar EMA`;
    }
    if (/rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i.test(p)) {
      const m = p.match(/rsi\d*\.body\[0\]\s*<\s*([0-9.]+)/i);
      const val = m?.[1]?.replace(/\.0$/, "") ?? "35";
      return `Wait for dip (RSI below ${val})`;
    }
    if (/target_px/i.test(p) && /max_hold_ms/i.test(p)) return "Exit on profit target or max hold timeout";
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
  if (n.type === "race") return `Race ${n.children?.length ?? 0} exit lanes (first wins)`;
  if (n.type === "all") return `Run ${n.children?.length ?? 0} parallel branches`;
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

/** Create a schema-valid starter strategy from `templates/sol-pullback.json`, tailored to the first available trading thread/orb. */
export function createStarterStrategy(name = "sol-pullback", orb?: Orb, threads?: ThreadRelease[]): StrategyDoc {
  const installedTrading = (threads ?? [])
    .filter((t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trade))
    .map((t) => t.name);
  const attachedTrading = (orb?.threads ?? [])
    .filter((t) => t.state === "attached" && (installedTrading.length === 0 || installedTrading.includes(t.name)))
    .map((t) => t.name);
  const tradeThread = attachedTrading[0] ?? installedTrading[0] ?? "paper-dex";
  const isBinance = tradeThread.includes("binance");
  const pair: [string, string] = isBinance ? ["binance:SOL", "binance:USDT"] : ["paper:sol", "paper:usdc"];

  const cloned = structuredClone(solPullbackTemplate) as unknown as StrategyDoc;
  cloned.name = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "sol-pullback";

  if (cloned.connections.bars && typeof cloned.connections.bars === "object") {
    cloned.connections.bars = {
      ...cloned.connections.bars,
      room: `market.${tradeThread}.{assets}.bar.1m`,
      assets: [pair],
    };
  }
  if (cloned.connections.quotes && typeof cloned.connections.quotes === "object") {
    cloned.connections.quotes = {
      ...cloned.connections.quotes,
      room: `market.${tradeThread}.{assets}.quote`,
      assets: [pair],
    };
  }
  if (cloned.connections.venue && typeof cloned.connections.venue === "object") {
    cloned.connections.venue = {
      ...cloned.connections.venue,
      trade: tradeThread,
      assets: pair,
    };
  }
  return cloned;
}
