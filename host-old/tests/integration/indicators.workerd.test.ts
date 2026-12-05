// Build plan 6.9b: indicators data thread (TA-Lib 0.8.3 in wasm) and fill price on the door's answer.
import { Database } from "bun:sqlite";
import { deploymentProgram } from "../../src/composer/store";
import { waitUntil } from "../fixtures/wait";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { createHost } from "../../src/composition/host";
import { createBus } from "../../src/infrastructure/bus";
import { createRooms } from "../../src/infrastructure/rooms";
import { createGates } from "../../src/infrastructure/gate";
import { CallFailed, createTools } from "../../src/infrastructure/tools";
import { declaredRooms, declaredTool, deliverTool } from "../../src/infrastructure/declared";
import { onPaper } from "../../src/threads/paper";
import { createSandboxes, type Sandboxes } from "../../src/sandbox/sandboxes";
import { discoverReleases, installedRelease, listReleases, trustRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { installedSurface } from "../../src/composer/surface";
import { composerCheck } from "../../src/composer/wasm";
import { startProgram, type RunningProgram } from "../../src/composer/runtime";
import { createDoorBridge } from "../../src/composer/door-bridge";
import { createTrading } from "../../src/trading/trading";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import { positionOf } from "../../src/trading/positions";
import { createValuation } from "../../src/trading/valuation";
import { installEverythingOver } from "../fixtures/install";

const REPO_ROOT = join(import.meta.dir, "../../..");
const THREADS_DIR = join(REPO_ROOT, "threads");

const dirs: string[] = [];
const sbs: Sandboxes[] = [];
const programs: RunningProgram[] = [];

afterEach(async () => {
  for (const p of programs.splice(0)) await p.stop();
  for (const sb of sbs.splice(0)) await sb.stopAll();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setupWorld() {
  const dir = mkdtempSync(join(tmpdir(), "agx-69b-"));
  dirs.push(dir);
  const db = new Database(":memory:", { strict: true });
  migrate(db);

  const bus = createBus({ log: () => {} });
  const rooms = createRooms({ declared: () => declaredRooms(db), log: () => {} });
  const gates = createGates({ onPaper: (orbId) => onPaper(db, orbId), log: () => {} });

  discoverReleases(db, THREADS_DIR, dir, () => {});
  for (const r of listReleases(db)) {
    if (r.state === "scanned") trustRelease(db, r.hash);
  }

  let toolsRef: ReturnType<typeof createTools>;
  const sb = createSandboxes({
    db: () => db,
    dataDir: dir,
    kit: {
      rooms,
      tools: () => toolsRef,
      declared: () => declaredRooms(db),
    },
    log: () => {},
  });
  sbs.push(sb);

  toolsRef = createTools({
    tool: (name, orb) => declaredTool(db, name, orb),
    deliver: (t, orb, input, deadlineMs) => deliverTool(db, sb, t, orb, input, deadlineMs),
    gates,
    log: () => {},
  });

  return { dir, db, bus, rooms, sb, tools: toolsRef };
}

describe("6.9b: indicators thread and fill price on the door's answer", () => {
  test("generator check passes and manifest declares 237 pure tools", () => {
    const res = spawnSync("bun", ["packages/indicators/gen.ts", "--check"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(res.status).toBe(0);

    const raw = JSON.parse(readFileSync(join(THREADS_DIR, "indicators/agx.json"), "utf8"));
    const manifest = Manifest.parse(raw);
    const tools = Object.entries(manifest.tools ?? {});
    expect(tools.length).toBe(237);
    for (const [, t] of tools) {
      expect(t.pure).toBe(true);
    }
  });

  test("indicators thread runs in workerd: newest first, batch jobs, and error on too few bars", async () => {
    const { db, tools } = setupWorld();
    const { sector } = createSector(db, { command_id: "c-sec", name: "Desk", mode: "paper" });
    installSectorThread(db, sector.id, "paper-net");
    installSectorThread(db, sector.id, "indicators");
    const { orb } = createOrb(db, {
      command_id: "c-orb",
      sector_id: sector.id,
      name: "Paper",
      network: "paper-net",
      starting: [{ amount: "1000000000", asset: "paper:usdc", decimals: 6 }],
    });
    const caller = { host: true as const, target: { kind: "instance" as const, instanceId: orb.instance_id!, sectorId: sector.id, thread: "indicators", releaseHash: installedRelease(db, "indicators")!.hash, orbId: orb.id } };

    // Newest first in & out (ta-lib crate quickstart values: [11..20] -> [12..19]).
    const smaOut = await tools.call(
      "indicators.sma",
      { real: [20, 19, 18, 17, 16, 15, 14, 13, 12, 11], time_period: 3 },
      caller
    );
    expect(smaOut).toEqual([19, 18, 17, 16, 15, 14, 13, 12]);

    // Batch jobs.
    const batchOut = await tools.call(
      "indicators.sma",
      {
        jobs: [
          { real: [20, 19, 18, 17, 16], time_period: 3 },
          { real: [10, 20, 30, 40], time_period: 2 },
        ],
      },
      caller
    );
    expect(batchOut).toEqual({ jobs: [[19, 18, 17], [15, 25, 35]] });

    // Too few bars returns a refused error.
    await expect(tools.call("indicators.sma", { real: [10, 11], time_period: 5 }, caller)).rejects.toBeInstanceOf(
      CallFailed
    );
  }, 30_000);

  test("strategy reading sma(20), macd, and door fill price passes check and runs on a paper orb", async () => {
    const { dir, db, sb, tools } = setupWorld();
    const { sector } = createSector(db, { command_id: "c-sec", name: "Desk", mode: "paper" });
    installSectorThread(db, sector.id, "paper-net");
    installSectorThread(db, sector.id, "indicators");
    const { orb } = createOrb(db, {
      command_id: "c-orb",
      sector_id: sector.id,
      name: "Paper",
      network: "paper-net",
      starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
    });
    db.run("UPDATE orbs SET state = 'connected' WHERE id = ?", [orb.id]);

    const strategy = {
      agentix: 1,
      name: "sma-macd-price",
      directions: "Buy ETH when close > sma(20) and macd > signal, then verify fill price on the door answer.",
      explore: { every: "1h" },
      connections: {
        bars: { room: "market.paper-net.paper:eth-paper:usdc.bar.1h", last: 100, wake: "each" },
        sma20: {
          function: "indicators.sma",
          when: "bars",
          deadline: "5s",
          input: "{'real': bars.body.map(b, b.close), 'time_period': 20}",
        },
        macd: {
          function: "indicators.macd",
          when: "bars",
          deadline: "5s",
          input: "{'real': bars.body.map(b, b.close)}",
        },
        venue: { trade: "paper-net", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "t_root",
        type: "line",
        title: "entry",
        children: [
          {
            id: "t_cond",
            type: "logic",
            title: "trend",
            pass: "bars.body[0].close > sma20.body[0] && macd.body[0].macd > macd.body[0].signal",
          },
          {
            id: "t_buy",
            type: "order",
            title: "buy",
            via: "venue",
            bound: "once",
            fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
            ask: { deadline: "1h", catch: "up" },
          },
          {
            id: "t_filled",
            type: "logic",
            title: "has price",
            pass: "has(venue.body[0].price) && venue.body[0].price > 0.0",
          },
          {
            id: "t_stop",
            type: "order",
            title: "stop",
            via: "venue",
            bound: "once",
            fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "3000.0" } },
            ask: { deadline: "1h", catch: "up" },
          },
        ],
      },
    };

    const { surface, surface_hash } = installedSurface(db);
    const checked = composerCheck(JSON.stringify(strategy), surface) as { passed: boolean; refusals?: unknown[] };
    expect(checked.refusals ?? []).toEqual([]);
    expect(checked.passed).toBe(true);

    db.query("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', 1)").run();
    db.query("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', 1)").run();
    db.query(
      "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (1, ?, 1, '{}', '1h', 'deployed', 'c-d', 'h', ?, ?, ?, 1)"
    ).run(sector.id, JSON.stringify(strategy), surface, surface_hash);
    db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'venue', ?, NULL)").run(orb.instance_id!);

    const valuation = createValuation({
      db: () => db,
      sandboxes: sb,
    });
    const trading = createTrading({
      db: () => db,
      sandboxes: sb,
      log: () => {},
      drainMs: 100,
      valuation,
      evaluate: (async () => ({ outcome: "fired" })) as any,
      dataDir: dir,
    });
    await sb.openPaperAccount(orb.id);

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: sector.id,
      orbId: orb.id,
      dataDir: dir,
      callTool: async (call) => {
        const threadName = call.tool.split(".")[0]!;
        const rel = installedRelease(db, threadName)!;
        const output = await tools.call(call.tool, call.input, { host: true, target: { kind: "instance", instanceId: orb.instance_id!, sectorId: sector.id, thread: threadName, releaseHash: rel.hash, orbId: orb.id } }, { deadlineMs: call.deadline_ms });
        return { output, pure: true };
      },
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(prog);

    const dexThread = { id: orb.instance_id! };
    db.query(
      "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, 1, 'composer', 'exploring', 'm1', 'h', 1)"
    ).run(sector.id);
    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });

    // 60 bars newest first, accelerating upward so close > sma(20) and macd > signal.
    const risingBars = Array.from({ length: 60 }, (_, idx) => {
      const i = 59 - idx;
      const close = 4000 + i * i * 0.2;
      return { open: close - 2, high: close + 3, low: close - 3, close, volume: 1000 };
    });
    await prog.deliver({ kind: "data", id: "b-1", room: "market.paper-net.paper:eth-paper:usdc.bar.1h", time: Date.now(), body: risingBars });

    expect(positionOf(db, 1, "paper:eth")).toBe(999_000_000_000_000_000n);
    // A deployment's save is kept per version (deployments.6); this is the current version's, as the runtime reads it.
    const save = JSON.parse(deploymentProgram(db, 1)!.save!);
    const buyAnswer = save.missions["1"].answers.venue[0].find((a: { status: string; price?: number }) => a.status === "done");
    expect(buyAnswer?.price).toBeGreaterThan(0);
    expect(save.missions["1"].mission.blocks.t_filled.runs).toBeGreaterThan(0);
    expect(save.missions["1"].mission.blocks.t_filled.state).toBe("passed");
  }, 45_000);

  test("installed manifest is parsed once per release hash across repeated room and tool lookups", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-ind-cache-"));
    dirs.push(dir);
    const db = new Database(join(dir, "host.db"));
    try {
      migrate(db);
      const raw = readFileSync(join(THREADS_DIR, "indicators/agx.json"), "utf8");
      const uniqueHash = `indicators-cache-test-${Date.now()}-${Math.random()}`;
      db.query(
        "INSERT INTO thread_registry (hash, name, version, manifest, scan, trusted_by, state, found_at) VALUES (?, 'indicators', '0.1.0', ?, NULL, 'bundled', 'installed', 1)"
      ).run(uniqueHash, raw);

      const parseSpy = spyOn(JSON, "parse");
      try {
        for (let i = 0; i < 10; i++) {
          declaredRooms(db);
          expect(declaredTool(db, "indicators.sma")).not.toBeNull();
        }
        const manifestParses = parseSpy.mock.calls.filter(([arg]) => arg === raw).length;
        expect(manifestParses).toBe(1);
      } finally {
        parseSpy.mockRestore();
      }
    } finally {
      db.close();
    }
  });

  test("a deployment made through the host gathers its sma through the host's tool router", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-host-sma-"));
    dirs.push(dir);
    const host = createHost(
      { dataDir: dir, threadsDir: THREADS_DIR, port: 0, drainMs: 100, model: null, scoutMs: 10_000, devMode: false },
      { masterKey: async () => Buffer.alloc(32, 1), log: () => {} }
    );
    await host.start();
    try {
      while (host.status().state !== "open") await Bun.sleep(100);
      const port = host.status().port!;
      const token = readFileSync(join(dir, "api.token"), "utf8");
      const call = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}` },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: res.status, body: (await res.json()) as any };
      };
      const sectorAll = await call("POST", "/sectors", { command_id: `s-${Date.now()}`, name: "Desk", mode: "paper" });
      const sector = sectorAll.body;
      await installEverythingOver(call, sector.id);
      const orbAll = await call("POST", "/orbs", { command_id: `o-${Date.now()}`, sector_id: sector.id, name: "Paper", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] });
      expect(orbAll.status).toBe(201);
      const orb = orbAll.body;
      // A lane is met only by a connected orb (reflex/lanes.ts): wait for it before deploying.
      await waitUntil(async () => (await call("GET", `/orbs/${orb.id}`)).body.state === "connected", `orb ${orb.id} connected`, { timeoutMs: 20_000 });
      const strategy = {
        agentix: 1,
        name: "host-sma",
        directions: "Pass when sma is positive.",
        explore: { every: "1s" },
        connections: {
          bars: { room: "market.paper-net.paper:eth-paper:usdc.bar.1m", last: 100, wake: "each" },
          sma20: { function: "indicators.sma", when: "bars", deadline: "5s", input: "{'real': bars.body.map(b, b.close), 'time_period': 20}" },
          venue: { trade: "paper-net", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
        },
        tree: {
          id: "t_root",
          type: "line",
          title: "top",
          // An entry and an exit it never reaches: a template is ready to deploy only once it yields both (10.1e,
          // state-machine #template); this test is about the sma it gathers, so nothing is ever bought.
          children: [
            { id: "t_sma", type: "logic", title: "sma positive", pass: "sma20.body[0] > 0.0" },
            { id: "t_never", type: "logic", title: "never", pass: "false" },
            { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "0.001" } }, ask: { deadline: "1h", catch: "up" } },
            { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
          ],
        },
      };
      const dep = await call("POST", "/deployments", {
        command_id: `d-${Date.now()}`,
        // A template is its file (10.1e): saved first, then deployed.
        version_id: (await call("POST", "/templates", { command_id: `t-${Date.now()}`, name: "T", file: JSON.stringify(strategy) })).body.version_id,
        sector_id: orb.sector_id,
        trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } },
        interval: "1s",
        file: JSON.stringify(strategy),
      });
      expect(dep.status).toBe(201);
      const app = await call("POST", `/deployments/${dep.body.id}/approve`, { values_hash: dep.body.values_hash });
      expect(app.status).toBe(200);
      const db = new Database(join(dir, "agentix.db"), { readonly: true });
      try {
        const end = Date.now() + 400_000;
        let passed = false;
        while (Date.now() < end && !passed) {
          // A deployment's save is kept per version (deployments.6); this is the current version's, as the runtime reads it.
          const raw = deploymentProgram(db, dep.body.id)?.save;
          const save = raw ? JSON.parse(raw) : null;
          passed = Array.isArray(save?.answers?.sma20?.value) && save.answers.sma20.value.length > 0;
          if (!passed) await Bun.sleep(500);
        }
        expect(passed).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      await host.stop("test done").catch(() => {});
    }
  }, 480_000);
});
