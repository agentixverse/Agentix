import type { Database } from "bun:sqlite";
import { canonicalHash, move, Refusal, sectorMachine } from "@agentix/kernel";
import { append } from "../activity/journal";

export type SectorMode = "paper" | "live";
export type Sector = { id: number; name: string; mode: SectorMode; state: "active" | "archived"; policy: unknown };

type Row = { id: number; name: string; mode: SectorMode; state: Sector["state"]; policy: string | null };
const COLUMNS = "id, name, mode, state, policy";
const decode = (r: Row): Sector => ({ ...r, policy: r.policy ? JSON.parse(r.policy) : {} });

export const listSectors = (db: Database): Sector[] =>
  (db.query(`SELECT ${COLUMNS} FROM sectors ORDER BY id`).all() as Row[]).map(decode);

export function getSector(db: Database, id: number): Sector {
  const r = db.query(`SELECT ${COLUMNS} FROM sectors WHERE id = ?`).get(id) as Row | null;
  if (!r) throw new Refusal(404, `no sector ${id}`);
  return decode(r);
}

/**
 * Idempotently creates the default user and single `"Paper"` sector in mode `"paper"`.
 * Returns `{ userId, sectorId }`.
 */
export function ensureDefaultPaperSector(db: Database): { userId: number; sectorId: number } {
  return db.transaction(() => {
    let user = db.query("SELECT id FROM users ORDER BY id LIMIT 1").get() as { id: number } | null;
    if (!user) {
      user = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(Date.now()) as { id: number };
    }
    let sector = db
      .query("SELECT id FROM sectors WHERE user_id = ? AND mode = 'paper' AND state = 'active' ORDER BY id LIMIT 1")
      .get(user.id) as { id: number } | null;
    if (!sector) {
      const commandId = "default-paper-sector";
      const hash = canonicalHash({ name: "Paper", mode: "paper" });
      sector = db
        .query(
          `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
           VALUES (?, ?, ?, 'Paper', 'paper', 'active', ?) RETURNING id`,
        )
        .get(user.id, commandId, hash, Date.now()) as { id: number };
    }
    return { userId: user.id, sectorId: sector.id };
  }).immediate();
}

/** Retry-safe: the same command id gives back the same sector. */
export function createSector(db: Database, c: { command_id: string; name: string; mode: SectorMode }): { sector: Sector; created: boolean } {
  const hash = canonicalHash({ name: c.name, mode: c.mode });
  return db.transaction(() => {
    const seen = db.query(`SELECT ${COLUMNS}, command_hash FROM sectors WHERE command_id = ?`).get(c.command_id) as
      | (Row & { command_hash: string })
      | null;
    if (seen) {
      if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already made a different sector`);
      const { command_hash: _, ...row } = seen;
      return { sector: decode(row), created: false };
    }
    let user = db.query("SELECT id FROM users ORDER BY id LIMIT 1").get() as { id: number } | null;
    if (!user) {
      user = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(Date.now()) as { id: number };
    }
    const row = db
      .query(
        `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?) RETURNING ${COLUMNS}`,
      )
      .get(user.id, c.command_id, hash, c.name, c.mode, Date.now()) as Row;
    return { sector: decode(row), created: true };
  }).immediate();
}

export function updateSector(db: Database, id: number, c: { name?: string }): Sector {
  if (getSector(db, id).state === "archived") throw new Refusal(409, `sector ${id} is archived`);
  if (c.name !== undefined) db.query("UPDATE sectors SET name = ? WHERE id = ?").run(c.name, id);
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

export function setSectorPolicy(db: Database, id: number, policy: unknown) {
  db.transaction(() => {
    db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify(policy), id);
    append(db, { sector_id: id, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "sector", id }, policy } });
  }).immediate();
  return policy;
}
