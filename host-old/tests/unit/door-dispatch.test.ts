// Wiring fix 3: Door/Bus dispatch is by operation, never by the guest's `money` flag; amend/cancel handles
// belong to the addressed mission/orb; `transfer` stays fail-closed at the Door for either flag.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { sha256 } from "@agentix/kernel";

import { migrate } from "../../src/infrastructure/database";
import { createDoorBridge, createHandleRegistry, type HandleEntry } from "../../src/composer/door-bridge";
import { DOOR_OPS, doorOpOf, isDoorTool, routeToolAsk } from "../../src/composer/recorded-tool";
import { createSector } from "../../src/tradespace/sectors";
import { makeInProcessInstance, replayBatch, type Batch } from "../../src/reflex/replay";
import { batchEvents } from "../../src/reflex/studio";

describe("operation-based Door routing", () => {
  test("known money operations are Door operations, whatever the scope prefix", () => {
    for (const op of ["trade", "amend", "cancel", "close", "transfer"]) {
      expect(isDoorTool(`main.${op}`)).toBe(true);
      expect(isDoorTool(`venue.${op}`)).toBe(true);
      expect(doorOpOf(`main.${op}`)).toBe(op);
    }
    expect([...DOOR_OPS].sort()).toEqual(["amend", "cancel", "close", "trade", "transfer"]);
  });

  test("non-money operations are never Door operations", () => {
    for (const tool of [
      "main.statement",
      "main.status",
      "main.quote",
      "main.bars",
      "main.instruments",
      "main.depth",
      "tg.send",
      "sys.scout.ask",
      "sys.scout.notify",
      "journal.note",
    ]) {
      expect(isDoorTool(tool)).toBe(false);
    }
    expect(doorOpOf("main.statement")).toBe("statement");
    expect(doorOpOf("trade")).toBe("trade");
  });
});

describe("conflicting-flag routing (shared by live runtime and replay)", () => {
  test("door operations are forced to the Door even with the flag false or missing", () => {
    for (const op of ["trade", "amend", "cancel", "close", "transfer"]) {
      expect(routeToolAsk(`main.${op}`, false)).toBe("door");
      expect(routeToolAsk(`main.${op}`, undefined)).toBe("door");
      expect(routeToolAsk(`main.${op}`, true)).toBe("door");
    }
  });

  test("an affirmative flag on a non-door operation is a conflict: refuse, never Bus and never Door", () => {
    expect(routeToolAsk("tg.send", true)).toBe("conflict");
    expect(routeToolAsk("main.statement", true)).toBe("conflict");
    expect(routeToolAsk("venue.quote", true)).toBe("conflict");
    expect(routeToolAsk("sys.scout.ask", true)).toBe("conflict");
  });

  test("non-door operations without the flag go to the bound Bus; no operation is unknown", () => {
    expect(routeToolAsk("tg.send", false)).toBe("bus");
    expect(routeToolAsk("tg.send", undefined)).toBe("bus");
    expect(routeToolAsk("main.statement", false)).toBe("bus");
    expect(routeToolAsk(null, undefined)).toBe("unknown");
    expect(routeToolAsk(null, true)).toBe("unknown");
  });
});

function world() {
  const db = new Database(":memory:");
  migrate(db);
  const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
  db.exec("PRAGMA foreign_keys = OFF");
  const now = 1;
  // Two orbs on the deployment: `venue` on orb 1, `other` on orb 2 (same network, different accounts).
  for (const id of [1, 2]) {
    db.query("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (?, ?, 'paper-net', 'h', 'attached', ?)").run(id, sector.id, now);
    db.query("INSERT INTO orbs (id, sector_id, instance_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, 'paper-net', 'connected', '{}', ?, 'h', ?)").run(id, sector.id, id, `Orb${id}`, `o${id}`, now);
  }
  const deploymentId = Number(
    db.query("INSERT INTO deployments (sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, 1, '{}', '1m', 'deployed', '{}', '{}', '{}', 'sh', 'd1', 'dh1', 1)").run(sector.id).lastInsertRowid,
  );
  db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'venue', 1)").run(deploymentId);
  db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'other', 2)").run(deploymentId);
  const mission = (id: number, state: string) =>
    Number(db.query("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, 1, 'composer', ?, ?, ?, 1)").run(id, sector.id, deploymentId, state, `m${id}`, sha256(`m${id}`)).lastInsertRowid);
  const m1 = mission(1, "live");
  const m2 = mission(2, "live");

  const counts = { armStop: 0, cancelAction: 0, enter: 0, close: 0, instrumentFor: 0 };
  const trading = {
    actionsOfAsk: (mid: number, askId: string) => db.query("SELECT * FROM actions WHERE mission_id = ? AND ask_id = ?").all(mid, askId) as any,
    instrumentFor: async () => {
      counts.instrumentFor++;
      return { qty_decimals: 18, qty_asset: "paper:eth", quote_decimals: 6, quote: "paper:usdc" };
    },
    enter: async () => { counts.enter++; },
    close: async () => { counts.close++; },
    closeBranch: async () => { counts.close++; },
    armStop: async () => { counts.armStop++; },
    cancelAction: async () => { counts.cancelAction++; },
  } as any;

  const handles = createHandleRegistry();
  const seed = (over: Partial<HandleEntry> = {}) => {
    const entry: HandleEntry = {
      handle: "ord_x",
      actionId: "act_x",
      tradeId: "trade_x",
      missionId: m1,
      orbId: 1,
      scope: "venue",
      assets: ["paper:eth", "paper:usdc"] as any,
      mode: "spot",
      triggerPrice: 90,
      price: null,
      state: "resting",
      chain: Promise.resolve(),
      ...over,
    };
    handles.byHandle.set(entry.handle, entry);
    return entry;
  };
  const bridge = createDoorBridge({ db, trading, deploymentId, handles });
  return { db, bridge, counts, seed, m1, m2 };
}

describe("amend/cancel handle ownership at the Door", () => {
  test("amend by the minting mission on the minting orb dispatches", async () => {
    const { bridge, counts, seed, m1 } = world();
    seed();
    const report = await bridge({
      id: "ask_amend", mission: m1, block: "1", to: "venue",
      body: { tool: "venue.amend", scope: "venue", input: { handle: "ord_x", trigger_price: 95 } },
    });
    expect(counts.armStop).toBe(1);
    expect(report.status).toBe("sent");
  });

  test("amend by another mission is refused and never dispatches", async () => {
    const { bridge, counts, seed, m2 } = world();
    seed();
    const report = await bridge({
      id: "ask_amend_other", mission: m2, block: "1", to: "venue",
      body: { tool: "venue.amend", scope: "venue", input: { handle: "ord_x", trigger_price: 95 } },
    });
    expect(counts.armStop).toBe(0);
    expect(report.status).toBe("refused");
    expect(report.reason).toContain("does not belong");
  });

  test("amend addressed to another orb's lane is refused and never dispatches", async () => {
    const { bridge, counts, seed, m1 } = world();
    seed();
    const report = await bridge({
      id: "ask_amend_orb", mission: m1, block: "1", to: "other",
      body: { tool: "other.amend", scope: "other", input: { handle: "ord_x", trigger_price: 95 } },
    });
    expect(counts.armStop).toBe(0);
    expect(report.status).toBe("refused");
    expect(report.reason).toContain("does not belong");
  });

  test("cancel by the minting mission on the minting orb dispatches", async () => {
    const { bridge, counts, seed, m1 } = world();
    seed();
    const report = await bridge({
      id: "ask_cancel", mission: m1, block: "1", to: "venue",
      body: { tool: "venue.cancel", scope: "venue", input: { handle: "ord_x" } },
    });
    expect(counts.cancelAction).toBe(1);
    expect(report.status).toBe("done");
  });

  test("cancel by another mission is refused and never dispatches", async () => {
    const { bridge, counts, seed, m2 } = world();
    seed();
    const report = await bridge({
      id: "ask_cancel_other", mission: m2, block: "1", to: "venue",
      body: { tool: "venue.cancel", scope: "venue", input: { handle: "ord_x" } },
    });
    expect(counts.cancelAction).toBe(0);
    expect(report.status).toBe("refused");
    expect(report.reason).toContain("does not belong");
  });

  test("a settled handle asked by its own mission still answers from the record, without dispatch", async () => {
    const { bridge, counts, seed, m1 } = world();
    seed({ state: "filled" });
    const amended = await bridge({
      id: "ask_amend_settled", mission: m1, block: "1", to: "venue",
      body: { tool: "venue.amend", scope: "venue", input: { handle: "ord_x", trigger_price: 95 } },
    });
    expect(amended.status).toBe("done");
    expect(counts.armStop).toBe(0);

    seed({ state: "cancelled" });
    const cancelled = await bridge({
      id: "ask_cancel_settled", mission: m1, block: "1", to: "venue",
      body: { tool: "venue.cancel", scope: "venue", input: { handle: "ord_x" } },
    });
    expect(cancelled.status).toBe("done");
    expect(counts.cancelAction).toBe(0);
  });
});

describe("transfer stays fail-closed at the Door", () => {
  test("either guest flag: refused as an unsupported door tool, nothing dispatched", async () => {
    const { bridge, counts, m1 } = world();
    for (const money of [true, false]) {
      const report = await bridge({
        id: `ask_transfer_${money}`, mission: m1, block: "1", to: "venue",
        body: { tool: "venue.transfer", scope: "venue", money, input: { action_id: "a", amount: { amount: "1", asset: "paper:usdc", decimals: 6 }, to: "0xabc" } },
      });
      expect(report.status).toBe("refused");
      expect(report.reason).toContain("unsupported door tool");
    }
    expect(counts.enter + counts.armStop + counts.cancelAction + counts.close).toBe(0);
  });
});

describe("settled-order replay parity", () => {
  test("cancelling an already-filled order handle in replay answers from the settled record without refusal", async () => {
    const T0 = 1_700_000_000_000;
    const file = JSON.stringify({
      agentix: 2,
      name: "settled-cancel-replay",
      directions: "Buy, place stop, wait for stop fill, then cancel the settled stop handle.",
      explore: "once",
      uses: { main: { orb: "parity-net" } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] } },
      rooms: { bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 1, wake: "each" } },
      tree: {
        id: "root",
        kind: "line",
        children: [
          {
            id: "buy",
            kind: "call",
            tool: "main.trade",
            deadline: "1h",
            input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "10.0" } } },
            as: "entry",
          },
          {
            id: "stop",
            kind: "call",
            tool: "main.trade",
            deadline: "1h",
            input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } } },
            as: "stop_ord",
          },
          { id: "wait_fill", kind: "wait", if: "stop_ord.state == 'filled'" },
          {
            id: "cancel_settled",
            kind: "call",
            tool: "main.cancel",
            deadline: "1h",
            input: { handle: { cel: "stop_ord.handle" } },
            as: "cancelled",
          },
        ],
      },
    });
    const bar = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;
    const bars = [
      bar(T0, 110, 110, 110, 110),
      bar(T0 + 60_000, 110, 112, 100, 101),
      bar(T0 + 120_000, 101, 101, 101, 101),
    ];
    const instrument = JSON.parse(
      '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
    );
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 200_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const batch: Batch = {
      assets: ["x:OPEN", "x:USDC"],
      thread: "parity-net",
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "10000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
      bars,
      ms: 60_000,
      first: 0,
      others: {},
      data: {},
      fingerprint: "x",
      blocks: [],
      entry: null as never,
      rules: { orb: {}, sector: {} } as never,
      allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot", "perp"] },
      instrument: instrument as never,
      starting: null,
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file,
      surface: "{}",
      events,
      toolAnswered: {},
      scoutAnswered: {},
    } as never;
    const [report] = await replayBatch(batch, await makeInProcessInstance());
    expect(report!.refused).toEqual([]);
    expect(report!.fills.length).toBe(2); // buy + stop_loss fill, no duplicate fill from cancelling settled handle
  });
});
