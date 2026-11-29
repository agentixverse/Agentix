/**
 * Unified, pure room-to-chart-feeds parser for Agentix strategies and missions.
 *
 * Resolves `doc.rooms` + `doc.uses` into concrete `ChartFeed[]` descriptors for
 * `GET /market/bars`, mirroring `host-old/src/composer/surface.ts` for network
 * capability projection (e.g. `paper-net` -> `paper-dex`) with zero React
 * dependencies and zero hardcoded external exchanges.
 */
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import type { JournalEntry, TradeDetail } from "@/api/types";
import {
  parseStrategyDoc,
  primaryBarInterval,
  primaryOrbCapability,
  type StrategyDoc,
  type StrategyRoom,
} from "@/components/strategy-builder/types";
import { extractSpotFills } from "@/modes/spot/ledger";
import type { Orb } from "@/types/orb";

const BAR_ROOM_RE = /^market\..*\.bar\.([1-9][0-9]*[smhdw])$/;

export interface ResolvedMarketThread {
  /** Concrete installed bar-serving thread name (e.g. `"paper-dex"`), or the requested name if unresolved. */
  thread: string;
  /** Matched `ThreadRelease`, if installed. */
  release: ThreadRelease | null;
  /** Intervals declared in `capabilities.market_data.intervals`. */
  intervals: string[];
  /** Whether the resolved thread declares `capabilities.simulated === true`. */
  simulated: boolean;
}

export interface ChartFeed {
  /** Stable unique identifier for this feed. */
  id: string;
  /** Room key in `doc.rooms` (e.g. `"bars"`, `"bars_1h"`) or `"primary"` / `"pair-N"` when synthesized. */
  roomKey: string;
  /** Primary tab/header label (e.g. `"SOL/USDC · 5m"`). */
  label: string;
  /** Secondary label (resolved thread name), set ONLY when the feed set spans >1 distinct resolved thread. */
  sublabel?: string;
  /** Handle in `doc.uses` (e.g. `"main"`, `"feed"`). */
  useKey: string;
  /** Whether `doc.uses[useKey]` is an `"orb"` or `"thread"` capability. */
  useKind: "orb" | "thread";
  /** Thread or network declared in `doc.uses[useKey]` (e.g. `"paper-net"`). */
  requestedThread: string;
  /** Concrete bar-serving thread resolved against installed releases (e.g. `"paper-dex"`). */
  resolvedThread: string;
  /** Optional orb id bound to this feed (from deployment `lanes` or fallback orb). */
  orbId?: number;
  /** Native bar interval declared by the room (e.g. `"5m"`, `"15m"`, `"1h"`). */
  interval: string;
  /** Asset pair `[base, quote]` (e.g. `["paper:sol", "paper:usdc"]`). */
  assets: [string, string];
  /** Human-readable pair ticker (e.g. `"SOL/USDC"`). */
  pairLabel: string;
  /** Intervals supported by the resolved market-data thread (empty if unknown). */
  supportedIntervals: string[];
  /** True when the resolved thread declares `capabilities.simulated === true`. */
  simulated: boolean;
  /** True when synthesized (strategy had no bar rooms, or ad-hoc mission without a deployment strategy file). */
  synthetic: boolean;
}

/** Read `capabilities.market_data.intervals` safely from a `ThreadRelease`. */
export function readMarketDataIntervals(release: ThreadRelease | null | undefined): string[] {
  if (!release?.capabilities || typeof release.capabilities !== "object") return [];
  const md = release.capabilities.market_data;
  if (!md || typeof md !== "object") return [];
  const raw = (md as { intervals?: unknown }).intervals;
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function isSimulatedRelease(release: ThreadRelease | null | undefined): boolean {
  return Boolean(release?.capabilities && release.capabilities.simulated === true);
}

/** Format a `[base, quote]` asset list into a clean uppercase ticker (e.g. `"SOL/USDC"`). */
export function formatAssetsLabel(assets: readonly string[]): string {
  if (assets.length < 2) return "SOL/USDC";
  const base = assets[0]!.split(":").pop()?.toUpperCase() || "SOL";
  const quote = assets[1]!.split(":").pop()?.toUpperCase() || "USDC";
  return `${base}/${quote}`;
}

/**
 * Resolve a requested thread or network name (e.g. `"paper-net"`, `"binance-testnet"`)
 * to the installed thread that actually serves `market_data.intervals`.
 */
export function resolveMarketDataThread(
  requestedThread: string,
  threads: readonly ThreadRelease[],
  orbs?: readonly Orb[],
): ResolvedMarketThread {
  const installed = threads.filter((t) => t.state === "installed");
  const direct = installed.find((t) => t.name === requestedThread) ?? null;
  const directIntervals = readMarketDataIntervals(direct);

  // 1. Direct thread already serves market_data intervals (e.g. `paper-dex`, `binance-testnet`, `truemarkets-uat`).
  if (direct && directIntervals.length > 0) {
    return {
      thread: direct.name,
      release: direct,
      intervals: directIntervals,
      simulated: isSimulatedRelease(direct),
    };
  }

  // Determine the network id for projecting extensions that declare `requires.network`.
  const matchingOrb = orbs?.find(
    (o) =>
      o.network === requestedThread ||
      o.threads?.some((ot) => ot.name === requestedThread && ot.state !== "detached"),
  );
  const networkId =
    (typeof direct?.network?.id === "string" && direct.network.id) ||
    matchingOrb?.network ||
    (requestedThread.endsWith("-net") ? requestedThread.slice(0, -4) : requestedThread);

  // 2. Projection via `requires.network` (exact mirror of `host-old/src/composer/surface.ts`).
  const byRequires = installed.find((ext) => {
    const reqNet = ext.requires?.network?.split("@")[0];
    if (!reqNet) return false;
    if (reqNet !== networkId && reqNet !== requestedThread) return false;
    return readMarketDataIntervals(ext).length > 0;
  });
  if (byRequires) {
    return {
      thread: byRequires.name,
      release: byRequires,
      intervals: readMarketDataIntervals(byRequires),
      simulated: isSimulatedRelease(byRequires),
    };
  }

  // 3. Projection via extensions attached to an orb on that network (works even if `GET /threads` omits `requires`).
  if (matchingOrb?.threads?.length) {
    for (const attached of matchingOrb.threads) {
      if (attached.state === "detached") continue;
      const ext = installed.find((t) => t.name === attached.name);
      const ivs = readMarketDataIntervals(ext);
      if (ext && ivs.length > 0) {
        return {
          thread: ext.name,
          release: ext,
          intervals: ivs,
          simulated: isSimulatedRelease(ext),
        };
      }
    }
  }

  // 4. Group or `<networkId>-*` prefix match for bundled network+extension pairs (e.g. `paper-net` -> `paper-dex`).
  const byGroupOrPrefix = installed.find((ext) => {
    if (ext.name === requestedThread) return false;
    const ivs = readMarketDataIntervals(ext);
    if (ivs.length === 0) return false;
    if (ext.group && ext.group === networkId) return true;
    return Boolean(networkId && ext.name.startsWith(`${networkId}-`));
  });
  if (byGroupOrPrefix) {
    return {
      thread: byGroupOrPrefix.name,
      release: byGroupOrPrefix,
      intervals: readMarketDataIntervals(byGroupOrPrefix),
      simulated: isSimulatedRelease(byGroupOrPrefix),
    };
  }

  return {
    thread: requestedThread,
    release: direct,
    intervals: directIntervals,
    simulated: isSimulatedRelease(direct),
  };
}

/** Choose the effective interval for `launchTest` so it honors the user's selected chart timeframe when supported. */
export function pickBacktestInterval(
  selectedTimeframe: string | null | undefined,
  strategyInterval: string,
  supportedIntervals: readonly string[],
): string {
  const desired = selectedTimeframe || strategyInterval;
  if (supportedIntervals.length === 0) return desired;
  if (supportedIntervals.includes(desired)) return desired;
  if (supportedIntervals.includes(strategyInterval)) return strategyInterval;
  return supportedIntervals[0] ?? strategyInterval;
}

function asPair(assets: readonly string[] | undefined): [string, string] | null {
  if (!assets || assets.length < 2) return null;
  const a = String(assets[0] ?? "").trim();
  const b = String(assets[1] ?? "").trim();
  if (!a || !b) return null;
  return [a, b];
}

function resolveRoomAssets(
  room: StrategyRoom,
  doc: StrategyDoc,
  overrideAssets: readonly string[] | undefined,
  fallbackAssets: readonly string[],
): [string, string] {
  const overridePair = asPair(overrideAssets);

  const fromInput = (key: string): [string, string] | null => {
    const inp = doc.inputs?.[key];
    if (Array.isArray(inp?.default) && inp.default.length >= 2) {
      return asPair(inp.default.map(String));
    }
    return null;
  };

  if (Array.isArray(room.assets) && room.assets.length > 0) {
    // Pattern A: `assets: ["pair"]` referencing a strategy input
    if (room.assets.length === 1 && typeof room.assets[0] === "string") {
      if (overridePair) return overridePair;
      const resolved = fromInput(room.assets[0]);
      if (resolved) return resolved;
    }
    // Pattern B: `assets: [{ cel: "pair" }]`
    if (
      room.assets.length === 1 &&
      room.assets[0] &&
      typeof room.assets[0] === "object" &&
      "cel" in room.assets[0]
    ) {
      if (overridePair) return overridePair;
      const celKey = String((room.assets[0] as { cel: unknown }).cel).trim();
      const resolved = fromInput(celKey);
      if (resolved) return resolved;
    }
    // Pattern C: literal pair `["paper:sol", "paper:usdc"]`
    if (
      room.assets.length >= 2 &&
      typeof room.assets[0] === "string" &&
      typeof room.assets[1] === "string"
    ) {
      const literal = asPair([room.assets[0], room.assets[1]]);
      if (literal) return literal;
    }
  }

  if (overridePair) return overridePair;
  const fallbackPair = asPair(fallbackAssets);
  if (fallbackPair) return fallbackPair;
  return ["paper:sol", "paper:usdc"];
}

function makeFeedId(
  roomKey: string,
  thread: string,
  assets: readonly [string, string],
  interval: string,
): string {
  return `${roomKey}:${thread}:${assets[0]},${assets[1]}:${interval}`;
}

function applySublabels(feeds: ChartFeed[]): ChartFeed[] {
  const distinctThreads = new Set(feeds.map((f) => f.resolvedThread).filter(Boolean));
  if (distinctThreads.size <= 1) return feeds;
  return feeds.map((f) => ({
    ...f,
    sublabel: f.resolvedThread || undefined,
  }));
}

function prioritizeOrb(orbs: readonly Orb[] | undefined, orbId: number | undefined): readonly Orb[] | undefined {
  if (!orbs || orbId === undefined) return orbs;
  const match = orbs.find((o) => o.id === orbId);
  if (!match) return orbs;
  return [match, ...orbs.filter((o) => o.id !== orbId)];
}

/**
 * Parse every `market.*.bar.<interval>` room declared by `doc.rooms` + `doc.uses`
 * into deduplicated `ChartFeed` descriptors.
 *
 * Falls back to a single synthesized primary feed when a strategy declares no bar rooms.
 */
export function parseStrategyChartFeeds(
  doc: StrategyDoc | null | undefined,
  threads: readonly ThreadRelease[] = [],
  orbs?: readonly Orb[],
  options?: {
    lanes?: Record<string, { orb_id: number; source?: string }>;
    fallbackOrbId?: number;
    overrideAssets?: readonly string[];
  },
): ChartFeed[] {
  if (!doc) return [];

  const primaryCap = primaryOrbCapability(doc);
  const fallbackAssets = primaryCap?.assets ?? [];
  const rawFeeds: ChartFeed[] = [];
  const seen = new Set<string>();

  for (const [roomKey, room] of Object.entries(doc.rooms ?? {})) {
    if (typeof room.room !== "string") continue;
    const match = room.room.match(BAR_ROOM_RE);
    if (!match) continue;
    const interval = match[1]!;
    const use = doc.uses?.[room.from];
    if (!use) continue;
    const useKind: "orb" | "thread" = "orb" in use ? "orb" : "thread";
    const requestedThread = "orb" in use ? use.orb : use.thread;
    if (!requestedThread) continue;

    const laneOrbId = options?.lanes?.[room.from]?.orb_id;
    const orbId =
      typeof laneOrbId === "number"
        ? laneOrbId
        : useKind === "orb"
          ? options?.fallbackOrbId
          : undefined;

    const resolved = resolveMarketDataThread(
      requestedThread,
      threads,
      prioritizeOrb(orbs, orbId),
    );
    const assets = resolveRoomAssets(room, doc, options?.overrideAssets, fallbackAssets);

    const dedupeKey = `${resolved.thread}\0${assets[0]}\0${assets[1]}\0${interval}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const pairLabel = formatAssetsLabel(assets);
    rawFeeds.push({
      id: makeFeedId(roomKey, resolved.thread || requestedThread, assets, interval),
      roomKey,
      label: `${pairLabel} · ${interval}`,
      useKey: room.from,
      useKind,
      requestedThread,
      resolvedThread: resolved.thread,
      ...(orbId !== undefined ? { orbId } : {}),
      interval,
      assets,
      pairLabel,
      supportedIntervals: resolved.intervals,
      simulated: resolved.simulated,
      synthetic: false,
    });
  }

  if (rawFeeds.length > 0) {
    return applySublabels(rawFeeds);
  }

  // Fallback when a strategy has no `.bar.*` rooms (e.g. `one-trade.json`).
  const useKey = primaryCap?.key ?? "main";
  const requestedThread = primaryCap?.thread ?? "";
  const laneOrbId = options?.lanes?.[useKey]?.orb_id;
  const orbId = typeof laneOrbId === "number" ? laneOrbId : options?.fallbackOrbId;
  const resolved = requestedThread
    ? resolveMarketDataThread(requestedThread, threads, prioritizeOrb(orbs, orbId))
    : { thread: "", release: null, intervals: [], simulated: false };

  const assets: [string, string] =
    asPair(options?.overrideAssets) ??
    asPair(fallbackAssets) ??
    ["paper:sol", "paper:usdc"];
  const interval = primaryBarInterval(doc);
  const pairLabel = formatAssetsLabel(assets);

  return [
    {
      id: makeFeedId("primary", resolved.thread || requestedThread, assets, interval),
      roomKey: "primary",
      label: `${pairLabel} · ${interval}`,
      useKey,
      useKind: "orb",
      requestedThread,
      resolvedThread: resolved.thread,
      ...(orbId !== undefined ? { orbId } : {}),
      interval,
      assets,
      pairLabel,
      supportedIntervals: resolved.intervals,
      simulated: resolved.simulated,
      synthetic: true,
    },
  ];
}

function tryParseStrategyFile(file: string | null | undefined): StrategyDoc | null {
  if (!file || typeof file !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(file);
    if (!parsed || typeof parsed !== "object") return null;
    const rec = parsed as Record<string, unknown>;
    if (!rec.uses || typeof rec.uses !== "object" || !rec.tree || typeof rec.tree !== "object") {
      return null;
    }
    return parseStrategyDoc(parsed);
  } catch {
    return null;
  }
}

function inferAssetNamespace(resolved: ResolvedMarketThread, orb: Orb | undefined): string | null {
  if (resolved.simulated || resolved.thread.startsWith("paper")) return "paper";
  if (orb?.network && orb.network.startsWith("paper")) return "paper";
  if (resolved.thread) {
    const prefix = resolved.thread.split("-")[0];
    if (prefix) return prefix;
  }
  return null;
}

function parsePairString(
  rawPair: string | null | undefined,
  namespace: string | null,
): [string, string] | null {
  if (!rawPair || typeof rawPair !== "string") return null;
  const cleaned = rawPair.trim();
  if (!cleaned) return null;
  const parts = cleaned.split(/[\/-]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const [rawBase, rawQuote] = [parts[0]!, parts[1]!];
  if (rawBase.includes(":") && rawQuote.includes(":")) {
    return [rawBase, rawQuote];
  }
  if (namespace === "paper") {
    return [`paper:${rawBase.toLowerCase()}`, `paper:${rawQuote.toLowerCase()}`];
  }
  if (namespace) {
    return [`${namespace}:${rawBase.toUpperCase()}`, `${namespace}:${rawQuote.toUpperCase()}`];
  }
  return [rawBase, rawQuote];
}

function resolveOrbMarketThread(
  orb: Orb | undefined,
  threads: readonly ThreadRelease[],
  orbs: readonly Orb[] | undefined,
): { requestedThread: string; resolved: ResolvedMarketThread } {
  const installed = threads.filter((t) => t.state === "installed");

  if (orb?.threads?.length) {
    for (const attached of orb.threads) {
      if (attached.state === "detached") continue;
      const ext = installed.find((t) => t.name === attached.name);
      const ivs = readMarketDataIntervals(ext);
      if (ext && ivs.length > 0) {
        return {
          requestedThread: attached.name,
          resolved: {
            thread: ext.name,
            release: ext,
            intervals: ivs,
            simulated: isSimulatedRelease(ext),
          },
        };
      }
    }
  }

  const candidate =
    orb?.network ||
    orb?.threads?.find((t) => t.state !== "detached")?.name ||
    "";
  if (candidate) {
    return {
      requestedThread: candidate,
      resolved: resolveMarketDataThread(candidate, threads, prioritizeOrb(orbs, orb?.id)),
    };
  }

  const firstBarThread = installed.find((t) => readMarketDataIntervals(t).length > 0) ?? null;
  if (firstBarThread) {
    return {
      requestedThread: firstBarThread.name,
      resolved: {
        thread: firstBarThread.name,
        release: firstBarThread,
        intervals: readMarketDataIntervals(firstBarThread),
        simulated: isSimulatedRelease(firstBarThread),
      },
    };
  }

  return {
    requestedThread: "",
    resolved: { thread: "", release: null, intervals: [], simulated: false },
  };
}

/**
 * Parse chart feeds for a live or historical mission:
 * - When `deployment.file` contains a valid strategy JSON, delegates directly to
 *   `parseStrategyChartFeeds` with the deployment's `lanes`, `orb_id`, and `assets`.
 * - Otherwise (ad-hoc / manual mission), resolves the orb's attached market-data
 *   thread and emits one clean `ChartFeed` per distinct traded pair.
 */
export function parseMissionChartFeeds(input: {
  trade: TradeDetail;
  deployment?: HostDeployment | null;
  journalEntries?: readonly JournalEntry[];
  threads?: readonly ThreadRelease[];
  orbs?: readonly Orb[];
}): ChartFeed[] {
  const { trade, deployment, threads = [], orbs } = input;
  const fallbackOrbId = trade.orb_id ?? deployment?.orb_id ?? undefined;

  const doc = tryParseStrategyFile(deployment?.file);
  if (doc) {
    return parseStrategyChartFeeds(doc, threads, orbs, {
      lanes: deployment?.lanes,
      fallbackOrbId,
      overrideAssets: deployment?.assets,
    });
  }

  const orb = fallbackOrbId !== undefined ? orbs?.find((o) => o.id === fallbackOrbId) : undefined;
  const { requestedThread, resolved } = resolveOrbMarketThread(orb, threads, orbs);
  const namespace = inferAssetNamespace(resolved, orb);

  const entries = input.journalEntries ? [...input.journalEntries] : [...(trade.journal ?? [])];
  const fills = extractSpotFills(entries, trade.trading_pair ?? null);

  const pairs: Array<[string, string]> = [];
  const seenPairs = new Set<string>();
  const addPair = (pair: [string, string] | null) => {
    if (!pair) return;
    const key = `${pair[0]}\0${pair[1]}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    pairs.push(pair);
  };

  for (const fill of fills) {
    if (fill.baseAsset && fill.quoteAsset) {
      addPair([fill.baseAsset, fill.quoteAsset]);
    } else if (fill.pair) {
      addPair(parsePairString(fill.pair, namespace));
    }
  }

  if (pairs.length === 0) {
    addPair(asPair(deployment?.assets));
    addPair(parsePairString(trade.trading_pair, namespace));
  }

  if (pairs.length === 0) return [];

  const interval =
    deployment?.interval ||
    (resolved.intervals.includes("5m") ? "5m" : resolved.intervals[0] ?? "5m");

  const feeds: ChartFeed[] = pairs.map((assets, idx) => {
    const roomKey = idx === 0 ? "primary" : `pair-${idx + 1}`;
    const pairLabel = formatAssetsLabel(assets);
    return {
      id: makeFeedId(roomKey, resolved.thread || requestedThread, assets, interval),
      roomKey,
      label: `${pairLabel} · ${interval}`,
      useKey: "main",
      useKind: "orb",
      requestedThread,
      resolvedThread: resolved.thread,
      ...(fallbackOrbId !== undefined ? { orbId: fallbackOrbId } : {}),
      interval,
      assets,
      pairLabel,
      supportedIntervals: resolved.intervals,
      simulated: resolved.simulated,
      synthetic: true,
    };
  });

  return applySublabels(feeds);
}
