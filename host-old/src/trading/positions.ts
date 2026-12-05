import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, row, rows, stateSchema, type MoneyWire } from "@agentix/kernel";
import { ACTION_IN_FLIGHT, actionMachine, missionMachine, type MissionState } from "../lifecycle/machines";
import { accounts, balanceOf } from "./books";
import { settle } from "./engine";
import { BY_KINDS } from "@agentix/spec";
import { append, fillsOf, type By } from "./journal";
import { finishWindDown } from "../reflex/winding";
import { type AssetList, sameAssets } from "../modes/assets";
import { baseAmountOf, baseOf, readTrade, type ReadTrade } from "../modes";
import { places, scaled } from "../threads/market";

// A row as stored: a column that doesn't fit is an error where it is read, never a cast.
export const MissionRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  deployment_id: z.number().nullable(),
  version_id: z.number().nullable().optional(),
  // A mission's coins are its trades' coins; no copies here.
  started_by: z.enum(BY_KINDS),
  state: stateSchema(missionMachine),
});
export type Mission = z.infer<typeof MissionRow>;
export const ActionRow = z.object({
  id: z.string(),
  sector_id: z.number(),
  orb_id: z.number(),
  mission_id: z.number().nullable(),
  thread_id: z.number(),
  kind: z.string(),
  target_id: z.string().nullable(),
  // The mode's own JSON, as sent. A cancel has none.
  trade: z.string().nullable().transform((t) => (t === null ? null : (JSON.parse(t) as Record<string, unknown>))),
  usd: z.number().optional(),
  trade_id: z.string(),
  state: stateSchema(actionMachine),
  started_by: z.enum(BY_KINDS),
  mismatches: z.number(),
  reason: z.string().nullable(),
  decided_price: z.string().nullable(),
  expect: z.string().nullable(),
  ask_block: z.string().nullable(),
  resting_at: z.number().nullable(),
  limits: z.string().nullable().optional(),
  created_at: z.number(),
});
export type Action = z.infer<typeof ActionRow>;

export function tradeOf(a: Action): ReadTrade {
  if (a.trade === null) throw new Error(`${a.id} has no stored trade`);
  return readTrade(a.trade);
}
export const isEntry = (a: Action): boolean => {
  if (a.kind !== "trade" || a.trade === null) return false;
  const t = tradeOf(a);
  return t.mode.openProblem(t.ticket) === null;
}
/** A mission's entry actions, oldest first: the trades it holds. */
export const tradesOf = (db: Database, missionId: number): Action[] =>
  actionsOf(db, missionId).filter((a) => isEntry(a) && a.state !== "failed");
/** How much of an action has asked, in base units: the size's amount. A spend's base amount is unknown until a fill, so it asks `0` (law B (1): `askedOf` can't go negative). */
export const askedOf = (a: Action): bigint => (a.trade === null ? 0n : baseAmountOf(tradeOf(a).mode.moves(tradeOf(a).ticket)));

/** What an action has already spent of its quote coin, in its spend's whole units: the quote legs of its fills, net of a quote fee already inside them (law B (2)), or `filled × price` when a fill reports no `moved` at all. Only a spend-sized action can have spent. */
export function quoteSpentOf(db: Database, actionId: string): bigint {
  const fills = fillsOf(db, actionId);
  const t = getAction(db, actionId);
  const size = t?.trade ? tradeOf(t).mode.moves(tradeOf(t).ticket) : null;
  if (!size || size.kind !== "spend") return 0n;
  const quote = size.spend.asset;
  let spent = 0n;
  for (const f of fills) {
    const moved = f.moved;
    const fee = f.fee?.asset === quote ? BigInt(f.fee.amount) : 0n;
    if (moved) {
      for (const leg of moved) if (leg.asset === quote) spent -= BigInt(leg.amount);
      if (fee > 0n) spent -= fee;
    } else if (f.price) {
      // The price isn't a fee-inclusive amount: layering the fee off it would shrink the measure below the notional itself (law B (2)).
      spent += quoteOfPrice(f.qty, f.price, size.spend.decimals);
    }
  }
  return spent < 0n ? 0n : spent;
}

/** A fill's worth in the quote coin's whole units, ceiling: the base units at the fill's price. Never understates. */
export const quoteOfPrice = (qty: MoneyWire, price: string, quoteDecimals: number): bigint => {
  const n = BigInt(qty.amount) * scaled(price, places(price));
  const exp = qty.decimals + places(price) - quoteDecimals;
  // quote whole units = n / 10^exp: divide ceiling when exp>=0, multiply out when exp<0.
  if (exp >= 0) { const den = 10n ** BigInt(exp); return (n + den - 1n) / den; }
  return n * 10n ** BigInt(-exp);
};

/** The trade a mission opened with, or its trade on one coin: its first entry's. Null if it never sent one. */
export const openingOf = (db: Database, missionId: number, assets?: AssetList): ReadTrade | null => {
  const entries = tradesOf(db, missionId);
  const entry = entries.find((a) => assets === undefined || sameAssets(tradeOf(a).ticket.assets, assets)) ?? (assets === undefined ? entries[0] : undefined);
  return entry ? tradeOf(entry) : null;
}

export const isInFlight = (a: Action) => isOneOf(ACTION_IN_FLIGHT, a.state);

export function getMission(db: Database, id: number): Mission | null {
  return row(MissionRow, db.query("SELECT * FROM missions WHERE id = ?").get(id));
}

// Every mission across sectors (9.2b, app/screens.9): a plain row per mission,
// paged by id. No per-row theardown the sidebar's list does — history opens
// each journal by id, and pays one SELECT with a limit, not one read per row.
export const listMissions = (
  db: Database,
  o: { states?: string[]; from?: number; to?: number; after?: number; limit?: number } = {}
) => {
  const where: string[] = ["id > ?"];
  const args: (number | string)[] = [o.after ?? 0];
  if (o.states?.length) { where.push(`state IN (${o.states.map(() => "?").join(", ")})`); args.push(...o.states); }
  if (o.from !== undefined) { where.push("created_at >= ?"); args.push(o.from); }
  if (o.to !== undefined) { where.push("created_at <= ?"); args.push(o.to); }
  const found = db
    .query(`SELECT id, sector_id, deployment_id, state, created_at FROM missions WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`)
    .all(...args, o.limit ?? 500) as { id: number; sector_id: number; deployment_id: number | null; state: string; created_at: number }[];
  // The list carries the orb a mission traded through first (missions.orb_id is gone, 6.9); a mission
  // that hasn't acted yet names its deployment's first lane.
  return found.map((m) => {
    const { deployment_id, ...rest } = m;
    return {
      ...rest,
      deployment_id,
      orb_id:
        homeOrbOf(db, m.id) ??
        (m.deployment_id === null
          ? 0
          : (
              db
                .query(
                  `SELECT o.id AS orb_id FROM deployment_bindings b
                   JOIN orbs o ON o.instance_id = b.instance_id
                   WHERE b.deployment_id = ? ORDER BY b.handle LIMIT 1`,
                )
                .get(m.deployment_id) as { orb_id: number } | null
            )?.orb_id ?? 0),
    };
  });
};

export const actionsOf = (db: Database, missionId: number): Action[] =>
  rows(ActionRow, db.query("SELECT * FROM actions WHERE mission_id = ? ORDER BY created_at, rowid").all(missionId));

export const getAction = (db: Database, id: string): Action | null => row(ActionRow, db.query("SELECT * FROM actions WHERE id = ?").get(id));

/** How much of an action has filled: the sum of its fills, in whole units. */
export const filledOf = (db: Database, actionId: string): bigint =>
  fillsOf(db, actionId).reduce((n, f) => n + BigInt(f.qty.amount), 0n);

/** The orbs a mission has acted on, in order. */
export const orbsOf = (db: Database, missionId: number): number[] =>
  rows(z.object({ orb_id: z.number() }), db.query("SELECT DISTINCT orb_id FROM actions WHERE mission_id = ? ORDER BY orb_id").all(missionId)).map((r) => r.orb_id);

/** A mission's home orb: the first orb it acted on. Before 6.9 this is what missions.orb_id stored; a
 * mission that has acted nowhere has none (it hasn't traded yet). */
export const homeOrbOf = (db: Database, missionId: number): number | undefined => orbsOf(db, missionId)[0];

/** The missions with a position account on this orb: who holds what where (6.9, replacing missions.orb_id reads). */
export const missionsOnOrb = (db: Database, orbId: number): number[] =>
  [...new Set(rows(z.object({ account: z.string() }), db.query("SELECT DISTINCT account FROM postings WHERE orb_id = ? AND account LIKE 'position:%'").all(orbId)).map((r) => Number(r.account.slice("position:".length))))];

/** A mission's position, coin by coin, from its book account (on one orb when named): never written anywhere else. */
export function positionsOf(db: Database, missionId: number, orbId?: number): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const q = orbId === undefined
    ? db.query("SELECT asset, amount FROM postings WHERE account = ?").all(accounts.position(missionId))
    : db.query("SELECT asset, amount FROM postings WHERE account = ? AND orb_id = ?").all(accounts.position(missionId), orbId);
  for (const p of rows(z.object({ asset: z.string(), amount: z.string() }), q)) {
    out.set(p.asset, (out.get(p.asset) ?? 0n) + BigInt(p.amount));
  }
  return out;
}
export const positionOf = (db: Database, missionId: number, asset?: string, orbId?: number): bigint =>
  asset === undefined ? [...positionsOf(db, missionId, orbId).values()].reduce((n, v) => n + v, 0n) : balanceOf(db, accounts.position(missionId), asset, orbId);
/** How much of one trade its fills hold (entry fills net of any base-coin fee, minus the sells that name it). */
export function heldOfTrade(db: Database, tradeId: string): bigint {
  const entry = getAction(db, tradeId);
  if (!entry || entry.mission_id === null) return 0n;
  // Mirror fillLegs (books.ts): a fee taken from the coin bought was never received, so it can't be sold back.
  let n = fillsOf(db, tradeId).reduce((sum, f) => {
    const fee = f.fee?.asset === f.qty.asset ? BigInt(f.fee.amount) : 0n;
    return sum + BigInt(f.qty.amount) - fee;
  }, 0n);
  for (const a of actionsOf(db, entry.mission_id)) {
    if (a.trade_id === tradeId && !isEntry(a)) n -= filledOf(db, a.id);
  }
  return n < 0n ? 0n : n;
}
/** What one trade can still sell: held, less the sells that name it already in flight. */
export function closableOfTrade(db: Database, tradeId: string): bigint {
  const entry = getAction(db, tradeId);
  if (!entry || entry.mission_id === null) return 0n;
  let n = heldOfTrade(db, tradeId);
  for (const a of actionsOf(db, entry.mission_id)) {
    if (a.trade_id === tradeId && !isEntry(a) && isInFlight(a)) n -= askedOf(a) - filledOf(db, a.id);
  }
  return n < 0n ? 0n : n;
}

/** What is left of one coin to sell: its held amount, less every sell of that coin already in flight (on one orb when named). */
export function closableOf(db: Database, missionId: number, asset?: string, orbId?: number): bigint {
  const coin = (name: string) => {
    let n = positionOf(db, missionId, name, orbId);
    for (const a of actionsOf(db, missionId)) {
      if (a.trade === null || isEntry(a) || !isInFlight(a)) continue;
      if (orbId !== undefined && a.orb_id !== orbId) continue;
      if (baseOf(tradeOf(a).mode.moves(tradeOf(a).ticket)).asset !== name) continue;
      n -= askedOf(a) - filledOf(db, a.id);
    }
    return n < 0n ? 0n : n;
  };
  if (asset !== undefined) return coin(asset);
  return [...positionsOf(db, missionId, orbId).keys()].reduce((n, name) => n + coin(name), 0n);
}

// D3 (context/reports/d1-d6-as-built.md): every kind is named. `host` is a restart or a dust close;
// `venue_order` is only a thread's fill. The door and the officer never close a mission.
function closedBy(by: By): "block" | "scout" | "user" | "kill" | "venue_order" | "host" {
  switch (by.kind) {
    case "host": return "host";
    case "thread": return "venue_order";
    case "composer": return "block";
    case "scout": return "scout";
    case "user": return "user";
    case "policy": return "kill";
    case "door":
    case "compliance":
      throw new Error(`${by.kind} never closes a mission`);
  }
}

function realizedOf(db: Database, sectorId: number, missionId: number): { amount: string; asset: string; decimals: number }[] | null {
  const fills = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill'").all(sectorId, missionId) as { content: string }[];
  if (!fills.length) return [];
  const parsed = fills.map((f) => JSON.parse(f.content) as {
    pnl?: { amount: string; asset: string; decimals: number };
    moved?: { amount: string; asset: string; decimals: number }[];
  });

  // 1. Prefer explicit venue `pnl` when every fill reports it (perps / futures).
  if (parsed.every((c) => c.pnl)) {
    const totals = new Map<string, { amount: bigint; asset: string; decimals: number }>();
    for (const c of parsed) {
      const p = c.pnl!;
      const prev = totals.get(p.asset);
      totals.set(p.asset, {
        asset: p.asset,
        decimals: p.decimals,
        amount: (prev?.amount ?? 0n) + BigInt(p.amount),
      });
    }
    return [...totals.values()].map((t) => ({ amount: String(t.amount), asset: t.asset, decimals: t.decimals }));
  }

  // 2. Spot fallback: net `moved` across all fills of this mission. When flat, base nets to 0 and quote holds realized P&L.
  if (parsed.every((c) => Array.isArray(c.moved) && c.moved.length > 0)) {
    const totals = new Map<string, { amount: bigint; asset: string; decimals: number }>();
    for (const c of parsed) {
      for (const m of c.moved!) {
        const prev = totals.get(m.asset);
        totals.set(m.asset, {
          asset: m.asset,
          decimals: m.decimals,
          amount: (prev?.amount ?? 0n) + BigInt(m.amount),
        });
      }
    }
    const nonZero = [...totals.values()].filter((t) => t.amount !== 0n);
    if (nonZero.length > 0) {
      return nonZero.map((t) => ({ amount: String(t.amount), asset: t.asset, decimals: t.decimals }));
    }
    const first = [...totals.values()][0];
    return first ? [{ amount: "0", asset: first.asset, decimals: first.decimals }] : [];
  }

  return null;
}

/** Closes one mission and journals `mission.closed` in the same transaction. */
export function closeMission(db: Database, missionId: number, by: By = { kind: "host" }): void {
  const m = getMission(db, missionId);
  if (!m || m.state === "closed") return;
  move(db, missionMachine, "missions", missionId, m.state, "closed");
  const alreadyClosed = db.query("SELECT 1 FROM journal WHERE mission_id = ? AND type = 'mission.closed' LIMIT 1").get(missionId);
  if (!alreadyClosed) {
    append(db, { sector_id: m.sector_id, mission_id: missionId, type: "mission.closed", by, cause: String(missionId), content: { realized: realizedOf(db, m.sector_id, missionId), by: closedBy(by) } });
  }
  if (m.deployment_id !== null) finishWindDown(db, m.deployment_id);
}

/** The one way an exploration closes (D6, composer/missions.9): only while it is `exploring` and nothing is in flight. */
export function closeExploration(db: Database, missionId: number, by: By): void {
  const m = getMission(db, missionId);
  if (!m || m.state !== "exploring" || actionsOf(db, missionId).some(isInFlight)) return;
  closeMission(db, missionId, by);
}

// The mission follows its facts. This runs in the same transaction as whatever changed them, so
// there is no crash window between a fill and the mission moving.
export function settleMission(db: Database, missionId: number, by: By = { kind: "host" }, afterCloseFill = false): MissionState {
  const m = getMission(db, missionId);
  if (!m) throw new Error(`no mission ${missionId}`);
  const busy = actionsOf(db, missionId).some(isInFlight);
  // Where the facts put it, decided by the engine; each step is a move the machine allows. Flat when every
  // (orb, coin) balance is zero: balances on different orbs can't net each other away.
  const net = new Map<string, bigint>();
  for (const p of rows(z.object({ orb_id: z.number(), asset: z.string(), amount: z.string() }), db.query("SELECT orb_id, asset, amount FROM postings WHERE account = ?").all(accounts.position(missionId)))) {
    net.set(`${p.orb_id}:${p.asset}`, (net.get(`${p.orb_id}:${p.asset}`) ?? 0n) + BigInt(p.amount));
  }
  const held = [...net.values()].some((v) => v !== 0n) ? 1n : 0n;
  const target = settle({ state: m.state }, held, busy, afterCloseFill);
  if (target === "closed" && m.state !== "closed") {
    closeMission(db, missionId, by);
    return "closed";
  }
  if (m.state !== target) {
    move(db, missionMachine, "missions", missionId, m.state, target);
    if (m.state === "exploring" && target === "live") {
      const first = db.query("SELECT seq FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq ASC LIMIT 1").get(m.sector_id, missionId) as { seq: number } | null;
      if (first) append(db, { sector_id: m.sector_id, mission_id: missionId, type: "mission.live", by, cause: String(missionId), content: { fill: first.seq } });
    }
  }
  return target;
}
