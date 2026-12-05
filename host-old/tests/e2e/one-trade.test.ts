// Build plan 7.1: a one-trade deployment. `explore: "once"` starts one exploration in a
// deployment's life and never another (composer/missions.12); a mission of a request-made
// deployment records started_by "user", others "composer" (composer/missions.13); an agent's
// `agentix.deploy` lands its deployment in awaiting_approval and refuses a strategy with no
// way out (threads/tools/overview.12, composer/overview.7). The schedule seam is tickExplorations;
// the winddown seam is finishWindDown, called by closeMission (positions.ts).
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { startTestHost, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Strategy } from "@agentix/spec";
import { migrate } from "../../src/infrastructure/database";
import { socketFolderPath } from "../../src/sandbox/sandboxes";
import { approveDeployment, createDeployment } from "../../src/reflex/commands";
import { beginExploration, tickExplorations } from "../../src/composer/schedule";
import { finishWindDown } from "../../src/reflex/winding";
import { composerCheck } from "../../src/composer/wasm";
import { installedSurface } from "../../src/composer/surface";
import { admit, installedRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { sha256 } from "@agentix/kernel";
import { sandboxPids, stopHost } from "../fixtures/stop";
import { saveTemplate } from "../fixtures/template";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const REPO = join(import.meta.dir, "../../..");
const ROOM = "market.test.prices";

const strategyFile = (explore: unknown, room: string): string =>
  JSON.stringify({
    agentix: 2,
    name: "t",
    explore,
    directions: "test",
    uses: { main: { orb: "test" } },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:a", "x:USDC"] },
    },
    rooms: { prices: { from: "main", room, last: 1, wake: "each" } },
    tree: {
      id: "t_0",
      kind: "line",
      children: [
        { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1" } } }, as: "entry" },
        { id: "t_sell", kind: "call", title: "sell", tags: ["exit"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "market", qty: { cel: "1" } } } },
        { id: "t_stop", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1" }, trigger_price: { cel: "2" } } }, as: "stop_ord" },
        { id: "t_wait", kind: "wait", if: "stop_ord.state == 'filled'" },
      ],
    },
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
    capabilities: { simulated: true, statement: {}, trade: { spot: { order_types: ["market", "stop_loss"] } }, instruments: { kinds: ["spot"] } },
  });

function memWorld(): Database {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  // A template is its file (10.1e): version 1 is the strategy these tests deploy.
  db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v', ?, ?)", [strategyFile({ every: "1m" }, ROOM), now]);
  db.run(
    "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, 1, '{}', '1m', 'deployed', 'c-d', 'h', ?)",
    [now]
  );
  return db;
}

function fileWorld(): Database {
  const db = memWorld();
  admit(db, releaseManifest("1.0.0", true), {}, sha256("test-1.0.0"), () => {});
  db.run("INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state) VALUES (1, 'test', ?, 'installed')", [Date.now()]);
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'test', ?, 'attached', ?)", [
    sha256("test-1.0.0"),
    Date.now(),
  ]);
  db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  return db;
}

const TRADE = { spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } };

function deployFile(db: Database, file: string, commandId = "c-d1", explore?: unknown) {
  const r = createDeployment(db, { command_id: commandId, version_id: 1, orb_id: 1, trade: TRADE, interval: "1m", file, ...(explore === undefined ? {} : { explore }) } as never, null);
  if (r.created) approveDeployment(db, r.deployment.id, r.deployment.values_hash);
  return r;
}

const counts = (db: Database, deploymentId: number) =>
  db.query("SELECT COUNT(*) AS n FROM missions WHERE deployment_id = ?").get(deploymentId) as { n: number };

describe("explore once, in memory", () => {
  test("the explore-once case file fits the strategy schema, with explore \"once\"", () => {
    const cases = JSON.parse(readFileSync(join(REPO, "packages/spec/cases/explore-once.json"), "utf8")) as { proves: string[]; strategy: unknown; fits: boolean }[];
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.every((c) => c.proves.includes("composer/missions.12"))).toBe(true);
    for (const c of cases) {
      expect(Strategy.safeParse(c.strategy).success).toBe(c.fits);
      expect((c.strategy as { explore: unknown }).explore).toBe("once");
    }
  });

  test("a deployment explore override of \"once\" wins over a file that says {every}", () => {
    const db = fileWorld();
    const file = strategyFile({ every: "1m" }, ROOM);
    const { deployment } = deployFile(db, file, "c-once", "once");
    expect(tickExplorations(db, 1000)).toEqual([deployment.id]);
    expect(counts(db, deployment.id).n).toBe(1);
    // The one mission is done: no second exploration, ever.
    db.run("UPDATE missions SET state = 'closed' WHERE deployment_id = ?", [deployment.id]);
    expect(tickExplorations(db, 2000)).toEqual([]);
    expect(counts(db, deployment.id).n).toBe(1);
  });

  test("a file that says \"once\" starts one exploration and never another", () => {
    const db = fileWorld();
    deployFile(db, strategyFile("once", ROOM), "c-file-once");
    expect(tickExplorations(db, 1000)).toHaveLength(1);
    db.run("UPDATE missions SET state = 'closed' WHERE deployment_id = (SELECT id FROM deployments WHERE command_id = 'c-file-once')");
    expect(tickExplorations(db, 2000)).toEqual([]);
  });

  test("started_by is user for a once deployment, composer for a scheduled one", () => {
    const once = fileWorld();
    deployFile(once, strategyFile({ every: "1m" }, ROOM), "c-once-by", "once");
    tickExplorations(once, 1000);
    expect((once.query("SELECT started_by FROM missions WHERE deployment_id = 2").get() as { started_by: string }).started_by).toBe("user");

    const every = fileWorld();
    deployFile(every, strategyFile({ every: "1m" }, ROOM), "c-every-by");
    tickExplorations(every, 1000);
    expect((every.query("SELECT started_by FROM missions WHERE deployment_id = 2").get() as { started_by: string }).started_by).toBe("composer");
    // beginExploration itself decides it, never the caller.
    const begun = beginExploration(every, { deploymentId: 2, commandId: "c-direct" });
    expect(begun).not.toBeNull();
  });

  test("when its one mission closes, a once deployment winds down and stops in the same commit", () => {
    const db = fileWorld();
    const { deployment } = deployFile(db, strategyFile("once", ROOM), "c-wind");
    tickExplorations(db, 1000);
    db.run("UPDATE missions SET state = 'closed' WHERE deployment_id = ?", [deployment.id]);
    finishWindDown(db, deployment.id);
    expect((db.query("SELECT state FROM deployments WHERE id = ?").get(deployment.id) as { state: string }).state).toBe("stopped");
  });
});

describe("agentix.deploy, in memory", () => {
  test("it lands its deployment in awaiting_approval", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = fileWorld();
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    const answer = (await (tools as any).agentix_deploy.execute({
      command_id: "agentix-deploy-1",
      template_version: 1,
      orb_id: 1,
      trade: TRADE,
      interval: "1m",
      explore: "once",
    })) as unknown as { id: number; state: string };
    expect(answer.state).toBe("awaiting_approval");
    expect(db.query("SELECT state FROM deployments WHERE id = ?").get(answer.id) as { state: string }).toEqual({ state: "awaiting_approval" });
  });

  test("it refuses a strategy with no way out, naming the coin", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = fileWorld();
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    // A buy with no stop: composer/overview.7. The file names a room the surface holds, so the
    // refusal is about the missing exit, not about the room.
    const noExit = JSON.stringify({
      agentix: 2,
      name: "no-exit",
      explore: "once",
      directions: "test",
      uses: { main: { orb: "test" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:a", "x:USDC"] },
      },
      rooms: { prices: { from: "main", room: ROOM, last: 1, wake: "each" } },
      tree: {
        id: "nx_0",
        kind: "line",
        title: "top",
        children: [
          { id: "nx_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1" } } } },
        ],
      },
    });
    const answer = (await (tools as any).agentix_deploy.execute({
      command_id: "agentix-deploy-noexit",
      template_version: 1,
      orb_id: 1,
      file: noExit,
      trade: TRADE,
      interval: "1m",
      explore: "once",
    })) as unknown as { refused: string };
    expect(answer.refused).toMatch(/draft|exit|stop/i);
  });
  test("it deploys a strategy file with open values, no legacy trade/interval, and answers a replay", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = fileWorld();
    const manifest = Manifest.parse(JSON.parse(readFileSync(join(REPO, "threads/paper-net/agx.json"), "utf8")));
    admit(db, manifest, {}, sha256("paper-net-1.0.0"), () => {});
    // The orb's one thread becomes paper-net, in place of the world's test thread.
    db.run("INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state) VALUES (1, 'paper-net', ?, 'installed')", [Date.now()]);
    db.run("UPDATE instances SET thread = 'paper-net', release_hash = ? WHERE id = 1", [sha256("paper-net-1.0.0")]);
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    const file = readFileSync(join(REPO, "templates/one-trade.json"), "utf8");
    const payload = { command_id: "one-trade-file-1", template_version: 1, orb_id: 1, file, values: { qty: 1, trigger: 100 }, explore: "once" } as const;
    const answer = (await (tools as any).agentix_deploy.execute(payload)) as unknown as { id: number; state: string; values_hash: string };
    expect(answer.state).toBe("awaiting_approval");
    expect(db.query("SELECT state FROM deployments WHERE id = ?").get(answer.id) as { state: string }).toEqual({ state: "awaiting_approval" });
    expect(db.query("SELECT id FROM deployments WHERE id = ? AND trade IS NULL AND interval IS NULL").get(answer.id)).not.toBeNull();
    const versionsBefore = (db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n;
    const deploymentsBefore = (db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).n;
    // Replaying the same command_id answers as it answered before — no second version, no new row.
    const replay = (await (tools as any).agentix_deploy.execute(payload)) as unknown as typeof answer;
    expect(replay.id).toBe(answer.id);
    expect(replay.values_hash).toBe(answer.values_hash);
    expect((db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n).toBe(versionsBefore);
    expect((db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).n).toBe(deploymentsBefore);
  });
});

describe("templates/one-trade.json", () => {
  const paperSurface = () => {
    const db = fileWorld();
    const manifest = Manifest.parse(JSON.parse(readFileSync(join(REPO, "threads/paper-net/agx.json"), "utf8")));
    admit(db, manifest, {}, sha256("paper-net-1.0.0"), () => {});
    // The orb's one thread becomes paper-net, in place of the world's test thread.
    db.run("INSERT OR IGNORE INTO sector_threads (sector_id, name, installed_at, state) VALUES (1, 'paper-net', ?, 'installed')", [Date.now()]);
    db.run("UPDATE instances SET thread = 'paper-net', release_hash = ? WHERE id = 1", [sha256("paper-net-1.0.0")]);
    expect(installedRelease(db, "paper-net")!).toBeDefined();
    return installedSurface(db).surface;
  };

  test("it passes check(file, surface) with a paper orb's surface", () => {
    const file = readFileSync(join(REPO, "templates/one-trade.json"), "utf8");
    const answer = composerCheck(file, paperSurface()) as { passed: unknown };
    expect(answer.passed).toBe(true);
  });

  test("removing its stop reports protection posture 'none' and a warning", () => {
    const file = JSON.parse(readFileSync(join(REPO, "templates/one-trade.json"), "utf8")) as { tree: { children: unknown[] } };
    file.tree.children = file.tree.children.filter((c) => {
      const id = (c as { id?: string }).id;
      return id !== "place_stop" && id !== "stop_filled";
    });
    const answer = composerCheck(JSON.stringify(file), paperSurface()) as {
      passed: unknown;
      warnings?: { reason?: string }[];
      protection?: { posture: string; survives_offline: boolean }[];
    };
    expect(answer.passed).toBe(true);
    expect(answer.protection?.[0]?.posture).toBe("none");
    expect(answer.protection?.[0]?.survives_offline).toBe(false);
    expect((answer.warnings ?? []).length).toBeGreaterThan(0);
  });
});

// ── Over HTTP: the route takes `explore`, and a real close winds the deployment down. Same host
// shape as deployments.test.ts (boot, until, world, afterEach sandbox etiquette).

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const FIXTURES = join(import.meta.dir, "../fixtures");
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };
const procs: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];
let n = 0;
const cmd = () => `cmd-one-${Date.now()}-${n++}`;

afterEach(async () => {
  const failures: string[] = [];
  for (const p of procs.splice(0)) {
    try {
      if (!(await stopHost(p))) failures.push(`host ${p.pid} did not stop on SIGTERM`);
    } catch (error) {
      failures.push(`host ${p.pid}: ${String(error)}`);
    }
  }
  for (const dir of dirs.splice(0)) {
    try {
      // The host has just been SIGTERMed: give its sandboxes a moment to die before calling it a leak.
      let pids = sandboxPids(dir);
      const settled = Date.now() + 30_000;
      while (pids.length && Date.now() < settled) { await Bun.sleep(25); pids = sandboxPids(dir); }
      for (const pid of pids) {
        try { process.kill(pid, "SIGKILL"); } catch (error: any) { if (error.code !== "ESRCH") throw error; }
      }
      const gone = Date.now() + 30_000;
      while (pids.length && Date.now() < gone) { await Bun.sleep(25); pids = sandboxPids(dir); }
      if (pids.length) failures.push(`sandbox processes survived in ${dir}: ${pids.join(", ")}`);
    } catch (error) {
      failures.push(`sandbox cleanup for ${dir}: ${String(error)}`);
    }
    const socket = socketFolderPath(dir);
    try {
      const settledSocket = Date.now() + 30_000;
      while (existsSync(socket) && Date.now() < settledSocket) await Bun.sleep(25);
      if (existsSync(socket)) {
        failures.push(`socket folder survived in ${dir}: ${socket}`);
        rmSync(socket, { recursive: true, force: true });
      }
    } catch (error) {
      failures.push(`could not remove ${socket}: ${String(error)}`);
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      failures.push(`could not remove ${dir}: ${String(error)}`);
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}, 90_000);

async function until(check: () => Promise<boolean>, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

async function boot(dir: string, threads: string, extra: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...extra }, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let port = 0;
  const reader = proc.stdout.getReader();
  let tail = "";
  while (!(port && tail.includes('"state":"open"'))) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    port = Number(/"port":(\d+)/.exec(tail)?.[1] ?? 0);
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call };
}

let sharedHost: TestHost | null = null;
afterAll(async () => {
  await sharedHost?.stop();
}, 30_000);

async function world() {
  sharedHost ??= await startTestHost({ bundles: ["shipped", "fault-threads"] });
  const h = sharedHost;
  const dir = h.dir;
  const { sector, orb } = await h.freshSector({ name: "Desk", mode: "paper", network: "fault-dex" });
  // A template is its file (10.1e): the strategy these tests deploy, on the pair each names.
  const template = async (assets: string[] = ["x:ok-ok", "x:USDC"]) => saveTemplate(h, strategyFor(assets)).then((r) => r.body);
  const strategyFor = (assets: string[]) => ({
    agentix: 2,
    name: "one-test",
    directions: "Test one-trade deployment.",
    explore: { every: "1s" },
    uses: { main: { orb: "fault-dex" } },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: assets },
    },
    tree: {
      id: "t_root",
      kind: "line",
      title: "top",
      children: [
        { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry" },
        { id: "t_stop", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } } }, as: "stop_ord" },
        { id: "t_wait", kind: "wait", if: "stop_ord.state == 'filled'" },
      ],
    },
  });
  const deploy = async (t: any, assets: string[], explore: unknown) => {
    const d = await h.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      orb_id: orb.id,
      trade: { spot: { assets, side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify(strategyFor(assets)),
      explore,
    });
    expect(d.status).toBeLessThan(300);
    return (await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash })).body;
  };
  const state = async (id: number) => (await h.call("GET", `/deployments/${id}`)).body.state as string;
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  const started = async (id: number) => (await journal()).filter((e) => e.type === "mission.started" && e.content.deployment_id === id);
  const firstLive = async (id: number) => {
    await until(async () => (await started(id)).length > 0, "a mission");
    const m = (await started(id))[0].mission_id as number;
    await until(async () => (await h.call("GET", `/missions/${m}`)).body.state === "live", "live");
    return m;
  };
  return { ...h, dir, sector, orb, template, deploy, state, journal, started, firstLive };
}


describe("one trade over HTTP", () => {
  test("POST /deployments with explore \"once\": one mission, started_by user, then stopped; never a second", async () => {
    const w = await world();
    const d = await w.deploy(await w.template(), ["x:ok-ok", "x:USDC"], "once");
    const m = await w.firstLive(d.id);
    expect((await w.call("GET", `/missions/${m}`)).body.started_by).toBe("user");
    await w.call("POST", `/missions/${m}/close`, { part: 1 });
    await until(async () => (await w.state(d.id)) === "stopped", "the deployment to stop");
    await Bun.sleep(2500);
    expect(await w.started(d.id)).toHaveLength(1);
  }, 40_000);

  test("a request you decline sends nothing: no mission, deployment stopped", async () => {
    const w = await world();
    const t = await w.template();
    const asked = await w.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      orb_id: w.orb.id,
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      explore: "once",
    });
    expect(asked.status).toBeLessThan(300);
    const declined = (await w.call("POST", `/deployments/${asked.body.id}/decline`, {})).body;
    expect(declined.state).toBe("stopped");
    await Bun.sleep(500);
    expect((await w.journal()).filter((e) => e.type === "mission.started")).toEqual([]);
  }, 40_000);

  test("POST /missions is gone: it answers 404 (build plan 7.1 part 2)", async () => {
    const w = await world();
    const { status } = await w.call("POST", "/missions", { command_id: cmd(), orb_id: w.orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } });
    expect(status).toBe(404);
  });
});

describe("agentix.deploy hardening (review findings)", () => {
  const versions = (db: Database) => (db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n;
  // A version whose file states an open value with its own default, so values can be given through it.
  const withDefaults = () => {
    const db = fileWorld();
    const file = JSON.parse(strategyFile({ every: "1m" }, ROOM));
    file.inputs.take = { schema: { type: "number" }, by: "deploy", default: 1 };
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (2, 1, 'v2', ?, ?)", [JSON.stringify(file), Date.now()]);
    return db;
  };

  test("values given to agentix.deploy are stored and pinned by the approval hash; unknown names refused by name", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = withDefaults();
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    const made = (await (tools as any).agentix_deploy.execute({ command_id: "v-1", template_version: 2, orb_id: 1, trade: TRADE, interval: "1m", values: { take: 2 } })) as unknown as { id: number; state: string; values_hash: string };
    expect(made.state).toBe("awaiting_approval");
    const { readDeployment } = await import("../../src/reflex/commands");
    const view = readDeployment(db, made.id) as unknown as { fitted: string; sources: Record<string, { source: string; reason?: string }>; values_hash: string };
    expect(JSON.parse(view.fitted).values.take).toBe(2);
    // The host sends `sources` (each value's origin); it never sends a `from` (9.2 sources-vs-from regression).
    expect(view.sources.take).toEqual({ source: "you" });
    expect(view.values_hash).toBe(made.values_hash);
    const bad = (await (tools as any).agentix_deploy.execute({ command_id: "v-2", template_version: 2, orb_id: 1, trade: TRADE, interval: "1m", values: { nosuch: 1 } })) as unknown as { refused: string };
    expect(bad.refused).toContain("nosuch");
  });

  test("same command twice with a file replays and saves nothing new; a failed deployment leaves no version behind", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = fileWorld();
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    const file = strategyFile({ every: "1m" }, ROOM);
    const before = versions(db);
    const a = (await (tools as any).agentix_deploy.execute({ command_id: "f-1", template_version: 1, orb_id: 1, file, trade: TRADE, interval: "1m" })) as unknown as { id: number; state: string };
    expect(a.state).toBe("awaiting_approval");
    const b = (await (tools as any).agentix_deploy.execute({ command_id: "f-1", template_version: 1, orb_id: 1, file, trade: TRADE, interval: "1m" })) as unknown as { id: number; state: string };
    expect(b.id).toBe(a.id);
    expect(versions(db)).toBe(before + 1);
    const broken = (await (tools as any).agentix_deploy.execute({ command_id: "f-2", template_version: 1, orb_id: 1, file, trade: { spot: { assets: ["x:a", "x:USDC"], side: "hold", qty: 0 } }, interval: "1m" })) as unknown as { refused: string };
    expect(broken.refused.length).toBeGreaterThan(0);
    expect(db.query("SELECT COUNT(*) AS n FROM deployments WHERE command_id = 'f-2'").get() as { n: number }).toEqual({ n: 0 });
    expect(versions(db)).toBe(before + 1);
  });

  test("a scout does not deploy outside its own orb or sector", async () => {
    const { deployTools } = await import("../../src/agents/reads");
    const db = fileWorld();
    const tools = deployTools({ db: () => db, tools: () => null } as never, { by: { kind: "scout" }, sectorId: 1, orbId: 1 });
    const other = (await (tools as any).agentix_deploy.execute({ command_id: "s-1", template_version: 1, orb_id: 99, trade: TRADE, interval: "1m" })) as unknown as { refused: string };
    expect(other.refused).toContain("99");
    // Another orb in a different sector is refused by sector too.
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (2, 1, 'c-s2', 'Other', 'paper', 'active', ?)", [Date.now()]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (99, 2, 'c-o99', 'paper-net', 'Far', 'connected', ?)", [Date.now()]);
    const far = (await (tools as any).agentix_deploy.execute({ command_id: "s-2", template_version: 1, orb_id: 99, trade: TRADE, interval: "1m" })) as unknown as { refused: string };
    expect(far.refused.length).toBeGreaterThan(0);
  });
});

