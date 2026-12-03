import type { HostDeployment } from "@/api/hooks/use-deployments";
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
import { holdsPosition } from "@/utils/mission-state";

export type ProtectionPosture = "venue_and_harness" | "venue" | "harness_only" | "none";

export interface StrategyTradeLike {
  id: number;
  orb_id?: number | null;
  orb_ids?: number[];
  strategy_name?: string | null;
  mission_state: MissionState;
  realized?: number | null;
}

export interface StrategyTradeMetrics {
  activeTrades: number;
  totalTrades: number;
  gradedTrades: number;
  totalPnl: number | null;
  winRate: number | null;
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
      return "Venue + Harness";
    case "venue":
      return "Venue Stop";
    case "harness_only":
      return "Harness Only";
    case "none":
      return "Unprotected";
  }
}

export function extractPairLabel(
  doc: StrategyDoc,
  fallbackAssets?: readonly string[],
): string | null {
  const fromInputs = (() => {
    const inputs = doc.inputs;
    if (!inputs) return null;
    const pairInput =
      inputs.pair ??
      Object.values(inputs).find((inp) => inp?.schema?.type === "assets");
    if (pairInput && Array.isArray(pairInput.default) && pairInput.default.length >= 2) {
      return pairInput.default.map((a) => formatAssetName(String(a))).filter(Boolean);
    }
    return null;
  })();

  const assets =
    fromInputs && fromInputs.length >= 2
      ? fromInputs
      : fallbackAssets && fallbackAssets.length >= 2
        ? fallbackAssets.map((a) => formatAssetName(a)).filter(Boolean)
        : null;

  if (!assets || assets.length < 2) return null;
  return `${assets[0]}/${assets[1]}`;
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
  opts?: { assets?: readonly string[]; interval?: string },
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
    displayName: formatStrategyName(doc.name),
    venueThread: tradeCap?.thread || (tradeCap?.orbId !== undefined ? `orb #${tradeCap.orbId}` : null),
    mode: tradeCap?.mode ?? "spot",
    pairLabel: extractPairLabel(doc, opts?.assets),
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

  return {
    activeTrades,
    totalTrades,
    gradedTrades: graded.length,
    totalPnl,
    winRate,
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
      summary: summarizeStrategyDoc(t.file, t.name),
      targetId: String(t.template_id),
    }));

  return { running, library, stopped };
}
