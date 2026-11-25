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

/** Human-readable one-line summary of any block or group. */
export function describeNode(n: StrategyNode): string {
  if (n.type === "order") {
    const f = n.fields ?? {};
    const side = String(f.side ?? "buy");
    const type = String(f.type ?? "market");
    const qty = f.qty === "held" ? "held" : f.quote_qty ? "quote spend" : typeof f.qty === "object" && f.qty && "cel" in f.qty ? String((f.qty as { cel: string }).cel) : String(f.qty ?? "");
    const trig = typeof f.trigger_price === "object" && f.trigger_price && "cel" in f.trigger_price ? ` @ ${(f.trigger_price as { cel: string }).cel}` : "";
    return `${side.toUpperCase()} ${type.replace(/_/g, " ")} (${qty || "sized"})${trig}${n.via ? ` via ${n.via}` : ""}`;
  }
  if (n.type === "logic") {
    if (n.asks_scout) return `Ask scout for ${n.asks_scout}${n.ask?.deadline ? ` (${n.ask.deadline})` : ""}`;
    return n.pass ? `When ${n.pass}` : "Logic check";
  }
  if (n.type === "listen") {
    return `Listen on ${n.on ?? "room"}${n.pass ? ` when ${n.pass}` : ""}${n.notify ? " · notify scout" : ""}`;
  }
  if (n.type === "if") return `Choose first matching branch (${n.children?.length ?? 0} branches)`;
  if (n.type === "all") return `Race ${n.children?.length ?? 0} parallel lanes`;
  if (n.type === "line") return `Run ${n.children?.length ?? 0} steps in order`;
  if (n.guard) return `Branch when ${n.guard}`;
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
export function createStarterStrategy(name = "new-spot-strategy", orb?: Orb, threads?: ThreadRelease[]): StrategyDoc {
  const attachedNames = (orb?.threads ?? []).filter((t) => t.state === "attached").map((t) => t.name);
  const installedTrading = (threads ?? []).filter((t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trading)).map((t) => t.name);
  const tradeThread =
    attachedNames.find((n) => n === "binance-testnet" || n === "paper-dex") ??
    installedTrading.find((n) => n === "paper-dex" || n === "binance-testnet") ??
    "paper-dex";
  const isBinance = tradeThread.includes("binance");
  const pair: [string, string] = isBinance ? ["binance:SOL", "binance:USDT"] : ["paper:eth", "paper:usdc"];

  return {
    agentix: 1,
    name: name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || "new-spot-strategy",
    directions: "Starter spot strategy with a resting venue stop on every entry.",
    explore: { every: "1m" },
    connections: {
      bars: {
        room: `market.${tradeThread}.{assets}.bar.1m`,
        assets: [pair],
        last: 20,
        wake: "each",
      },
      venue: {
        trade: tradeThread,
        mode: "spot",
        assets: pair,
      },
    },
    tree: {
      id: "t_root",
      type: "line",
      title: "top",
      children: [
        { id: "t_entry", type: "logic", title: "Entry signal", pass: "true" },
        {
          id: "t_buy",
          type: "order",
          title: "Buy entry",
          tags: ["buys"],
          bound: "once",
          no_return: true,
          via: "venue",
          fields: { side: "buy", type: "market", qty: { cel: "0.1" } },
          ask: { deadline: "30s", catch: { retry: 3 } },
        },
        {
          id: "t_guard",
          type: "all",
          title: "Exits",
          children: [
            {
              id: "t_stop",
              type: "order",
              title: "Stop loss",
              tags: ["exits"],
              bound: "once",
              via: "venue",
              fields: {
                side: "sell",
                type: "stop_loss",
                qty: "held",
                trigger_price: { cel: "bars.body[0].close * 0.95" },
              },
              ask: { deadline: "30s", catch: { retry: 3 } },
              on_pass: [[".exits", "active", false]],
            },
            {
              id: "t_exit_line",
              type: "line",
              title: "Target lane",
              children: [
                { id: "t_target", type: "logic", title: "Target hit", tags: ["exits"], pass: "bars.body[0].close > 0" },
                {
                  id: "t_sell",
                  type: "order",
                  title: "Sell target",
                  tags: ["exits"],
                  bound: "once",
                  via: "venue",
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
