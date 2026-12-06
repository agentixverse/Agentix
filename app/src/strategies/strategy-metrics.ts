import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { SectorKill } from "@/api/hooks/use-orbs";
import type { TemplateFile } from "@/api/hooks/use-templates";
import type { MissionState } from "@/api/types";
import {
  extractSpotInput,
  parseStrategyDoc,
  primaryOrbCapability,
  walkStrategyTree,
  type StrategyDoc,
  type StrategyNode,
} from "@/components/strategy-builder/types";
import type { Orb } from "@/types/orb";
import { formatAssetName } from "@/utils/format-asset";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";
import { filterRelevantKills } from "@/utils/kill-scope";
import { holdsPosition } from "@/utils/mission-state";

export type ProtectionPosture = "venue_and_harness" | "venue" | "harness_only" | "none";

export interface StrategyTradeLike {
  id: number;
  orb_id?: number | null;
  orb_ids?: number[];
  strategy_name?: string | null;
  mission_state: MissionState;
  realized?: number | null;
  closed_at?: string | number | null;
  updated_at?: string | number | null;
  created_at?: string | number | null;
  opened_at?: string | number | null;
}

export interface StrategyTradeMetrics {
  activeTrades: number;
  totalTrades: number;
  gradedTrades: number;
  totalPnl: number | null;
  winRate: number | null;
  lastTradeAt: number | null;
}

export interface StrategyDocSummary {
  doc: StrategyDoc;
  rawName: string;
  displayName: string;
  venueThread: string | null;
  mode: string;
  pairLabel: string | null;
  intervalLabel: string | null;
  exploreLabel: string | null;
  protectionPosture: ProtectionPosture;
  protectionLabel: string;
  nodeCount: number;
  roomCount: number;
  inputCount: number;
  directions: string | null;
}

export interface StrategyDeploymentItem {
  kind: "deployment";
  deployment: HostDeployment;
  template: TemplateFile | null;
  orb: Orb | null;
  summary: StrategyDocSummary;
  metrics: StrategyTradeMetrics;
  targetId: string;
}

export interface StrategyTemplateItem {
  kind: "template";
  template: TemplateFile;
  summary: StrategyDocSummary;
  targetId: string;
}

export interface StrategyCatalog {
  running: StrategyDeploymentItem[];
  library: StrategyTemplateItem[];
  stopped: StrategyDeploymentItem[];
}

const UPPER_TOKENS = new Set([
  "SOL",
  "BTC",
  "ETH",
  "WBTC",
  "USDC",
  "USDT",
  "USD",
  "SMC",
  "MTF",
  "HTF",
  "LTF",
  "EMA",
  "SMA",
  "RSI",
  "ATR",
  "OB",
  "OCO",
  "DCA",
  "TWAP",
  "VWAP",
  "DEX",
  "LP",
  "PERP",
  "SSL",
  "BSL",
]);

const ACTIVE_DEPLOYMENT_STATES = new Set([
  "deployed",
  "winding_down",
  "paused",
  "awaiting_approval",
  "fitting",
]);

export function isActiveDeploymentState(state: string): boolean {
  return ACTIVE_DEPLOYMENT_STATES.has(state);
}

/** Returns true iff `raw` parses to an `agentix: 2` strategy document. */
export function isAgentixV2File(raw: unknown): boolean {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return false;
    }
  }
  return Boolean(obj && typeof obj === "object" && (obj as { agentix?: unknown }).agentix === 2);
}

/**
 * Turn slug strategy names (`sol-smc-sweep`, `sol-mtf-reclaim`) into clean editorial
 * titles (`SOL SMC Sweep`, `SOL MTF Reclaim`), while leaving human-cased names untouched.
 */
export function formatStrategyName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "Untitled Strategy";
  if (trimmed.includes(" ") && /[A-Z]/.test(trimmed)) return trimmed;
  return trimmed
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => {
      const upper = part.toUpperCase();
      if (UPPER_TOKENS.has(upper)) return upper;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(" ");
}

/** Derive static protection posture from an `agentix: 2` strategy tree. */
export function deriveProtectionPosture(tree: StrategyNode): ProtectionPosture {
  const nodes = walkStrategyTree(tree);
  let hasVenueStop = false;
  let hasHarness = false;

  for (const { node } of nodes) {
    if (node.kind === "watch") {
      hasHarness = true;
    }
    if (node.kind !== "call") continue;
    const tool = node.tool ?? "";
    const spot = extractSpotInput(node);
    const orderType = typeof spot?.type === "string" ? spot.type : "";
    const tags = node.tags ?? [];

    if (
      tags.includes("stop") ||
      orderType === "stop_loss" ||
      orderType === "stop_loss_limit" ||
      orderType === "oco"
    ) {
      hasVenueStop = true;
    }
    if (
      tool.endsWith(".amend") ||
      tool.endsWith(".close") ||
      tags.includes("exit") ||
      orderType === "take_profit" ||
      orderType === "take_profit_limit"
    ) {
      hasHarness = true;
    }
  }

  if (hasVenueStop && hasHarness) return "venue_and_harness";
  if (hasVenueStop) return "venue";
  if (hasHarness) return "harness_only";
  return "none";
}

export function protectionLabelOf(posture: ProtectionPosture): string {
  switch (posture) {
    case "venue_and_harness":
      return "Exchange stop + Agentix exit";
    case "venue":
      return "Exchange stop";
    case "harness_only":
      return "Agentix exit";
    case "none":
      return "No stop-loss";
  }
}

export function describeProtectionPosture(posture: ProtectionPosture): string {
  switch (posture) {
    case "venue":
    case "venue_and_harness":
      return "Stop-losses sit on the exchange, so open positions stay protected even if Agentix goes offline.";
    case "harness_only":
      return "Exits only run while Agentix is online — if your machine goes offline, open positions won't close automatically.";
    case "none":
      return "This strategy opens positions without a stop-loss or exit rule.";
  }
}

export function extractPairLabel(
  doc: StrategyDoc,
  fallbackAssets?: readonly string[],
  assetDisplay?: AssetDisplayOptions,
): string | null {
  const fromInputs = (() => {
    const inputs = doc.inputs;
    if (!inputs) return null;
    const pairInput =
      inputs.pair ??
      Object.values(inputs).find((inp) => inp?.schema?.type === "assets");
    if (pairInput && Array.isArray(pairInput.default) && pairInput.default.length >= 2) {
      return pairInput.default.map(String).filter(Boolean);
    }
    return null;
  })();

  const rawAssets =
    fromInputs && fromInputs.length >= 2
      ? fromInputs
      : fallbackAssets && fallbackAssets.length >= 2
        ? fallbackAssets.map(String).filter(Boolean)
        : null;

  if (!rawAssets || rawAssets.length < 2) return null;
  const formatted = formatPairDisplay(rawAssets, { ...assetDisplay, separator: "/" });
  if (formatted) return formatted;
  const fallback = rawAssets.slice(0, 2).map((a) => formatAssetName(a, assetDisplay)).filter(Boolean);
  return fallback.length >= 2 ? `${fallback[0]}/${fallback[1]}` : null;
}

export function extractIntervalLabel(
  doc: StrategyDoc,
  fallbackInterval?: string,
): string | null {
  if (doc.rooms) {
    for (const room of Object.values(doc.rooms)) {
      const match = /\.bar\.([0-9]+[smhdw])$/i.exec(room.room);
      if (match?.[1]) return match[1];
    }
  }
  if (fallbackInterval && fallbackInterval.trim()) return fallbackInterval.trim();
  if (doc.explore && typeof doc.explore === "object" && doc.explore.every) {
    return doc.explore.every;
  }
  return null;
}

export function formatExploreLabel(explore: StrategyDoc["explore"]): string | null {
  if (!explore) return null;
  if (explore === "once") return "Single run";
  if (typeof explore === "object" && explore.every) return `Every ${explore.every}`;
  return null;
}

export function summarizeStrategyDoc(
  raw: unknown,
  fallbackName = "untitled-strategy",
  opts?: { assets?: readonly string[]; interval?: string; assetDisplay?: AssetDisplayOptions },
): StrategyDocSummary {
  const hasFile = raw !== null && raw !== undefined && raw !== "";
  const doc = hasFile
    ? parseStrategyDoc(raw, fallbackName)
    : {
        agentix: 2 as const,
        name: fallbackName,
        uses: {},
        tree: { id: "root", kind: "line" as const, children: [] },
      };

  const tradeCap = primaryOrbCapability(doc);
  const posture = hasFile ? deriveProtectionPosture(doc.tree) : "none";
  const nodeCount = hasFile ? walkStrategyTree(doc.tree).length : 0;
  const roomCount = doc.rooms ? Object.keys(doc.rooms).length : 0;
  const inputCount = doc.inputs ? Object.keys(doc.inputs).length : 0;

  return {
    doc,
    rawName: doc.name,
    displayName: doc.tree?.title?.trim() || formatStrategyName(doc.name),
    venueThread: tradeCap?.thread || null,
    mode: tradeCap?.mode ?? "spot",
    pairLabel: extractPairLabel(doc, opts?.assets, opts?.assetDisplay),
    intervalLabel: extractIntervalLabel(doc, opts?.interval),
    exploreLabel: formatExploreLabel(doc.explore),
    protectionPosture: posture,
    protectionLabel: protectionLabelOf(posture),
    nodeCount,
    roomCount,
    inputCount,
    directions: doc.directions?.trim() || null,
  };
}

function parseTimestampMs(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e11 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/** Attribute sector trades to a specific strategy deployment (matching strategy_name and optional orbId). */
export function computeStrategyMetrics(
  trades: readonly StrategyTradeLike[],
  opts: { strategyName?: string | null; orbId?: number | null },
): StrategyTradeMetrics {
  const targetName = opts.strategyName?.trim().toLowerCase() ?? "";
  const matched = trades.filter((t) => {
    if (targetName) {
      const tradeName = t.strategy_name?.trim().toLowerCase() ?? "";
      if (tradeName !== targetName) return false;
    } else {
      return false;
    }
    if (typeof opts.orbId === "number" && opts.orbId > 0) {
      if (Array.isArray(t.orb_ids) && t.orb_ids.length > 0) {
        if (!t.orb_ids.includes(opts.orbId)) return false;
      } else if (typeof t.orb_id === "number" && t.orb_id > 0) {
        if (t.orb_id !== opts.orbId) return false;
      }
    }
    return true;
  });

  const activeTrades = matched.filter((m) => holdsPosition(m.mission_state)).length;
  const totalTrades = matched.length;
  const graded = matched.filter(
    (m) =>
      m.mission_state === "closed" &&
      typeof m.realized === "number" &&
      Number.isFinite(m.realized),
  );
  const totalPnl =
    graded.length > 0
      ? graded.reduce((sum, m) => sum + (m.realized as number), 0)
      : null;
  const wins = graded.filter((m) => (m.realized as number) > 0).length;
  const winRate = graded.length > 0 ? (wins / graded.length) * 100 : null;

  let lastTradeAt: number | null = null;
  for (const m of matched) {
    const ts =
      parseTimestampMs(m.closed_at) ??
      parseTimestampMs(m.updated_at) ??
      parseTimestampMs(m.created_at) ??
      parseTimestampMs(m.opened_at);
    if (ts !== null && (lastTradeAt === null || ts > lastTradeAt)) {
      lastTradeAt = ts;
    }
  }

  return {
    activeTrades,
    totalTrades,
    gradedTrades: graded.length,
    totalPnl,
    winRate,
    lastTradeAt,
  };
}

function matchTemplateForDeployment(
  deployment: HostDeployment,
  templates: readonly TemplateFile[],
  parsedName?: string,
): TemplateFile | null {
  if (deployment.template_id != null) {
    const byId = templates.find((t) => t.template_id === deployment.template_id);
    if (byId) return byId;
  }
  if (deployment.upgrade?.hash) {
    const byUpgrade = templates.find((t) => t.hash === deployment.upgrade?.hash);
    if (byUpgrade) return byUpgrade;
  }
  if (parsedName) {
    const byName = templates.find((t) => t.name === parsedName);
    if (byName) return byName;
  }
  return null;
}

/**
 * Build a unified, clutter-free catalog for the Strategies index page:
 * - `running`: active deployments enriched with template, orb, doc summary, and attributed trade KPIs
 * - `library`: ready strategy templates (excluding templates already represented as running when deduplicated, or all templates if desired — here we keep all undeployed templates in `library` so the user never sees duplicate cards for the same strategy)
 * - `stopped`: historical stopped deployments cleanly tucked into the optional `Stopped` tab
 */
export function buildStrategyCatalog(
  templates: readonly TemplateFile[],
  deployments: readonly HostDeployment[],
  orbs: readonly Orb[],
  trades: readonly StrategyTradeLike[],
  assetDisplay?: AssetDisplayOptions,
): StrategyCatalog {
  const v2Templates = templates.filter((t) => isAgentixV2File(t.file));
  const running: StrategyDeploymentItem[] = [];
  const stopped: StrategyDeploymentItem[] = [];
  const runningTemplateIds = new Set<number>();

  for (const d of deployments) {
    const orb = orbs.find((o) => o.id === d.orb_id) ?? null;
    const rawName = (() => {
      if (d.file) {
        try {
          const parsed = JSON.parse(d.file) as { name?: unknown };
          if (typeof parsed?.name === "string" && parsed.name.trim()) return parsed.name.trim();
        } catch {
          // ignore invalid JSON
        }
      }
      return undefined;
    })();
    const template = matchTemplateForDeployment(d, v2Templates, rawName);
    const fallbackName = template?.name ?? rawName ?? `Deployment #${d.id}`;
    const summary = summarizeStrategyDoc(d.file ?? template?.file ?? null, fallbackName, {
      assets: d.assets,
      interval: d.interval,
      assetDisplay,
    });
    const metrics = computeStrategyMetrics(trades, {
      strategyName: rawName ?? template?.name ?? null,
      orbId: d.orb_id,
    });
    const targetId = String(template?.template_id ?? v2Templates[0]?.template_id ?? d.version_id);

    const item: StrategyDeploymentItem = {
      kind: "deployment",
      deployment: d,
      template,
      orb,
      summary,
      metrics,
      targetId,
    };

    if (isActiveDeploymentState(d.state)) {
      running.push(item);
      if (template) runningTemplateIds.add(template.template_id);
    } else {
      stopped.push(item);
    }
  }

  const library: StrategyTemplateItem[] = v2Templates
    .filter((t) => !runningTemplateIds.has(t.template_id))
    .map((t) => ({
      kind: "template",
      template: t,
      summary: summarizeStrategyDoc(t.file, t.name, { assetDisplay }),
      targetId: String(t.template_id),
    }));

  return { running, library, stopped };
}

export type UnifiedStrategyItem = StrategyDeploymentItem | StrategyTemplateItem;

function strategySortBucket(
  item: UnifiedStrategyItem,
  orbs: readonly Orb[],
  kills: readonly SectorKill[],
): number {
  if (item.kind === "deployment") {
    const state = item.deployment.state;
    if (state === "stopped") return 3;
    const relevantKills = filterRelevantKills(kills, {
      orbIds: item.deployment.orb_id ? [item.deployment.orb_id] : [],
      orbs: [...orbs],
      sectorId: item.deployment.sector_id,
    });
    if (relevantKills.length > 0 || state === "awaiting_approval") return 0;
    return 1;
  }
  return 2;
}

/**
 * Build a single unified, deterministically ordered list of all strategies in the sector:
 * 1. Halted or awaiting_approval
 * 2. Live (deployed, fitting, winding_down) & paused
 * 3. Not deployed (templates)
 * 4. Stopped deployments
 */
export function buildUnifiedStrategyList(
  templates: readonly TemplateFile[],
  deployments: readonly HostDeployment[],
  orbs: readonly Orb[],
  trades: readonly StrategyTradeLike[],
  kills: readonly SectorKill[] = [],
  assetDisplay?: AssetDisplayOptions,
): UnifiedStrategyItem[] {
  const catalog = buildStrategyCatalog(templates, deployments, orbs, trades, assetDisplay);
  const all: UnifiedStrategyItem[] = [
    ...catalog.running,
    ...catalog.library,
    ...catalog.stopped,
  ];
  return all
    .map((item, idx) => ({ item, idx, bucket: strategySortBucket(item, orbs, kills) }))
    .sort((a, b) => a.bucket - b.bucket || a.idx - b.idx)
    .map((entry) => entry.item);
}

/** Generate a unique copy name (`<name>-copy`, `<name>-copy-2`, ...) against existing strategy names. */
export function nextDuplicateName(
  baseName: string,
  existingNames: readonly string[],
): string {
  const cleanBase = baseName.trim() || "strategy";
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const first = `${cleanBase}-copy`;
  if (!taken.has(first.toLowerCase())) return first;
  let counter = 2;
  while (taken.has(`${cleanBase}-copy-${counter}`.toLowerCase())) {
    counter += 1;
  }
  return `${cleanBase}-copy-${counter}`;
}

/** Clone an `agentix: 2` strategy JSON document with a new `name`. */
export function cloneStrategyDocForDuplicate(
  raw: unknown,
  newName: string,
): Record<string, unknown> {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const cloned = JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>;
    cloned.name = newName;
    if (cloned.agentix !== 2) cloned.agentix = 2;
    return cloned;
  }
  return {
    agentix: 2,
    name: newName,
    uses: {},
    tree: { id: "root", kind: "line", children: [] },
  };
}
