// Step 6.8b: the composer running in workerd, one program per deployment.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { issuesList, syncIssues } from "../../src/reflex/adjustments";
import { prepareRestartSave, startProgram, type RunningProgram } from "../../src/composer/runtime";
import { answerLater, createDoorBridge } from "../../src/composer/door-bridge";
import { beginExploration, tickExplorations } from "../../src/composer/schedule";
import { ConversionRefused, convertOldDeployments, convertTemplate } from "../../src/composer/convert";
import { fitTick, fitTickInFile } from "../../src/composer/store";
import { composerCheck } from "../../src/composer/wasm";
import { installedSurface, surfaceOf } from "../../src/composer/surface";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { sha256 } from "@agentix/kernel";
import type { Block } from "../../src/reflex/reflex";
import { ThreadUnavailable } from "../../src/sandbox/sandboxes";
import { readMissionJournal } from "../../src/trading/journal";
import { CONTENT } from "@agentix/spec";
import { deploymentProgram } from "../../src/composer/store";
import { parseComposerBindings, spawnComposer, type ComposerHandle } from "../../src/sandbox/composer-spawn";
import { standingKills } from "../../src/trading/kills";
import { actionsOf, closeMission, getMission, positionOf } from "../../src/trading/positions";
import { pauseDeployment } from "../../src/reflex/commands";
import { windDown } from "../../src/reflex/winding";
import { archiveOrb } from "../../src/tradespace/orbs";
import { killsOver, levelOf, orbTarget, raiseKill } from "../../src/trading/kills";
import { positionsOf } from "../../src/trading/positions";
import { noticeSilence } from "../../src/reflex/reconcile";
import { createTrading } from "../../src/trading/trading";
import { stopHost } from "../fixtures/stop";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const REPO_ROOT = join(import.meta.dir, "../../..");
const TREND_CASE = join(REPO_ROOT, "packages/spec/cases/strategy-trend-trade.json");
const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");

const dirs: string[] = [];
const handles: ComposerHandle[] = [];
const programs: RunningProgram[] = [];
const procs: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  for (const p of procs.splice(0)) await stopHost(p);
  for (const p of programs.splice(0)) await p.stop();
  for (const h of handles.splice(0)) await h.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function trendStrategy(): unknown {
  const cases = JSON.parse(readFileSync(TREND_CASE, "utf8")) as { name: string; strategy: unknown }[];
  return cases[0]!.strategy;
}

/** Minimal valid strategy (from packages/composer/tests/close.rs) that buys on close > 0 and closes on close <= 0. */
function simpleStrategy() {
  return {
    agentix: 1,
    name: "close",
    directions: "Buy while the bar closes up; close the trade when it closes down.",
    explore: { every: "1h" },
    connections: {
      bars: { room: "market.x.bar", last: 1, wake: "each" },
      venue: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
    },
    tree: {
      id: "t_54",
      type: "line",
      title: "top",
      children: [
        {
          id: "t_55",
          type: "if",
          title: "pick",
          children: [
            {
              id: "t_62",
              guard: "bars.body[0].close > 0.0",
              children: [
                {
                  id: "t_56",
                  type: "order",
                  title: "buy",
                  via: "venue",
                  bound: "once",
                  fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
                  ask: { deadline: "1h", catch: "up" },
                },
                { id: "t_57", type: "logic", title: "hold", pass: "bars.body[0].close > 1000.0" },
              ],
            },
            { id: "t_63", children: [{ id: "t_58", type: "logic", title: "flat", pass: "true" }] },
          ],
        },
        { id: "t_59", type: "logic", title: "gate", pass: "bars.body[0].close > 100.0" },
        {
          id: "t_60",
          type: "order",
          title: "sell",
          via: "venue",
          bound: "once",
          fields: { side: "sell", type: "market", qty: { cel: "1.0" } },
          ask: { deadline: "1h", catch: "up" },
        },
        {
          id: "t_61",
          type: "order",
          title: "stop",
          via: "venue",
          bound: "once",
          fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "1.0" } },
          ask: { deadline: "1h", catch: "up" },
        },
      ],
    },
  };
}

/** A buy, then its stop: each order block asks once the one before it passed. */
function lineStrategy() {
  const s = simpleStrategy() as any;
  s.tree = {
    id: "t_54",
    type: "line",
    title: "top",
    children: [
      { id: "t_56", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
      { id: "t_61", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
    ],
  };
  return s;
}

const askOf = (db: Database, actionId: string) => (db.query("SELECT ask_id FROM actions WHERE id = ?").get(actionId) as { ask_id: string }).ask_id;

async function until(ok: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("never");
    await Bun.sleep(10);
  }
}

/** Test DB with migration 0030 (`deployments.{file,save,surface,surface_hash}`). */
function testDb(strategy: unknown = simpleStrategy(), mode: "paper" | "live" = "paper", manifest = MANIFEST) {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', ?, 'active', '{}', 's1', 'h', 1)").run(mode);
  db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-dex', '1.0.0', ?, 'installed', 1)").run(manifest);
  db.query("INSERT INTO threads (id, orb_id, name, release_hash, role, state, created_at) VALUES (1, 1, 'paper-dex', 'h', 'network', 'attached', 1)").run();
  db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(
    JSON.stringify(strategy)
  );
  db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (1, 'venue', 1, NULL)").run();
  return db;
}

/** Two paper orbs, one deployment with two trade connections, one lane each (6.9 M5). */
function twoOrbDb() {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
  db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'A', 'paper-net', 'connected', '{}', 'o1', 'h', 1), (2, 1, 'B', 'paper-net', 'connected', '{}', 'o2', 'h', 1)").run();
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-dex', '1.0.0', ?, 'installed', 1)").run(MANIFEST);
  db.query("INSERT INTO threads (id, orb_id, name, release_hash, role, state, created_at) VALUES (1, 1, 'paper-dex', 'h', 'network', 'attached', 1), (2, 2, 'paper-dex', 'h', 'network', 'attached', 1)").run();
  const file = JSON.stringify({
    agentix: 1,
    name: "two",
    directions: "Two lanes.",
    explore: { every: "1h" },
    connections: {
      spot_a: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
      spot_b: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
    },
    tree: { id: "t_0", type: "line", title: "top", children: [] },
  });
  db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(file);
  db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (1, 'spot_a', 1, NULL), (1, 'spot_b', 2, NULL)").run();
  return db;
}

const insertMission = (db: Database, id = 1, state = "exploring") =>
  db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 1, 'composer', ?, ?, 'h', 1)").run(id, state, `m${id}`);

const readProg = (db: Database, id = 1) => deploymentProgram(db, id);

/** Real `createTrading` backed by a paper venue responder (fills buys, optional failure on sells). */
function realTrading(db: Database, opts: { failSells?: boolean; dataDir?: string; qtyDecimals?: number; restStops?: boolean; lateCancel?: boolean; loseBuys?: boolean; stopsGone?: boolean; gate?: { shut: boolean; reads?: { urgent: boolean; reached: boolean }[] } } = {}) {
  const cancelled = new Set<string>();
  const sandboxes: any = {
    gateOf: () => (opts.gate?.shut ? { left_ms: 1000 } : null),
    // A shut gate answers a read that isn't urgent at once, without reaching the thread (threads/errors.mdx, the gate).
    instrument: async (_scope: unknown, assets?: string[], o: { urgent?: boolean } = {}) => {
      const reached = !(opts.gate?.shut && !o.urgent);
      opts.gate?.reads?.push({ urgent: !!o.urgent, reached });
      if (!reached) throw new ThreadUnavailable("the venue is rate limited for another 1000 ms");
      const sol = assets?.[0] === "paper:sol";
      return {
        assets: sol ? ["paper:sol", "paper:usdc"] : ["paper:eth", "paper:usdc"],
        display: sol ? "SOL/USDC" : "ETH/USDC",
        kind: "spot",
        base: sol ? "paper:sol" : "paper:eth",
        quote: "paper:usdc", quote_decimals: 6,
        settle: "paper:usdc",
        price_asset: "paper:usdc",
        qty_asset: sol ? "paper:sol" : "paper:eth", qty_decimals: opts.qtyDecimals ?? 18,
        contract_size: "1",
        contract_asset: sol ? "paper:sol" : "paper:eth",
        lot_step: "0.0001",
        min_qty: "0.0001",
        tick_size: sol ? "0.1" : "0.01",
      };
    },
    ask: async (_scope: unknown, kind: string, input: any, o: { urgent?: boolean } = {}) => {
      // A shut gate answers a status question that isn't urgent at once, without reaching the thread.
      if (kind === "status" && opts.gate?.shut && !o.urgent) throw new ThreadUnavailable("the venue is rate limited for another 1000 ms");
      if (kind === "quote") return { bid: "100", ask: "100", as_of: Date.now() };
      if (kind === "status" && opts.stopsGone) return { action_id: input.action_id, state: "cancelled", at: Date.now() };
      if (kind === "status" && cancelled.has(input.action_id) && !opts.lateCancel) return { action_id: input.action_id, state: "cancelled", at: Date.now() };
      if (kind === "status") return { action_id: input.action_id, state: "resting", at: Date.now() };
      return {};
    },
    statementOf: async () => ({
      as_of: Date.now(),
      balances: [],
      positions: [{ assets: ["paper:eth", "paper:usdc"], side: "long", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 } }],
    }),
    call: async (_scope: unknown, kind: string, input: any) => {
      if (kind === "cancel") {
        cancelled.add(input.target);
        return { action_id: input.action_id, state: "cancelled", at: Date.now() };
      }
      if (kind === "trade") {
        const spot = input?.spot;
        if (opts.loseBuys && spot?.side === "buy") throw new ThreadUnavailable("the reply was lost");
        if (opts.restStops && spot?.type === "stop_loss") return { action_id: input.action_id, state: "resting", at: Date.now() };
        if (opts.failSells && spot?.side === "sell") {
          return { action_id: input.action_id, state: "rejected", reason: "venue rejected close", at: Date.now() };
        }
        return {
          action_id: input.action_id,
          state: "filled",
          filled: spot.quote_qty ? { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 } : spot.qty,
          price: "100",
          side: spot.side,
          simulated: true,
          at: Date.now(),
        };
      }
      return {};
    },
  };
  return createTrading({
    db: () => db,
    sandboxes,
    log: () => {},
    drainMs: 100,
    valuation: {} as any,
    evaluate: (async () => ({ outcome: "fired" })) as any,
    dataDir: opts.dataDir ?? tmpdir(),
  });
}

describe("the program", () => {
  test("a binding name outside the four in agx.json refuses to start", () => {
    expect(parseComposerBindings(["agentix:bus", "agentix:trade", "agentix:storage", "agentix:agent"])).toEqual([
      "bus",
      "trade",
      "storage",
      "agent",
    ]);
    expect(() => parseComposerBindings(["agentix:bus", "agentix:secrets"])).toThrow("agentix:secrets");
  });

  test("spawns logic/composer.js and composer.wasm in workerd, loads a strategy, and round-trips take and next", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-"));
    dirs.push(dir);
    const seen: string[] = [];
    const handle = await spawnComposer({
      deploymentId: 1,
      dataDir: dir,
      handlers: {
        bus: async (p) => { seen.push("bus"); return { got: p }; },
        trade: async (p) => { seen.push("trade"); return { got: p }; },
        storage: async (p) => { seen.push("storage"); return { got: p }; },
        agent: async (p) => { seen.push("agent"); return { got: p }; },
      },
    });
    handles.push(handle);

    expect(existsSync(join(handle.dir, "logic", "composer.js"))).toBe(true);
    expect(existsSync(join(handle.dir, "logic", "composer.wasm"))).toBe(true);

    for (const b of ["bus", "trade", "storage", "agent"] as const) {
      expect(await handle.callBinding(b, { ping: b })).toEqual({ got: { ping: b } });
    }
    expect(seen).toEqual(["bus", "trade", "storage", "agent"]);

    const loaded = await handle.load(JSON.stringify(trendStrategy()), "null");
    expect(loaded.rooms).toBeArray();
    expect(loaded.rooms.some((r) => r.room === "clock.1s")).toBe(true);

    const idle = await handle.next();
    expect(idle.answer).toBe("idle");

    await handle.take({ kind: "clock", id: "clk-1", room: "clock.1s", time: 1_700_000_000_000 });
    const after = await handle.next();
    expect(["idle", "gather", "commit", "refused"]).toContain(after.answer);
  }, 30_000);

  test("a deployed strategy file runs on the composer and opens a trade on a paper orb", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-open-"));
    dirs.push(dir);
    const db = testDb();
    const trading = realTrading(db);

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(prog);

    // Start mission 1 and feed a bar above 0 so the entry order fires through the real door.
    insertMission(db, 1, "exploring");
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({
      kind: "data",
      id: "bar-1",
      room: "market.x.bar",
      body: [{ close: 110 }],
      time: 60_000,
    });

    const actions = actionsOf(db, 1);
    expect(actions.length).toBeGreaterThanOrEqual(1);
    expect(actions[0]!.started_by).toBe("composer");
    expect(positionOf(db, 1, "paper:eth")).toBe(1_000_000_000_000_000_000n);
    expect(readProg(db, 1)?.save).toBeTruthy();
  }, 30_000);

  test("a program restarted between Commit and Send sends its outbox once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-restart-"));
    dirs.push(dir);
    const db = testDb();
    const trading = realTrading(db);
    let crashed = false;

    const first = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      beforeSend: (commit) => {
        if (!crashed && commit.outbox.some((a) => a.to !== "journal" && a.to !== "scout")) {
          crashed = true;
          throw new Error("simulated crash between Commit and Send");
        }
      },
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(first);

    insertMission(db, 1, "live");
    await first.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });

    await expect(
      first.deliver({
        kind: "data",
        id: "bar-1",
        room: "market.x.bar",
        body: [{ close: 110 }],
        time: 60_000,
      })
    ).rejects.toThrow("simulated crash between Commit and Send");
    await first.stop();

    // Commit was saved, nothing was sent to the door yet.
    expect(actionsOf(db, 1).length).toBe(0);
    expect(readProg(db, 1)?.save).toBeTruthy();

    // Restart from the saved commit: outbox is resent once through the real door.
    const second = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(second);

    expect(actionsOf(db, 1).length).toBe(1);
    expect(actionsOf(db, 1)[0]!.started_by).toBe("composer");
  }, 30_000);

  test("a close that fails 3 times raises close_failed and opens an issue", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-cf-"));
    dirs.push(dir);
    const db = testDb();
    insertMission(db, 1, "live");
    const trading = realTrading(db, { failSells: true });

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(prog);

    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    // Bar 1: close > 0 -> enters branch 1 and opens the buy through the real door.
    await prog.deliver({ kind: "data", id: "b1", room: "market.x.bar", time: 60_000, body: [{ close: 1.0 }] });
    // Bar 2: close < 0 -> switches branch and triggers the close, which fails 3 times at the venue.
    await prog.deliver({ kind: "data", id: "b2", room: "market.x.bar", time: 120_000, body: [{ close: -1.0 }] });

    const kills = standingKills(db, 1);
    expect(kills.some((k) => k.reason === "close_failed")).toBe(true);
    const issues = issuesList(db, { sectorId: 1 });
    expect(issues.some((i) => i.kind === "close_failed" && i.state === "open")).toBe(true);
  }, 30_000);

  test("restart while a mission is still exploring closes it and strips it from save.missions (Q6)", () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const save = JSON.stringify({ version: 2, missions: { "1": { state: "exploring", open_asks: ["ask-scout-1"] } }, outbox: [] });
    const prepared = prepareRestartSave(db, 1, 1, save);
    expect(getMission(db, 1)!.state).toBe("closed");
    const parsed = JSON.parse(prepared) as { missions: Record<string, unknown> };
    expect(parsed.missions["1"]).toBeUndefined();
    const failed = db.query("SELECT type, cause FROM journal WHERE mission_id = 1 AND type = 'block.failed'").get() as { type: string; cause: string } | null;
    expect(failed).toEqual({ type: "block.failed", cause: "ask-scout-1" });
  });

  test("a paused deployment sends no new entry, and its exits still run (Q7)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-paused-"));
    dirs.push(dir);
    const db = testDb();
    const trading = realTrading(db, { dataDir: dir });

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(prog);

    // Mission 1 opens while deployed.
    insertMission(db, 1, "exploring");
    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "data", id: "b-1", room: "market.x.bar", time: 60_000, body: [{ close: 1.0 }] });
    expect(positionOf(db, 1, "paper:eth")).toBe(1_000_000_000_000_000_000n);

    // Pause the deployment: a new mission (mission 2) sends no entry, while mission 1's exit still runs.
    db.query("UPDATE deployments SET state = 'paused' WHERE id = 1").run();
    insertMission(db, 2, "exploring");
    await prog.deliver({ kind: "connection", id: "m-2", connection: "mission", body: { mission: 2 } });
    await prog.deliver({ kind: "data", id: "b-2", room: "market.x.bar", time: 120_000, body: [{ close: 2.0 }] });
    expect(actionsOf(db, 2).length).toBe(0);

    // Bar 3 switches branch on mission 1 -> its exit still runs while paused!
    await prog.deliver({ kind: "data", id: "b-3", room: "market.x.bar", time: 180_000, body: [{ close: -1.0 }] });
    expect(positionOf(db, 1, "paper:eth")).toBe(0n);
  }, 30_000);

  test("end-to-end on a real host: deploy strategy file, approve, schedule starts mission, composer opens trade, undeploy stops it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-e2e-"));
    const threads = mkdtempSync(join(tmpdir(), "agentix-composer-e2e-t-"));
    dirs.push(dir, threads);
    cpSync(join(import.meta.dir, "../fixtures/fault-threads"), threads, { recursive: true });

    const proc = Bun.spawn(["bun", "run", join(import.meta.dir, "../fixtures/host.ts")], {
      env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100" },
      stdout: "pipe",
      stderr: "ignore",
    });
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
    // The host's log is kept, so a step that never comes says what the composer did instead.
    void (async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) tail += new TextDecoder().decode(r.value);
    })();
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as any };
    };
    let seen: unknown = null;
    const until = async (check: () => Promise<boolean>, what: string, ms = 15_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check()) return;
        await Bun.sleep(50);
      }
      throw new Error(`never: ${what}; last seen ${JSON.stringify(seen)}\n${tail.split("\n").slice(-40).join("\n")}`);
    };

    const sector = (await call("POST", "/sectors", { command_id: `s-${Date.now()}`, name: "Desk", mode: "paper" })).body;
    const orb = (await call("POST", "/orbs", { command_id: `o-${Date.now()}`, sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await call("GET", `/orbs/${orb.id}`)).body.state === "connected", "orb connected");

    const tpl = (await call("POST", "/templates", { command_id: `t-${Date.now()}`, name: "T", blocks: [{ kind: "probe", name: "p", code: "false" }, { kind: "auto_exit", name: "x", code: "false" }] })).body;

    // Strategy file whose order block buys on its first pass, with explore every 1s.
    const strategy = {
      agentix: 1,
      name: "e2e-buy",
      directions: "Buy immediately on first pass.",
      explore: { every: "1s" },
      connections: {
        venue: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] },
      },
      tree: {
        id: "t_root",
        type: "line",
        title: "top",
        children: [
          { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "5" } }, ask: { deadline: "1h", catch: "up" } },
          { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
        ],
      },
    };

    const depRes = await call("POST", "/deployments", {
      command_id: `d-${Date.now()}`,
      version_id: tpl.version_id,
      sector_id: orb.sector_id,
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "paper:eth", decimals: 0 } } },
      interval: "1s",
      file: JSON.stringify(strategy),
    });
    expect(depRes.status).toBe(201);
    const appRes = await call("POST", `/deployments/${depRes.body.id}/approve`, { values_hash: depRes.body.values_hash });
    expect(appRes.status).toBe(200);

    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    try {
      await until(async () => {
        const m = db.query("SELECT id, started_by FROM missions WHERE deployment_id = ? ORDER BY id LIMIT 1").get(depRes.body.id) as { id: number; started_by: string } | null;
        if (!m || m.started_by !== "composer") return false;
        // The buy is the composer's first action, and its own fill is the proof. The stop placed after it can fill at
        // once on fault-dex and close the mission, so a position read at one moment is a race, not a check.
        const a = db.query("SELECT id, started_by FROM actions WHERE mission_id = ? AND started_by = 'composer' ORDER BY created_at, rowid LIMIT 1").get(m.id) as { id: string } | null;
        const f = a && db.query("SELECT 1 FROM journal WHERE mission_id = ? AND type = 'fill' AND json_extract(content, '$.action_id') = ? LIMIT 1").get(m.id, a.id);
        seen = { mission: m.id, action: a, fill: Boolean(f), actions: db.query("SELECT state, reason FROM actions WHERE mission_id = ?").all(m.id), journal: db.query("SELECT type FROM journal WHERE mission_id = ? ORDER BY seq DESC LIMIT 5").all(m.id) };
        return Boolean(a && f);
      }, "the composer's buy, filled");

      const mission = db.query("SELECT id, started_by FROM missions WHERE deployment_id = ? ORDER BY id LIMIT 1").get(depRes.body.id) as { id: number; started_by: string };
      expect(mission.started_by).toBe("composer");
      const buy = db.query("SELECT trade FROM actions WHERE mission_id = ? AND started_by = 'composer' ORDER BY created_at, rowid LIMIT 1").get(mission.id) as { trade: string };
      expect(JSON.parse(buy.trade).spot).toMatchObject({ side: "buy", qty: { amount: "5000000000000000000", decimals: 18 } });

      // Undeploy and verify the program stops (no new mission on the next tick).
      const undep = await call("POST", `/deployments/${depRes.body.id}/undeploy`, { close: false });
      expect(undep.status).toBe(200);
      const countBefore = (db.query("SELECT COUNT(*) AS n FROM missions WHERE deployment_id = ?").get(depRes.body.id) as { n: number }).n;
      await Bun.sleep(600);
      const countAfter = (db.query("SELECT COUNT(*) AS n FROM missions WHERE deployment_id = ?").get(depRes.body.id) as { n: number }).n;
      expect(countAfter).toBe(countBefore);
    } finally {
      db.close();
    }
  }, 45_000);
});

// The 6.7c rulings D3 and D6 (context/reports/d1-d6-as-built.md; task card d3-d6). D3: a host close is
// journaled `host`, never `venue_order`. D6: an exploration ends when it is stopped and nothing is in flight
// (composer/missions.9): paused, undeployed, a kill covers it, or the host restarts.
describe("D3/D6: how an exploration closes", () => {
  const TRADE = JSON.stringify({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 }, type: "market" } });
  const inFlight = (db: Database, missionId: number, orbId = 1) =>
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade_id, state, trade, started_by, created_at) VALUES (?, 1, ?, ?, 1, 'open', ?, 'sent', ?, 'composer', 1)").run(`a${missionId}`, orbId, missionId, `t${missionId}`, TRADE);
  const closedBy = (db: Database, id: number) => (readMissionJournal(db, id).find((e) => e.type === "mission.closed")?.content as { by?: string } | undefined)?.by;
  // Pause and archive read the deployment's trade, which testDb leaves as {}.
  const dbWithTrade = () => {
    const db = testDb();
    db.query("UPDATE deployments SET trade = ? WHERE id = 1").run(TRADE);
    return db;
  };
  const world = () => {
    const db = dbWithTrade();
    const dir = mkdtempSync(join(tmpdir(), "agentix-d36-"));
    dirs.push(dir);
    return { db, trading: realTrading(db, { dataDir: dir }) };
  };

  test("D3: a boot close of a quiet exploration journals mission.closed with by: host", async () => {
    const { db, trading } = world();
    insertMission(db, 1, "exploring");
    await trading.recover();
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("host");
  });

  test("D3: a kind that never closes a mission is refused, never labelled venue_order", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    expect(() => db.transaction(() => closeMission(db, 1, { kind: "door" }))()).toThrow(/never closes a mission/);
    expect(getMission(db, 1)!.state).toBe("exploring");
  });

  test("D6: a pause closes the deployment's quiet exploration by user, and leaves one with an entry in flight", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    insertMission(db, 2, "exploring");
    inFlight(db, 2);
    pauseDeployment(db, 1);
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("user");
    expect(getMission(db, 2)!.state).toBe("exploring");
  });

  test("D6: undeploying (windDown) closes the quiet exploration by its wound_down kill, and the deployment stops", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    db.transaction(() => windDown(db, 1, "reduce", "undeployed", { kind: "user" })).immediate();
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("kill");
    expect((db.query("SELECT state FROM deployments WHERE id = 1").get() as { state: string }).state).toBe("stopped");
  });

  test("D6: a kill at any level that covers every lane closes the quiet exploration by kill; one in flight stays", async () => {
    const { db, trading } = world();
    insertMission(db, 1, "exploring");
    insertMission(db, 2, "exploring");
    inFlight(db, 2);
    await trading.kill(1, { kind: "orb", id: 1 }, "freeze", "test");
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("kill");
    expect(getMission(db, 2)!.state).toBe("exploring");
  });

  test("D6: a kill on another orb, or on one of two lanes, doesn't cover the exploration: it can still trade", async () => {
    const { db, trading } = world();
    db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (2, 1, 'Other', 'paper-net', 'connected', '{}', 'o2', 'h', 1)").run();
    insertMission(db, 1, "exploring");
    await trading.kill(1, { kind: "orb", id: 2 }, "flatten", "another orb");
    expect(getMission(db, 1)!.state).toBe("exploring");
    db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (1, 'second', 2, NULL)").run();
    await trading.kill(1, { kind: "orb", id: 1 }, "flatten", "one of two lanes");
    expect(getMission(db, 1)!.state).toBe("exploring");
  });

  test("D6: a standing flatten's sweep closes a covered exploration that started after the kill", async () => {
    const { db, trading } = world();
    await trading.kill(1, { kind: "strategy", id: 1 }, "flatten", "test");
    insertMission(db, 3, "exploring");
    await trading.exitScope(1, { kind: "strategy", id: 1 }, { kind: "host" }, true);
    expect(getMission(db, 3)!.state).toBe("closed");
    expect(closedBy(db, 3)).toBe("kill");
  });

  test("D6: a kill never waits on its closes: a failed close leaves the kill standing and the exploration exploring, and the next raise closes it", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    const press = () => raiseKill(db, 1, { reason: "pressed", scope: { kind: "sector", id: 1 }, level: "reduce", detail: "atomic", why: "atomic" }, { kind: "user" });
    db.exec("CREATE TRIGGER fail_mission_closed BEFORE INSERT ON journal WHEN NEW.type = 'mission.closed' BEGIN SELECT RAISE(ABORT, 'boom'); END");
    press();
    expect(standingKills(db, 1)).toHaveLength(1);
    expect(getMission(db, 1)!.state).toBe("exploring");
    db.exec("DROP TRIGGER fail_mission_closed");
    press();
    expect(standingKills(db, 1)).toHaveLength(1);
    expect(getMission(db, 1)!.state).toBe("closed");
  });

  // The Master's review of d3-d6b (Sol, 7 findings), as the manager ruled them, 2026-11-22.
  const rawMission = (db: Database, id: number, sectorId: number, deploymentId: number | null = null) =>
    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, 'composer', 'exploring', ?, 'h', 1)").run(id, sectorId, deploymentId, `m${id}`);
  const liveSectors = (db: Database) => {
    for (const id of [2, 3]) db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (?, 1, ?, 'live', 'active', '{}', ?, 'h', 1)").run(id, `Live${id}`, `s${id}`);
    rawMission(db, 11, 2);
    rawMission(db, 12, 3);
    insertMission(db, 1, "exploring"); // the paper sector's
  };
  const tradespaceKill = (db: Database) =>
    raiseKill(db, 2, { reason: "threshold_reduce", scope: { kind: "tradespace" }, why: "tradespace limit" }, { kind: "host" });

  test("#1: a tradespace kill closes the explorations of every active live sector, never paper", () => {
    const db = dbWithTrade();
    liveSectors(db);
    tradespaceKill(db);
    expect(getMission(db, 11)!.state).toBe("closed");
    expect(getMission(db, 12)!.state).toBe("closed");
    expect(getMission(db, 1)!.state).toBe("exploring");
  });

  // A kill never waits on its closes (the manager's ruling on review R2-3, 2026-11-22; it replaces "one commit, with rollback").
  test("#1: one live sector's close failing leaves the tradespace kill standing and the other closes made; the next raise closes it", () => {
    const db = dbWithTrade();
    liveSectors(db);
    db.exec("CREATE TRIGGER fail_closed_s3 BEFORE INSERT ON journal WHEN NEW.type = 'mission.closed' AND NEW.sector_id = 3 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    tradespaceKill(db);
    expect(standingKills(db, 2).some((k) => k.reason === "threshold_reduce")).toBe(true);
    expect(getMission(db, 11)!.state).toBe("closed");
    expect(getMission(db, 12)!.state).toBe("exploring");
    db.exec("DROP TRIGGER fail_closed_s3");
    tradespaceKill(db);
    expect(getMission(db, 12)!.state).toBe("closed");
  });

  test("#2: with no lane left, an orb kill doesn't cover an exploration that once acted on that orb", async () => {
    const { db, trading } = world();
    insertMission(db, 1, "exploring");
    inFlight(db, 1);
    db.query("UPDATE actions SET state = 'failed' WHERE id = 'a1'").run();
    db.query("UPDATE deployment_lanes SET stopped_at = 1").run();
    await trading.kill(1, { kind: "orb", id: 1 }, "reduce", "its old orb");
    expect(getMission(db, 1)!.state).toBe("exploring");
    await trading.kill(1, { kind: "strategy", id: 1 }, "reduce", "its strategy");
    expect(getMission(db, 1)!.state).toBe("closed");
  });

  test("#3: pausing a one-trade deployment closes its one exploration, and the deployment winds down and stops", () => {
    const db = dbWithTrade();
    db.query("UPDATE deployments SET explore = ? WHERE id = 1").run(JSON.stringify("once"));
    insertMission(db, 1, "exploring");
    pauseDeployment(db, 1);
    expect(getMission(db, 1)!.state).toBe("closed");
    expect((db.query("SELECT state FROM deployments WHERE id = 1").get() as { state: string }).state).toBe("stopped");
  });

  test("#4: a late fill for a failed entry of a closed exploration is journaled on the sector with its fill_for_final kill, and moves nothing", () => {
    const { db, trading } = world();
    insertMission(db, 1, "exploring");
    inFlight(db, 1);
    db.query("UPDATE actions SET state = 'failed' WHERE id = 'a1'").run();
    pauseDeployment(db, 1);
    expect(getMission(db, 1)!.state).toBe("closed");
    trading.reported(1, {
      action_id: "a1", state: "filled", at: Date.now(), simulated: true, price: "100",
      filled: { amount: "1", asset: "paper:eth", decimals: 18 },
      moved: [{ amount: "1", asset: "paper:eth", decimals: 18 }, { amount: "-100", asset: "paper:usdc", decimals: 6 }],
    });
    expect(standingKills(db, 1).some((k) => k.reason === "fill_for_final" && k.level === "reduce")).toBe(true);
    const e = db.query("SELECT mission_id, content FROM journal WHERE type = 'fill.not_applied'").get() as { mission_id: number | null; content: string } | null;
    expect(e?.mission_id).toBeNull();
    expect(JSON.parse(e!.content).action_id).toBe("a1");
    expect([...positionsOf(db, 1).values()].every((v) => v === 0n)).toBe(true);
  });

  test("#5: a restart close that fails leaves the exploration exploring, and the retry closes it", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    const save = JSON.stringify({ missions: { "1": { open_asks: ["ask-1"] } } });
    db.exec("CREATE TRIGGER fail_mission_closed BEFORE INSERT ON journal WHEN NEW.type = 'mission.closed' BEGIN SELECT RAISE(ABORT, 'boom'); END");
    expect(() => prepareRestartSave(db, 1, 1, save)).toThrow();
    expect(getMission(db, 1)!.state).toBe("exploring");
    expect(readMissionJournal(db, 1).some((e) => e.type === "block.failed")).toBe(false);
    db.exec("DROP TRIGGER fail_mission_closed");
    prepareRestartSave(db, 1, 1, save);
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("host");
  });

  test("#6: an exploration closed between commit and send has its ask skipped on the sector's record, and the next mission's ask is still sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-d36-outbox-"));
    dirs.push(dir);
    const db = dbWithTrade();
    const trading = realTrading(db);
    const program = await startProgram({
      db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir,
      // A pause lands after the commit and before the send: mission 1 closes, mission 2 is the other mission.
      beforeSend: (commit) => {
        if (commit.outbox.some((a) => a.mission === 1) && getMission(db, 1)!.state === "exploring") {
          db.transaction(() => closeMission(db, 1, { kind: "user" })).immediate();
        }
      },
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });
    programs.push(program);
    // After the start: a start's restart preparation closes quiet explorations (D6).
    insertMission(db, 1, "exploring");
    insertMission(db, 2, "exploring");
    await program.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await program.deliver({ kind: "connection", id: "m-2", connection: "mission", body: { mission: 2 } });
    await program.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 });
    expect(actionsOf(db, 1)).toEqual([]);
    expect(actionsOf(db, 2).length).toBeGreaterThanOrEqual(1);
    const skipped = db.query("SELECT mission_id, content FROM journal WHERE type = 'refused' AND sector_id = 1").all() as { mission_id: number | null; content: string }[];
    expect(skipped.some((r) => r.mission_id === null && JSON.parse(r.content).mission_id === 1)).toBe(true);
  }, 30_000);

  test("R2-3: a valid late fill while another covered exploration's close fails: the not-applied entry and fill_for_final kill commit, no new risk, and the next closer closes it", async () => {
    const { db, trading } = world();
    insertMission(db, 1, "exploring");
    inFlight(db, 1);
    db.query("UPDATE actions SET state = 'failed' WHERE id = 'a1'").run();
    insertMission(db, 2, "exploring");
    db.exec("CREATE TRIGGER fail_closed_m2 BEFORE INSERT ON journal WHEN NEW.type = 'mission.closed' AND NEW.mission_id = 2 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    trading.reported(1, {
      action_id: "a1", state: "filled", at: Date.now(), simulated: true, price: "100",
      filled: { amount: "1", asset: "paper:eth", decimals: 18 },
      moved: [{ amount: "1", asset: "paper:eth", decimals: 18 }, { amount: "-100", asset: "paper:usdc", decimals: 6 }],
    });
    expect(db.query("SELECT 1 FROM journal WHERE type = 'fill.not_applied'").get()).toBeTruthy();
    expect(standingKills(db, 1).some((k) => k.reason === "fill_for_final" && k.level === "reduce")).toBe(true);
    expect(levelOf(killsOver(db, orbTarget(db, 1, 1)))).toBe("reduce");
    expect(getMission(db, 2)!.state).toBe("exploring");
    db.exec("DROP TRIGGER fail_closed_m2");
    await trading.recover(); // boot's D5 loop is the next closer
    expect(getMission(db, 2)!.state).toBe("closed");
  });

  test("R2-1: a restart that replays an ask which already filled, for a mission since closed, records no refusal and sends nothing new", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-d36-replay-"));
    dirs.push(dir);
    const db = dbWithTrade();
    const trading = realTrading(db);
    const bridge = createDoorBridge({ db, trading, deploymentId: 1 });
    let crashed = false;
    // The ask reaches the door and fills; the host dies before the composer's next commit, so the saved commit still holds it.
    const first = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: async (ask) => {
      const report = await bridge(ask);
      if (!crashed) { crashed = true; throw new Error("simulated crash after send"); }
      return report;
    } });
    programs.push(first);
    insertMission(db, 1, "live");
    await first.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await expect(first.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 })).rejects.toThrow();
    await first.stop();
    const made = actionsOf(db, 1).length;
    expect(made).toBeGreaterThanOrEqual(1);
    // Its last close filled before the crash: the mission is closed, and the saved commit still holds the ask.
    db.query("UPDATE missions SET state = 'closed' WHERE id = 1").run();
    const second = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }) });
    programs.push(second);
    expect(actionsOf(db, 1).length).toBe(made);
    expect(db.query("SELECT 1 FROM journal WHERE type = 'refused' AND mission_id IS NULL").get()).toBeNull();
  }, 30_000);

  test("R2-2: a mission closed inside the door hop: the composer's note of the refusal goes on the sector, and the next mission's ask is still sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-d36-hop-"));
    dirs.push(dir);
    const db = dbWithTrade();
    const trading = realTrading(db);
    const bridge = createDoorBridge({ db, trading, deploymentId: 1 });
    const program = await startProgram({
      db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir,
      // The close lands on the way: after the loop's check, before the door admits mission 1's entry.
      sendDoorAsk: async (ask) => {
        if (ask.mission === 1 && getMission(db, 1)!.state === "exploring") db.transaction(() => closeMission(db, 1, { kind: "user" })).immediate();
        return bridge(ask);
      },
    });
    programs.push(program);
    insertMission(db, 1, "exploring");
    insertMission(db, 2, "exploring");
    await program.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await program.deliver({ kind: "connection", id: "m-2", connection: "mission", body: { mission: 2 } });
    await program.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 });
    expect(actionsOf(db, 1)).toEqual([]);
    expect(actionsOf(db, 2).length).toBeGreaterThanOrEqual(1);
    const onSector = (db.query("SELECT type, content FROM journal WHERE mission_id IS NULL AND sector_id = 1").all() as { type: string; content: string }[]);
    // The door refuses a closed mission before it journals anything; the composer's note of that refusal is
    // what would have gone on mission 1, and it goes on the sector instead.
    expect(onSector.some((r) => r.type === "block.failed" && /mission 1 is closed/.test(JSON.parse(r.content).error.message))).toBe(true);
  }, 30_000);

  test("R3-3: a standing tradespace flatten whose close fails in an earlier sector still sends the exit in a later one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-d36-flatten-"));
    dirs.push(dir);
    const db = testDb(simpleStrategy(), "live");
    db.query("UPDATE deployments SET trade = ? WHERE id = 1").run(TRADE);
    const trading = realTrading(db, { dataDir: dir });
    // Sector 0 sorts first: a live sector whose exploration's close keeps failing.
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (0, 1, 'First', 'live', 'active', '{}', 's0', 'h', 1)").run();
    rawMission(db, 20, 0);
    db.exec("CREATE TRIGGER fail_closed_m20 BEFORE INSERT ON journal WHEN NEW.type = 'mission.closed' AND NEW.mission_id = 20 BEGIN SELECT RAISE(ABORT, 'boom'); END");
    // Sector 1: a funded mission, eligible for its exit.
    insertMission(db, 5, "exploring");
    await trading.enter(5, 1, { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } }, { kind: "user" });
    expect(getMission(db, 5)!.state).toBe("live");
    raiseKill(db, 1, { reason: "threshold_flatten", scope: { kind: "tradespace" }, why: "tradespace limit" }, { kind: "host" });
    await trading.exitScope(1, { kind: "tradespace" }, { kind: "host" }, true);
    expect(getMission(db, 20)!.state).toBe("exploring");
    // The entry, then the flatten's sell: two trade actions.
    expect(actionsOf(db, 5).filter((a) => a.kind === "trade").length).toBe(2);
  }, 30_000);

  test("#7: silent for exactly the limit is unverified", () => {
    const db = dbWithTrade();
    const sb = { statementGateSince: () => null, gateMaxMs: 0 };
    noticeSilence(db, sb, { id: 1, sector_id: 1 }, 60_000, 100_000);
    noticeSilence(db, sb, { id: 1, sector_id: 1 }, 60_000, 160_000);
    expect(standingKills(db, 1).some((k) => k.reason === "no_statement")).toBe(true);
  });

  test("D6: archiving the last lane's orb refuses while an exploration's entry is in flight, and closes a quiet one by user", () => {
    const db = dbWithTrade();
    insertMission(db, 1, "exploring");
    inFlight(db, 1);
    expect(() => archiveOrb(db, 1)).toThrow(/in flight/);
    expect(getMission(db, 1)!.state).toBe("exploring");
    db.query("UPDATE actions SET state = 'failed' WHERE id = 'a1'").run();
    archiveOrb(db, 1);
    expect(getMission(db, 1)!.state).toBe("closed");
    expect(closedBy(db, 1)).toBe("user");
  });
});

describe("the door bridge", () => {
  const door = (db: Database, trading = realTrading(db)) => createDoorBridge({ db, trading, deploymentId: 1 });
  const buy = (id: string, qty: number) => ({ id, mission: 1, block: "1.1", to: "venue", body: { via: "venue", order: { side: "buy", type: "market", qty } } });
  const sell = (id: string, order: Record<string, unknown>) => ({ id, mission: 1, block: "3", to: "venue", body: { via: "venue", order: { side: "sell", ...order } } });
  const amountOf = (a: { trade: Record<string, unknown> | null }) => (a.trade as { spot: { qty: { amount: string } } }).spot.qty.amount;

  test("the first buy on a fresh paper orb, qty 0.5 on an 18-decimal coin, admits exactly 500000000000000000", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    expect(db.query("SELECT COUNT(*) AS n FROM postings").get()).toEqual({ n: 0 });
    const answer = await door(db)(buy("ask-1", 0.5));
    const [entry] = actionsOf(db, 1);
    expect(amountOf(entry!)).toBe("500000000000000000");
    expect((entry!.trade as { spot: { qty: { decimals: number } } }).spot.qty.decimals).toBe(18);
    expect(answer).toEqual({ ask: "ask-1", status: "done", filled: "0.5", price: 100, trade: entry!.id });
  });

  test("qty 0.1234567 on a 6-decimal coin is refused, naming the value, and nothing is sent", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const answer = await door(db, realTrading(db, { qtyDecimals: 6 }))(buy("ask-1", 0.1234567));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("0.1234567");
    expect(actionsOf(db, 1).length).toBe(0);
  });

  test("a coin the books hold at other decimals is refused before the door, naming both", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    db.query("INSERT INTO postings (sector_id, orb_id, seq, entry, account, asset, decimals, amount) VALUES (1, 1, 1, 'e', 'asset:paper:eth', 'paper:eth', 8, '1')").run();
    const answer = await door(db)(buy("ask-1", 0.5));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("18");
    expect(answer.reason).toContain("8");
    expect(actionsOf(db, 1).length).toBe(0);
  });

  test("a market buy by quote quantity goes through the door", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const answer = await door(db)({ ...buy("ask-1", 1), body: { via: "venue", order: { side: "buy", type: "market", quote_qty: 100 } } });
    const [entry] = actionsOf(db, 1);
    expect(answer.status).toBe("done");
    expect((entry!.trade as { spot: { quote_qty?: { amount: string }; qty?: unknown } }).spot.quote_qty?.amount).toBe("100000000");
    expect((entry!.trade as { spot: { qty?: unknown } }).spot.qty).toBeUndefined();
  });

  test("a sell that names no trade closes first-in, first-out over the mission's trades on that coin", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy("ask-a", 0.5));
    await bridge(buy("ask-b", 0.5));
    const [a, b] = actionsOf(db, 1);
    const answer = await bridge(sell("ask-s", { type: "market", qty: 0.7 }));
    const closes = actionsOf(db, 1).slice(2);
    expect(closes.map((c) => [c.trade_id, amountOf(c)])).toEqual([[a!.id, "500000000000000000"], [b!.id, "200000000000000000"]]);
    expect(answer).toEqual({ ask: "ask-s", status: "done", filled: "0.7", price: 100 });
  });

  test("a branch close closes only the trades it names", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    for (const id of ["ask-a", "ask-b", "ask-c"]) await bridge(buy(id, 0.5));
    const [a, b, c] = actionsOf(db, 1);
    const answer = await bridge({ id: "ask-close", mission: 1, block: "1", to: "venue", body: { close: "1.1", sell: "everything it holds", trades: [a!.id, c!.id] } });
    expect(actionsOf(db, 1).slice(3).map((x) => x.trade_id)).toEqual([a!.id, c!.id]);
    expect(actionsOf(db, 1).some((x) => x.trade_id === b!.id && x.id !== b!.id)).toBe(false);
    expect(answer.ask).toBe("ask-close");
    expect(answer.status).toBe("done");
  });

  test("a branch close that names no trades is failed, not refused and not guessed", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy("ask-a", 0.5));
    const answer = await bridge({ id: "ask-close", mission: 1, block: "1", to: "venue", body: { close: "1.1", sell: "everything it holds", trades: [] } });
    expect(answer).toEqual({ ask: "ask-close", status: "failed", reason: "the branch close names no trades" });
    expect(actionsOf(db, 1).length).toBe(1);
  });

  test("two-coin mission: a stop keeps its coin, guards only that coin's trade, and an off-tick trigger is refused", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy("ask-eth", 1));
    const buySol = { id: "ask-sol", mission: 1, block: "1.2", to: "venue", body: { via: "venue", coin: ["paper:sol", "paper:usdc"], order: { side: "buy", type: "market", qty: 1 } } };
    await bridge(buySol);
    const [ethEntry, solEntry] = actionsOf(db, 1);
    expect(solEntry!.trade_id).toBe(solEntry!.id);
    const answer = await bridge(sell("ask-stop", { type: "stop_loss", qty: 0.4, trigger_price: 90 }));
    const stop = actionsOf(db, 1)[2]!;
    expect(answer.status).toBe("done");
    expect(stop.trade_id).toBe(ethEntry!.id);
    expect((stop.trade as { spot: { assets: string[] } }).spot.assets).toEqual(["paper:eth", "paper:usdc"]);
    const offTick = await bridge(sell("ask-stop-2", { type: "stop_loss", qty: 0.4, trigger_price: 90.005 }));
    expect(offTick.status).toBe("refused");
    expect(offTick.reason).toContain("tick");
  });

  test("a stop's qty and trade reach admitStop", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy("ask-a", 1));
    const [a] = actionsOf(db, 1);
    const answer = await bridge(sell("ask-stop", { type: "stop_loss", qty: 0.4, trigger_price: 90 }));
    const stop = actionsOf(db, 1)[1]!;
    expect(stop.trade_id).toBe(a!.id);
    expect(amountOf(stop)).toBe("400000000000000000");
    expect((stop.trade as { spot: { type: string; trigger_price: string } }).spot).toMatchObject({ type: "stop_loss", trigger_price: "90" });
    expect(answer.ask).toBe("ask-stop");
    expect(answer.trade).toBe(a!.id);
  });

  test("a sell of everything meeting a resting stop: the cancel goes first, then the sell, and the ask is answered by the sell", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db, realTrading(db, { restStops: true }));
    await bridge(buy("ask-a", 1));
    await bridge(sell("ask-stop", { type: "stop_loss", qty: 1, trigger_price: 90 }));
    const [entry, stop] = actionsOf(db, 1);
    expect(stop!.state).toBe("resting");
    const answer = await bridge(sell("ask-s", { type: "market" }));
    const made = actionsOf(db, 1).slice(2);
    expect(made.map((a) => a.kind)).toEqual(["cancel", "trade"]);
    expect(made[0]!.target_id).toBe(stop!.id);
    expect(made[1]!.trade_id).toBe(entry!.id);
    expect(amountOf(made[1]!)).toBe("1000000000000000000");
    expect(answer).toEqual({ ask: "ask-s", status: "done", filled: "1", price: 100, trade: entry!.id });
    expect(await bridge(sell("ask-s", { type: "market" }))).toEqual(answer);
    expect(actionsOf(db, 1).length).toBe(4);
  });

  test("a branch close meeting a resting stop is answered by its sell, not the cancel", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db, realTrading(db, { restStops: true }));
    await bridge(buy("ask-a", 1));
    await bridge(sell("ask-stop", { type: "stop_loss", qty: 1, trigger_price: 90 }));
    const [entry] = actionsOf(db, 1);
    const answer = await bridge({ id: "ask-close", mission: 1, block: "1", to: "venue", body: { close: "1.1", sell: "everything it holds", trades: [entry!.id] } });
    expect(actionsOf(db, 1).slice(2).map((a) => a.kind)).toEqual(["cancel", "trade"]);
    expect(answer).toEqual({ ask: "ask-close", status: "done", filled: "1", price: 100, trade: entry!.id });
  });

  // threads/errors.mdx, the gate: a close, a cancel or a stop never waits, and a new entry is refused with nothing sent.
  // The bridge reads the instrument once, and knows from the ask alone whether it opens.
  test("while the venue's gate is shut, an exit's instrument read still goes, and an entry's never reaches the thread", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const gate = { shut: false };
    const bridge = door(db, realTrading(db, { gate }));
    expect(await bridge(buy("ask-a", 1))).toMatchObject({ ask: "ask-a", status: "done" });
    gate.shut = true;
    expect(await bridge(sell("ask-s", { type: "market", qty: 1 }))).toMatchObject({ ask: "ask-s", status: "done" });
    const entry = await bridge({ ...buy("ask-b", 1), mission: 1 });
    expect(entry).toMatchObject({ ask: "ask-b", status: "refused" });
    expect((entry as { reason: string }).reason).toContain("rate limited");
    expect(actionsOf(db, 1).filter((a) => a.kind === "trade").length).toBe(2);
  });

  // threads/errors.mdx, the gate: an exit or a stop placed while the venue's gate is shut is sent then, before the
  // wait ends, on one urgent read; an entry's read never reaches the thread.
  test("while the gate is shut, a sell and a stop are each sent on one urgent read, and an entry reads nothing", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const gate: { shut: boolean; reads: { urgent: boolean; reached: boolean }[] } = { shut: false, reads: [] };
    const bridge = door(db, realTrading(db, { gate, restStops: true }));
    expect(await bridge(buy("ask-a", 2))).toMatchObject({ status: "done" });
    gate.shut = true;
    gate.reads.length = 0;
    // A sell of part: read once, by the bridge, handed on to the door, and sent before the wait ends.
    expect(await bridge(sell("ask-s", { type: "market", qty: 1 }))).toMatchObject({ ask: "ask-s", status: "done" });
    expect(gate.reads).toEqual([{ urgent: true, reached: true }]);
    gate.reads.length = 0;
    // A stop on the rest: the same, and it rests at the venue while the gate is still shut.
    expect(await bridge(sell("ask-stop", { type: "stop_loss", qty: 1, trigger_price: 90 }))).toMatchObject({ ask: "ask-stop" });
    expect(gate.reads).toEqual([{ urgent: true, reached: true }]);
    expect(actionsOf(db, 1).some((a) => a.kind === "trade" && a.state === "resting")).toBe(true);
    gate.reads.length = 0;
    const sent = actionsOf(db, 1).length;
    expect(await bridge(buy("ask-b", 1))).toMatchObject({ ask: "ask-b", status: "refused" });
    expect(gate.reads.every((r) => !r.reached)).toBe(true);
    expect(actionsOf(db, 1).length).toBe(sent);
  });

  // threads/errors.mdx, the gate: a question a close depends on goes with the close. A sell of everything that meets a
  // resting stop cancels it, asks the venue about the stop, and sells, all while the gate is still shut.
  test("while the gate is shut, a sell of everything that must first cancel a resting stop still goes through", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const gate = { shut: false };
    const bridge = door(db, realTrading(db, { gate, restStops: true }));
    await bridge(buy("ask-a", 1));
    await bridge(sell("ask-stop", { type: "stop_loss", qty: 1, trigger_price: 90 }));
    gate.shut = true;
    const answer = await bridge(sell("ask-s", { type: "market" }));
    expect(actionsOf(db, 1).slice(2).map((a) => a.kind)).toEqual(["cancel", "trade"]);
    expect(answer).toMatchObject({ ask: "ask-s", status: "done", filled: "1" });
  });

  test("a sell of everything whose stop settles later: the sell is minted under its ask then, and answered late", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const trading = realTrading(db, { restStops: true, lateCancel: true });
    const bridge = door(db, trading);
    const later: unknown[] = [];
    const off = answerLater({ db, trading, program: () => ({ deliver: async (e) => void later.push(e) }) });
    await bridge(buy("ask-a", 1));
    await bridge(sell("ask-stop", { type: "stop_loss", qty: 1, trigger_price: 90 }));
    const [entry, stop] = actionsOf(db, 1);
    expect(await bridge(sell("ask-s", { type: "market" }))).toEqual({ ask: "ask-s", status: "sent", filled: "0" });
    expect(actionsOf(db, 1).slice(2).map((a) => a.kind)).toEqual(["cancel"]);
    later.length = 0;
    trading.reported(1, { action_id: stop!.id, state: "cancelled", at: Date.now() });
    await until(() => actionsOf(db, 1).length === 4 && actionsOf(db, 1)[3]!.state === "done");
    expect(actionsOf(db, 1)[3]!.trade_id).toBe(entry!.id);
    // Later answers come on the ask's connection; the stop the sell cancelled also comes, as a `venue_gone` notice
    // naming its ask and that Agentix cancelled it (composer/overview.13), so the program doesn't place it again.
    const answers = () => later.filter((e: any) => e.kind === "connection");
    await until(() => answers().some((e: any) => e.body.ask === "ask-s" && e.body.status === "done"));
    const last = answers().filter((e: any) => e.body.ask === "ask-s").at(-1) as any;
    expect(last).toMatchObject({ kind: "connection", connection: "venue", body: { ask: "ask-s", status: "done", filled: "1", trade: entry!.id } });
    // Its own notice, whenever it comes: the stop's ask, gone because Agentix cancelled it.
    await until(() => later.some((e: any) => e.kind === "venue_gone" && (e.gone as any[]).some((g) => g.ask === "ask-stop" && g.by_us === true)));
    off();
  });

  test("a buy whose reply was lost, filled later, reaches the program as a door event", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-late-buy-"));
    dirs.push(dir);
    const db = testDb(lineStrategy());
    const trading = realTrading(db, { loseBuys: true, restStops: true });
    const prog = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: door(db, trading) });
    programs.push(prog);
    const off = answerLater({ db, trading, program: () => prog });
    insertMission(db, 1, "exploring");
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 });
    const [entry] = actionsOf(db, 1);
    expect(entry!.state).toBe("unknown");
    expect(actionsOf(db, 1).length).toBe(1);
    trading.reported(1, { action_id: entry!.id, state: "filled", filled: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, price: "100", side: "buy", at: Date.now() });
    // The late answer reaches the program: its fill is the mission's. A first answer of `unknown` already ended the block
    // (composer law, decision 50), so the program reports the entry as filled with no stop, and asks nothing new.
    const save = () => JSON.parse(readProg(db, 1)!.save!) as any;
    await until(() => save().missions?.["1"]?.fills?.[askOf(db, entry!.id)]?.filled === "1");
    expect(save().missions["1"].no_stop.reported).toEqual(["paper:eth-paper:usdc"]);
    expect(actionsOf(db, 1).length).toBe(1);
    off();
  }, 30_000);

  test("a resting stop the composer placed, filled later at the venue, reaches the program as a door event", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-late-stop-"));
    dirs.push(dir);
    const db = testDb(lineStrategy());
    const trading = realTrading(db, { restStops: true });
    const prog = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: door(db, trading) });
    programs.push(prog);
    const off = answerLater({ db, trading, program: () => prog });
    insertMission(db, 1, "exploring");
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 });
    const [, stop] = actionsOf(db, 1);
    expect(stop!.state).toBe("resting");
    const stopAsk = askOf(db, stop!.id);
    const fillsOf = () => JSON.stringify((JSON.parse(readProg(db, 1)!.save!) as any).missions?.["1"]?.fills?.[stopAsk] ?? null);
    expect(JSON.parse(fillsOf())).toMatchObject({ side: "sell", filled: "0" });
    trading.reported(1, { action_id: stop!.id, state: "filled", filled: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, price: "1", side: "sell", at: Date.now() });
    await until(() => JSON.parse(fillsOf()).filled === "1");
    expect(JSON.parse(fillsOf())).toMatchObject({ side: "sell", filled: "1" });
    off();
  }, 30_000);

  test("a resent ask makes no second action, even through a new door on the same database", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const first = await door(db)(buy("ask-1", 0.5));
    const again = await door(db, realTrading(db))(buy("ask-1", 0.5));
    expect(actionsOf(db, 1).length).toBe(1);
    expect(again).toEqual(first);
  });

  test("a program that dies after the door made the action, restarted with a new trading, sends nothing twice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-resend-"));
    dirs.push(dir);
    const db = testDb();
    const bridge = door(db);
    const first = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: async (ask) => {
        await bridge(ask);
        throw new Error("simulated crash after the door, before the answer");
      },
    });
    programs.push(first);
    insertMission(db, 1, "live");
    await first.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    await first.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: 110 }], time: 60_000 }).catch(() => {});
    await first.stop();
    expect(actionsOf(db, 1).length).toBe(1);

    const second = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: door(db, realTrading(db)) });
    programs.push(second);
    expect(actionsOf(db, 1).length).toBe(1);
    expect(actionsOf(db, 1)[0]!.started_by).toBe("composer");
  }, 30_000);
});

describe("6.9 M5: each ask goes to its lane's orb", () => {
  const door = (db: Database, trading = realTrading(db)) => createDoorBridge({ db, trading, deploymentId: 1 });
  const ask = (id: string, to: string, order: Record<string, unknown>) => ({ id, mission: 1, block: "1", to, body: { via: to, order } });
  const buy = (id: string, to: string) => ask(id, to, { side: "buy", type: "market", qty: 0.5 });

  test("an entry via each lane lands on that lane's orb", async () => {
    const db = twoOrbDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    const a = await bridge(buy("ask-a", "spot_a"));
    const b = await bridge(buy("ask-b", "spot_b"));
    const [ea, eb] = actionsOf(db, 1);
    expect(a.status).toBe("done");
    expect(b.status).toBe("done");
    expect([ea!.orb_id, eb!.orb_id]).toEqual([1, 2]);
  });

  test("a sell via one lane closes only that lane's trade", async () => {
    const db = twoOrbDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy("ask-a", "spot_a"));
    await bridge(buy("ask-b", "spot_b"));
    const [, bEntry] = actionsOf(db, 1);
    const answer = await bridge(ask("ask-s", "spot_b", { side: "sell", type: "market", qty: 0.5 }));
    expect(answer.status).toBe("done");
    const closes = actionsOf(db, 1).slice(2);
    expect(closes.map((c) => c.trade_id)).toEqual([bEntry!.id]);
    expect(positionOf(db, 1, "paper:eth", 1)).toBe(500000000000000000n);
    expect(positionOf(db, 1, "paper:eth", 2)).toBe(0n);
  });

  test("an ask on a connection with no lane is refused by name, and nothing is sent", async () => {
    const db = twoOrbDb();
    insertMission(db, 1, "exploring");
    db.run("DELETE FROM deployment_lanes WHERE deployment_id = 1 AND connection = 'spot_b'");
    const answer = await door(db)(buy("ask-b", "spot_b"));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("spot_b");
    expect(actionsOf(db, 1).length).toBe(0);
  });

  test("an ask on a stopped lane is refused by name, and nothing is sent", async () => {
    const db = twoOrbDb();
    insertMission(db, 1, "exploring");
    db.run("UPDATE deployment_lanes SET stopped_at = 2 WHERE deployment_id = 1 AND connection = 'spot_b'");
    const answer = await door(db)(buy("ask-b", "spot_b"));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("spot_b");
    expect(answer.reason).toContain("stopped");
    expect(actionsOf(db, 1).length).toBe(0);
  });

  test("mission.started.lane is the lane map", () => {
    const db = twoOrbDb();
    const { created } = beginExploration(db, { deploymentId: 1, commandId: "c-m5" });
    expect(created).toBe(true);
    const started = db.query("SELECT content FROM journal WHERE type = 'mission.started'").get() as { content: string };
    expect(JSON.parse(started.content).lane).toEqual({ spot_a: 1, spot_b: 2 });
  });

  test("the schedule starts when one lane is open", () => {
    expect(tickExplorations(twoOrbDb(), 1000)).toEqual([1]);
  });

  test("one lane at its orb cap doesn't stop the other lane", () => {
    const db = twoOrbDb();
    db.run("UPDATE orbs SET policy = '{\"max_trades_per_day\":0}' WHERE id = 1");
    expect(tickExplorations(db, 1000)).toEqual([1]);
  });

  test("a sector cap blocks every lane", () => {
    const db = twoOrbDb();
    db.run("UPDATE sectors SET policy = '{\"max_open_missions\":0}' WHERE id = 1");
    expect(tickExplorations(db, 1000)).toEqual([]);
  });

  test("with every lane stopped, the schedule starts nothing", () => {
    const db = twoOrbDb();
    db.run("UPDATE deployment_lanes SET stopped_at = 2 WHERE deployment_id = 1");
    expect(tickExplorations(db, 1000)).toEqual([]);
  });
});

describe("tool.answered", () => {
  test("a gathered answer of a tool that isn't pure is journaled on each open mission, with its input and the schema's content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-tool-"));
    dirs.push(dir);
    const strategy = simpleStrategy() as any;
    strategy.connections.sma = { function: "paper-dex.sma", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close)}" };
    const db = testDb(strategy);
    // A whole surface, so the check before load passes: the room's bar, the tool that isn't pure, and the trade thread.
    const surface = {
      rooms: { "market.x.bar": { body: { type: "object", properties: { close: { type: "number" } }, required: ["close"] } } },
      tools: { "paper-dex.sma": { input: { type: "object", properties: { values: { type: "array", items: { type: "number" } } }, required: ["values"] }, output: { type: "number" }, pure: false } },
      trading: { binance: { spot: { order_types: ["market", "stop_loss"] } } },
    };
    db.query("UPDATE deployments SET surface = ? WHERE id = 1").run(JSON.stringify(surface));
    const calls: unknown[] = [];
    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading: realTrading(db), deploymentId: 1 }),
      callTool: async (call) => {
        calls.push(call);
        return { output: 42 };
      },
    });
    programs.push(prog);
    insertMission(db, 1, "exploring");
    insertMission(db, 2, "exploring");
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "connection", id: "m-start-2", connection: "mission", body: { mission: 2 } });
    await prog.deliver({ kind: "data", id: "bar-1", room: "market.x.bar", body: [{ close: -1 }], time: 60_000 });
    expect(calls.length).toBeGreaterThan(0);
    // The content against `journal.tool-answered`'s own branch (CONTENT is read from it); the host's journal reader gives
    // no `deployment_id` on any entry yet, so the head is checked field by field.
    for (const mission of [1, 2]) {
      const answered = readMissionJournal(db, mission).filter((e) => e.type === "tool.answered");
      expect(answered.length).toBe(calls.length);
      for (const e of answered) {
        expect(CONTENT["tool.answered"].safeParse(e.content).success).toBe(true);
        expect(e).toMatchObject({ mission_id: mission, type: "tool.answered", by: { kind: "composer" } });
        expect(e.content).toEqual({ connection: "sma", tool: "paper-dex.sma", input: { values: [-1] }, answer: 42 });
        // The cycle's event (Gather.event), then the call and a hash of its input.
        expect(e.cause).toMatch(/^bar-1:sma:paper-dex\.sma:[0-9a-f]{64}$/);
      }
    }
  }, 30_000);
});

describe("the surface check before load", () => {
  const narrow = JSON.stringify({ trading: { binance: { spot: { order_types: ["market"] } } } });
  const start = (db: Database, dir: string) => startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: createDoorBridge({ db, trading: realTrading(db), deploymentId: 1 }) });

  test("a stored surface that no longer fits the file stops the program before load, on start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-surface-"));
    dirs.push(dir);
    const db = testDb();
    db.query("UPDATE deployments SET surface = ? WHERE id = 1").run(narrow);
    await expect(start(db, dir)).rejects.toThrow("binance doesn't declare the order type stop_loss for spot");
    expect(readProg(db, 1)?.save).toBeNull();
  });

  test("and on restart, once the surface it was checked against has changed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-composer-surface-restart-"));
    dirs.push(dir);
    const db = testDb();
    const first = await start(db, dir);
    await first.stop();
    db.query("UPDATE deployments SET surface = ? WHERE id = 1").run(narrow);
    await expect(start(db, dir)).rejects.toThrow("composer check refused deployment 1");
  }, 30_000);
});

describe("exits of every type, through the one close path", () => {
  // A live sector, and a thread that declares every spot type: paper simulates only market and stop_loss.
  const exitsDb = () => {
    const manifest = JSON.parse(MANIFEST);
    manifest.capabilities.trade.spot.order_types = ["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"];
    const db = testDb(simpleStrategy(), "live", JSON.stringify(manifest));
    insertMission(db, 1, "exploring");
    return db;
  };
  const door = (db: Database) => createDoorBridge({ db, trading: realTrading(db), deploymentId: 1 });
  const buy = { id: "ask-buy", mission: 1, block: "1", to: "venue", body: { via: "venue", order: { side: "buy", type: "market", qty: 1 } } };
  const sell = (order: Record<string, unknown>) => ({ id: "ask-exit", mission: 1, block: "2", to: "venue", body: { via: "venue", order: { side: "sell", ...order } } });
  const exitOf = (db: Database) => (actionsOf(db, 1)[1]!.trade as { spot: Record<string, unknown> }).spot;

  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["limit", { type: "limit", qty: 1, price: 120 }, { type: "limit", price: "120" }],
    ["take_profit", { type: "take_profit", qty: 1, trigger_price: 130 }, { type: "take_profit", trigger_price: "130" }],
    ["take_profit_limit", { type: "take_profit_limit", qty: 1, trigger_price: 130, price: 129.5 }, { type: "take_profit_limit", trigger_price: "130", price: "129.5" }],
    ["stop_loss_limit", { type: "stop_loss_limit", qty: 1, trigger_price: 90, price: 89.5 }, { type: "stop_loss_limit", trigger_price: "90", price: "89.5" }],
    ["oco", { type: "oco", qty: 1, stop_loss: { trigger_price: 90 }, take_profit: { trigger_price: 130 } }, { type: "oco", stop_loss: { trigger_price: "90" }, take_profit: { trigger_price: "130" } }],
  ];
  for (const [name, order, placed] of cases) {
    test(`a ${name} sell closes the trade it holds, placed as asked`, async () => {
      const db = exitsDb();
      const bridge = door(db);
      await bridge(buy);
      const [entry] = actionsOf(db, 1);
      const answer = await bridge(sell(order));
      expect(answer.ask).toBe("ask-exit");
      expect(answer.status).not.toBe("refused");
      expect(actionsOf(db, 1)[1]!.trade_id).toBe(entry!.id);
      expect(exitOf(db)).toMatchObject({ side: "sell", qty: { amount: "1000000000000000000", decimals: 18 }, ...placed });
    });
  }

  test("an exit's price off the tick is refused, naming it, and never moved", async () => {
    const db = exitsDb();
    const bridge = door(db);
    await bridge(buy);
    const answer = await bridge(sell({ type: "limit", qty: 1, price: 120.005 }));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("120.005");
    expect(actionsOf(db, 1).length).toBe(1);
  });

  test("an exit of a type the thread doesn't declare is refused", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const bridge = door(db);
    await bridge(buy);
    const answer = await bridge(sell({ type: "limit", qty: 1, price: 120 }));
    expect(answer.status).toBe("refused");
    expect(answer.reason).toContain("limit");
  });
});

describe("the sell owed after a cancel survives a restart", () => {
  test("a restart before the stop settles still sells, under the same ask, at boot", async () => {
    const db = testDb();
    insertMission(db, 1, "exploring");
    const before = createDoorBridge({ db, trading: realTrading(db, { restStops: true, lateCancel: true }), deploymentId: 1 });
    await before({ id: "ask-a", mission: 1, block: "1", to: "venue", body: { via: "venue", order: { side: "buy", type: "market", qty: 1 } } });
    await before({ id: "ask-stop", mission: 1, block: "2", to: "venue", body: { via: "venue", order: { side: "sell", type: "stop_loss", qty: 1, trigger_price: 90 } } });
    const sold = await before({ id: "ask-s", mission: 1, block: "3", to: "venue", body: { via: "venue", order: { side: "sell", type: "market" } } });
    expect(sold).toEqual({ ask: "ask-s", status: "sent", filled: "0" });
    expect(actionsOf(db, 1).map((a) => a.kind)).toEqual(["trade", "trade", "cancel"]);
    expect(JSON.parse((db.query("SELECT ask_sell FROM actions WHERE kind = 'cancel'").get() as { ask_sell: string }).ask_sell)).toEqual({ coin: ["paper:eth", "paper:usdc"], exit: { type: "market" }, orbId: 1 });

    // The host restarts: a new trading, nothing in memory. At boot it asks about the stop, which is gone now.
    const after = realTrading(db, { stopsGone: true });
    await after.recover();
    const [entry] = actionsOf(db, 1);
    const made = actionsOf(db, 1);
    expect(made.map((a) => a.kind)).toEqual(["trade", "trade", "cancel", "trade"]);
    expect(made[3]!.trade_id).toBe(entry!.id);
    expect((db.query("SELECT ask_id FROM actions WHERE id = ?").get(made[3]!.id) as { ask_id: string }).ask_id).toBe("ask-s");
    expect(await createDoorBridge({ db, trading: after, deploymentId: 1 })({ id: "ask-s", mission: 1, block: "3", to: "venue", body: { via: "venue", order: { side: "sell", type: "market" } } })).toEqual({ ask: "ask-s", status: "done", filled: "1", price: 100, trade: entry!.id });
  });
});

describe("the template converter", () => {
  const mkBlock = (kind: Block["kind"], name: string, code: string, warm_up = 1): Block => ({ kind, name, code, hash: `h-${name}`, warm_up });
  const TRADE = { spot: { assets: ["paper:eth", "paper:usdc"] as [string, string], side: "buy" as const, qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" as const } };

  test("converts a template with stop, conditions, values, and auto_exit into a valid strategy file", () => {
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const { surface } = surfaceOf([manifest]);
    const strategy = convertTemplate({
      name: "Breakout",
      version: {
        blocks: [
          mkBlock("probe", "p", "close(0) > threshold"),
          mkBlock("condition", "c", "close(0) > close(1)", 2),
          mkBlock("auto_exit", "x", "close(0) < 98.0"),
        ],
        entry: { stop: "close(0) * 0.9", target: "close(0) * 1.2" },
        needs: {},
        defaults: { threshold: 100 },
      },
      trade: TRADE,
      interval: "1m",
      venue: manifest.name,
      values: { threshold: 100 },
    });
    const checked = composerCheck(JSON.stringify(strategy), surface) as { passed: boolean; refusals?: unknown[] };
    expect(checked.passed).toBe(true);
  });

  test("refuses templates with no composer equivalent, naming the feature", () => {
    const base = { trade: TRADE, interval: "1m", venue: "fault-dex" };
    expect(() =>
      convertTemplate({
        ...base,
        version: { blocks: [mkBlock("probe", "p", "close(0) > 10.0"), mkBlock("auto_exit", "x", "false")], entry: {}, needs: {}, defaults: {} },
      })
    ).toThrow(/no stop/);

    expect(() =>
      convertTemplate({
        ...base,
        version: { blocks: [mkBlock("probe", "p", 'close(0) > sma("close", 20, 0)'), mkBlock("auto_exit", "x", "false")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} },
      })
    ).toThrow(/indicator sma/);

    expect(() =>
      convertTemplate({
        ...base,
        version: { blocks: [mkBlock("probe", "p", "close(0) > 10.0"), mkBlock("auto_exit", "x", "bars_held > 5")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} },
      })
    ).toThrow(/trade variable bars_held/);
  });

  test("boot conversion stores convertible deployments idempotently and winds down refused ones with an issue", async () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    const now = Date.now();
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const hash = sha256("fault-dex-1.0.0");
    admit(db, manifest, {}, hash, () => {});
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 's1', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o1', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, ?, 'fault-dex', 'extension', 'attached', ?)", [hash, now]);
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'h', 'T', ?)", [now]);
    // Version 1: convertible
    db.run(
      "INSERT INTO template_versions (id, template_id, hash, blocks, entry, defaults, needs, created_at) VALUES (1, 1, 'v1', ?, ?, '{}', '{}', ?)",
      [JSON.stringify([mkBlock("probe", "p", "close(0) > 100.0"), mkBlock("auto_exit", "x", "close(0) < 98.0")]), JSON.stringify({ stop: "close(0) * 0.9" }), now]
    );
    // Version 2: refused (no stop, and trade variable bars_held)
    db.run(
      "INSERT INTO template_versions (id, template_id, hash, blocks, entry, defaults, needs, created_at) VALUES (2, 1, 'v2', ?, '{}', '{}', '{}', ?)",
      [JSON.stringify([mkBlock("probe", "p", "close(0) > 100.0"), mkBlock("auto_exit", "x", "bars_held > 5")]), now]
    );
    db.run(
      "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, '1m', 'deployed', '{}', 'd1', 'h1', ?)",
      [JSON.stringify(TRADE), now]
    );
    db.run(
      "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (2, 1, 2, ?, '1m', 'deployed', '{}', 'd2', 'h2', ?)",
      [JSON.stringify(TRADE), now]
    );
    db.run("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (3, 1, 2, ?, '1m', 'deployed', '{}', 'd3', 'h3', ?)",
      [JSON.stringify(TRADE), now]
    );
    // 0039 dropped deployments.orb_id: every deployment names its orb through a lane.
    db.run("INSERT INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (1, 'venue', 1, NULL), (2, 'venue', 1, NULL), (3, 'venue', 1, NULL)");
    // Deployment 3 has an open live mission: must wind down at `reduce` (never flatten) and warn about auto_exit.
    db.run(
      "INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (10, 1, 3, 'host', 'live', 'm10', 'h', ?)",
      [now]
    );

    let exitScopeCalled = false;
    await convertOldDeployments(db, { exitScope: async () => { exitScopeCalled = true; } });
    expect(exitScopeCalled).toBe(false);

    const d1 = db.query("SELECT file, surface_hash, state FROM deployments WHERE id = 1").get() as { file: string | null; surface_hash: string | null; state: string };
    expect(d1.file).not.toBeNull();
    expect(d1.surface_hash).toBe(installedSurface(db).surface_hash);
    expect(d1.state).toBe("deployed");

    const d2 = db.query("SELECT file, state FROM deployments WHERE id = 2").get() as { file: string | null; state: string };
    expect(d2.file).toBeNull();
    expect(d2.state).toBe("stopped");

    const d3 = db.query("SELECT file, state FROM deployments WHERE id = 3").get() as { file: string | null; state: string };
    expect(d3.file).toBeNull();
    expect(d3.state).toBe("winding_down");
    const kill = db.query("SELECT type, content FROM journal WHERE sector_id = 1 AND type = 'kill' ORDER BY seq DESC LIMIT 1").get() as { content: string };
    expect(JSON.parse(kill.content).level).toBe("reduce");

    const issues = db.query("SELECT key, kind, summary FROM issues WHERE sector_id = 1 ORDER BY id").all() as { key: string; kind: string; summary: string }[];
    expect(issues.length).toBe(2);
    expect(issues[0]!.kind).toBe("convert_refused");
    expect(issues[0]!.summary).toContain("no stop");
    expect(issues[0]!.summary).toContain("trade variable bars_held");
    expect(issues[0]!.summary).toContain("Redeploy it as a strategy file");
    expect(issues[1]!.summary).toContain("deployment_id=3");
    expect(issues[1]!.summary).toContain("version_id=2");
    expect(issues[1]!.summary).toContain("no stop");
    expect(issues[1]!.summary).toContain("trade variable bars_held");
    expect(issues[1]!.summary).toContain("auto_exit no longer runs");
    expect(issues[1]!.summary).toContain("close(0) > 100.0");

    // Idempotent on second boot
    await convertOldDeployments(db, null);
    expect((db.query("SELECT COUNT(*) AS n FROM issues WHERE sector_id = 1").get() as { n: number }).n).toBe(2);

    // A conversion issue is not opened by a kill, so a kill clearing must not resolve it (master 6.8 finding 2).
    syncIssues(db, 1);
    expect((db.query("SELECT COUNT(*) AS n FROM issues WHERE sector_id = 1 AND state = 'open'").get() as { n: number }).n).toBe(2);
  });

  test("a converted strategy whose tick isn't fitted doesn't start: its stop could never be sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-convert-unfit-"));
    dirs.push(dir);
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const { surface, surface_hash } = surfaceOf([manifest]);
    const strategy = convertTemplate({ name: "unfit", version: { blocks: [mkBlock("probe", "p", "true"), mkBlock("auto_exit", "x", "false")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} }, trade: TRADE, interval: "1m", venue: manifest.name });
    const db = testDb(strategy, "paper", MANIFEST);
    db.query("UPDATE deployments SET surface = ?, surface_hash = ? WHERE id = 1").run(surface, surface_hash);
    const trading = realTrading(db, { dataDir: dir, qtyDecimals: 0 });
    const started = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }) }).then((p) => { programs.push(p); return null; }, (e) => e as Error);
    expect(started?.message).toBe("deployment 1's strategy reads its instrument's tick, and it isn't fitted");
  }, 30_000);

  test("a tick finer than 12 places is refused at fitting: the program doesn't start, and nothing is bought", async () => {
    // Manager ruling 2026-11-23 (round 3, a): f64 can't land a price on a 7e-18 tick, so the door would refuse the stop.
    const dir = mkdtempSync(join(tmpdir(), "agentix-convert-fine-"));
    dirs.push(dir);
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const { surface, surface_hash } = surfaceOf([manifest]);
    const strategy = convertTemplate({ name: "fine", version: { blocks: [mkBlock("probe", "p", "true"), mkBlock("auto_exit", "x", "false")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} }, trade: TRADE, interval: "1m", venue: manifest.name });
    const db = testDb(strategy, "paper", MANIFEST);
    db.query("UPDATE deployments SET surface = ?, surface_hash = ? WHERE id = 1").run(surface, surface_hash);
    expect(() => fitTick(db, 1, "0.000000000000000007")).toThrow("the tick 0.000000000000000007 has 18 decimal places; a stop can be put on a tick of at most 12");
    const trading = realTrading(db, { dataDir: dir, qtyDecimals: 0 });
    const asked: unknown[] = [];
    const bridge = createDoorBridge({ db, trading, deploymentId: 1 });
    const started = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: async (ask) => { asked.push(ask); return bridge(ask); } }).then((p) => { programs.push(p); return null; }, (e) => e as Error);
    expect(started?.message).toBe("deployment 1's strategy reads its instrument's tick, and it isn't fitted");
    expect(asked).toEqual([]);
  }, 30_000);

  test("an older converted version still run by an open mission, its tick unfitted, is refused at start: nothing is bought", async () => {
    // A mission still runs an older converted version, whose stop needs its tick as much as the current one's does.
    const dir = mkdtempSync(join(tmpdir(), "agentix-convert-older-"));
    dirs.push(dir);
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const { surface, surface_hash } = surfaceOf([manifest]);
    const older = convertTemplate({ name: "older", version: { blocks: [mkBlock("probe", "p", "true"), mkBlock("auto_exit", "x", "false")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} }, trade: TRADE, interval: "1m", venue: manifest.name });
    // The current version is the same conversion, fitted; only the older version's tick is still open.
    const current = JSON.parse(fitTickInFile(JSON.stringify(convertTemplate({ name: "current", version: { blocks: [mkBlock("probe", "p", "true"), mkBlock("auto_exit", "x", "false")], entry: { stop: "close(0) * 0.9" }, needs: {}, defaults: {} }, trade: TRADE, interval: "1m", venue: manifest.name })), "0.01"));
    const db = testDb(current);
    db.query("UPDATE deployments SET surface = ?, surface_hash = ? WHERE id = 1").run(surface, surface_hash);
    db.query("INSERT INTO template_versions (id, template_id, hash, blocks, created_at, file) VALUES (2, 1, 'v-older', '[]', 1, ?)").run(JSON.stringify(older));
    db.query("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 2, 'composer', 'live', 'm1', 'h', 1)").run();
    const trading = realTrading(db, { dataDir: dir, qtyDecimals: 0 });
    const asked: unknown[] = [];
    const bridge = createDoorBridge({ db, trading, deploymentId: 1 });
    const started = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: async (ask) => { asked.push(ask); return bridge(ask); } }).then((p) => { programs.push(p); return null; }, (e) => e as Error);
    expect(started?.message).toBe("deployment 1's strategy reads its instrument's tick, and it isn't fitted");
    expect(asked).toEqual([]);
  }, 30_000);

  test("the converted composer produces the recorded door-call sequence on recorded bars", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-convert-proof-"));
    dirs.push(dir);
    const recordedBars: [number, number, number, number, number, number][] = [
      [60_000, 94, 96, 93, 95, 100],
      [120_000, 96, 106, 95, 105, 120],
      [180_000, 104, 105, 101, 102, 90],
      [240_000, 101, 102, 96, 97, 110],
    ];
    const blocks: Block[] = [
      mkBlock("probe", "p", "close(0) > 100.0"),
      mkBlock("condition", "c", "close(0) > close(1)", 2),
      mkBlock("auto_exit", "x", "close(0) < 98.0"),
    ];
    const entry = { stop: "close(0) * 0.9" };

    // The recorded door-call sequence from the old engine's run on the same bars. The composer
    // (converted from the same blocks) must now produce that same sequence (6.10a: with the old
    // engine gone, this is a regression lock on parity of the composer path).
    type DoorSeq = { side: string; qty: string; type: string; trigger?: string; bar: number }[];
    const fixtureSeq = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/reflex-door-sequence.json"), "utf8")) as DoorSeq;

    // 2. Convert with `convertTemplate` and run the same recorded bars through the composer.
    const manifest = Manifest.parse(JSON.parse(MANIFEST));
    const { surface, surface_hash } = surfaceOf([manifest]);
    const strategy = convertTemplate({
      name: "proof",
      version: { blocks, entry, needs: {}, defaults: {} },
      trade: TRADE,
      interval: "1m",
      venue: manifest.name,
    });
    const db = testDb(strategy, "paper", MANIFEST);
    db.query("UPDATE deployments SET surface = ?, surface_hash = ? WHERE id = 1").run(surface, surface_hash);
    // The converted strategy reads its instrument's tick as an open value, fitted when it runs (manager ruling
    // 2026-11-23, (B)): here as the composer manager fits it, from the instrument (tick 0.01).
    fitTick(db, 1, "0.01");
    const trading = realTrading(db, { dataDir: dir, qtyDecimals: 0 });
    const bridge = createDoorBridge({ db, trading, deploymentId: 1 });
    const composerSeq: DoorSeq = [];
    let currentBarT = 0;

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: async (ask) => {
        const body = ask.body as { order?: { side: string; type: string; qty?: number; trigger_price?: number }; close?: string };
        if (body.order) {
          composerSeq.push({
            side: body.order.side,
            qty: String(body.order.qty ?? 1),
            type: body.order.type,
            ...(body.order.trigger_price !== undefined ? { trigger: String(body.order.trigger_price) } : {}),
            bar: currentBarT,
          });
          if (body.order.type === "stop_loss") return { ask: ask.id, status: "resting", filled: "0" };
        }
        return bridge(ask);
      },
    });
    programs.push(prog);

    insertMission(db, 1, "exploring");
    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    // Room messages are newest-first, so each bar event carries the window newest-first.
    for (let idx = 0; idx < recordedBars.length; idx++) {
      const bar = recordedBars[idx]!;
      currentBarT = bar[0];
      const window = recordedBars
        .slice(0, idx + 1)
        .reverse()
        .map((b) => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] }));
      await prog.deliver({ kind: "data", id: `b-${idx}`, room: "market.fault-dex.paper:eth-paper:usdc.bar.1m", time: bar[0], body: window });
    }

    // The converted exits now sell what is held (the Master's ruling 2026-11-23, point 3): the recorded sequence's
    // sells are the same orders, sized "held" for the door to work out.
    expect(composerSeq).toEqual(fixtureSeq.map((r) => (r.side === "sell" ? { ...r, qty: "held" } : r)));
  }, 30_000);
});
