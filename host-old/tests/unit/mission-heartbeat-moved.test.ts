// H-S3a: `waiting_on` names the node the composer is holding, read from the latest
// journaled `block.moved` into `listening`, joined to title and `if` from the file.
// A mission with no such entry yet (an old one) keeps the static first block.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { append } from "../../src/trading/journal";
import { missionHeartbeat } from "../../src/trading/mission-list";

const FILE = JSON.stringify({
  name: "Two gates",
  inputs: {},
  rooms: {},
  tree: {
    kind: "line",
    children: [
      { id: "w1", kind: "wait", title: "First gate", if: "price > 1" },
      { id: "w2", kind: "wait", title: "Second gate", if: "price > 2" },
    ],
  },
});

function world() {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = OFF;");
  migrate(db);
  db.query(
    "INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)",
  ).run();
  db.query(
    "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, 1, 1, '{}', '1m', 'deployed', 'd1', 'h', 1, ?)",
  ).run(FILE);
  db.query(
    "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 'user', 'exploring', 'm1', 'h', 1)",
  ).run();
  return db;
}

function moved(db: Database, block: string, from: string, to: string) {
  append(db, {
    sector_id: 1,
    mission_id: 1,
    type: "block.moved",
    by: { kind: "composer" },
    content: { block, id: block, from, to },
  });
}

describe("missionHeartbeat waiting_on (H-S3a)", () => {
  test("passed wait 1 and listening on wait 2 shows wait 2", () => {
    const db = world();
    moved(db, "w1", "idle", "listening");
    moved(db, "w1", "listening", "passed");
    moved(db, "w2", "idle", "listening");
    const hb = missionHeartbeat(db, { id: 1, deployment_id: 1, state: "exploring" });
    expect(hb.waiting_on).toEqual({ id: "w2", title: "Second gate", status: "Watching", rule: "price > 2" });
  });

  test("no block.moved yet keeps the static first block", () => {
    const db = world();
    const hb = missionHeartbeat(db, { id: 1, deployment_id: 1, state: "exploring" });
    expect(hb.waiting_on).toEqual({ id: "w1", title: "First gate", status: "Watching", rule: "price > 1" });
  });

  test("a later passed exit does not move the node back", () => {
    const db = world();
    moved(db, "w1", "idle", "listening");
    moved(db, "w1", "listening", "passed");
    moved(db, "w2", "idle", "listening");
    moved(db, "w2", "listening", "passed");
    moved(db, "w1", "passed", "listening");
    const hb = missionHeartbeat(db, { id: 1, deployment_id: 1, state: "exploring" });
    expect(hb.waiting_on).toEqual({ id: "w1", title: "First gate", status: "Watching", rule: "price > 1" });
  });
});
