import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, move, row, rows, stateSchema } from "@agentix/kernel";
import { ACTION_IN_FLIGHT, actionMachine, missionMachine, type MissionState } from "../lifecycle/machines";
import { accounts, balanceOf } from "./books";
import { settle } from "./engine";
import { append, BY_KINDS, fillsOf, type By } from "./journal";
import { finishWindDown } from "../reflex/winding";
import { fromKey } from "../modes/assets";

const SideSchema = z.enum(["buy", "sell"]);
export type Side = z.infer<typeof SideSchema>;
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
  assets: z.string().nullable().transform((k) => (k === null ? null : fromKey(k))),
  display: z.string().nullable(),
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
    if (a.effect === "close" && isInFlight(a)) n -= BigInt(a.qty_amount) - filledOf(db, a.id);
  }
  return n;
}

// The mission follows its facts. This runs in the same transaction as whatever changed them, so
// there is no crash window between a fill and the mission moving.
export function settleMission(db: Database, missionId: number, by: By = { kind: "host" }): MissionState {
  const m = getMission(db, missionId);
  if (!m) throw new Error(`no mission ${missionId}`);
  const busy = actionsOf(db, missionId).some(isInFlight);
  // Where the facts put it, decided by the engine; each step is a move the machine allows.
  const target = settle({ state: m.state, entryTried: m.entry_tried === 1 }, positionOf(db, missionId), busy);
  let state = m.state;
  const go = (to: MissionState) => {
    move(db, missionMachine, "missions", missionId, state, to);
    state = to;
  };
  if (state !== target) {
    if (!missionMachine.can(state, target)) go("closing"); // live to closed passes through closing
    go(target);
  }
  if (state === "closed" && m.state !== "closed") {
    append(db, { sector_id: m.sector_id, type: "mission.closed", by, cause: String(missionId), content: { mission_id: missionId } });
    if (m.deployment_id !== null) finishWindDown(db, m.deployment_id);
  }
  return state;
}
