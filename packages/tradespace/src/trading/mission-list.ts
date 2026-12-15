import type { Database } from "bun:sqlite";
import { z } from "zod";
import { DECIMAL_RE, isOneOf, MISSION_HOLDING, MISSION_OPEN, Money, places, row, rows, scaled, type MoneyWire } from "@agentix/kernel";
import { fillsOf } from "../activity/journal";
import { getSector } from "../user/sectors";
import { decMid } from "./dec-mid";
import { killsOver, levelOf, missionTarget } from "./kills";
import { actionsOf, orbsOf, tradesOf } from "./positions";
import { convertAtQuote, NoValue, USD, type Valuation } from "./valuation";

export type MissionWaitingOn = { id: string; title: string; status: string; rule?: string | null };
export type MissionPipelineStep = { id: string; title: string; state: "done" | "watching" | "upcoming"; rule?: string | null };
export type MissionHeartbeat = {
  strategy_name: string | null;
  pair: string | null;
  interval: string | null;
  last_checked_at: number | null;
  next_check_at: number | null;
  waiting_on: MissionWaitingOn | null;
  steps: MissionPipelineStep[];
};

export type MissionListRow = {
  id: number;
  state: string;
  orb_id: number | null;
  orb_ids: number[];
  created_at: number;
  closed_at?: number | null;
  has_fills: boolean;
  realized: MoneyWire[] | null;
  by: string | null;
  realized_usd: MoneyWire | null;
  unrealized_usd: MoneyWire | null;
  frozen_why: string | null;
  asks_user: boolean;
  strategy_name?: string | null;
  pair?: string | null;
  assets?: string[];
};

export type MissionFigures = {
  avg_entry: string | null;
  unrealized_usd: MoneyWire | null;
  realized_usd: MoneyWire | null;
  fees_usd: MoneyWire | null;
};

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
  "1w": 7 * 24 * 60 * 60_000,
};

function formatAssetShort(raw: string): string {
  return raw.trim().replace(/^[^:]+:/, "").toUpperCase();
}

function formatPairFromAssets(assets: unknown): string | null {
  if (!Array.isArray(assets) || assets.length < 2) return null;
  return assets.slice(0, 2).map((a) => formatAssetShort(String(a))).join("/");
}

const HeartbeatNode = z.looseObject({
  id: z.string().optional(),
  kind: z.string().optional(),
  title: z.string().optional(),
  if: z.string().optional(),
  tool: z.string().optional(),
  children: z.array(z.unknown()).optional(),
  then: z.array(z.unknown()).optional(),
  else: z.array(z.unknown()).optional(),
});

function firstActiveBlock(tree: unknown): { id: string; title: string; rule: string | null } | null {
  const parsed = HeartbeatNode.safeParse(tree);
  if (!parsed.success) return null;
  const n = parsed.data;
  if (n.kind === "wait" || n.kind === "call" || n.kind === "let" || n.kind === "set") {
    const rule = typeof n.if === "string" ? n.if : typeof n.tool === "string" ? n.tool : null;
    return { id: n.id ?? "1", title: n.title ?? n.id ?? "Entry", rule };
  }
  for (const list of [n.children, n.then, n.else]) {
    if (!list) continue;
    for (const child of list) {
      const found = firstActiveBlock(child);
      if (found) return found;
    }
  }
  return null;
}

function findNodeById(tree: unknown, id: string | null): { id: string; title: string; rule: string | null } | null {
  if (id === null) return null;
  const parsed = HeartbeatNode.safeParse(tree);
  if (!parsed.success) return null;
  const n = parsed.data;
  if (n.id === id) {
    const rule = typeof n.if === "string" ? n.if : typeof n.tool === "string" ? n.tool : null;
    return { id: n.id ?? id, title: n.title ?? n.id ?? "Entry", rule };
  }
  for (const list of [n.children, n.then, n.else]) {
    if (!list) continue;
    for (const child of list) {
      const found = findNodeById(child, id);
      if (found) return found;
    }
  }
  return null;
}

function extractEntrySteps(tree: unknown, missionState: string): MissionPipelineStep[] {
  const root = HeartbeatNode.safeParse(tree);
  if (!root.success || !root.data.children) return [];
  const rawSteps: { id: string; title: string; rule: string | null }[] = [];
  for (const childRaw of root.data.children) {
    const childParsed = HeartbeatNode.safeParse(childRaw);
    if (!childParsed.success) continue;
    const child = childParsed.data;
    if (child.kind === "all" || child.kind === "race") break;
    const id = child.id ?? String(rawSteps.length + 1);
    const title = child.kind === "if" ? (child.title ?? "Entry") : (child.title ?? child.id ?? "Step");
    const rule = typeof child.if === "string" ? child.if : typeof child.tool === "string" ? child.tool : null;
    rawSteps.push({ id, title, rule });
  }
  if (isOneOf(MISSION_HOLDING, missionState)) {
    return [...rawSteps.map((s) => ({ ...s, state: "done" as const })), { id: "manage", title: "Manage position", state: "watching" as const, rule: null }];
  }
  return rawSteps.map((s, idx) => ({ ...s, state: idx === 0 ? ("watching" as const) : ("upcoming" as const) }));
}

export function missionHeartbeat(
  db: Database,
  mission: { id: number; deployment_id?: number | null; state: string; assets?: unknown },
): MissionHeartbeat & { resolved_assets?: string[] } {
  let strategy_name: string | null = null;
  let resolvedAssets: string[] = Array.isArray(mission.assets) ? mission.assets.map(String).filter(Boolean) : [];
  let pair: string | null = formatPairFromAssets(resolvedAssets);
  let interval: string | null = null;
  let last_checked_at: number | null = null;
  let waiting_on: MissionWaitingOn | null = null;
  let steps: MissionPipelineStep[] = [];

  if (mission.deployment_id != null) {
    const dep = row(
      z.object({ file: z.string().nullable(), interval: z.string().nullable(), last_bar: z.number().nullable() }),
      db.query("SELECT file, interval, last_bar FROM deployments WHERE id = ?").get(mission.deployment_id),
    );
    if (dep) {
      interval = dep.interval ?? null;
      last_checked_at = typeof dep.last_bar === "number" && dep.last_bar > 0 ? dep.last_bar : null;
      if (dep.file) {
        try {
          const parsedDoc = z
            .looseObject({
              name: z.string().optional(),
              inputs: z.record(z.string(), z.looseObject({ schema: z.record(z.string(), z.unknown()).optional(), default: z.unknown().optional() })).optional(),
              rooms: z.record(z.string(), z.looseObject({ room: z.string().optional() })).optional(),
              tree: z.unknown().optional(),
            })
            .safeParse(JSON.parse(dep.file));
          const doc = parsedDoc.success ? parsedDoc.data : {};
          if (typeof doc.name === "string" && doc.name) strategy_name = doc.name;
          if (!pair && doc.inputs) {
            const pairInput = doc.inputs.pair ?? Object.values(doc.inputs).find((inp) => inp.schema?.type === "assets");
            if (pairInput && Array.isArray(pairInput.default)) {
              resolvedAssets = pairInput.default.map(String).filter(Boolean);
              pair = formatPairFromAssets(resolvedAssets);
            }
          }
          if (!interval && doc.rooms) {
            for (const r of Object.values(doc.rooms)) {
              const m = typeof r.room === "string" ? r.room.match(/\.bar\.([1-9][0-9]*[smhdw])$/) : null;
              if (m) {
                interval = m[1]!;
                break;
              }
            }
          }
          steps = extractEntrySteps(doc.tree, mission.state);
          if (mission.state === "exploring") {
            const first = firstActiveBlock(doc.tree);
            if (first) waiting_on = { id: first.id, title: first.title, status: "Watching", rule: first.rule };
          } else if (isOneOf(MISSION_HOLDING, mission.state)) {
            waiting_on = { id: "manage", title: "Active position", status: "Managing", rule: null };
          }
          const moved = rows(z.object({ content: z.string() }), db.query("SELECT content FROM journal WHERE mission_id = ? AND type = 'block.moved' ORDER BY seq DESC").all(mission.id));
          for (const r of moved) {
            try {
              const content = JSON.parse(r.content) as { block?: unknown; id?: unknown; to?: unknown };
              if (content.to !== "listening") continue;
              const nodeId = typeof content.id === "string" ? content.id : typeof content.block === "string" ? content.block : null;
              const node = findNodeById(doc.tree, nodeId);
              if (node && waiting_on) waiting_on = { id: node.id, title: node.title, status: waiting_on.status, rule: node.rule };
              break;
            } catch {
              continue;
            }
          }
        } catch {
          // ignore malformed strategy file
        }
      }
    }
  }

  const ms = interval ? (INTERVAL_MS[interval] ?? null) : null;
  const now = Date.now();
  const next_check_at = ms != null && isOneOf(MISSION_OPEN, mission.state) ? Math.ceil(now / ms) * ms : null;

  return {
    strategy_name,
    pair,
    interval,
    last_checked_at,
    next_check_at,
    waiting_on,
    steps,
    ...(resolvedAssets.length > 0 ? { resolved_assets: resolvedAssets } : {}),
  };
}

type WireSum = { asset: string; decimals: number; amount: bigint };
type AssetPair = [string, string];
type ParsedFill = {
  orbId: number | undefined;
  pair: AssetPair | null;
  moved: MoneyWire[] | null;
  pnl: MoneyWire | null;
  fee: MoneyWire | null;
};
type ValueBucket = {
  orbId: number | undefined;
  wires: MoneyWire[];
  pairs: AssetPair[];
};

const QUOTE_INTERNAL_DECIMALS = 18;

function addWireSum(map: Map<string, WireSum>, wire: MoneyWire): void {
  const delta = BigInt(wire.amount);
  const prev = map.get(wire.asset);
  if (!prev) {
    map.set(wire.asset, { asset: wire.asset, decimals: wire.decimals, amount: delta });
    return;
  }
  if (prev.decimals === wire.decimals) {
    prev.amount += delta;
    return;
  }
  const decimals = Math.max(prev.decimals, wire.decimals);
  const a = prev.amount * 10n ** BigInt(decimals - prev.decimals);
  const b = delta * 10n ** BigInt(decimals - wire.decimals);
  map.set(wire.asset, { asset: wire.asset, decimals, amount: a + b });
}

function isMoneyWire(v: unknown): v is MoneyWire {
  return (
    !!v &&
    typeof v === "object" &&
    typeof (v as MoneyWire).amount === "string" &&
    typeof (v as MoneyWire).asset === "string" &&
    typeof (v as MoneyWire).decimals === "number"
  );
}

function pairFromUnknown(assets: unknown): AssetPair | null {
  if (!Array.isArray(assets) || assets.length < 2) return null;
  const base = typeof assets[0] === "string" ? assets[0] : null;
  const quote = typeof assets[1] === "string" ? assets[1] : null;
  return base && quote ? [base, quote] : null;
}

function pairFromTradeObject(trade: unknown): AssetPair | null {
  if (!trade || typeof trade !== "object") return null;
  for (const val of Object.values(trade as Record<string, unknown>)) {
    if (val && typeof val === "object" && "assets" in val) {
      const pair = pairFromUnknown((val as { assets?: unknown }).assets);
      if (pair) return pair;
    }
  }
  return null;
}

function missionOrbIds(db: Database, missionId: number, deploymentId?: number | null): number[] {
  const actionOrbs = orbsOf(db, missionId);
  let depId = deploymentId;
  if (depId === undefined) {
    const m = row(z.object({ deployment_id: z.number().nullable() }), db.query("SELECT deployment_id FROM missions WHERE id = ?").get(missionId));
    depId = m?.deployment_id ?? null;
  }
  const laneOrbs =
    depId !== null
      ? rows(
          z.object({ orb_id: z.number() }),
          db
            .query(
              `SELECT DISTINCT o.id AS orb_id FROM deployment_bindings b
               JOIN orbs o ON o.instance_id = b.instance_id
               WHERE b.deployment_id = ? ORDER BY o.id`,
            )
            .all(depId),
        ).map((l) => l.orb_id)
      : [];
  return [...new Set([...actionOrbs, ...laneOrbs])].sort((a, b) => a - b);
}

function parseMissionFills(db: Database, sectorId: number, missionId: number, fallbackOrbId?: number): ParsedFill[] {
  const fillRows = rows(
    z.object({ content: z.string() }),
    db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq ASC").all(sectorId, missionId),
  );
  if (fillRows.length === 0) return [];
  const actions = actionsOf(db, missionId);
  const actionOrb = new Map<string, number>();
  const actionPair = new Map<string, AssetPair>();
  for (const a of actions) {
    actionOrb.set(a.id, a.orb_id);
    const pair = pairFromTradeObject(a.trade);
    if (pair) actionPair.set(a.id, pair);
  }
  const resolvedFallback = fallbackOrbId ?? (actions.length > 0 && new Set(actions.map((a) => a.orb_id)).size === 1 ? actions[0]!.orb_id : undefined);
  const out: ParsedFill[] = [];
  for (const r of fillRows) {
    let parsed: {
      action_id?: unknown;
      assets?: unknown;
      trade?: unknown;
      pnl?: unknown;
      moved?: unknown;
      fee?: unknown;
    };
    try {
      parsed = JSON.parse(r.content) as typeof parsed;
    } catch {
      continue;
    }
    const actionId = typeof parsed.action_id === "string" ? parsed.action_id : null;
    const orbId = (actionId ? actionOrb.get(actionId) : undefined) ?? resolvedFallback;
    const pair = pairFromUnknown(parsed.assets) ?? pairFromTradeObject(parsed.trade) ?? (actionId ? (actionPair.get(actionId) ?? null) : null);
    const movedRaw = Array.isArray(parsed.moved) ? parsed.moved.filter(isMoneyWire) : null;
    const moved = movedRaw && movedRaw.length > 0 ? movedRaw : null;
    const pnl = isMoneyWire(parsed.pnl) ? parsed.pnl : null;
    const fee = isMoneyWire(parsed.fee) ? parsed.fee : null;
    out.push({ orbId, pair, moved, pnl, fee });
  }
  return out;
}

function mapToWires(sums: Map<string, WireSum>, preferredAsset?: string): MoneyWire[] {
  const nonZero: MoneyWire[] = [];
  for (const entry of sums.values()) {
    if (entry.amount !== 0n) nonZero.push({ asset: entry.asset, decimals: entry.decimals, amount: String(entry.amount) });
  }
  if (nonZero.length > 0) return nonZero;
  const preferred = (preferredAsset ? sums.get(preferredAsset) : undefined) ?? [...sums.values()].at(-1);
  return preferred ? [{ asset: preferred.asset, decimals: preferred.decimals, amount: "0" }] : [];
}

function bucketsFromFills(fills: ParsedFill[], pick: "moved" | "fee"): ValueBucket[] | null {
  if (fills.length === 0) return null;
  if (pick === "moved" && !fills.every((f) => f.moved !== null && f.moved.length > 0)) return null;
  const grouped = new Map<number, { orbId: number | undefined; sums: Map<string, WireSum>; pairs: AssetPair[]; preferredQuote?: string }>();
  for (const f of fills) {
    const wires = pick === "moved" ? f.moved! : f.fee ? [f.fee] : [];
    if (wires.length === 0) continue;
    const key = f.orbId ?? -1;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { orbId: f.orbId, sums: new Map(), pairs: [] };
      grouped.set(key, bucket);
    }
    if (f.pair) {
      bucket.pairs.push(f.pair);
      bucket.preferredQuote ??= f.pair[1];
    }
    for (const w of wires) addWireSum(bucket.sums, w);
  }
  if (grouped.size === 0) return [];
  return [...grouped.values()].map((b) => ({
    orbId: b.orbId,
    wires: mapToWires(b.sums, b.preferredQuote),
    pairs: b.pairs,
  }));
}

export function realizedFromFills(db: Database, sectorId: number, missionId: number): MoneyWire[] | null {
  const fills = parseMissionFills(db, sectorId, missionId);
  if (fills.length === 0) return null;
  if (fills.every((f) => f.moved !== null && f.moved.length > 0)) {
    const byMoved = new Map<string, WireSum>();
    let preferredQuote: string | undefined;
    for (const f of fills) {
      if (!preferredQuote && f.pair) preferredQuote = f.pair[1];
      for (const m of f.moved!) addWireSum(byMoved, m);
    }
    return mapToWires(byMoved, preferredQuote);
  }
  const hasAnyMoved = fills.some((f) => f.moved !== null && f.moved.length > 0);
  if (fills.every((f) => f.pnl !== null) || (!hasAnyMoved && fills.some((f) => f.pnl !== null))) {
    const byPnl = new Map<string, WireSum>();
    for (const f of fills) {
      if (f.pnl) addWireSum(byPnl, f.pnl);
    }
    return mapToWires(byPnl);
  }
  return null;
}

function closedRealized(
  db: Database,
  sectorId: number,
  missionId: number,
): { realized: MoneyWire[] | null; by: string | null; closed_at: number | null; fromJournal: boolean } {
  const closedRows = rows(
    z.object({ at: z.number(), content: z.string() }),
    db.query("SELECT at, content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").all(sectorId, missionId),
  );
  const content = closedRows[0] ? (JSON.parse(closedRows[0].content) as { realized?: MoneyWire[] | null; by?: string }) : null;
  const fromJournal = content?.realized !== undefined && content?.realized !== null;
  return {
    realized: fromJournal ? content.realized! : realizedFromFills(db, sectorId, missionId),
    by: content?.by ?? null,
    closed_at: closedRows[0]?.at ?? null,
    fromJournal,
  };
}

function scaleSigned(amount: bigint, fromDecimals: number, toDecimals: number): bigint {
  if (fromDecimals === toDecimals) return amount;
  if (fromDecimals < toDecimals) return amount * 10n ** BigInt(toDecimals - fromDecimals);
  const div = 10n ** BigInt(fromDecimals - toDecimals);
  const mag = amount < 0n ? -amount : amount;
  const rounded = (mag + div / 2n) / div;
  return amount < 0n ? -rounded : rounded;
}

function sameWireTotals(a: readonly MoneyWire[], b: readonly MoneyWire[]): boolean {
  const mapA = new Map<string, WireSum>();
  const mapB = new Map<string, WireSum>();
  for (const w of a) addWireSum(mapA, w);
  for (const w of b) addWireSum(mapB, w);
  const keys = new Set([...mapA.keys(), ...mapB.keys()]);
  for (const k of keys) {
    const sa = mapA.get(k);
    const sb = mapB.get(k);
    const dec = Math.max(sa?.decimals ?? 0, sb?.decimals ?? 0);
    const va = sa ? scaleSigned(sa.amount, sa.decimals, dec) : 0n;
    const vb = sb ? scaleSigned(sb.amount, sb.decimals, dec) : 0n;
    if (va !== vb) return false;
  }
  return true;
}

async function valueBucketUsd(
  bucket: ValueBucket,
  valuation: Valuation,
  mode: "paper" | "live" | "sector",
  sectorId: number,
): Promise<bigint> {
  const nonZero = bucket.wires.filter((w) => BigInt(w.amount) !== 0n);
  if (nonZero.length === 0) return 0n;
  const at = typeof valuation.now === "function" ? valuation.now() : Date.now();
  const maxAgeMs = typeof valuation.maxAgeMs === "number" ? valuation.maxAgeMs : 60_000;
  const baseOpts = { mode, sectorId, ...(bucket.orbId !== undefined ? { orbId: bucket.orbId } : {}) };

  const quoteSet = new Set(bucket.pairs.map(([, q]) => q));
  const commonQuote = quoteSet.size === 1 ? [...quoteSet][0]! : null;
  const baseSet = commonQuote ? new Set(bucket.pairs.filter(([b, q]) => q === commonQuote && b !== q).map(([b]) => b)) : new Set<string>();
  const hasSameQuoteBase = commonQuote !== null && nonZero.some((w) => baseSet.has(w.asset));

  if (commonQuote !== null && hasSameQuoteBase) {
    let quoteTotalE18 = 0n;
    let totalUsd = 0n;
    for (const w of nonZero) {
      if (w.asset === commonQuote) {
        quoteTotalE18 += scaleSigned(BigInt(w.amount), w.decimals, QUOTE_INTERNAL_DECIMALS);
      } else if (baseSet.has(w.asset)) {
        const { quote, source } = await valuation.quoteOf(w.asset, { ...baseOpts, quoteAsset: commonQuote });
        const converted = convertAtQuote(Money.from(w), quote, {
          at,
          maxAgeMs,
          source,
          toAsset: commonQuote,
          toDecimals: QUOTE_INTERNAL_DECIMALS,
        });
        quoteTotalE18 += converted.money.amount;
      } else {
        const { quote, source } = await valuation.quoteOf(w.asset, baseOpts);
        const converted = convertAtQuote(Money.from(w), quote, {
          at,
          maxAgeMs,
          source,
          toAsset: USD.asset,
          toDecimals: USD.decimals,
        });
        totalUsd += converted.money.amount;
      }
    }
    if (quoteTotalE18 !== 0n) {
      const { quote, source } = await valuation.quoteOf(commonQuote, baseOpts);
      const converted = convertAtQuote(Money.of(quoteTotalE18, commonQuote, QUOTE_INTERNAL_DECIMALS), quote, {
        at,
        maxAgeMs,
        source,
        toAsset: USD.asset,
        toDecimals: USD.decimals,
      });
      totalUsd += converted.money.amount;
    }
    return totalUsd;
  }

  let totalUsd = 0n;
  for (const w of nonZero) {
    const { quote, source } = await valuation.quoteOf(w.asset, baseOpts);
    const converted = convertAtQuote(Money.from(w), quote, {
      at,
      maxAgeMs,
      source,
      toAsset: USD.asset,
      toDecimals: USD.decimals,
    });
    totalUsd += converted.money.amount;
  }
  return totalUsd;
}

async function usdTotalBuckets(
  buckets: readonly ValueBucket[],
  valuation: Valuation,
  mode: "paper" | "live" | "sector",
  sectorId: number,
): Promise<MoneyWire | null> {
  try {
    let total = 0n;
    for (const bucket of buckets) {
      total += await valueBucketUsd(bucket, valuation, mode, sectorId);
    }
    return { amount: String(total), asset: USD.asset, decimals: USD.decimals };
  } catch (error) {
    if (!(error instanceof NoValue)) throw error;
    return null;
  }
}

async function valueRealized(
  realized: MoneyWire[] | null,
  fills: ParsedFill[],
  orbIds: readonly number[],
  valuation: Valuation | null,
  mode: "paper" | "live" | "sector",
  sectorId: number,
): Promise<MoneyWire | null> {
  if (!realized || realized.length === 0 || !valuation) return null;
  const fillBuckets = bucketsFromFills(fills, "moved");
  if (fillBuckets && fillBuckets.length > 0 && sameWireTotals(realized, fillBuckets.flatMap((b) => b.wires))) {
    return usdTotalBuckets(fillBuckets, valuation, mode, sectorId);
  }
  const fallbackOrbId = orbIds.length === 1 ? orbIds[0] : undefined;
  const pairs = fills.map((f) => f.pair).filter((p): p is AssetPair => p !== null);
  return usdTotalBuckets([{ orbId: fallbackOrbId, wires: realized, pairs }], valuation, mode, sectorId);
}

async function valueOpenMission(
  fills: ParsedFill[],
  valuation: Valuation | null,
  mode: "paper" | "live" | "sector",
  sectorId: number,
): Promise<MoneyWire | null> {
  if (!valuation) return null;
  const buckets = bucketsFromFills(fills, "moved");
  if (!buckets || buckets.length === 0) return null;
  return usdTotalBuckets(buckets, valuation, mode, sectorId);
}

function avgEntryOf(db: Database, missionId: number): string | null {
  const fills = tradesOf(db, missionId)
    .flatMap((a) => fillsOf(db, a.id))
    .filter((f) => BigInt(f.qty.amount) > 0n && DECIMAL_RE.test(f.price));
  if (!fills.length) return null;
  const moneyPlaces = Math.max(...fills.map((f) => places(f.price)));
  const qtyPlaces = Math.max(...fills.map((f) => f.qty.decimals));
  let totalQty = 0n;
  let totalNotional = 0n;
  for (const f of fills) {
    const qty = BigInt(f.qty.amount) * 10n ** BigInt(qtyPlaces - f.qty.decimals);
    totalQty += qty;
    totalNotional += qty * scaled(f.price, moneyPlaces);
  }
  if (totalQty <= 0n) return null;
  const avg = totalNotional / totalQty;
  if (moneyPlaces === 0) return String(avg);
  const text = avg.toString().padStart(moneyPlaces + 1, "0");
  return `${text.slice(0, -moneyPlaces)}.${text.slice(-moneyPlaces)}`;
}

export async function missionFigures(db: Database, mission: { id: number; sector_id: number; state: string }, valuation: Valuation | null): Promise<MissionFigures> {
  const sector = getSector(db, mission.sector_id);
  const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
  const orbIds = missionOrbIds(db, mission.id);
  const fallbackOrbId = orbIds.length === 1 ? orbIds[0] : undefined;
  const fills = parseMissionFills(db, mission.sector_id, mission.id, fallbackOrbId);
  let realized: MoneyWire[] | null = null;
  if (mission.state === "closed") realized = closedRealized(db, mission.sector_id, mission.id).realized;
  const realized_usd = await valueRealized(realized, fills, orbIds, valuation, mode, mission.sector_id);
  let unrealized_usd: MoneyWire | null = null;
  if (isOneOf(MISSION_HOLDING, mission.state) && valuation) {
    unrealized_usd = await valueOpenMission(fills, valuation, mode, mission.sector_id);
  }
  let fees_usd: MoneyWire | null = null;
  if (valuation) {
    const feeBuckets = bucketsFromFills(fills, "fee");
    if (feeBuckets && feeBuckets.length > 0 && feeBuckets.some((b) => b.wires.some((w) => BigInt(w.amount) !== 0n))) {
      fees_usd = await usdTotalBuckets(feeBuckets, valuation, mode, mission.sector_id);
    }
  }
  return { avg_entry: avgEntryOf(db, mission.id), unrealized_usd, realized_usd, fees_usd };
}

export async function missionLastPrices(
  db: Database,
  mission: { sector_id: number; id?: number; orb_id?: number | null },
  assets: readonly unknown[],
  valuation: Valuation | null,
): Promise<Record<string, string | null>> {
  const sector = getSector(db, mission.sector_id);
  const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
  const orbIds = mission.orb_id != null ? [mission.orb_id] : mission.id !== undefined ? missionOrbIds(db, mission.id) : [];
  const orbId = orbIds.length === 1 ? orbIds[0] : undefined;
  const at = valuation && typeof valuation.now === "function" ? valuation.now() : Date.now();
  const maxAgeMs = valuation && typeof valuation.maxAgeMs === "number" ? valuation.maxAgeMs : 60_000;
  const out: Record<string, string | null> = {};
  for (const asset of assets) {
    if (typeof asset !== "string") continue;
    if (!valuation) {
      out[asset] = null;
      continue;
    }
    try {
      const { quote, source } = await valuation.quoteOf(asset, { mode, sectorId: mission.sector_id, ...(orbId !== undefined ? { orbId } : {}) });
      convertAtQuote(Money.of(1n, asset, 0), quote, { at, maxAgeMs, source, toAsset: USD.asset, toDecimals: USD.decimals });
      out[asset] = quote.bid !== null && quote.ask !== null ? decMid(quote.bid, quote.ask) : null;
    } catch (error) {
      if (!(error instanceof NoValue)) throw error;
      out[asset] = null;
    }
  }
  return out;
}

export async function missionsOfSector(db: Database, sectorId: number, valuation: Valuation | null): Promise<MissionListRow[]> {
  const sector = getSector(db, sectorId);
  const missionRows = rows(
    z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable(), state: z.string(), created_at: z.number() }),
    db.query("SELECT id, sector_id, deployment_id, state, created_at FROM missions WHERE sector_id = ? ORDER BY id DESC").all(sectorId),
  );
  return Promise.all(
    missionRows.map(async (m) => {
      const orb_ids = missionOrbIds(db, m.id, m.deployment_id);
      const orb_id = orb_ids[0] ?? null;
      const fallbackOrbId = orb_ids.length === 1 ? orb_ids[0] : undefined;
      const fills = parseMissionFills(db, sectorId, m.id, fallbackOrbId);
      let realized: MoneyWire[] | null = null;
      let by: string | null = null;
      let closed_at: number | null = null;
      if (m.state === "closed") {
        const closed = closedRealized(db, sectorId, m.id);
        realized = closed.realized;
        by = closed.by;
        closed_at = closed.closed_at;
      }
      const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
      const realized_usd = await valueRealized(realized, fills, orb_ids, valuation, mode, sectorId);
      let unrealized_usd: MoneyWire | null = null;
      if (isOneOf(MISSION_HOLDING, m.state) && valuation) {
        unrealized_usd = await valueOpenMission(fills, valuation, mode, sectorId);
      }
      const over = killsOver(db, missionTarget(db, m));
      const frozen = over.find((k) => k.level === "freeze");
      const frozen_why = levelOf(over) === "freeze" ? (frozen?.why ?? null) : null;
      const AssetsCarrier = z.object({ assets: z.array(z.string()) });
      const actionAssets = tradesOf(db, m.id)
        .map((a) => {
          const tradeObj = a.trade && typeof a.trade === "object" ? a.trade : null;
          if (!tradeObj) return [];
          for (const val of Object.values(tradeObj)) {
            const parsed = AssetsCarrier.safeParse(val);
            if (parsed.success && parsed.data.assets.length >= 2) return parsed.data.assets;
          }
          return [];
        })
        .find((arr) => arr.length >= 2);
      const hb = missionHeartbeat(db, { ...m, ...(actionAssets ? { assets: actionAssets } : {}) });
      return {
        id: m.id,
        state: m.state,
        orb_id,
        orb_ids,
        created_at: m.created_at,
        has_fills: fills.length > 0,
        ...(closed_at !== null ? { closed_at } : {}),
        realized,
        by,
        realized_usd,
        unrealized_usd,
        frozen_why,
        asks_user: false,
        strategy_name: hb.strategy_name,
        pair: hb.pair,
        ...(hb.resolved_assets?.length ? { assets: hb.resolved_assets } : {}),
      } satisfies MissionListRow;
    }),
  );
}
