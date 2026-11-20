import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, row, rows, stateSchema } from "@agentix/kernel";
import { ACTION_IN_FLIGHT, actionMachine, missionMachine, type MissionState } from "../lifecycle/machines";
import { accounts, balanceOf } from "./books";
import { settle } from "./engine";
import { BY_KINDS } from "@agentix/spec";
import { append, fillsOf, type By } from "./journal";
import { finishWindDown } from "../reflex/winding";
import { fromKey } from "../modes/assets";
import { readTrade, type ReadTrade } from "../modes";

// A row as stored: a column that doesn't fit is an error where it is read, never a cast.
export const MissionRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  thread_id: z.number(),
  deployment_id: z.number().nullable(),
  version_id: z.number().nullable().optional(),
  // Stored as one string; read back as the list it is.
  assets: z.string().transform(fromKey),
  display: z.string(),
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
  effect: z.enum(["open", "close", "stop", "cancel"]),
  target_id: z.string().nullable(),
  // The mode's own JSON, as sent. A cancel has none.
  trade: z.string().nullable().transform((t) => (t === null ? null : (JSON.parse(t) as Record<string, unknown>))),
  state: stateSchema(actionMachine),
  started_by: z.enum(BY_KINDS),
  mismatches: z.number(),
  reason: z.string().nullable(),
  created_at: z.number(),
});
export type Action = z.infer<typeof ActionRow>;

/** An action's trade, read through its mode. Only a cancel has none. */
export function tradeOf(a: Action): ReadTrade {
  if (a.trade === null) throw new Error(`${a.id} is a ${a.effect}, with no trade`);
  return readTrade(a.trade);
}

/** How much of the position an action moves, in the units the books keep it in. */
export const askedOf = (a: Action): bigint => (a.trade === null ? 0n : BigInt(tradeOf(a).mode.moves(tradeOf(a).ticket).amount));

/** The trade a mission opened with: its entry's. Null if it never sent one. */
export const openingOf = (db: Database, missionId: number): ReadTrade | null => {
  const entry = actionsOf(db, missionId).find((a) => a.effect === "open");
  return entry ? tradeOf(entry) : null;
};

export const isInFlight = (a: Action) => isOneOf(ACTION_IN_FLIGHT, a.state);

export function getMission(db: Database, id: number): Mission | null {
  return row(MissionRow, db.query("SELECT * FROM missions WHERE id = ?").get(id));
}

export const actionsOf = (db: Database, missionId: number): Action[] =>
  rows(ActionRow, db.query("SELECT * FROM actions WHERE mission_id = ? ORDER BY created_at, id").all(missionId));

export const getAction = (db: Database, id: string): Action | null => row(ActionRow, db.query("SELECT * FROM actions WHERE id = ?").get(id));

/** How much of an action has filled: the sum of its fills, in whole units. */
export const filledOf = (db: Database, actionId: string): bigint =>
  fillsOf(db, actionId).reduce((n, f) => n + BigInt(f.qty.amount), 0n);

/** A position is its mission's account in the books, never written anywhere else. */
export const positionOf = (db: Database, missionId: number): bigint => balanceOf(db, accounts.position(missionId));

/** What is left to close: the position minus closes already out. */
export function closableOf(db: Database, missionId: number): bigint {
  let n = positionOf(db, missionId);
  for (const a of actionsOf(db, missionId)) {
    if (a.effect === "close" && isInFlight(a)) n -= askedOf(a) - filledOf(db, a.id);
  }
  return n;
}

function closedBy(by: By): "block" | "scout" | "user" | "kill" | "venue_order" {
  if (by.kind === "composer") return "block";
  if (by.kind === "scout") return "scout";
  if (by.kind === "user") return "user";
  if (by.kind === "policy") return "kill";
  return "venue_order";
}

function realizedOf(db: Database, sectorId: number, missionId: number): { amount: string; asset: string; decimals: number }[] | null {
  const fills = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill'").all(sectorId, missionId) as { content: string }[];
  if (!fills.length) return [];
  const totals = new Map<string, { amount: bigint; asset: string; decimals: number }>();
  for (const f of fills) {
    const c = JSON.parse(f.content) as { pnl?: { amount: string; asset: string; decimals: number } };
    if (!c.pnl) return null;
    const prev = totals.get(c.pnl.asset);
    totals.set(c.pnl.asset, {
      asset: c.pnl.asset,
      decimals: c.pnl.decimals,
      amount: (prev?.amount ?? 0n) + BigInt(c.pnl.amount),
    });
  }
  return [...totals.values()].map((t) => ({ amount: String(t.amount), asset: t.asset, decimals: t.decimals }));
}

/** Closes one mission and journals `mission.closed` in the same transaction. */
export function closeMission(db: Database, missionId: number, by: By = { kind: "host" }): void {
  const m = getMission(db, missionId);
  if (!m || m.state === "closed") return;
  move(db, missionMachine, "missions", missionId, m.state, "closed");
  append(db, { sector_id: m.sector_id, mission_id: missionId, type: "mission.closed", by, cause: String(missionId), content: { realized: realizedOf(db, m.sector_id, missionId), by: closedBy(by) } });
  if (m.deployment_id !== null) finishWindDown(db, m.deployment_id);
}

// The mission follows its facts. This runs in the same transaction as whatever changed them, so
// there is no crash window between a fill and the mission moving.
export function settleMission(db: Database, missionId: number, by: By = { kind: "host" }, afterCloseFill = false): MissionState {
  const m = getMission(db, missionId);
  if (!m) throw new Error(`no mission ${missionId}`);
  const busy = actionsOf(db, missionId).some(isInFlight);
  // Where the facts put it, decided by the engine; each step is a move the machine allows.
  const target = settle({ state: m.state }, positionOf(db, missionId), busy, afterCloseFill);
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
