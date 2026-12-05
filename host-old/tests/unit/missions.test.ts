// 9.2b: GET /missions' reader. Rule: app/screens.9 (history reads GET /missions,
// with state, from and to, paged by mission id). Returned missions from two sectors.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { listMissions } from "../../src/trading/positions";

const T0 = 1_793_106_000_000;

/** Two sectors. Sector 1 runs missions 7, 8, 10; sector 2 runs mission 9. */
function world() {
  const db = new Database(":memory:", { strict: true });
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);
  for (const s of [1, 2]) db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (?, 1, ?, 'Desk', 'paper', 'active', ?)", [s, `c-s${s}`, T0]);
  for (const [orb, sector] of [[1, 1], [2, 2]] as const) {
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (?, ?, ?, 'paper-net', 'Main', 'connected', ?)", [orb, sector, `c-o${orb}`, T0]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', '{}', 'installed', ?)", [`h${orb}`, `n${orb}`, T0]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (?, (SELECT sector_id FROM orbs WHERE id = ?), 'n', ?, 'attached', ?)", [orb, orb, `h${orb}`, T0]); db.run("UPDATE orbs SET instance_id = ? WHERE id = ?", [orb, orb]);
  }
  for (const [id, sector, orb, state, at] of [[7, 1, 1, "live", T0], [8, 1, 1, "closed", T0 + 1000], [10, 1, 1, "exploring", T0 + 2000], [9, 2, 2, "live", T0 + 3000]] as const) {
    db.run(
      "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, NULL, 'user', ?, ?, 'x', ?)",
      [id, sector, state, `c-m${id}`, at]
    );
  }
  return db;
}

describe("GET /missions' reader (app/screens.9)", () => {
  test("it returns missions from two sectors, with their sector_ids", () => {
    const all = listMissions(world());
    expect(all.map((m) => m.id)).toEqual([7, 8, 9, 10]);
    expect(all.map((m) => m.sector_id)).toEqual([1, 1, 2, 1]);
  });

  test("state filters exactly, and a list of states filters any of them", () => {
    const db = world();
    expect(listMissions(db, { states: ["live"] }).map((m) => m.id)).toEqual([7, 9]);
    expect(listMissions(db, { states: ["closed", "exploring"] }).map((m) => m.id)).toEqual([8, 10]);
  });

  test("from and to bound created_at", () => {
    const db = world();
    expect(listMissions(db, { from: T0 + 1000, to: T0 + 2000 }).map((m) => m.id)).toEqual([8, 10]);
    expect(listMissions(db, { from: T0 + 2001 }).map((m) => m.id)).toEqual([9]);
  });

  test("after pages by mission id", () => {
    const db = world();
    expect(listMissions(db, { after: 7, limit: 2 }).map((m) => m.id)).toEqual([8, 9]);
    expect(listMissions(db, { after: 9, limit: 2 }).map((m) => m.id)).toEqual([10]);
  });
});
