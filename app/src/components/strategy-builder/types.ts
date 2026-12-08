/**
 * Live Strategy Builder domain types and schema-valid tree utilities for `agentix: 2`.
 * Works with any strategy JSON matching `context/design/agentix-2-composer.md`.
 */
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import {
  formatNetworkLabel as formatNetworkLabelShared,
  resolveAssetDisplay,
  type AssetDisplayOptions,
} from "@/utils/asset-display";
import solPullbackTemplate from "../../../../templates/sol-pullback.json";

export type BuilderMode = "build" | "test" | "live";
export type BuilderTab = "details" | "reads" | "affects" | "activity" | "chat";
export type SpotOrderType =
  | "market"
  | "limit"
  | "stop_loss"
  | "stop_loss_limit"
  | "take_profit"
  | "take_profit_limit"
  | "oco";
export type TimeInForce = "gtc" | "ioc" | "fok";

export type BuilderSearch = {
  mode?: BuilderMode;
  block?: string;
  source?: string;
  mission?: number;
  tab?: BuilderTab;
  /** A page opened over the right pane (its back bar returns to the pane). `dev` also shows raw CEL on the cards. */
  page?: PanePage;
  deployment?: number;
};

export const PANE_PAGES = ["chat", "tools", "compare", "sweep", "dev"] as const;
export type PanePage = (typeof PANE_PAGES)[number];

export type BuilderNav = {
  search: BuilderSearch;
  go: (next: Partial<BuilderSearch>) => void;
};

export type CombinatorKind = "line" | "if" | "all" | "race" | "watch";
export type LeafKind = "wait" | "let" | "set" | "call";
export type NodeKind = CombinatorKind | LeafKind;

export type StrategyUse =
  /** `orb` names the network thread (e.g. `"paper-net"`, `"binance-testnet"`); an orb on that network is chosen at deploy. */
  | { orb: string; in_test?: "pass" | "block" | "skip" }
  | { thread: string; in_test?: "pass" | "block" | "skip" };

export type StrategyInput = {
  schema: Record<string, unknown>;
  by: "fixed" | "deploy";
  default?: unknown;
};

export type StrategyRoom = {
  from: string;
  room: string;
  assets?: unknown[];
  last: number;
  wake?: "each" | { every: string } | { all: string };
  in_test?: "pass" | "block";
};

export type StrategyNode = {
  id: string;
  kind: NodeKind;
  title?: string;
  tags?: string[];
  // Combinator fields
  children?: StrategyNode[];
  if?: string;
  then?: StrategyNode[];
  else?: StrategyNode[];
  on?: string;
  each?: string;
  state?: Record<string, string>;
  // Leaf fields
  values?: Record<string, string>;
  tool?: string;
  input?: Record<string, unknown>;
  try?: boolean;
  deadline?: string;
  retries?: number;
  as?: string;
  commit?: boolean;
};

export type StrategyDoc = {
  agentix: 2;
  name: string;
  directions?: string;
  explore?: { every: string } | "once";
  uses: Record<string, StrategyUse>;
  inputs?: Record<string, StrategyInput>;
  rooms?: Record<string, StrategyRoom>;
  tree: StrategyNode;
};

export type ParsedNode = {
  id: string;
  number: string;
  pointer: string;
  parentId: string | null;
  parentKind: NodeKind | null;
  branch?: "then" | "else";
  node: StrategyNode;
};

export type SourceSection = "uses" | "inputs" | "rooms";

export const COMBINATOR_KINDS: ReadonlySet<NodeKind> = new Set([
  "line",
  "if",
  "all",
  "race",
  "watch",
]);

export const SPOT_ORDER_TYPES: {
  id: SpotOrderType;
  label: string;
  qualifiesStop: boolean;
  simulated: boolean;
}[] = [
  { id: "market", label: "Market", qualifiesStop: false, simulated: true },
  { id: "limit", label: "Limit", qualifiesStop: false, simulated: true },
  { id: "stop_loss", label: "Stop loss", qualifiesStop: true, simulated: true },
  { id: "stop_loss_limit", label: "Stop-loss limit", qualifiesStop: false, simulated: false },
  { id: "take_profit", label: "Take profit", qualifiesStop: false, simulated: false },
  { id: "take_profit_limit", label: "Take-profit limit", qualifiesStop: false, simulated: false },
  { id: "oco", label: "OCO (Stop + TP)", qualifiesStop: true, simulated: false },
];

export function isCombinator(kind: NodeKind): kind is CombinatorKind {
  return COMBINATOR_KINDS.has(kind);
}

export function isMoneyTool(tool?: string): boolean {
  return Boolean(tool && /\.(trade|amend|cancel|close|transfer)$/.test(tool));
}

export function extractSpotInput(node: StrategyNode): Record<string, unknown> | undefined {
  if (node.kind !== "call" || !node.input || typeof node.input !== "object") return undefined;
  const spot = node.input.spot;
  return spot && typeof spot === "object" && !Array.isArray(spot)
    ? (spot as Record<string, unknown>)
    : undefined;
}

export function extractPerpIsolatedInput(node: StrategyNode): Record<string, unknown> | undefined {
  if (node.kind !== "call" || !node.input || typeof node.input !== "object") return undefined;
  const perp = node.input["perp::isolated"];
  return perp && typeof perp === "object" && !Array.isArray(perp)
    ? (perp as Record<string, unknown>)
    : undefined;
}

export function encodeSourceRef(section: SourceSection, key: string): string {
  return `${section}:${key}`;
}

export function decodeSourceRef(
  raw: string,
  doc: StrategyDoc,
): { section: SourceSection; key: string } | null {
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const sec = raw.slice(0, idx) as SourceSection;
    const key = raw.slice(idx + 1);
    if (sec === "uses" && doc.uses[key]) return { section: "uses", key };
    if (sec === "inputs" && doc.inputs?.[key]) return { section: "inputs", key };
    if (sec === "rooms" && doc.rooms?.[key]) return { section: "rooms", key };
  }
  if (doc.uses[raw]) return { section: "uses", key: raw };
  if (doc.rooms?.[raw]) return { section: "rooms", key: raw };
  if (doc.inputs?.[raw]) return { section: "inputs", key: raw };
  return null;
}

/** Safely parse a template's `file` (JSON string or object) into an `agentix: 2` `StrategyDoc`. */
export function parseStrategyDoc(raw: unknown, fallbackName = "untitled-strategy"): StrategyDoc {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (obj && typeof obj === "object" && "tree" in obj && "uses" in obj) {
    const rec = obj as Record<string, unknown>;
    return {
      agentix: 2,
      name: typeof rec.name === "string" && rec.name ? rec.name : fallbackName,
      ...(typeof rec.directions === "string" ? { directions: rec.directions } : {}),
      ...(rec.explore ? { explore: rec.explore as StrategyDoc["explore"] } : { explore: { every: "1m" } }),
      uses: (rec.uses as Record<string, StrategyUse>) ?? {},
      ...(rec.inputs && typeof rec.inputs === "object"
        ? { inputs: rec.inputs as Record<string, StrategyInput> }
        : {}),
      ...(rec.rooms && typeof rec.rooms === "object"
        ? { rooms: rec.rooms as Record<string, StrategyRoom> }
        : {}),
      tree: (rec.tree as StrategyNode) ?? { id: "root", kind: "line", title: "Root", children: [] },
    };
  }
  return createStarterStrategy(fallbackName);
}

/**
 * Walk `doc.tree` across `children`, `then`, and `else`, computing canonical tree numbers
 * (`1`, `1.2`, `1.3a.1`, `1.3b.1`, `1.4·1`) and RFC 6901 JSON pointers (`/tree/then/0`, `/tree/else/0`, `/tree/children/0`).
 */
export function walkStrategyTree(root: StrategyNode): ParsedNode[] {
  const out: ParsedNode[] = [];
  const visit = (
    node: StrategyNode,
    number: string,
    pointer: string,
    parentId: string | null,
    parentKind: NodeKind | null,
    branch?: "then" | "else",
  ) => {
    const id = node.id || number;
    out.push({ id, number, pointer, parentId, parentKind, ...(branch ? { branch } : {}), node });

    if (node.kind === "if") {
      const thenKids = node.then ?? [];
      for (let i = 0; i < thenKids.length; i++) {
        visit(thenKids[i]!, `${number}a.${i + 1}`, `${pointer}/then/${i}`, id, node.kind, "then");
      }
      const elseKids = node.else ?? [];
      for (let i = 0; i < elseKids.length; i++) {
        visit(elseKids[i]!, `${number}b.${i + 1}`, `${pointer}/else/${i}`, id, node.kind, "else");
      }
      return;
    }

    const kids = node.children ?? [];
    for (let i = 0; i < kids.length; i++) {
      const nextNum =
        node.kind === "all" || node.kind === "race" ? `${number}·${i + 1}` : `${number}.${i + 1}`;
      visit(kids[i]!, nextNum, `${pointer}/children/${i}`, id, node.kind);
    }
  };
  visit(root, "1", "/tree", null, null);
  return out;
}

/** Immutably update a single node by `id` across `children`, `then`, and `else` in `doc.tree`. */
export function updateNodeInDoc(
  doc: StrategyDoc,
  nodeId: string,
  updater: (n: StrategyNode) => StrategyNode,
): StrategyDoc {
  const mapList = (list: StrategyNode[] | undefined): [StrategyNode[] | undefined, boolean] => {
    if (!list) return [undefined, false];
    let changed = false;
    const next = list.map((c) => {
      const nc = mapNode(c);
      if (nc !== c) changed = true;
      return nc;
    });
    return [changed ? next : list, changed];
  };

  const mapNode = (n: StrategyNode): StrategyNode => {
    const updated = n.id === nodeId ? updater(n) : n;
    let changed = updated !== n;
    const [nextChildren, cChanged] = mapList(updated.children);
    const [nextThen, tChanged] = mapList(updated.then);
    const [nextElse, eChanged] = mapList(updated.else);
    if (cChanged || tChanged || eChanged) changed = true;
    if (!changed) return n;
    return {
      ...updated,
      ...(nextChildren !== undefined ? { children: nextChildren } : {}),
      ...(nextThen !== undefined ? { then: nextThen } : {}),
      ...(nextElse !== undefined ? { else: nextElse } : {}),
    };
  };

  const nextTree = mapNode(doc.tree);
  return nextTree === doc.tree ? doc : { ...doc, tree: nextTree };
}

function formatCelExpr(v: unknown): string {
  if (v && typeof v === "object" && "cel" in v) {
    return String((v as { cel: string }).cel);
  }
  return v !== undefined && v !== null ? String(v) : "";
}

/** Human-readable one-line summary of any `agentix: 2` combinator or leaf. Plain English by default; raw CEL/tool formulas when `dev` is true. */
export function describeNode(n: StrategyNode, dev = false): string {
  switch (n.kind) {
    case "line": {
      const count = n.children?.length ?? 0;
      const stateKeys = n.state ? Object.keys(n.state) : [];
      if (dev && stateKeys.length > 0) {
        return `Sequence (${count}) · state: ${stateKeys.join(", ")}`;
      }
      return `Run ${count} ${count === 1 ? "step" : "steps"} in order`;
    }

    case "if": {
      const cond = n.if ?? "false";
      if (dev) {
        return `if (${cond}) → then(${n.then?.length ?? 0})${n.else?.length ? ` else(${n.else.length})` : ""}`;
      }
      if (/verdict\.go/i.test(cond)) return "Enter only if Scout approves";
      if (/slippage/i.test(cond)) return "Warn if entry slippage exceeds threshold";
      if (/stop_ord\.state\s*!=\s*['"]filled['"]/i.test(cond)) {
        return "Cancel resting stop & close if not already stopped out";
      }
      return `Branch if ${cond}`;
    }

    case "all": {
      const count = n.children?.length ?? 0;
      return `Run ${count} ${count === 1 ? "branch" : "branches"} in parallel (wait for all)`;
    }

    case "race": {
      const count = n.children?.length ?? 0;
      return `Race ${count} ${count === 1 ? "branch" : "branches"} (first to finish wins)`;
    }

    case "watch": {
      const room = n.on ?? "room";
      if (dev) {
        return `watch on ${room}${n.if ? ` if ${n.if}` : ""} (${n.children?.length ?? 0})`;
      }
      if (n.if && /entry\.price\s*\+\s*risk/i.test(n.if)) {
        return `On each ${room} update after +1R, trail stop`;
      }
      return `React on every ${room} update${n.if ? " when condition holds" : ""}`;
    }

    case "wait": {
      const cond = n.if ?? "";
      if (!cond) return "Wait for condition";
      if (dev) return `wait if ${cond}`;
      if (/stop_ord\.state\s*==\s*['"]filled['"]/i.test(cond)) {
        return "Wait until venue stop fills";
      }
      if (/indicators\.min\(/i.test(cond) && /bars\.body\[0\]\.close\s*>\s*bars\.body\[0\]\.open/i.test(cond)) {
        return "Wait for 5m sell-side liquidity sweep & bullish OB reclaim";
      }
      if (/bars_1h\.body/i.test(cond) && /indicators\.ema\(/i.test(cond)) {
        return "Wait for 15m EMA20 reclaim inside 1h uptrend";
      }
      if (/indicators\.ema\(/i.test(cond) && /indicators\.rsi\(/i.test(cond)) {
        return "Wait for pullback inside uptrend (above EMA & low RSI)";
      }
      if (/target/i.test(cond) && /max_hold_ms/i.test(cond)) {
        return "Exit on profit target hit or max hold timeout";
      }
      if (/quotes\.body\[0\]\.bid/i.test(cond)) {
        return "Exit immediately on sudden quote drop";
      }
      if (/max_hold_ms/i.test(cond)) {
        return "Wait until max hold timeout elapses";
      }
      if (cond.trim() === "true") return "Proceed immediately";
      return `Wait until ${cond}`;
    }

    case "let": {
      const entries = Object.entries(n.values ?? {});
      if (entries.length === 0) return "Bind lexical values";
      if (dev) {
        return entries.map(([k, v]) => `${k} = ${v}`).join(" · ");
      }
      return `Bind ${entries.map(([k]) => k).join(", ")}`;
    }

    case "set": {
      const entries = Object.entries(n.values ?? {});
      if (entries.length === 0) return "Update state";
      if (dev) {
        return entries.map(([k, v]) => `state.${k} = ${v}`).join(" · ");
      }
      return `Update ${entries.map(([k]) => `state.${k}`).join(", ")}`;
    }

    case "call": {
      const tool = n.tool ?? "tool";
      const spot = extractSpotInput(n);
      if (tool.endsWith(".trade") && spot) {
        const side = String(spot.side ?? "buy");
        const orderType = String(spot.type ?? "market");
        const qty = formatCelExpr(spot.qty);
        const trig = formatCelExpr(spot.trigger_price);
        if (dev) {
          return `${tool} · ${side.toUpperCase()} ${orderType} (${qty || "sized"})${trig ? ` @ ${trig}` : ""}`;
        }
        if (orderType === "stop_loss" || orderType === "stop_loss_limit") {
          return "Place resting venue stop-loss";
        }
        if (orderType === "oco") return "Place OCO stop-loss + take-profit";
        if (orderType === "take_profit" || orderType === "take_profit_limit") {
          return "Place resting take-profit order";
        }
        return `${side === "buy" ? "Buy" : "Sell"} at ${orderType.replace(/_/g, " ")}`;
      }
      const perpIso = extractPerpIsolatedInput(n);
      if (tool.endsWith(".trade") && perpIso) {
        const side = String(perpIso.side ?? "long").toLowerCase() === "short" ? "Short" : "Long";
        const orderType = String(perpIso.type ?? "market");
        const qty = formatCelExpr(perpIso.qty);
        const trig = formatCelExpr(perpIso.trigger_price);
        const lev = typeof perpIso.leverage === "number" ? `${perpIso.leverage}×` : null;
        const reduceOnly = Boolean(perpIso.reduce_only);
        if (dev) {
          return `${tool} · ${side.toUpperCase()} ${orderType} (${qty || "sized"})${lev ? ` ${lev}` : ""}${reduceOnly ? " reduce-only" : ""}${trig ? ` @ ${trig}` : ""}`;
        }
        if (orderType === "stop_loss" || orderType === "stop_loss_limit") {
          return "Place resting venue stop-loss";
        }
        if (orderType === "take_profit" || orderType === "take_profit_limit") {
          return "Place resting take-profit order";
        }
        if (reduceOnly) return `Close ${side} at ${orderType.replace(/_/g, " ")}`;
        return `Open ${side}${lev ? ` · ${lev} isolated` : " isolated"}`;
      }
      if (tool.endsWith(".amend")) {
        const trig = formatCelExpr(n.input?.trigger_price);
        return dev
          ? `${tool}(${formatCelExpr(n.input?.handle) || "handle"}${trig ? ` → ${trig}` : ""})`
          : "Amend resting venue stop price";
      }
      if (tool.endsWith(".cancel")) {
        return dev
          ? `${tool}(${formatCelExpr(n.input?.handle) || "handle"})`
          : "Cancel resting venue order";
      }
      if (tool.endsWith(".close")) {
        const frac = spot?.fraction;
        return dev
          ? `${tool} (fraction: ${frac ?? 1.0})`
          : frac !== undefined && Number(frac) < 1
            ? `Close ${Math.round(Number(frac) * 100)}% of position`
            : "Close entire position";
      }
      // The system's tools (docs/reference/composer/system.mdx), read as what they do.
      const SYSTEM_TOOLS: Record<string, string> = {
        "sys.scout.ask": "Ask the Scout",
        "sys.scout.notify": "Tell the Scout",
        "sys.user.ask": "Ask you",
        "sys.journal.note": "Write a journal note",
      };
      if (!dev && SYSTEM_TOOLS[tool]) return SYSTEM_TOOLS[tool]!;
      if (tool.endsWith(".ask")) {
        if (dev) return `${tool}${n.deadline ? ` (${n.deadline})` : ""}${n.try ? " · try" : ""}`;
        return `Ask via ${tool}`;
      }
      if (tool.endsWith(".notify") || tool.endsWith(".send")) {
        return dev ? `${tool}${n.try ? " · try" : ""}` : `Send alert via ${tool}`;
      }
      return dev
        ? `${tool}${n.as ? ` → ${n.as}` : ""}${n.try ? " (try)" : ""}`
        : `Call ${tool}`;
    }
  }
}

/** Extract all `uses`, `inputs`, and `rooms` keys referenced by a node. */
export function nodeReferences(
  n: StrategyNode,
  doc: StrategyDoc,
): { uses: string[]; inputs: string[]; rooms: string[] } {
  const usesSet = new Set<string>();
  const inputsSet = new Set<string>();
  const roomsSet = new Set<string>();

  if (n.tool) {
    const handle = n.tool.split(".")[0];
    if (handle && doc.uses[handle]) usesSet.add(handle);
  }
  if (n.on && doc.rooms?.[n.on]) roomsSet.add(n.on);
  if (n.each && doc.rooms?.[n.each]) roomsSet.add(n.each);

  const text = JSON.stringify({
    if: n.if,
    values: n.values,
    state: n.state,
    input: n.input,
  });

  for (const key of Object.keys(doc.uses)) {
    if (new RegExp(`\\b${key}\\b`).test(text)) usesSet.add(key);
  }
  for (const key of Object.keys(doc.inputs ?? {})) {
    if (new RegExp(`\\b${key}\\b`).test(text)) inputsSet.add(key);
  }
  for (const key of Object.keys(doc.rooms ?? {})) {
    if (new RegExp(`\\b${key}\\b`).test(text)) roomsSet.add(key);
  }

  return {
    uses: [...usesSet],
    inputs: [...inputsSet],
    rooms: [...roomsSet],
  };
}

/** An orb as the app has it, enough to say which thread it runs through. */
export type OrbLike = { id: number; network: string; threads?: { name: string; role?: string; state: string }[] };

/** The thread an orb runs through: its attached network thread (the host's composer/orb-ref.ts, mirrored). */
export function orbThreadOf(orb: OrbLike): string {
  return orb.threads?.find((t) => t.role === "network" && t.state !== "detached")?.name ?? orb.network;
}

/** Every orb handle a strategy declares (`uses.<handle>.orb`), in declaration order. */
export function orbHandlesOfDoc(doc: StrategyDoc): Array<{ handle: string; network: string }> {
  const out: Array<{ handle: string; network: string }> = [];
  for (const [handle, u] of Object.entries(doc.uses)) {
    if ("orb" in u && typeof u.orb === "string" && u.orb) out.push({ handle, network: u.orb });
  }
  return out;
}

/** Resolve the primary orb capability (`uses.<key>.orb`) and asset pair (`inputs.pair`) for a strategy. */
export function primaryOrbCapability(
  doc: StrategyDoc,
): { key: string; thread: string; mode: string; assets: string[] } | null {
  const first = orbHandlesOfDoc(doc)[0];
  if (!first) return null;

  let mode = "spot";
  let assets: string[] = [];
  const pairInput =
    doc.inputs?.pair ??
    Object.values(doc.inputs ?? {}).find((inp) => inp.schema?.type === "assets");
  if (pairInput) {
    if (typeof pairInput.schema?.mode === "string") mode = pairInput.schema.mode;
    if (Array.isArray(pairInput.default)) assets = pairInput.default.map(String);
  }

  return { key: first.handle, thread: first.network, mode, assets };
}

/** Pick the primary bar room interval in a strategy file (e.g. `1m`, `5m`, `15m`, `1h`). */
export function primaryBarInterval(doc: StrategyDoc): string {
  for (const r of Object.values(doc.rooms ?? {})) {
    if (typeof r.room === "string") {
      const m = r.room.match(/\.bar\.([1-9][0-9]*[smhdw])$/);
      if (m) return m[1]!;
    }
  }
  return "1m";
}

/** Friendly display label for a CAIP-2 network identifier (delegates to asset-display.ts). */
export function formatNetworkLabel(
  network: string | null | undefined,
  chains?: AssetDisplayOptions["chains"],
): string {
  return formatNetworkLabelShared(network, chains) ?? "";
}

/** Short human-readable label for a canonical asset ID when metadata isn't loaded yet. */
export function formatAssetShortLabel(
  asset: string,
  symbol?: string,
  network?: string | null,
  opts?: AssetDisplayOptions,
): string {
  if (!asset.trim() && !symbol) return "Select token";
  if (symbol) {
    const net = formatNetworkLabelShared(network, opts?.chains);
    return net ? `${symbol} (${net})` : symbol;
  }
  return resolveAssetDisplay(asset, opts).shortLabel || "Select token";
}

/** Default `[base, quote]` asset pair for a given orb network name. */
export function defaultPairForNetwork(network: string): [string, string] {
  const n = network.toLowerCase();
  if (n.startsWith("uniswap")) {
    return [
      "erc20:eip155:8453:0x4200000000000000000000000000000000000006",
      "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    ];
  }
  if (n.startsWith("binance")) return ["binance:SOL", "binance:USDT"];
  if (n.startsWith("hsk")) {
    return [
      "erc20:eip155:177:0xB210D2120d57b758EE163cFfb43e73728c471Cf1",
      "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
    ];
  }
  if (n.startsWith("truemarkets")) return ["truemarkets:SOL", "truemarkets:USDC"];
  if (n.startsWith("phoenix")) return ["phoenix:SOL", "phoenix:USDC"];
  return ["paper:sol", "paper:usdc"];
}

/** Resolve the default trading mode for an orb based on its network thread's declared trade capabilities. */
export function defaultModeForOrb(
  orb: Pick<Orb, "network"> | null | undefined,
  threads?: ThreadRelease[],
): string {
  const net = orb?.network?.toLowerCase() ?? "";
  if (threads?.length && net) {
    const rel = threads.find(
      (t) => t.name.toLowerCase() === net && t.state === "installed",
    ) ?? threads.find((t) => t.name.toLowerCase() === net);
    const tradeCaps = (
      rel?.capabilities as { trade?: Record<string, unknown> } | undefined
    )?.trade;
    if (tradeCaps && typeof tradeCaps === "object") {
      if ("perp::isolated" in tradeCaps && !("spot" in tradeCaps)) {
        return "perp::isolated";
      }
      if ("spot" in tradeCaps) return "spot";
      const firstMode = Object.keys(tradeCaps)[0];
      if (firstMode) return firstMode;
    }
  }
  if (net.startsWith("phoenix")) return "perp::isolated";
  return "spot";
}

/** True when a 2-asset pair belongs to the target network thread (prevents stale foreign-venue assets like `paper:eth` on `uniswap`). */
export function isPairCompatibleWithNetwork(pair: unknown, network: string): boolean {
  if (!Array.isArray(pair) || pair.length !== 2) return false;
  const [a, b] = pair.map((v) => String(v ?? "").trim());
  if (!a || !b) return false;
  const n = network.toLowerCase();
  if (n.startsWith("uniswap")) {
    const chainOf = (id: string) => {
      const m = id.match(/^(?:native|erc20):(eip155:(?:8453|42161))(?::0x[0-9a-fA-F]{40})?$/);
      return m?.[1] ?? null;
    };
    const ca = chainOf(a);
    const cb = chainOf(b);
    return ca !== null && ca === cb;
  }
  if (n.startsWith("hsk")) {
    const chainOf = (id: string) => {
      const m = id.match(/^(?:native|erc20):(eip155:(?:177|133))(?::0x[0-9a-fA-F]{40})?$/);
      return m?.[1] ?? null;
    };
    const ca = chainOf(a);
    const cb = chainOf(b);
    return ca !== null && ca === cb;
  }
  if (n.startsWith("binance")) return a.startsWith("binance:") && b.startsWith("binance:");
  if (n.startsWith("truemarkets")) return a.startsWith("truemarkets:") && b.startsWith("truemarkets:");
  if (n.startsWith("phoenix")) return a.startsWith("phoenix:") && b.startsWith("phoenix:");
  if (n === "paper" || n.startsWith("paper-")) return a.startsWith("paper:") && b.startsWith("paper:");
  return true;
}

export function sanitizeStrategySlug(name: string, fallback: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || fallback
  );
}

/** Create a schema-valid minimal `agentix: 2` blank strategy (orb-backed or thread-only). */
export function createBlankStrategy(opts: {
  name: string;
  orb?: Orb | null;
  thread?: string;
  threads?: ThreadRelease[];
  mode?: string;
  pair?: [string, string];
  interval?: string;
}): StrategyDoc {
  const slug = sanitizeStrategySlug(opts.name, "new-strategy");
  const title = opts.name.trim() || slug;

  if (opts.orb) {
    const pair = opts.pair ?? defaultPairForNetwork(opts.orb.network);
    const mode = opts.mode ?? defaultModeForOrb(opts.orb, opts.threads);
    const interval = opts.interval ?? "15m";
    return {
      agentix: 2,
      name: slug,
      uses: {
        main: { orb: opts.orb.network },
      },
      inputs: {
        pair: {
          schema: { type: "assets", mode },
          by: "fixed",
          default: pair,
        },
      },
      rooms: {
        bars: {
          from: "main",
          room: `market.{pair}.bar.${interval}`,
          last: 50,
          wake: "each",
        },
      },
      tree: {
        id: "root",
        kind: "line",
        title,
        children: [
          {
            id: "signal",
            kind: "wait",
            title: "Entry signal",
            if: "bars.body.size() > 0",
          },
        ],
      },
    };
  }

  return {
    agentix: 2,
    name: slug,
    uses: {
      data: { thread: opts.thread ?? "indicators" },
    },
    tree: {
      id: "root",
      kind: "line",
      title,
      children: [
        {
          id: "start",
          kind: "wait",
          title: "Start",
          if: "true",
        },
      ],
    },
  };
}

/**
 * Build a truly blank `agentix: 2` draft strategy (`uses: {}`, neutral placeholder node).
 * Passes `composerCheck` immediately on `/observatory/strategies/new` without forcing the user
 * to pick an orb or asset pair before entering Strategy Studio (Step 12.8i).
 */
export function createBlankDraftStrategy(
  title = "New strategy",
  slug?: string,
): StrategyDoc {
  const cleanTitle = title.trim() || "New strategy";
  return {
    agentix: 2,
    name: sanitizeStrategySlug(slug ?? cleanTitle, "new-strategy"),
    uses: {},
    tree: {
      id: "root",
      kind: "line",
      title: cleanTitle,
      children: [
        {
          id: "start",
          kind: "wait",
          title: "Entry condition",
          if: "true",
        },
      ],
    },
  };
}

/** Create a schema-valid `agentix: 2` starter strategy from `templates/sol-pullback.json`, tailored to the selected orb/network. */
export function createStarterStrategy(
  name = "sol-pullback",
  orb?: Orb,
  threads?: ThreadRelease[],
  pairOverride?: [string, string],
): StrategyDoc {
  const installedNetworks = (threads ?? [])
    .filter((t) => t.kind === "network" && t.state === "installed")
    .map((t) => t.name);
  const orbNetwork = orb?.network || installedNetworks[0] || "paper-net";
  const pair: [string, string] = pairOverride ?? defaultPairForNetwork(orbNetwork);

  const cloned = structuredClone(solPullbackTemplate) as unknown as StrategyDoc;
  cloned.name = sanitizeStrategySlug(name, "sol-pullback");

  cloned.uses = {
    ...cloned.uses,
    main: { orb: orbNetwork },
  };
  if (cloned.inputs?.pair) {
    cloned.inputs = {
      ...cloned.inputs,
      pair: {
        ...cloned.inputs.pair,
        default: pair,
      },
    };
  }
  return cloned;
}

/** Generate a unique snake_case node ID inside a strategy tree. */
export function uniqueNodeId(doc: StrategyDoc, base: string): string {
  const existing = new Set(walkStrategyTree(doc.tree).map((p) => p.id));
  const clean = base.replace(/[^a-z0-9_]/gi, "_").toLowerCase() || "step";
  if (!existing.has(clean)) return clean;
  let n = 2;
  while (existing.has(`${clean}_${n}`)) n++;
  return `${clean}_${n}`;
}

/** Build a schema-valid starter node of the requested `agentix: 2` kind. */
export function createBlankNode(kind: NodeKind, doc: StrategyDoc): StrategyNode {
  const trade = primaryOrbCapability(doc);
  const orbHandle = trade?.key ?? Object.keys(doc.uses)[0] ?? "main";
  const firstRoom = Object.keys(doc.rooms ?? {})[0] ?? "bars";
  const id = uniqueNodeId(doc, kind);

  switch (kind) {
    case "wait":
      return { id, kind: "wait", title: "Wait condition", if: `${firstRoom}.body.size() > 0` };
    case "let":
      return { id, kind: "let", title: "Compute values", values: { signal: "true" } };
    case "set":
      return { id, kind: "set", title: "Update state", values: { flag: "true" } };
    case "call":
      return {
        id,
        kind: "call",
        title: "Trade or tool call",
        tool: `${orbHandle}.trade`,
        deadline: "30s",
        input:
          trade?.mode === "perp::isolated"
            ? {
                "perp::isolated": {
                  assets: { cel: "pair" },
                  side: "long",
                  type: "market",
                  qty: { cel: "base_qty" },
                  leverage: 2,
                },
              }
            : {
                spot: {
                  assets: { cel: "pair" },
                  side: "buy",
                  type: "market",
                  qty: { cel: "base_qty" },
                },
              },
        as: uniqueNodeId(doc, "order"),
      };
    case "if":
      return {
        id,
        kind: "if",
        title: "Condition branch",
        if: "true",
        then: [{ id: uniqueNodeId(doc, "then_step"), kind: "wait", title: "Then step", if: "true" }],
      };
    case "race":
      return {
        id,
        kind: "race",
        title: "First wins",
        children: [{ id: uniqueNodeId(doc, "branch"), kind: "wait", title: "Exit trigger", if: "false" }],
      };
    case "all":
      return {
        id,
        kind: "all",
        title: "Parallel steps",
        children: [{ id: uniqueNodeId(doc, "branch"), kind: "wait", title: "Step", if: "true" }],
      };
    case "watch":
      return {
        id,
        kind: "watch",
        title: "Watch room",
        on: firstRoom,
        children: [{ id: uniqueNodeId(doc, "react"), kind: "set", title: "React", values: { seen: "true" } }],
      };
    case "line":
    default:
      return {
        id,
        kind: "line",
        title: "Sequence",
        children: [{ id: uniqueNodeId(doc, "step"), kind: "wait", title: "Step", if: "true" }],
      };
  }
}

/** Append `child` into the nearest children-bearing combinator (or wrap root into a `line`). */
export function appendNodeToDoc(
  doc: StrategyDoc,
  targetParentId: string | undefined,
  child: StrategyNode,
): StrategyDoc {
  let inserted = false;
  const walk = (n: StrategyNode): StrategyNode => {
    if (n.id === targetParentId && (n.kind === "line" || n.kind === "all" || n.kind === "race" || n.kind === "watch")) {
      inserted = true;
      return { ...n, children: [...(n.children ?? []), child] };
    }
    if (n.id === targetParentId && n.kind === "if") {
      inserted = true;
      return { ...n, then: [...(n.then ?? []), child] };
    }
    const next: StrategyNode = { ...n };
    if (Array.isArray(n.children)) next.children = n.children.map(walk);
    if (Array.isArray(n.then)) next.then = n.then.map(walk);
    if (Array.isArray(n.else)) next.else = n.else.map(walk);
    return next;
  };
  let nextTree = targetParentId ? walk(doc.tree) : doc.tree;
  if (!inserted) {
    if (
      nextTree.kind === "line" ||
      nextTree.kind === "all" ||
      nextTree.kind === "race" ||
      nextTree.kind === "watch"
    ) {
      nextTree = { ...nextTree, children: [...(nextTree.children ?? []), child] };
    } else {
      nextTree = { id: uniqueNodeId(doc, "root"), kind: "line", title: "Strategy", children: [nextTree, child] };
    }
  }
  return { ...doc, tree: nextTree };
}

/** Remove a non-root node by ID from the strategy tree. */
export function removeNodeFromDoc(doc: StrategyDoc, targetId: string): StrategyDoc {
  if (doc.tree.id === targetId) return doc;
  const prune = (n: StrategyNode): StrategyNode => {
    const next: StrategyNode = { ...n };
    if (Array.isArray(n.children)) {
      next.children = n.children.filter((c) => c.id !== targetId).map(prune);
    }
    if (Array.isArray(n.then)) {
      const kept = n.then.filter((c) => c.id !== targetId).map(prune);
      next.then = kept.length > 0 ? kept : [{ id: uniqueNodeId(doc, "noop"), kind: "wait", title: "Continue", if: "true" }];
    }
    if (Array.isArray(n.else)) {
      const kept = n.else.filter((c) => c.id !== targetId).map(prune);
      if (kept.length > 0) next.else = kept;
      else delete next.else;
    }
    return next;
  };
  return { ...doc, tree: prune(doc.tree) };
}
