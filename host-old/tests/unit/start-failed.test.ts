// deployments.mdx rule 5: a deployment whose program can't start opens no exploration; the reason is
// shown to the owner. 10 ticks with the program not running: 0 explorations, exactly 1 open issue with
// the refusal sentence. Once the program starts, the issue resolves and an exploration opens.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { tickExplorations } from "../../src/composer/schedule";
import { openStartFailedIssue, resolveStartFailedIssue } from "../../src/reflex/adjustments";
import { createDeployment, approveDeployment } from "../../src/reflex/commands";
import { admit } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { installEverything } from "../fixtures/install";

const ROOM = "market.test.prices";
const ERR = "nobody declares the room market.paper-net.paper:sol-paper:usdc.bar.1m";

const strategyFile = (explore: unknown, room: string): string =>
  JSON.stringify({
    agentix: 2,
    name: "t",
    explore,
    directions: "test",
    uses: { main: { orb: "test" } },
    rooms: { prices: { from: "main", room, last: 1, wake: "each" } },
    tree: { id: "t_0", kind: "line", children: [{ id: "t_1", kind: "let", title: "t", values: { ok: "true" } }] },
  });

const releaseManifest = (version: string) =>
  Manifest.parse({
    name: "test",
    version,
    author: "test",
    hosts: [],
    permissions: [],
    account: "Test.",
    network: { id: "paper", custody: "thread" },
    rooms: { [ROOM]: { body: { type: "object", properties: { x: { type: "number" } } } } },
    capabilities: { simulated: true, statement: {}, trade: { spot: { order_types: ["market"] } }, instruments: { kinds: ["spot"] } },
  });

const TRADE = { spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } };

// A version with an entry and an exit, as composer-deploy.test.ts stores, so the template isn't a draft.
const trendTrade = (): string =>
  JSON.stringify({
    agentix: 2,
    name: "trend-trade",
    uses: { main: { orb: "test" } },
    inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:a", "x:USDC"] } },
    tree: {
      id: "root", kind: "line",
      children: [
        { id: "buy", kind: "call", tags: ["entry"], tool: "main.trade", deadline: "30s", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } }, as: "entry" },
        { id: "stop", kind: "call", tags: ["stop"], tool: "main.trade", deadline: "30s", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } } }, as: "stop_ord" },
        { id: "wait_stop", kind: "wait", if: "stop_ord.state == 'filled'" },
      ],
    },
  });

function world(): Database {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v', ?, ?)", [trendTrade(), now]);
  admit(db, releaseManifest("1.0.0"), {}, sha256("test-1.0.0"), () => {});
  installEverything(db, 1);
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'test', ?, 'attached', ?)", [sha256("test-1.0.0"), now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  const r = createDeployment(db, { command_id: "c-d1", version_id: 1, sector_id: 1, trade: TRADE, interval: "1m", file: strategyFile({ every: "1m" }, ROOM) }, null);
  if (r.created) approveDeployment(db, r.deployment.id, r.deployment.values_hash);
  return db;
}

const openIssue = (db: Database, depId: number) =>
  db.query("SELECT id, kind, summary, state FROM issues WHERE key = ? AND state = 'open'").get(`start_failed:${depId}`) as { id: number; kind: string; summary: string; state: string } | null;

describe("a deployment whose program failed to start (rule 5)", () => {
  test("10 ticks with the program not running: 0 explorations, 1 open issue with the refusal sentence", () => {
    const db = world();
    const depId = (db.query("SELECT id FROM deployments WHERE command_id = 'c-d1'").get() as { id: number }).id;
    let created = 0;
    for (let i = 0; i < 10; i++) {
      // Each tick, the composer tries to start, fails, and records the reason; the schedule opens nothing.
      openStartFailedIssue(db, { id: depId, sector_id: 1 }, ERR);
      created += tickExplorations(db, 1000 + i * 1000, new Set()).length;
      db.run("UPDATE missions SET state = 'closed' WHERE deployment_id = ? AND state = 'exploring'", [depId]);
    }
    expect(created).toBe(0);
    expect(db.query("SELECT COUNT(*) AS n FROM missions").get() as { n: number }).toEqual({ n: 0 });
    const issue = openIssue(db, depId);
    expect(issue).not.toBeNull();
    expect(issue!.kind).toBe("start_failed");
    expect(issue!.summary).toBe(ERR);
    expect((db.query("SELECT COUNT(*) AS n FROM issues WHERE key = ?").get(`start_failed:${depId}`) as { n: number }).n).toBe(1);
  });

  test("once the program starts, the issue resolves and an exploration opens", () => {
    const db = world();
    const depId = (db.query("SELECT id FROM deployments WHERE command_id = 'c-d1'").get() as { id: number }).id;
    openStartFailedIssue(db, { id: depId, sector_id: 1 }, ERR);
    expect(tickExplorations(db, 1000, new Set())).toEqual([]);
    resolveStartFailedIssue(db, depId);
    expect(openIssue(db, depId)).toBeNull();
    expect(db.query("SELECT state FROM issues WHERE key = ?").get(`start_failed:${depId}`) as { state: string }).toEqual({ state: "resolved" });
    expect(tickExplorations(db, 2000, new Set([depId]))).toEqual([depId]);
    expect(db.query("SELECT state FROM missions WHERE deployment_id = ?").get(depId) as { state: string }).toEqual({ state: "exploring" });
  });
});
