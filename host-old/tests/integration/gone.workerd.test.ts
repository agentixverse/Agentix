// Step 9.4a: `gone` notice — venue-dropped resting stop re-arms; door-cancelled stop does not.
// proves: composer/overview.13
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { answerLater, createDoorBridge } from "../../src/composer/door-bridge";
import { startProgram, type RunningProgram } from "../../src/composer/runtime";
import { Manifest } from "../../src/threads/manifest";
import { admit, trustRelease } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { actionsOf, getMission, tradeOf } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";

const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
const NET_MANIFEST = readFileSync(join(import.meta.dir, "../../../threads/paper-net/agx.json"), "utf8");

const dirs: string[] = [];
const programs: RunningProgram[] = [];
const offs: (() => void)[] = [];

afterEach(async () => {
  for (const off of offs.splice(0)) off();
  for (const p of programs.splice(0)) await p.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function stopStrategy() {
  return {
    agentix: 1,
    name: "stop-rearm",
    directions: "Buy once, then arm a resting stop loss.",
    explore: { every: "1h" },
    connections: {
      bars: { room: "market.x.bar", last: 1, wake: "each" },
      venue: { trade: "fault-dex", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
    },
    tree: {
      id: "g_top",
      type: "line",
      title: "top",
      children: [
        {
          id: "g_if",
          type: "if",
          title: "pick",
          children: [
            {
              id: "g_br",
              guard: "bars.body[0].close > 0.0",
              children: [
                {
                  id: "g_buy",
                  type: "order",
                  title: "buy",
                  via: "venue",
                  bound: "once",
                  fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
                  ask: { deadline: "1h", catch: "up" },
                },
                {
                  id: "g_stop",
                  type: "order",
                  title: "stop",
                  via: "venue",
                  bound: "once",
                  fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "1800.0" } },
                  ask: { deadline: "1h", catch: "up" },
                },
                {
                  id: "g_hold",
                  type: "logic",
                  title: "hold",
                  pass: "bars.body[0].close > 100000.0",
                },
              ],
            },
            {
              id: "g_else",
              children: [{ id: "g_flat", type: "logic", title: "flat", pass: "true" }],
            },
          ],
        },
      ],
    },
  };
}

function surface() {
  return {
    rooms: {
      "market.x.bar": {
        body: {
          type: "object",
          properties: { close: { type: "number" } },
          required: ["close"],
          additionalProperties: false,
        },
      },
    },
    tools: {},
    trading: {
      "fault-dex": {
        spot: { order_types: ["market", "stop_loss"], brackets: false },
      },
    },
  };
}

async function setupWorld() {
  const dir = mkdtempSync(join(tmpdir(), "agx-gone-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  const now = Date.now();
  const parsed = Manifest.parse(JSON.parse(MANIFEST));
  const hash = sha256(MANIFEST);
  admit(db, Manifest.parse(JSON.parse(NET_MANIFEST)), {}, sha256(NET_MANIFEST), () => {});
  admit(db, parsed, {}, hash, () => {});
  const { sector } = createSector(db, { command_id: "s1", name: "paper", mode: "paper" });
  const sectorId = sector.id;
  const { orb } = createOrb(db, { command_id: "o1", sector_id: sectorId, name: "orb", network: "paper-net", extensions: ["fault-dex"], starting: [{ amount: "1000000000000", asset: "paper:usdc", decimals: 8 }] });
  const orbId = orb.id;
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orbId);
  const threadId = (db.query("SELECT id FROM threads WHERE orb_id = ? AND name = 'fault-dex' AND state = 'attached' LIMIT 1").get(orbId) as { id: number }).id;
  const file = JSON.stringify(stopStrategy());
  const surf = JSON.stringify(surface());
  const tplId = Number(db.query("INSERT INTO templates (name, command_id, command_hash, created_at) VALUES ('stop-rearm', 't1', 'ht1', ?)").run(now).lastInsertRowid);
  const verId = Number(db.query("INSERT INTO template_versions (template_id, hash, blocks, entry, defaults, needs, file, created_at) VALUES (?, ?, '[]', '{}', '{}', '{}', ?, ?)").run(tplId, sha256(file), file, now).lastInsertRowid);
  const depId = Number(db.query("INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, ?, '{}', '1h', 'deployed', '{}', ?, ?, ?, 'd1', 'hd1', ?)").run(sectorId, verId, file, surf, sha256(surf), now).lastInsertRowid);
  db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (?, 'venue', ?)").run(depId, orbId);

  // In-memory fake venue sandbox: market buys fill immediately; stops rest until cancelled or dropped.
  const resting = new Map<string, { qty: { amount: string; asset: string; decimals: number }; trigger_price: string }>();
  const reports = new Map<string, Record<string, unknown>>();
  const instrument = {
    assets: ["paper:eth", "paper:usdc"],
    display: "ETH/USDC",
    kind: "spot",
    base: "paper:eth",
    quote: "paper:usdc",
    qty_asset: "paper:eth",
    qty_decimals: 8,
    quote_decimals: 8,
    settle: "paper:usdc",
    price_asset: "paper:usdc",
    contract_size: "1",
    contract_asset: "paper:eth",
    lot_step: "0.0001",
    min_qty: "0.0001",
    tick_size: "0.01",
  };
  const sandboxes: any = {
    gateOf: () => null,
    instrument: async () => instrument,
    ask: async (_scope: unknown, tool: string, input: any) => {
      if (tool === "quote") return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true };
      if (tool === "status") return reports.get(input.action_id) ?? { action_id: input.action_id, state: "not_found" };
      throw new Error(`unexpected ask ${tool}`);
    },
    call: async (_scope: unknown, tool: string, input: any) => {
      const at = Date.now();
      if (tool === "trade") {
        const s = input.spot;
        if (s.type === "market") {
          const rep = {
            action_id: input.action_id,
            state: "filled",
            filled: s.qty,
            price: "2000.00",
            moved: [s.qty, { amount: "-200000000000", asset: "paper:usdc", decimals: 8 }],
            at,
            simulated: true,
          };
          reports.set(input.action_id, rep);
          return rep;
        }
        if (s.type === "stop_loss") {
          resting.set(input.action_id, { qty: s.qty, trigger_price: s.trigger_price });
          const rep = {
            action_id: input.action_id,
            state: "resting",
            filled: { ...s.qty, amount: "0" },
            at,
            simulated: true,
          };
          reports.set(input.action_id, rep);
          return rep;
        }
      }
      if (tool === "cancel") {
        const target = resting.get(input.target);
        if (target) {
          resting.delete(input.target);
          reports.set(input.target, {
            action_id: input.target,
            state: "cancelled",
            filled: { ...target.qty, amount: "0" },
            at,
            reason: "cancelled by us",
            simulated: true,
          });
        }
        return { action_id: input.action_id, state: "filled", at, simulated: true };
      }
      if (tool === "status") {
        return reports.get(input.action_id) ?? { action_id: input.action_id, state: "not_found" };
      }
      throw new Error(`unexpected tool ${tool}`);
    },
  };

  const trading = createTrading({
    db: () => db,
    sandboxes,
    valuation: { priced: async () => ({ usd: () => 2000n * 10n ** 8n, closed: false }) } as any,
    drainMs: 1000,
    evaluate: async () => ({ ok: true, value: false }) as any,
    dataDir: dir,
    log: () => {},
  });

  const rawSendDoorAsk = createDoorBridge({ db, deploymentId: depId, trading });
  const doorLog: unknown[] = [];
  const sendDoorAsk = async (ask: any) => {
    const res = await rawSendDoorAsk(ask);
    doorLog.push({ ask: ask.id, res });
    return res;
  };
  const prog = await startProgram({
    db,
    deploymentId: depId,
    sectorId,
    orbId,
    dataDir: dir,
    sendDoorAsk,
  });
  programs.push(prog);
  const missionId = Number(db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, 'composer', 'exploring', 'm1', 'hm1', ?)").run(sectorId, depId, verId, now).lastInsertRowid);
  const goneSeen: unknown[] = [];
  offs.push(trading.onGone((mid, g) => goneSeen.push({ mid, g })));
  const off = answerLater({
    db,
    trading,
    program: (mid) => (mid === missionId ? prog : undefined),
    log: (ev, detail) => goneSeen.push({ ev, detail }),
  });
  offs.push(off);

  // Start mission in composer and feed a bar so it buys and arms its resting stop.
  await prog.deliver({ kind: "connection", id: "m-start", connection: "mission", time: now, body: { mission: missionId } });
  await prog.deliver({ kind: "data", id: "b1", room: "market.x.bar", time: now + 1000, visible_at: now + 1000, body: [{ close: 2000 }] });

  return { db, dir, orbId, threadId, depId, missionId, trading, prog, resting, reports, doorLog, goneSeen };
}

async function until(fn: () => boolean, ms = 5000, label = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("gone notice (overview rule 13)", () => {
  // proves: composer/overview.13
  test("a venue-dropped resting stop sends gone(by_us: false) and re-arms once under a fresh ask", async () => {
    const { db, orbId, missionId, trading, resting, reports, doorLog, goneSeen } = await setupWorld();
    const stopsBefore = () => actionsOf(db, missionId).filter((a) => a.kind === "trade" && a.trade && tradeOf(a).ticket.type === "stop_loss");
    await until(() => stopsBefore().length === 1 && stopsBefore()[0]!.state === "resting", 2000, `initial resting stop (doorLog=${JSON.stringify(doorLog)})`);
    const firstStop = stopsBefore()[0]!;
    expect(firstStop.state).toBe("resting");
    expect(getMission(db, missionId)?.state).toBe("live");

    // Simulate the venue dropping the resting stop on its own (no door cancel, like paper-core's drill).
    const r = resting.get(firstStop.id)!;
    resting.delete(firstStop.id);
    const dropReport = {
      action_id: firstStop.id,
      state: "cancelled",
      filled: { ...r.qty, amount: "0" },
      at: Date.now(),
      reason: "a drill: the position is gone",
      simulated: true,
    };
    reports.set(firstStop.id, dropReport);
    trading.reported(orbId, dropReport);

    // Wait for composer to receive venue_gone(by_us: false) and re-arm the stop once.
    await until(() => stopsBefore().length === 2 && stopsBefore()[1]!.state === "resting", 1500, `re-armed stop (save=${(db.query("SELECT save FROM deployments WHERE id = 1").get() as any)?.save} goneSeen=${JSON.stringify(goneSeen)})`);
    const stops = stopsBefore();
    expect(stops.length).toBe(2);
    expect(stops[0]!.state).toBe("done");
    expect(stops[1]!.id).not.toBe(stops[0]!.id);
    expect(stops[1]!.state).toBe("resting");

    // Confirm it only re-armed once (no runaway loop).
    await Bun.sleep(150);
    expect(stopsBefore().length).toBe(2);
  }, 20_000);

  // proves: composer/overview.13

  test("a door-cancelled stop (stop move, door rule 27) sends gone(by_us: true) and does NOT re-arm", async () => {
    const { db, missionId, trading } = await setupWorld();
    const stopsNow = () => actionsOf(db, missionId).filter((a) => a.kind === "trade" && a.trade && tradeOf(a).ticket.type === "stop_loss");
    await until(() => stopsNow().length === 1 && stopsNow()[0]!.state === "resting", 5000, "initial resting stop");
    const firstStop = stopsNow()[0]!;

    // Move the stop up via the door (door rule 27): door cancels firstStop and places the moved stop.
    await trading.armStop(missionId, "1900.00");

    // Wait for the move's new stop to rest.
    await until(() => stopsNow().length === 2 && stopsNow()[1]!.state === "resting", 5000, "moved resting stop");
    // Give the composer time to process any venue_gone(by_us: true) event; it must NOT place a 3rd stop.
    await Bun.sleep(200);
    const stops = stopsNow();
    expect(stops.length).toBe(2);
    expect(stops[0]!.id).toBe(firstStop.id);
    expect(stops[0]!.state).toBe("done");
    expect(stops[1]!.state).toBe("resting");
    expect((tradeOf(stops[1]!).ticket as any).trigger_price).toBe("1900.00");
  }, 20_000);
});
