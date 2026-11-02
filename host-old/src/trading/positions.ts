import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, stateSchema } from "@agentix/kernel";
import { ACTION_IN_FLIGHT, actionMachine, missionMachine, type MissionState } from "../lifecycle/machines";
import { append, BY_KINDS, fillsOf, type By } from "./journal";

const SideSchema = z.enum(["buy", "sell"]);
export type Side = z.infer<typeof SideSchema>;
// A row as stored: a column that doesn't fit is an error where it is read, never a cast.
export const MissionRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  thread_id: z.number(),
  deployment_id: z.number().nullable(),
  pair: z.string(),
  side: SideSchema,
  started_by: z.enum(BY_KINDS),
  state: stateSchema(missionMachine),
  entry_tried: z.number(),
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
  pair: z.string().nullable(),
  side: SideSchema.nullable(),
  qty_amount: z.string(),
  qty_asset: z.string(),
  qty_decimals: z.number(),
  trigger_price: z.string().nullable(),
  state: stateSchema(actionMachine),
  started_by: z.enum(BY_KINDS),
  mismatches: z.number(),
  reason: z.string().nullable(),
  created_at: z.number(),
});
export type Action = z.infer<typeof ActionRow>;

export const isInFlight = (a: Action) => isOneOf(ACTION_IN_FLIGHT, a.state);

export function getMission(db: Database, id: number): Mission | null {
  return db.query("SELECT * FROM missions WHERE id = ?").get(id) as Mission | null;
}

export const actionsOf = (db: Database, missionId: number): Action[] =>
  db.query("SELECT * FROM actions WHERE mission_id = ? ORDER BY created_at, id").all(missionId) as Action[];

export const getAction = (db: Database, id: string): Action | null => db.query("SELECT * FROM actions WHERE id = ?").get(id) as Action | null;

/** How much of an action has filled: the sum of its fills, in whole units. */
export const filledOf = (db: Database, actionId: string): bigint =>
  fillsOf(db, actionId).reduce((n, f) => n + BigInt(f.qty.amount), 0n);

/** A position is the sum of one mission's own fills, never written anywhere. */
export function positionOf(db: Database, missionId: number): bigint {
  let n = 0n;
  for (const a of actionsOf(db, missionId)) {
    if (a.effect === "open") n += filledOf(db, a.id);
    if (a.effect === "close" || a.effect === "stop") n -= filledOf(db, a.id);
  }
  return n;
}

/** What is left to close: the position minus closes already out. */
export function closableOf(db: Database, missionId: number): bigint {
  let n = positionOf(db, missionId);
  for (const a of actionsOf(db, missionId)) {
    if (a.effect === "close" && isInFlight(a)) n -= BigInt(a.qty_amount) - filledOf(db, a.id);
  }
  return n;
}

// The mission follows its facts. This runs in the same transaction as whatever changed them, so
// there is no crash window between a fill and the mission moving.
export function settleMission(db: Database, missionId: number, by: By = { kind: "host" }): MissionState {
  const m = getMission(db, missionId);
  if (!m) throw new Error(`no mission ${missionId}`);
  const pos = positionOf(db, missionId);
  const actions = actionsOf(db, missionId);
  const busy = actions.some(isInFlight);
  let state = m.state;
  const go = (to: MissionState) => {
    move(db, missionMachine, "missions", missionId, state, to);
    state = to;
  };
  if (state === "opening" && pos > 0n) go("live");
  if (state === "opening" && m.entry_tried && pos === 0n && !busy) go("closed");
  if (state === "live" && pos === 0n) go("closing");
  if (state === "closing" && pos === 0n && !busy) go("closed");
  if (state === "closed" && m.state !== "closed") {
    append(db, { sector_id: m.sector_id, type: "mission.closed", by, cause: String(missionId), content: { mission_id: missionId } });
  }
  return state;
}
