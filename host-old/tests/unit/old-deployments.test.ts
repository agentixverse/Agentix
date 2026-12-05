// Build plan 10.1e: the boot check for deployments from before strategy files. One with no file can't run and
// nothing converts it, so before the door opens each one not stopped is settled, and no row is wiped.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { openOldDeploymentIssue } from "../../src/reflex/adjustments";
import { stopOldDeployments } from "../../src/reflex/winding";
import { standingKills } from "../../src/trading/kills";

const STATES = ["awaiting_approval", "fitting", "deployed", "paused", "winding_down"] as const;

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-paper', 'paper-net', '1.0.0', '{}', 'installed', ?)", [now]);
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h-paper', 'attached', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, instance_id, command_id, network, name, state, created_at) VALUES (1, 1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', ?)", [now]);
  // One old row (no file) in each state that isn't stopped, ids 1 to 5; then an old stopped one, 6, and a file one, 7.
  const add = (id: number, state: string, file: string | null) => {
    db.run("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, file, command_id, command_hash, created_at) VALUES (?, 1, 1, '{}', '1m', ?, ?, ?, 'h', ?)", [id, state, file, `c-d${id}`, now]);
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'trade', (SELECT instance_id FROM orbs WHERE id = 1))", [id]);
  };
  STATES.forEach((state, i) => add(i + 1, state, null));
  add(6, "stopped", null);
  add(7, "deployed", "{}");
  // The deployed old row still holds a trade: winding it down must not close it.
  db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 3, 1, 'composer', 'live', 'c-m1', 'h', ?)", [now]);
  return db;
}

const stateOf = (db: Database, id: number) => (db.query("SELECT state FROM deployments WHERE id = ?").get(id) as { state: string }).state;
const issues = (db: Database) => db.query("SELECT key, kind, summary FROM issues ORDER BY id").all() as { key: string; kind: string; summary: string }[];
const refusals = (db: Database) => db.query("SELECT deployment_id, content FROM journal WHERE type = 'deployment.refused' ORDER BY seq").all() as { deployment_id: number; content: string }[];

describe("deployments from before strategy files, at boot", () => {
  test("awaiting approval or fitting: stopped, with the reason journaled", () => {
    const db = world();
    stopOldDeployments(db, openOldDeploymentIssue);
    expect([stateOf(db, 1), stateOf(db, 2)]).toEqual(["stopped", "stopped"]);
    expect(refusals(db).map((r) => [r.deployment_id, JSON.parse(r.content).reason])).toEqual([
      [1, "it is from before strategy files, so it can't run: redeploy it as a strategy file"],
      [2, "it is from before strategy files, so it can't run: redeploy it as a strategy file"],
    ]);
  });

  test("deployed, paused or winding down: wound down at reduce, nothing it holds closed, with a named issue", () => {
    const db = world();
    stopOldDeployments(db, openOldDeploymentIssue);
    // Nothing open: it stops at once. The deployed one holds a live mission: it winds down, and the mission is left alone.
    expect([stateOf(db, 3), stateOf(db, 4), stateOf(db, 5)]).toEqual(["winding_down", "stopped", "stopped"]);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    expect(standingKills(db, 1).filter((k) => k.reason === "wound_down").map((k) => [k.scope, k.level])).toEqual([[{ kind: "strategy", id: 3 }, "reduce"]]);
    const opened = issues(db);
    expect(opened.map((i) => [i.key, i.kind])).toEqual([["old_deployment:3", "old_deployment"], ["old_deployment:4", "old_deployment"], ["old_deployment:5", "old_deployment"]]);
    expect(opened[0]!.summary).toContain("1 mission(s) are still open, and nothing closes them for you");
    expect(opened[0]!.summary).toContain("redeploy it as a strategy file");
  });

  test("a stopped old row and a file deployment are left as they are, and no row is wiped", () => {
    const db = world();
    stopOldDeployments(db, openOldDeploymentIssue);
    expect([stateOf(db, 6), stateOf(db, 7)]).toEqual(["stopped", "deployed"]);
    expect((db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).n).toBe(7);
  });

  test("a second boot changes nothing: one issue each, one refusal each", () => {
    const db = world();
    stopOldDeployments(db, openOldDeploymentIssue);
    const before = { issues: issues(db), refusals: refusals(db), states: [1, 2, 3, 4, 5, 6, 7].map((id) => stateOf(db, id)) };
    stopOldDeployments(db, openOldDeploymentIssue);
    expect({ issues: issues(db), refusals: refusals(db), states: [1, 2, 3, 4, 5, 6, 7].map((id) => stateOf(db, id)) }).toEqual(before);
  });

  test("the host runs it before the door opens, with or without threads", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/composition/host.ts", import.meta.url), "utf8");
    const at = src.indexOf("stopOldDeployments(d, openOldDeploymentIssue, log);");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(src.indexOf('go("open"', at));
    expect(src.slice(at - 300, at)).not.toContain("if (threads !== null)");
  });
});
