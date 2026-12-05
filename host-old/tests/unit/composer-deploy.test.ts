// Build plan 6.8b, the host's control half: a deployed strategy file is stored with its
// surface hash, and the deploy-time check runs the composer's composer_check in Bun.
import { Database } from "bun:sqlite";
import { canonicalHash } from "@agentix/kernel";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../../src/infrastructure/database";
import { deploymentProgram, writeSave } from "../../src/composer/store";
import { composerCheck, thresholdCompiles } from "../../src/composer/wasm";
import { installedSurface } from "../../src/composer/surface";
import { beginExploration, missionEvent, tickExplorations } from "../../src/composer/schedule";
import { approveDeployment, createDeployment } from "../../src/reflex/commands";
import { admit, installedRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { sha256 } from "@agentix/kernel";
import { Refusal } from "../../src/tradespace/errors";
import { installEverything } from "../fixtures/install";

const trendTrade = (): string =>
  JSON.stringify({
    agentix: 2,
    name: "trend-trade",
    uses: {
      main: { orb: "test" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:a", "x:USDC"] },
    },
    tree: {
      id: "root",
      kind: "line",
      children: [
        {
          id: "buy",
          kind: "call",
          tags: ["entry"],
          tool: "main.trade",
          deadline: "30s",
          input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } },
          as: "entry",
        },
        {
          id: "stop",
          kind: "call",
          tags: ["stop"],
          tool: "main.trade",
          deadline: "30s",
          input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } } },
          as: "stop_ord",
        },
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
  db.run(
    "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, 1, '{}', '1m', 'deployed', 'c-d', 'h', ?)",
    [now]
  );
  return db;
}

describe("a deployment's program", () => {
  test("an old row with no file is no program", () => {
    expect(deploymentProgram(world(), 1)).toBeNull();
    expect(deploymentProgram(world(), 999)).toBeNull();
  });

  test("a stored file, surface, hash and save read back", () => {
    const db = world();
    db.run("UPDATE deployments SET file = ?, surface = ?, surface_hash = ?, save = ? WHERE id = 1", ['{"tree":{}}', "s", "h", null]);
    expect(deploymentProgram(db, 1)).toEqual({ file: '{"tree":{}}', surface: "s", surface_hash: "h", save: null });
    const keyed = JSON.stringify({ v: '{"v":2}' });
    writeSave(db, 1, keyed);
    expect(deploymentProgram(db, 1)).toEqual({ file: '{"tree":{}}', surface: "s", surface_hash: "h", save: '{"v":2}' });
  });
});

describe("composer_check in Bun", () => {
  test("a passing strategy passes, and what is not JSON does not", () => {
    expect((composerCheck(trendTrade(), "{}") as { passed: unknown }).passed).toBe(true);
    expect((composerCheck("not json", "{}") as { passed: unknown }).passed).toBe(false);
  });
});

const ROOM = "market.test.prices";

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

const releaseManifest = (version: string, rooms: boolean) =>
  Manifest.parse({
    name: "test",
    version,
    author: "test",
    hosts: [],
    permissions: [],
    account: "Test.",
    network: { id: "paper", custody: "thread" },
    ...(rooms ? { rooms: { [ROOM]: { body: { type: "object", properties: { x: { type: "number" } } } } } } : {}),
    capabilities: { simulated: true, statement: {}, trade: { spot: { order_types: ["market"] } }, instruments: { kinds: ["spot"] } },
  });

const install = (db: Database, version: string, rooms: boolean) => {
  admit(db, releaseManifest(version, rooms), {}, sha256(`test-${version}`), () => {});
  installEverything(db, 1);
  return installedRelease(db, "test")!;
};

// A deployment that can run a file: the test thread is installed and attached for trade.
function fileWorld(): Database {
  const db = world();
  install(db, "1.0.0", true);
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'test', ?, 'attached', ?)", [
    sha256("test-1.0.0"),
    Date.now(),
  ]);
  db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  return db;
}

const TRADE = { spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } };

function deployFile(db: Database, file: string, commandId = "c-d1") {
  const r = createDeployment(db, { command_id: commandId, version_id: 1, sector_id: 1, trade: TRADE, interval: "1m", file }, null);
  if (r.created) approveDeployment(db, r.deployment.id, r.deployment.values_hash);
  return r;
}

describe("deploying a strategy file", () => {
  test("a valid file is stored with its surface hash", () => {
    const db = fileWorld();
    const file = strategyFile({ every: "1m" }, ROOM);
    const { created, deployment } = deployFile(db, file);
    expect(created).toBe(true);
    const program = deploymentProgram(db, deployment.id)!;
    expect(program.file).toBe(file);
    expect(program.save).toBeNull();
    expect(JSON.parse(program.surface).rooms[ROOM]).toBeDefined();
    expect(program.surface_hash).toBe(installedSurface(db).surface_hash);
  });

  test("a file with an invalid installed room is refused before storing", () => {
    const db = fileWorld();
    expect(() => deployFile(db, strategyFile({ every: "1m" }, "data.test.missing"))).toThrow(/missing/);
    expect(db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).toEqual({ n: 1 });
  });

  test("a file with an invalid installed tool is refused before storing", () => {
    const db = fileWorld();
    const file = JSON.stringify({
      ...JSON.parse(strategyFile({ every: "1m" }, ROOM)),
      tree: {
        id: "t_0",
        kind: "line",
        children: [{ id: "t_1", kind: "call", title: "bad", tool: "main.nope", deadline: "2s", input: {} }],
      },
    });
    expect(() => deployFile(db, file)).toThrow(/nope/);
    expect(db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).toEqual({ n: 1 });
  });
});

describe("a release that would break a stored file waits (Q4)", () => {
  test("the breaking release is held, and a passing one installs without touching the stored surface", () => {
    const db = fileWorld();
    const file = strategyFile({ every: "1m" }, ROOM);
    const { deployment } = deployFile(db, file);
    const stored = (deploymentProgram(db, deployment.id) as { surface: string }).surface;
    install(db, "2.0.0", false);
    expect(installedRelease(db, "test")!.version).toBe("1.0.0");
    expect(db.query("SELECT state FROM thread_registry WHERE hash = ?").get(sha256("test-2.0.0")) as { state: string }).toEqual({
      state: "scanned",
    });
    install(db, "1.0.1", true);
    expect(installedRelease(db, "test")!.version).toBe("1.0.1");
    expect((deploymentProgram(db, deployment.id) as { surface: string }).surface).toBe(stored);
  });
});

describe("the explore schedule (Q5)", () => {
  test("one mission when clear, with mission.started journaled", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile({ every: "1m" }, ROOM));
    expect(tickExplorations(db, 1000)).toEqual([deployment.id]);
    const mission = db.query("SELECT * FROM missions WHERE deployment_id = ?").get(deployment.id) as { id: number; state: string; started_by: string };
    expect(mission.state).toBe("exploring");
    expect(mission.started_by).toBe("composer");
    const started = db.query("SELECT content FROM journal WHERE type = 'mission.started'").get() as { content: string };
    expect(JSON.parse(started.content)).toMatchObject({ deployment_id: deployment.id });
    expect(missionEvent(db, mission.id)).toEqual({ kind: "connection", connection: "mission", body: { mission_id: mission.id } });
    expect(missionEvent(db, 999)).toBeNull();
  });

  test("nothing starts while a mission is exploring", () => {
    const db = fileWorld();
    deployFile(db, strategyFile({ every: "1m" }, ROOM));
    expect(tickExplorations(db, 1000)).toHaveLength(1);
    expect(tickExplorations(db, 2000)).toEqual([]);
  });

  test("nothing starts past a cap", () => {
    const db = fileWorld();
    deployFile(db, strategyFile({ every: "1m" }, ROOM));
    db.run(`UPDATE sectors SET policy = '{"max_open_missions": 0}' WHERE id = 1`);
    expect(tickExplorations(db, 1000)).toEqual([]);
  });

  test("explore once means one exploration in its life", () => {
    const db = fileWorld();
    deployFile(db, strategyFile("once", ROOM));
    expect(tickExplorations(db, 1000)).toHaveLength(1);
    db.run("UPDATE missions SET state = 'live' WHERE deployment_id = (SELECT id FROM deployments WHERE command_id = 'c-d1')");
    expect(tickExplorations(db, 2000)).toEqual([]);
  });
  test("one tick per `every`, even with instant closes (missions.mdx rule 2)", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile({ every: "1m" }, ROOM));
    // Each exploration closes at once; the schedule tick may still only fire once a minute.
    let created = 0;
    for (const now of [1_000, 5_000, 10_000, 20_000, 30_000, 45_000, 59_999]) {
      created += tickExplorations(db, now).length;
      db.run("UPDATE missions SET state = 'closed' WHERE deployment_id = ? AND state = 'exploring'", [deployment.id]);
    }
    expect(created).toBe(1);
    expect(tickExplorations(db, 61_000).length).toBe(1);
  });

  test("a live run does not block the next exploration past `every` (missions.mdx rule 3)", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile({ every: "1m" }, ROOM));
    expect(tickExplorations(db, 1_000)).toHaveLength(1);
    db.run("UPDATE missions SET state = 'live' WHERE deployment_id = ?", [deployment.id]);
    expect(tickExplorations(db, 30_000)).toEqual([]);
    expect(tickExplorations(db, 61_000)).toEqual([deployment.id]);
  });

  test("beginExploration admits no entry", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile({ every: "1m" }, ROOM));
    const { mission, created } = beginExploration(db, { deploymentId: deployment.id, commandId: "c-e1" });
    expect(created).toBe(true);
    expect(beginExploration(db, { deploymentId: deployment.id, commandId: "c-e1" }).created).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM actions WHERE mission_id = ?").get(mission.id) as { n: number }).toEqual({ n: 0 });
  });

  test("a mission opens with the strategy's directions, written as you, right after it starts", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile({ every: "1m" }, ROOM));
    const { mission } = beginExploration(db, { deploymentId: deployment.id, commandId: "c-dir" });
    const head = db.query("SELECT type, by_kind, content FROM journal WHERE mission_id = ? ORDER BY seq LIMIT 2").all(mission.id) as { type: string; by_kind: string; content: string }[];
    expect(head.map((r) => r.type)).toEqual(["mission.started", "chat"]);
    expect(head[1]!.by_kind).toBe("user");
    expect(JSON.parse(head[1]!.content)).toEqual({ text: "test" });
  });
});

describe("approval binds the file that runs (strategies, Deploying step 3)", () => {
  const created = (db: Database, file: string | undefined, commandId: string) =>
    createDeployment(db, { command_id: commandId, version_id: 1, sector_id: 1, trade: TRADE, interval: "1m", ...(file === undefined ? {} : { file }) }, null).deployment;

  test("a file changed after it was shown can't be approved with the old hash", () => {
    const db = fileWorld();
    const d = created(db, strategyFile({ every: "1m" }, ROOM), "c-a1");
    db.run("UPDATE deployments SET file = ? WHERE id = ?", [strategyFile({ every: "5m" }, ROOM), d.id]);
    expect(() => approveDeployment(db, d.id, d.values_hash)).toThrow(/isn't what you were shown/);
  });

  test("a surface changed after it was shown can't be approved with the old hash", () => {
    const db = fileWorld();
    const d = created(db, strategyFile({ every: "1m" }, ROOM), "c-a2");
    db.run("UPDATE deployments SET surface_hash = 'other' WHERE id = ?", [d.id]);
    expect(() => approveDeployment(db, d.id, d.values_hash)).toThrow(/isn't what you were shown/);
  });

  test("the same file and surface give the same hash", () => {
    const db = fileWorld();
    const file = strategyFile({ every: "1m" }, ROOM);
    // The same JSON with its keys in another order is the same file.
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(file)).reverse()));
    expect(created(db, reordered, "c-a4").values_hash).toBe(created(db, file, "c-a3").values_hash);
  });
});

// concepts/policy.mdx: a threshold "is checked when it is saved, so it always finishes". The save asks the
// composer's threshold call over empty facts; what can't be a threshold over the facts is refused there.
describe("a threshold is checked when it is saved", () => {
  test("a formula over the facts passes, and one that can't be one is refused", () => {
    expect(thresholdCompiles("open_missions > 1")).toBe(true);
    expect(thresholdCompiles("1 +")).toBe(false); // doesn't parse
    expect(thresholdCompiles("nope > 1")).toBe(false); // no such fact
    expect(thresholdCompiles("close(0) > 1")).toBe(false); // no such function: a threshold reads no bars
  });
});
