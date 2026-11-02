import type { Database } from "bun:sqlite";
import { move } from "../lifecycle/machine";
import { missionMachine, type ActionState, type MissionState } from "../lifecycle/machines";
import { append, fillsOf, type By } from "./journal";

export type Side = "buy" | "sell";
export type Mission = {
  id: number;
  sector_id: number;
  orb_id: number;
  thread_id: number;
  deployment_id: number | null;
  pair: string;
  side: Side;
  started_by: By["kind"];
  state: MissionState;
  entry_tried: number;
};
export type Action = {
  id: string;
  sector_id: number;
  orb_id: number;
  mission_id: number | null;
  thread_id: number;
  kind: string;
  effect: "open" | "close" | "stop" | "cancel";
  target_id: string | null;
  pair: string | null;
  side: Side | null;
  qty_amount: string;
  qty_asset: string;
  qty_decimals: number;
  trigger_price: string | null;
  state: ActionState;
  started_by: By["kind"];
  mismatches: number;
  reason: string | null;
  created_at: number;
};

export const IN_FLIGHT: readonly ActionState[] = ["requested", "sent", "unknown", "resting"];
export const isInFlight = (a: Action) => IN_FLIGHT.includes(a.state);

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
