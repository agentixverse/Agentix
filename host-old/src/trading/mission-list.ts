// One mission as the sidebar lists it (9.2a, plan Q2/Q3): id, state, the close
// fields from Q1 (`realized`, `by`) and a freeze's `why`. The read for the
// close is the journal. Priced at read time when the close has more than one
// quote asset, priced the same way the host prices (server.ts:386's
// `valuation.value`); a price the host can't read leaves `realized_usd` null
// and the app draws the chart glyph — a missing price is never a failed
// sidebar.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, Money, type MoneyWire, row, rows } from "@agentix/kernel";
import { MISSION_HOLDING, MISSION_OPEN } from "../lifecycle/machines";
import { killsOver, levelOf, missionTarget } from "./kills";
import { orbsOf, tradesOf } from "./positions";
import { fillsOf } from "./journal";
import { decMid } from "./dec-mid";
import { NoValue, type Valuation } from "./valuation";
import { getSector } from "../tradespace/sectors";
import { DECIMAL, places, scaled } from "../threads/market";

export type MissionWaitingOn = {
  id: string;
  title: string;
  status: string;
  rule?: string | null;
};

export type MissionPipelineStep = {
  id: string;
  title: string;
  state: "done" | "watching" | "upcoming";
  rule?: string | null;
};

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
  realized: MoneyWire[] | null;
  by: string | null;
  realized_usd: MoneyWire | null;
  unrealized_usd: MoneyWire | null;
  frozen_why: string | null;
  // 9.5: a block is asking you and the deadline hasn't passed (agent-channel rule 10):
  // the sidebar marks the row while the question is open.
  asks_user: boolean;
  strategy_name?: string | null;
  pair?: string | null;
  assets?: string[];
};

/** What GET /missions/:id's `figures` carries (H-S1): host-priced USD sums and the entry price. */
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

function formatAssetShort(raw: string, chainNativeByCaip2?: ReadonlyMap<string, string>): string {
  const s = raw.trim();
  const nativeMatch = s.match(/^native:((?:eip155|solana):[^:]+)$/i);
  if (nativeMatch) {
    const caip2 = nativeMatch[1]!.toLowerCase().startsWith("eip155:") ? nativeMatch[1]!.toLowerCase() : nativeMatch[1]!;
    return chainNativeByCaip2?.get(caip2) ?? (caip2.startsWith("solana:") ? "SOL" : "ETH");
  }
  const erc20Match = s.match(/^erc20:(eip155:\d+):(0x[0-9a-fA-F]{40})$/i);
  if (erc20Match) {
    const addr = erc20Match[2]!;
    return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
  }
  const splMatch = s.match(/^spl:(solana:[^:]+):([^:]+)$/i);
  if (splMatch) {
    const mint = splMatch[2]!;
    return mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint;
  }
  return s.replace(/^[^:]+:/, "").toUpperCase();
}

function formatPairFromAssets(assets: unknown, chainNativeByCaip2?: ReadonlyMap<string, string>): string | null {
  if (!Array.isArray(assets) || assets.length < 2) return null;
  return assets
    .slice(0, 2)
    .map((a) => formatAssetShort(String(a), chainNativeByCaip2))
    .join("/");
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
    // Stop before the parallel exit management combinator (`all`, `race`, or a `manage` line wrapping exits)
    if (
      child.kind === "all" ||
      child.kind === "race" ||
      (child.kind === "line" &&
        ((child.title ?? "").toLowerCase().includes("manage") ||
          (child.children ?? []).some((c) => {
            const sub = HeartbeatNode.safeParse(c);
            return sub.success && (sub.data.kind === "race" || sub.data.kind === "all");
          })))
    ) {
      break;
    }
    const id = child.id ?? String(rawSteps.length + 1);
    const title = child.kind === "if" ? (child.title ?? "Entry") : (child.title ?? child.id ?? "Step");
    const rule = typeof child.if === "string" ? child.if : typeof child.tool === "string" ? child.tool : null;
    rawSteps.push({ id, title, rule });
  }
  if (isOneOf(MISSION_HOLDING, missionState)) {
    return [
      ...rawSteps.map((s) => ({ ...s, state: "done" as const })),
      { id: "manage", title: "Manage position", state: "watching" as const, rule: null },
    ];
  }
  return rawSteps.map((s, idx) => ({
    ...s,
    state: idx === 0 ? ("watching" as const) : ("upcoming" as const),
  }));
}

/** Lightweight live heartbeat metadata for a mission, derived from its deployment & journal. */
export function missionHeartbeat(
  db: Database,
  mission: { id: number; deployment_id?: number | null; state: string; assets?: unknown },
): MissionHeartbeat & { resolved_assets?: string[] } {
  const chainNativeByCaip2 = new Map(
    db
      .query<{ caip2: string; native: string }, []>("SELECT caip2, native FROM chains")
      .all()
      .map((r) => [r.caip2.toLowerCase(), r.native]),
  );
  let strategy_name: string | null = null;
  let resolvedAssets: string[] = Array.isArray(mission.assets)
    ? mission.assets.map(String).filter(Boolean)
    : [];
  let pair: string | null = formatPairFromAssets(resolvedAssets, chainNativeByCaip2);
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
              inputs: z
                .record(
                  z.string(),
                  z.looseObject({
                    schema: z.record(z.string(), z.unknown()).optional(),
                    default: z.unknown().optional(),
                  }),
                )
                .optional(),
              rooms: z.record(z.string(), z.looseObject({ room: z.string().optional() })).optional(),
              tree: z.unknown().optional(),
            })
            .safeParse(JSON.parse(dep.file));
          const doc = parsedDoc.success ? parsedDoc.data : {};
          if (typeof doc.name === "string" && doc.name) strategy_name = doc.name;
          if (!pair && doc.inputs) {
            const pairInput =
              doc.inputs.pair ??
              Object.values(doc.inputs).find((inp) => inp.schema?.type === "assets");
            if (pairInput && Array.isArray(pairInput.default)) {
              resolvedAssets = pairInput.default.map(String).filter(Boolean);
              pair = formatPairFromAssets(resolvedAssets, chainNativeByCaip2);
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
          // Live node (H-S3a): the latest journaled `block.moved` into `listening` names the node
          // the composer is holding; join its title and `if` from the file. No such entry yet
          // (an old mission) keeps the static answer above.
          const moved = rows(
            z.object({ content: z.string() }),
            db.query("SELECT content FROM journal WHERE mission_id = ? AND type = 'block.moved' ORDER BY seq DESC").all(mission.id),
          );
          for (const r of moved) {
            let content: { block?: unknown; id?: unknown; to?: unknown };
            try {
              content = JSON.parse(r.content) as { block?: unknown; id?: unknown; to?: unknown };
            } catch {
              continue;
            }
            if (content.to !== "listening") continue;
            const nodeId = typeof content.id === "string" ? content.id : typeof content.block === "string" ? content.block : null;
            const node = findNodeById(doc.tree, nodeId);
            if (node && waiting_on) waiting_on = { id: node.id, title: node.title, status: waiting_on.status, rule: node.rule };
            break;
          }
        } catch {
          // ignore malformed strategy file
        }
      }
    }
  }

  const ms = interval ? INTERVAL_MS[interval] ?? null : null;
  const now = Date.now();
  const next_check_at =
    ms != null && isOneOf(MISSION_OPEN, mission.state)
      ? Math.ceil(now / ms) * ms
      : null;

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

type Mission = {
  id: number;
  sector_id: number;
  deployment_id: number | null;
  state: string;
};

/** Derive net realized PnL from a closed mission's `fill` journal entries when `mission.closed.realized` is null. */
export function realizedFromFills(db: Database, sectorId: number, missionId: number): MoneyWire[] | null {
  const fills = rows(
    z.object({ content: z.string() }),
    db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq ASC").all(sectorId, missionId),
  );
  if (fills.length === 0) return null;

  const byPnl = new Map<string, { asset: string; decimals: number; amount: bigint }>();
  const byMoved = new Map<string, { asset: string; decimals: number; amount: bigint }>();

  for (const row of fills) {
    let parsed: { pnl?: MoneyWire | null; moved?: MoneyWire[] | null };
    try {
      parsed = JSON.parse(row.content) as { pnl?: MoneyWire | null; moved?: MoneyWire[] | null };
    } catch {
      continue;
    }
    if (parsed.pnl && typeof parsed.pnl.amount === "string" && typeof parsed.pnl.asset === "string") {
      const key = `${parsed.pnl.asset}:${parsed.pnl.decimals}`;
      const prev = byPnl.get(key) ?? { asset: parsed.pnl.asset, decimals: parsed.pnl.decimals, amount: 0n };
      prev.amount += BigInt(parsed.pnl.amount);
      byPnl.set(key, prev);
    }
    if (Array.isArray(parsed.moved)) {
      for (const m of parsed.moved) {
        if (!m || typeof m.amount !== "string" || typeof m.asset !== "string") continue;
        const key = `${m.asset}:${m.decimals}`;
        const prev = byMoved.get(key) ?? { asset: m.asset, decimals: m.decimals, amount: 0n };
        prev.amount += BigInt(m.amount);
        byMoved.set(key, prev);
      }
    }
  }

  const source = byPnl.size > 0 ? byPnl : byMoved;
  const out: MoneyWire[] = [];
  for (const entry of source.values()) {
    if (entry.amount !== 0n) {
      out.push({ asset: entry.asset, decimals: entry.decimals, amount: String(entry.amount) });
    }
  }
  return out;
}

/** A closed mission's realized legs: the close entry's, else derived from its fills. */
function closedRealized(db: Database, sectorId: number, missionId: number): { realized: MoneyWire[] | null; by: string | null } {
  const closedRows = rows(
    z.object({ content: z.string() }),
    db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").all(sectorId, missionId),
  );
  const content = closedRows[0] ? (JSON.parse(closedRows[0].content) as { realized?: MoneyWire[] | null; by?: string }) : null;
  return { realized: content?.realized ?? realizedFromFills(db, sectorId, missionId), by: content?.by ?? null };
}

/** USD total of money legs, as the list prices them: no price leaves the total null, never 0. */
async function usdTotal(wires: MoneyWire[], valuation: Valuation, mode: "paper" | "live" | "sector", sectorId: number): Promise<MoneyWire | null> {
  try {
    let total = 0n;
    for (const wire of wires) {
      const v = await valuation.value(Money.from(wire), { mode, sectorId });
      total += v.usd.amount;
    }
    return { amount: String(total), asset: "fiat:usd", decimals: 8 };
  } catch (error) {
    if (!(error instanceof NoValue)) throw error;
    return null;
  }
}

/** A mission's fees from its fills: the `fee` legs, summed per asset like the realized legs above. */
function feesFromFills(db: Database, sectorId: number, missionId: number): MoneyWire[] | null {
  const fills = rows(
    z.object({ content: z.string() }),
    db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq ASC").all(sectorId, missionId),
  );
  if (fills.length === 0) return null;
  const byFee = new Map<string, { asset: string; decimals: number; amount: bigint }>();
  for (const row of fills) {
    let fee: MoneyWire | null | undefined;
    try {
      fee = (JSON.parse(row.content) as { fee?: MoneyWire | null }).fee;
    } catch {
      continue;
    }
    if (fee && typeof fee.amount === "string" && typeof fee.asset === "string") {
      const key = `${fee.asset}:${fee.decimals}`;
      const prev = byFee.get(key) ?? { asset: fee.asset, decimals: fee.decimals, amount: 0n };
      prev.amount += BigInt(fee.amount);
      byFee.set(key, prev);
    }
  }
  const out: MoneyWire[] = [];
  for (const entry of byFee.values()) {
    if (entry.amount !== 0n) out.push({ asset: entry.asset, decimals: entry.decimals, amount: String(entry.amount) });
  }
  return out;
}

/** The average entry price over the mission's entry fills, weighted by fill size. BigInt throughout, so the string never carries float noise. */
function avgEntryOf(db: Database, missionId: number): string | null {
  const fills = tradesOf(db, missionId).flatMap((a) => fillsOf(db, a.id)).filter((f) => BigInt(f.qty.amount) > 0n && DECIMAL.test(f.price));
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

/** One mission's figures for GET /missions/:id (H-S1), from the list rows' own reads. */
export async function missionFigures(db: Database, mission: { id: number; sector_id: number; state: string }, valuation: Valuation | null): Promise<MissionFigures> {
  const sector = getSector(db, mission.sector_id);
  const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
  let realized: MoneyWire[] | null = null;
  if (mission.state === "closed") realized = closedRealized(db, mission.sector_id, mission.id).realized;
  const realized_usd = realized !== null && realized.length > 1 && valuation ? await usdTotal(realized, valuation, mode, mission.sector_id) : null;
  let unrealized_usd: MoneyWire | null = null;
  if (isOneOf(MISSION_HOLDING, mission.state) && valuation) {
    const netMoved = realizedFromFills(db, mission.sector_id, mission.id);
    if (netMoved && netMoved.length > 0) unrealized_usd = await usdTotal(netMoved, valuation, mode, mission.sector_id);
  }
  let fees_usd: MoneyWire | null = null;
  if (valuation) {
    const fees = feesFromFills(db, mission.sector_id, mission.id);
    if (fees && fees.length > 0) fees_usd = await usdTotal(fees, valuation, mode, mission.sector_id);
  }
  return { avg_entry: avgEntryOf(db, mission.id), unrealized_usd, realized_usd, fees_usd };
}

/** The last quote price per asset for GET /missions/:id (H-S2b): the midpoint of the same quote valuation uses, null where there is no quote. */
export async function missionLastPrices(db: Database, mission: { sector_id: number }, assets: readonly unknown[], valuation: Valuation | null): Promise<Record<string, string | null>> {
  const sector = getSector(db, mission.sector_id);
  const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
  const out: Record<string, string | null> = {};
  for (const asset of assets) {
    if (typeof asset !== "string") continue;
    if (!valuation) {
      out[asset] = null;
      continue;
    }
    try {
      const { quote } = await valuation.quoteOf(asset, { mode, sectorId: mission.sector_id });
      out[asset] = quote.bid !== null && quote.ask !== null ? decMid(quote.bid, quote.ask) : null;
    } catch (error) {
      if (!(error instanceof NoValue)) throw error;
      out[asset] = null;
    }
  }
  return out;
}

export async function missionsOfSector(db: Database, sectorId: number, valuation: Valuation | null) {
  const sector = getSector(db, sectorId);
  const missionRows = rows(
    z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable(), state: z.string(), created_at: z.number() }),
    db.query("SELECT id, sector_id, deployment_id, state, created_at FROM missions WHERE sector_id = ? ORDER BY id DESC").all(sectorId),
  );
  // The list carries the orb(s) the mission traded on or was deployed to (missions.orb_id is gone, 6.9).
  return Promise.all(
    missionRows.map(async (m) => {
      const actionOrbs = orbsOf(db, m.id);
      const laneOrbs =
        m.deployment_id !== null
          ? rows(
              z.object({ orb_id: z.number() }),
              db
                .query(
                  `SELECT DISTINCT o.id AS orb_id FROM deployment_bindings b
                   JOIN orbs o ON o.instance_id = b.instance_id
                   WHERE b.deployment_id = ? ORDER BY o.id`,
                )
                .all(m.deployment_id),
            ).map((l) => l.orb_id)
          : [];
      const orb_ids = [...new Set([...actionOrbs, ...laneOrbs])].sort((a, b) => a - b);
      const orb_id = orb_ids[0] ?? null;
      let realized: MoneyWire[] | null = null;
      let by: string | null = null;
      if (m.state === "closed") {
        const closed = closedRealized(db, sectorId, m.id);
        realized = closed.realized;
        by = closed.by;
      }
      const mode = (sector.mode === "paper" ? "sector" : "live") as "sector" | "live";
      const realized_usd = realized !== null && realized.length > 1 && valuation ? await usdTotal(realized, valuation, mode, sectorId) : null;
      let unrealized_usd: MoneyWire | null = null;
      if (isOneOf(MISSION_HOLDING, m.state) && valuation) {
        const netMoved = realizedFromFills(db, sectorId, m.id);
        if (netMoved && netMoved.length > 0) unrealized_usd = await usdTotal(netMoved, valuation, mode, sectorId);
      }
      const over = killsOver(db, missionTarget(db, m));
      const frozen = over.find((k) => k.level === "freeze");
      const frozen_why = levelOf(over) === "freeze" ? (frozen?.why ?? null) : null;
      // Whether a block is asking you, unanswered, past its deadline is not (rule 10).
      const asked = db.query("SELECT seq, content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'block.asked' ORDER BY seq DESC").all(sectorId, m.id) as { seq: number; content: string }[];
      let asks_user = false;
      for (const r of asked) {
        const c = JSON.parse(r.content) as { block?: unknown; to?: unknown; deadline?: unknown };
        if (c.to !== "user") continue;
        if (typeof c.deadline !== "number" || Date.now() >= c.deadline) continue;
        const answered = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'user.answered' AND seq > ?").all(sectorId, m.id, r.seq) as { content: string }[];
        if (!answered.some((a) => (JSON.parse(a.content) as { block?: unknown }).block === c.block)) {
          asks_user = true;
          break;
        }
      }
      const AssetsCarrier = z.object({ assets: z.array(z.string()) });
      const actionAssets = tradesOf(db, m.id)
        .map((a) => {
          const tradeObj = a.trade && typeof a.trade === "object" ? a.trade : null;
          if (!tradeObj) return [];
          for (const val of Object.values(tradeObj)) {
            const parsed = AssetsCarrier.safeParse(val);
            if (parsed.success && parsed.data.assets.length >= 2) {
              return parsed.data.assets;
            }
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
        realized,
        by,
        realized_usd,
        unrealized_usd,
        frozen_why,
        asks_user,
        strategy_name: hb.strategy_name,
        pair: hb.pair,
        ...(hb.resolved_assets?.length ? { assets: hb.resolved_assets } : {}),
      } satisfies MissionListRow;
    })
  );
}
