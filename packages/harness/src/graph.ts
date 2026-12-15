import { buildAgentixStrategy, extractSpecFromStrategy } from "./builder";
import type {
  AgentixInputSpec,
  AgentixNode,
  AgentixStrategyFile,
} from "./builder";

export type VisualGraphNodeKind = "signal" | "trigger" | "action";

export interface EditableField {
  inputKey: string;
  label: string;
  value: number | string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  type: "number" | "integer" | "string";
}

export interface TriggerRuleSummary {
  role: "entry" | "exit";
  label: string;
  expression: string;
  blockId: string;
  pills: EditableField[];
}

export type ProtectionPosture =
  | "venue_and_harness"
  | "venue"
  | "harness_only"
  | "none";

export interface SignalNodeData {
  pairLabel: string;
  pair: [string, string];
  interval: string;
  orb: string;
  threadBadge: string;
  indicators: string[];
  latestPrice?: number;
  priceChangePct?: number;
}

export interface TriggerNodeData {
  rules: TriggerRuleSummary[];
}

export interface ActionNodeData {
  side: "buy" | "sell";
  baseSymbol: string;
  orderUsd?: number;
  orderQty?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  maxHoldHours?: number;
  protectionPosture: ProtectionPosture;
  protectionBadge: string;
  sparklineSlot: true;
  entryBlockId?: string;
  stopBlockId?: string;
  exitBlockId?: string;
}

export interface VisualGraphNode {
  id: string;
  kind: VisualGraphNodeKind;
  title: string;
  subtitle: string;
  badge?: string;
  position: { x: number; y: number };
  blockIds: string[];
  fields: EditableField[];
  data: SignalNodeData | TriggerNodeData | ActionNodeData;
}

export interface VisualGraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  animated?: boolean;
}

export interface VisualGraph {
  strategyName: string;
  directions: string;
  nodes: VisualGraphNode[];
  edges: VisualGraphEdge[];
  blockToNodeId: Record<string, string>;
}

export interface VisualGraphMeta {
  latestPrice?: number;
  priceChangePct?: number;
}

export interface NodeEditPatch {
  inputKey: string;
  value: number | string | string[];
}

interface WalkedTree {
  waitNodes: Array<{ id: string; title?: string; expr: string }>;
  ifNodes: Array<{ id: string; title?: string; expr: string }>;
  entryCall?: { id: string; title?: string; input: Record<string, unknown> };
  stopCall?: { id: string; title?: string; input: Record<string, unknown> };
  closeCall?: { id: string; title?: string; input: Record<string, unknown> };
  actionBlockIds: string[];
  allCelExpressions: string[];
}

function walkTree(node: AgentixNode, acc: WalkedTree): void {
  switch (node.kind) {
    case "wait":
      acc.waitNodes.push({ id: node.id, title: node.title, expr: node.if });
      acc.allCelExpressions.push(node.if);
      break;
    case "let":
    case "set":
      for (const expr of Object.values(node.values)) {
        acc.allCelExpressions.push(expr);
      }
      if (node.id === "risk_levels" || node.id === "levels") {
        acc.actionBlockIds.push(node.id);
      }
      break;
    case "call": {
      const spot =
        typeof node.input.spot === "object" && node.input.spot !== null
          ? (node.input.spot as Record<string, unknown>)
          : undefined;
      if (node.tool.endsWith(".trade") && spot) {
        if (spot.side === "buy" && spot.type !== "close") {
          acc.entryCall = { id: node.id, title: node.title, input: node.input };
          acc.actionBlockIds.push(node.id);
        } else if (spot.type === "stop_loss" || spot.type === "oco") {
          acc.stopCall = { id: node.id, title: node.title, input: node.input };
          acc.actionBlockIds.push(node.id);
        } else {
          acc.actionBlockIds.push(node.id);
        }
      } else if (
        node.tool.endsWith(".close") ||
        node.tool.endsWith(".cancel") ||
        node.tool.endsWith(".amend")
      ) {
        if (node.tool.endsWith(".close")) {
          acc.closeCall = { id: node.id, title: node.title, input: node.input };
        }
        acc.actionBlockIds.push(node.id);
      }
      break;
    }
    case "if":
      acc.ifNodes.push({ id: node.id, title: node.title, expr: node.if });
      acc.allCelExpressions.push(node.if);
      for (const child of node.then) walkTree(child, acc);
      if (node.else) {
        for (const child of node.else) walkTree(child, acc);
      }
      break;
    case "watch":
      if (node.if) acc.allCelExpressions.push(node.if);
      for (const child of node.children) walkTree(child, acc);
      break;
    case "line":
    case "all":
    case "race":
      for (const child of node.children) walkTree(child, acc);
      break;
  }
}

function makeField(
  inputKey: string,
  spec: AgentixInputSpec,
  label: string,
  unit?: string,
): EditableField | null {
  const raw = spec.default;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const schemaType =
    spec.schema.type === "integer"
      ? "integer"
      : spec.schema.type === "number"
        ? "number"
        : "string";
  const min =
    typeof spec.schema.minimum === "number" ? spec.schema.minimum : undefined;
  const max =
    typeof spec.schema.maximum === "number" ? spec.schema.maximum : undefined;
  const step = schemaType === "integer" ? 1 : 0.5;
  return {
    inputKey,
    label,
    value: raw,
    unit,
    min,
    max,
    step,
    type: schemaType,
  };
}

function formatInputLabel(key: string): { label: string; unit?: string } {
  const map: Record<string, { label: string; unit?: string }> = {
    order_usd: { label: "Order Size", unit: "USD" },
    qty: { label: "Order Qty" },
    base_qty: { label: "Order Qty" },
    stop_loss_pct: { label: "Stop Loss", unit: "%" },
    stop_pct: { label: "Stop Loss", unit: "%" },
    take_profit_pct: { label: "Take Profit", unit: "%" },
    tp_pct: { label: "Take Profit", unit: "%" },
    risk_atr: { label: "Stop Risk", unit: "ATR" },
    trail_atr: { label: "Trail Stop", unit: "ATR" },
    tp_r: { label: "Take Profit", unit: "R" },
    max_hold_ms: { label: "Max Hold", unit: "ms" },
    rsi_period: { label: "RSI Period", unit: "bars" },
    rsi_entry: { label: "RSI Entry" },
    rsi_exit: { label: "RSI Exit" },
    ema_period: { label: "EMA Period", unit: "bars" },
    fast_period: { label: "Fast MA", unit: "bars" },
    slow_period: { label: "Slow MA", unit: "bars" },
    dip_pct: { label: "Dip Threshold", unit: "%" },
    dip_lookback: { label: "High Lookback", unit: "bars" },
  };
  if (map[key]) return map[key];
  return {
    label: key
      .split("_")
      .map((p) => (p ? p[0]!.toUpperCase() + p.slice(1) : ""))
      .join(" "),
  };
}

function extractIndicators(
  expressions: string[],
  inputs: Record<string, AgentixInputSpec>,
): string[] {
  const found = new Set<string>();
  const re =
    /indicators\.([a-z0-9_]+)\s*\(\s*\{[^}]*'time_period'\s*:\s*([a-z0-9_]+)[^}]*\}\s*\)/g;
  for (const expr of expressions) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(expr)) !== null) {
      const fnName = m[1]!.toUpperCase();
      const periodToken = m[2]!;
      const resolved =
        inputs[periodToken]?.default !== undefined
          ? String(inputs[periodToken]?.default)
          : periodToken;
      found.add(`${fnName}(${resolved})`);
    }
  }
  return Array.from(found);
}

function summarizeExpression(
  expr: string,
  title: string | undefined,
  inputs: Record<string, AgentixInputSpec>,
): string {
  if (title && title.trim().length > 0) return title;
  let human = expr;
  for (const [k, spec] of Object.entries(inputs)) {
    if (typeof spec.default === "number") {
      human = human.replace(new RegExp(`\\b${k}\\b`, "g"), String(spec.default));
    }
  }
  return human;
}

function referencedInputPills(
  expr: string,
  inputs: Record<string, AgentixInputSpec>,
  excludeKeys: Set<string>,
): EditableField[] {
  const pills: EditableField[] = [];
  for (const [key, spec] of Object.entries(inputs)) {
    if (excludeKeys.has(key)) continue;
    if (new RegExp(`\\b${key}\\b`).test(expr)) {
      const meta = formatInputLabel(key);
      const field = makeField(key, spec, meta.label, meta.unit);
      if (field) pills.push(field);
    }
  }
  return pills;
}

/**
 * Map ANY `agentix: 2` strategy JSON into a Catalyst-style 3-stage React Flow
 * visual graph (Signal -> Trigger -> Action) with exact `blockIds` linking and
 * inline editable input fields.
 */
/**
 * A short name for an asset id, from its last part: `spl:sol` → SOL; an EVM token
 * (`erc20:eip155:8453:0x4200…0006`) has only an address, so it shows shortened (0x4200…0006), never the chain prefix.
 */
export function assetSymbol(id: string): string {
  const last = id.split(":").pop() ?? id;
  if (/^0x[0-9a-fA-F]{8,}$/.test(last)) return `${last.slice(0, 6)}…${last.slice(-4)}`;
  return last.toUpperCase();
}

export function strategyToVisualGraph(
  strategyJson: AgentixStrategyFile,
  meta?: VisualGraphMeta,
): VisualGraph {
  const inputs = strategyJson.inputs ?? {};
  const walked: WalkedTree = {
    waitNodes: [],
    ifNodes: [],
    actionBlockIds: [],
    allCelExpressions: [],
  };
  walkTree(strategyJson.tree, walked);

  // Pair & market metadata
  const pairRaw = inputs.pair?.default;
  const hasPair = Array.isArray(pairRaw) && pairRaw.length >= 2 && typeof pairRaw[0] === "string" && typeof pairRaw[1] === "string";
  const pair: [string, string] = hasPair ? [pairRaw[0] as string, pairRaw[1] as string] : ["", ""];
  const baseSymbol = assetSymbol(pair[0]);
  const quoteSymbol = assetSymbol(pair[1]);
  // no pair input: say so, rather than show a pair the strategy never named
  const pairLabel = hasPair ? `${baseSymbol} / ${quoteSymbol}` : "No pair set";

  const mainCap = strategyJson.uses?.main ?? Object.values(strategyJson.uses ?? {})[0];
  const orb =
    mainCap && "orb" in mainCap && typeof mainCap.orb === "string"
      ? mainCap.orb
      : mainCap && "thread" in mainCap && typeof mainCap.thread === "string"
        ? mainCap.thread
        : "";

  const barsRoom =
    strategyJson.rooms?.bars?.room ??
    Object.values(strategyJson.rooms ?? {})[0]?.room ??
    "";
  const intervalMatch = barsRoom.match(/\.bar\.([0-9]+[mhdw])$/);
  const interval = intervalMatch?.[1] ?? "";

  const indicators = extractIndicators(walked.allCelExpressions, inputs);

  // 1. SIGNAL CARD
  const signalInputKeys = [
    "rsi_period",
    "ema_period",
    "fast_period",
    "slow_period",
    "dip_lookback",
  ];
  const signalFields: EditableField[] = [];
  for (const key of signalInputKeys) {
    const spec = inputs[key];
    if (!spec) continue;
    const { label, unit } = formatInputLabel(key);
    const field = makeField(key, spec, label, unit);
    if (field) signalFields.push(field);
  }

  const signalNode: VisualGraphNode = {
    id: "node-signal",
    kind: "signal",
    title: pairLabel,
    subtitle: interval
      ? `${interval} bars · ${indicators.length > 0 ? indicators.join(" + ") : "price action"}`
      : indicators.length > 0
        ? indicators.join(" + ")
        : "No market stream set",
    badge: orb ? `${orb} · workerd` : undefined,
    position: { x: 0, y: 0 },
    blockIds: ["root"],
    fields: signalFields,
    data: {
      pairLabel,
      pair,
      interval,
      orb,
      threadBadge: orb ? `${orb} · workerd` : "",
      indicators,
      latestPrice: meta?.latestPrice,
      priceChangePct: meta?.priceChangePct,
    },
  };

  // 2. TRIGGER CARD
  const triggerRules: TriggerRuleSummary[] = [];
  const triggerBlockIds: string[] = [];
  const triggerFieldsMap = new Map<string, EditableField>();
  const signalKeySet = new Set(signalInputKeys);

  for (const w of walked.waitNodes) {
    if (w.expr.includes("stop_ord.state") && !w.expr.includes("||")) {
      // Pure venue stop fill wait belongs to protection/action tracking, still linkable
      continue;
    }
    const role: "entry" | "exit" =
      w.id === "entry_signal" || triggerRules.length === 0 ? "entry" : "exit";
    const pills = referencedInputPills(w.expr, inputs, signalKeySet);
    for (const p of pills) {
      triggerFieldsMap.set(p.inputKey, p);
    }
    triggerRules.push({
      role,
      label: summarizeExpression(w.expr, w.title, inputs),
      expression: w.expr,
      blockId: w.id,
      pills,
    });
    triggerBlockIds.push(w.id);
  }

  for (const ifNode of walked.ifNodes) {
    if (ifNode.expr.includes("stop_ord.state")) continue;
    const pills = referencedInputPills(ifNode.expr, inputs, signalKeySet);
    for (const p of pills) {
      triggerFieldsMap.set(p.inputKey, p);
    }
    triggerRules.push({
      role: "entry",
      label: summarizeExpression(ifNode.expr, ifNode.title, inputs),
      expression: ifNode.expr,
      blockId: ifNode.id,
      pills,
    });
    triggerBlockIds.push(ifNode.id);
  }

  const entrySummary =
    triggerRules.find((r) => r.role === "entry")?.label ?? "Entry condition";

  const triggerNode: VisualGraphNode = {
    id: "node-trigger",
    kind: "trigger",
    title: "Entry & Exit Rules",
    subtitle: entrySummary,
    badge: `${triggerRules.length} rule${triggerRules.length === 1 ? "" : "s"}`,
    position: { x: 360, y: 0 },
    blockIds: triggerBlockIds,
    fields: Array.from(triggerFieldsMap.values()),
    data: {
      rules: triggerRules,
    },
  };

  // 3. ACTION CARD
  const hasVenueStop = Boolean(walked.stopCall);
  const hasHarnessExit = Boolean(walked.closeCall);
  const protectionPosture: ProtectionPosture =
    hasVenueStop && hasHarnessExit
      ? "venue_and_harness"
      : hasVenueStop
        ? "venue"
        : hasHarnessExit
          ? "harness_only"
          : "none";

  const protectionBadge =
    protectionPosture === "venue_and_harness"
      ? "Door · Venue + Harness"
      : protectionPosture === "venue"
        ? "Door · Venue Stop"
        : protectionPosture === "harness_only"
          ? "Door · Harness Only"
          : "Unprotected";

  const rawQty =
    typeof inputs.qty?.default === "number"
      ? inputs.qty.default
      : typeof inputs.base_qty?.default === "number"
        ? inputs.base_qty.default
        : undefined;
  const orderUsd =
    typeof inputs.order_usd?.default === "number"
      ? inputs.order_usd.default
      : rawQty !== undefined && typeof meta?.latestPrice === "number" && meta.latestPrice > 0
        ? Math.round(rawQty * meta.latestPrice * 100) / 100
        : undefined;
  const stopLossPct =
    typeof inputs.stop_loss_pct?.default === "number"
      ? inputs.stop_loss_pct.default
      : typeof inputs.stop_pct?.default === "number"
        ? inputs.stop_pct.default <= 1
          ? Math.round(inputs.stop_pct.default * 10_000) / 100
          : inputs.stop_pct.default
        : undefined;
  const takeProfitPct =
    typeof inputs.take_profit_pct?.default === "number"
      ? inputs.take_profit_pct.default
      : typeof inputs.tp_pct?.default === "number"
        ? inputs.tp_pct.default <= 1
          ? Math.round(inputs.tp_pct.default * 10_000) / 100
          : inputs.tp_pct.default
        : undefined;
  const maxHoldMs =
    typeof inputs.max_hold_ms?.default === "number"
      ? inputs.max_hold_ms.default
      : undefined;
  const maxHoldHours =
    maxHoldMs !== undefined ? Math.round(maxHoldMs / 3_600_000) : undefined;

  const actionInputKeys = [
    "order_usd",
    "qty",
    "base_qty",
    "stop_loss_pct",
    "stop_pct",
    "risk_atr",
    "trail_atr",
    "take_profit_pct",
    "tp_pct",
    "tp_r",
    "max_hold_ms",
  ];
  const actionFields: EditableField[] = [];
  for (const key of actionInputKeys) {
    const spec = inputs[key];
    if (!spec) continue;
    const { label, unit } = formatInputLabel(key);
    const field = makeField(key, spec, label, unit);
    if (field) actionFields.push(field);
  }

  // Include venue stop wait block in action blockIds so clicking a stop fill highlights Action
  const stopWait = walked.waitNodes.find((w) =>
    w.expr.includes("stop_ord.state"),
  );
  const actionBlockIds = Array.from(
    new Set([
      ...walked.actionBlockIds,
      ...(stopWait ? [stopWait.id] : []),
    ]),
  );

  const actionParts: string[] = [];
  if (orderUsd !== undefined) actionParts.push(`Buy $${orderUsd}`);
  else if (rawQty !== undefined) actionParts.push(`Buy ${rawQty.toLocaleString("en-US")} ${baseSymbol}`);
  if (stopLossPct !== undefined) actionParts.push(`SL -${stopLossPct}%`);
  else if (typeof inputs.risk_atr?.default === "number") actionParts.push(`SL ${inputs.risk_atr.default}× ATR`);
  if (takeProfitPct !== undefined) actionParts.push(`TP +${takeProfitPct}%`);
  else if (typeof inputs.tp_r?.default === "number") actionParts.push(`TP ${inputs.tp_r.default}R`);

  const actionNode: VisualGraphNode = {
    id: "node-action",
    kind: "action",
    title: `Buy ${baseSymbol}`,
    subtitle: actionParts.join(" · ") || "Spot execution & Door protection",
    badge: protectionBadge,
    position: { x: 720, y: 0 },
    blockIds: actionBlockIds,
    fields: actionFields,
    data: {
      side: "buy",
      baseSymbol,
      orderUsd,
      orderQty: rawQty,
      stopLossPct,
      takeProfitPct,
      maxHoldHours,
      protectionPosture,
      protectionBadge,
      sparklineSlot: true,
      entryBlockId: walked.entryCall?.id,
      stopBlockId: walked.stopCall?.id,
      exitBlockId: walked.closeCall?.id,
    },
  };

  const nodes: VisualGraphNode[] = [signalNode, triggerNode, actionNode];
  const edges: VisualGraphEdge[] = [
    {
      id: "edge-signal-trigger",
      source: signalNode.id,
      target: triggerNode.id,
      label: interval,
      animated: true,
    },
    {
      id: "edge-trigger-action",
      source: triggerNode.id,
      target: actionNode.id,
      label: "fires",
      animated: true,
    },
  ];

  const blockToNodeId: Record<string, string> = {};
  for (const n of nodes) {
    for (const blockId of n.blockIds) {
      blockToNodeId[blockId] = n.id;
    }
  }

  return {
    strategyName: strategyJson.name,
    directions: strategyJson.directions ?? "",
    nodes,
    edges,
    blockToNodeId,
  };
}

/**
 * Apply an inline node edit (updating `strategy.inputs[inputKey].default`)
 * and return the updated `agentix: 2` strategy JSON plus recomputed visual graph.
 */
export function patchStrategyFromNodeEdit(
  strategyJson: AgentixStrategyFile,
  edit: NodeEditPatch,
  meta?: VisualGraphMeta,
): { strategy: AgentixStrategyFile; visualGraph: VisualGraph } {
  const cloned: AgentixStrategyFile = JSON.parse(JSON.stringify(strategyJson));
  if (!cloned.inputs || !(edit.inputKey in cloned.inputs)) {
    throw new Error(
      `Unknown strategy input "${edit.inputKey}" on strategy "${strategyJson.name}"`,
    );
  }

  const inputSpec = cloned.inputs[edit.inputKey]!;
  let nextValue: unknown = edit.value;

  if (
    inputSpec.schema.type === "number" ||
    inputSpec.schema.type === "integer"
  ) {
    const num =
      typeof edit.value === "number" ? edit.value : Number(edit.value);
    if (!Number.isFinite(num)) {
      throw new Error(
        `Invalid numeric value for input "${edit.inputKey}": ${String(edit.value)}`,
      );
    }
    let bounded = num;
    if (typeof inputSpec.schema.minimum === "number") {
      bounded = Math.max(inputSpec.schema.minimum, bounded);
    }
    if (typeof inputSpec.schema.maximum === "number") {
      bounded = Math.min(inputSpec.schema.maximum, bounded);
    }
    if (inputSpec.schema.type === "integer") {
      bounded = Math.round(bounded);
    }
    nextValue = bounded;
  }

  inputSpec.default = nextValue;
  if (cloned.tree.kind === "line" && cloned.tree.children[0]?.id === "entry_signal" && cloned.inputs.order_usd) {
    const spec = extractSpecFromStrategy({ ...cloned, directions: "" });
    if (spec.archetype === "cross" && spec.fastMaPeriod >= spec.slowMaPeriod) throw new Error("The fast period must be shorter than the slow period.");
    if (spec.archetype === "rsi" && spec.rsiEntry >= spec.rsiExit) throw new Error("RSI entry must be lower than RSI exit.");
    const refreshed = buildAgentixStrategy(spec);
    const titles = new Map<string, string>();
    function visit(node: AgentixNode, update: boolean) {
      if (update && titles.has(node.id)) node.title = titles.get(node.id);
      if (!update && node.title) titles.set(node.id, node.title);
      if ("children" in node) node.children.forEach(child => visit(child, update));
    }
    visit(refreshed.tree, false);
    visit(cloned.tree, true);
    cloned.directions = refreshed.directions;
    if (cloned.rooms?.bars && refreshed.rooms?.bars) cloned.rooms.bars.last = refreshed.rooms.bars.last;
  }

  return {
    strategy: cloned,
    visualGraph: strategyToVisualGraph(cloned, meta),
  };
}
