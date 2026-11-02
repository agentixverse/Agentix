import type { Database } from "bun:sqlite";
import { move } from "../lifecycle/machine";
import { sectorMachine } from "../lifecycle/machines";
import { Refusal } from "./errors";

export type Mode = "paper" | "live";
export type Sector = { id: number; name: string; mode: Mode; scout_on: boolean; state: "active" | "archived" };

type Row = { id: number; name: string; mode: Mode; scout_on: number; state: Sector["state"] };
const COLUMNS = "id, name, mode, scout_on, state";
const decode = (r: Row): Sector => ({ ...r, scout_on: r.scout_on === 1 });

export const listSectors = (db: Database) =>
  (db.query(`SELECT ${COLUMNS} FROM sectors ORDER BY id`).all() as Row[]).map(decode);

export function getSector(db: Database, id: number): Sector {
  const r = db.query(`SELECT ${COLUMNS} FROM sectors WHERE id = ?`).get(id) as Row | null;
  if (!r) throw new Refusal(404, `no sector ${id}`);
  return decode(r);
}

/** Retry-safe: the same command id gives back the same sector. */
export function createSector(db: Database, c: { command_id: string; name: string; mode: Mode }): Sector {
  return db.transaction(() => {
    const seen = db.query(`SELECT ${COLUMNS} FROM sectors WHERE command_id = ?`).get(c.command_id) as Row | null;
    if (seen) {
      if (seen.name !== c.name || seen.mode !== c.mode) {
        throw new Refusal(409, `command ${c.command_id} already made a different sector`);
      }
      return decode(seen);
    }
    const row = db
      .query(
        `INSERT INTO sectors (user_id, command_id, name, mode, state, created_at)
         VALUES (1, ?, ?, ?, 'active', ?) RETURNING ${COLUMNS}`
      )
      .get(c.command_id, c.name, c.mode, Date.now()) as Row;
    return decode(row);
  }).immediate();
}

export function updateSector(db: Database, id: number, c: { name?: string; scout_on?: boolean }): Sector {
  getSector(db, id);
  if (c.name !== undefined) db.query("UPDATE sectors SET name = ? WHERE id = ?").run(c.name, id);
  if (c.scout_on !== undefined) db.query("UPDATE sectors SET scout_on = ? WHERE id = ?").run(c.scout_on ? 1 : 0, id);
  return getSector(db, id);
}

export function archiveSector(db: Database, id: number): Sector {
  return db.transaction(() => {
    const s = getSector(db, id);
    if (s.state === "archived") return s;
    const live = db.query("SELECT COUNT(*) AS n FROM orbs WHERE sector_id = ? AND state != 'archived'").get(id) as { n: number };
    if (live.n) throw new Refusal(409, `sector ${id} still has ${live.n} orb(s); archive them first`);
    move(db, sectorMachine, "sectors", id, "active", "archived");
    return getSector(db, id);
  }).immediate();
}
