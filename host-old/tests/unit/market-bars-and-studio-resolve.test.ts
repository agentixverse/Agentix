import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { migrate } from "../../src/infrastructure/database";
import { handleMarketBars } from "../../src/api/server";
import { marketThread, meetsRooms, resolveRoomPattern } from "../../src/reflex/lanes";
import { createTest, prepareBatch, readSetup } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

const THREADS_DIR = join(import.meta.dir, "../../../threads");
const PAPER_NET = readFileSync(join(THREADS_DIR, "paper-net/agx.json"), "utf8");
const BINANCE_TESTNET = readFileSync(join(THREADS_DIR, "binance-testnet/agx.json"), "utf8");

function makeDb() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run(
    "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-paper-net', 'paper-net', '1.0.0', ?, 'installed', ?)",
    [PAPER_NET, now],
  );
  db.run(
    "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-binance', 'binance-testnet', '1.0.0', ?, 'installed', ?)",
    [BINANCE_TESTNET, now],
  );
  db.run(
    "INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'cmd-s1', 'Paper', 'paper', 'active', ?)",
    [now],
  );
  db.run(
    "INSERT INTO orbs (id, sector_id, command_id, name, network, state, created_at) VALUES (1, 1, 'cmd-o1', 'Paper Desk', 'paper-net', 'connected', ?)",
    [now],
  );
  db.run(
    "INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h-paper-net', 'attached', ?)",
    [now],
  );
  return { db, now };
}

const SIMPLE_PAPER_STRATEGY = JSON.stringify({
  agentix: 2,
  name: "paper-net-resolve",
  directions: "Test paper-net resolution in Studio.",
  explore: "once",
  uses: {
    main: { orb: "paper-net" },
  },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["paper:sol", "paper:usdc"],
    },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 2, wake: "each" },
  },
  tree: {
    id: "root",
    kind: "line",
    children: [
      { id: "w_entry", kind: "wait", if: "bars.body[0].close >= 100.0" },
      {
        id: "c_entry",
        kind: "call",
        tags: ["entry"],
        tool: "main.trade",
        deadline: "30s",
        input: {
          spot: {
            assets: { cel: "pair" },
            side: "buy",
            type: "market",
            qty: { cel: "1.0" },
          },
        },
        as: "entry",
      },
      {
        id: "c_stop",
        kind: "call",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "30s",
        input: {
          spot: {
            assets: { cel: "pair" },
            side: "sell",
            type: "stop_loss",
            qty: { cel: "entry.qty" },
            trigger_price: { cel: "90.0" },
          },
        },
        as: "stop_ord",
      },
      { id: "w_stop", kind: "wait", if: "stop_ord.state == 'filled'" },
    ],
  },
});

describe("Studio resolution, non-orb market_data rooms, and GET /market/bars", () => {
  test("1. createTest + prepareBatch + replayBatch runs on paper-net and fills cleanly", async () => {
    const { db, now } = makeDb();
    db.run(
      "INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v-paper', ?, ?)",
      [SIMPLE_PAPER_STRATEGY, now],
    );

    expect(marketThread(db, "paper-net")?.manifest.name).toBe("paper-net");

    const m5 = 300_000;
    const to = Math.floor((now - m5) / m5) * m5;
    const from = to - 4 * m5;

    const made = createTest(db, {
      command_id: "cmd-paper-net-5m",
      version_id: 1,
      thread: "paper-net",
      trade: {
        spot: {
          assets: ["paper:sol", "paper:usdc"],
          side: "buy",
          type: "market",
          qty: { amount: "1000000000", asset: "paper:sol", decimals: 9 },
        },
      },
      interval: "5m",
      from,
      to,
    });
    expect(made.created).toBe(true);

    const row = z.object({ setup: z.string() }).parse(db.query("SELECT setup FROM tests WHERE id = ?").get(made.id));
    const setup = readSetup(row.setup);
    expect(setup.release_hash).toBe("h-paper-net");

    const askedThreads: string[] = [];
    const fakeSandboxes = {
      ask: async (scope: { thread: string }, tool: string) => {
        askedThreads.push(`${scope.thread}.${tool}`);
        if (tool === "bars") {
          return {
            items: [
              { time: from, body: { open: 100, high: 102, low: 99, close: 101, volume: 5000 } },
              { time: from + m5, body: { open: 101, high: 103, low: 100, close: 102, volume: 5000 } },
              { time: from + 2 * m5, body: { open: 102, high: 102, low: 88, close: 89, volume: 5000 } },
              { time: from + 3 * m5, body: { open: 89, high: 91, low: 87, close: 88, volume: 5000 } },
            ],
          };
        }
        return {};
      },
      instrument: async () => ({
        assets: ["paper:sol", "paper:usdc"],
        display: "SOL/USDC",
        kind: "spot",
        base: "paper:sol",
        quote: "paper:usdc",
        quote_decimals: 6,
        settle: "paper:usdc",
        price_asset: "paper:usdc",
        qty_asset: "paper:sol",
        qty_decimals: 9,
        contract_size: "1",
        contract_asset: "paper:sol",
        min_qty: "0.001",
        lot_step: "0.001",
        tick_size: "0.01",
      }),
      statementOf: async () => ({
        as_of: now,
        balances: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
        positions: [],
        open_orders: [],
      }),
    };

    const batch = await prepareBatch(db, fakeSandboxes, setup, undefined, 1);
    expect(askedThreads).toContain("paper-net.bars");
    expect(batch.bars.length).toBeGreaterThanOrEqual(3);
    expect(batch.unsupplied).toEqual([]);

    const [report] = await replayBatch(batch);
    expect(report).toBeDefined();
    expect(report!.refused).toEqual([]);
    expect(report!.fills.length).toBeGreaterThanOrEqual(2);
  });

  test("2. meetsRooms allows non-orb { thread } market bar rooms while rejecting unattached { orb } rooms", () => {
    const { db } = makeDb();

    const nonOrbStrategy = JSON.stringify({
      agentix: 2,
      name: "non-orb-feed",
      uses: {
        main: { orb: "paper-net" },
        feed: { thread: "binance-testnet" },
      },
      rooms: {
        bars: { from: "feed", room: "market.{assets}.bar.5m", last: 10, wake: "each" },
      },
      tree: { id: "r", kind: "line", children: [] },
    });
    expect(meetsRooms(db, nonOrbStrategy, [1])).toBeNull();

    const unattachedOrbStrategy = JSON.stringify({
      agentix: 2,
      name: "unattached-orb-feed",
      uses: {
        main: { orb: "binance-testnet" },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.5m", last: 10, wake: "each" },
      },
      tree: { id: "r", kind: "line", children: [] },
    });
    const err = meetsRooms(db, unattachedOrbStrategy, [1]);
    expect(err).not.toBeNull();
    expect(err).toContain("binance-testnet");
  });

  test("3. GET /market/bars reads paper-net, normalizes bars, and returns 400 with intervals on unsupported interval", async () => {
    const { db } = makeDb();
    const calls: Array<{ name: string; args: unknown; scope?: import("../../src/infrastructure/tools").Caller }> = [];
    const tools = {
      call: async (name: string, args: unknown, scope: import("../../src/infrastructure/tools").Caller) => {
        calls.push({ name, args, scope });
        return {
          items: [
            { time: 1_795_800_300_000, body: { open: 143, high: 144, low: 142, close: 143.5, volume: 222 } },
            { time: 1_795_800_000_000, body: { open: 142.1, high: 143.0, low: 141.8, close: 142.6, volume: 1234.5 } },
          ],
        };
      },
    };

    const okRes = await handleMarketBars({
      db,
      req: new Request("http://localhost/market/bars?thread=paper-net&assets=paper:sol,paper:usdc&interval=5m&from=1795799700000&to=1795800600000"),
      tools,
    });
    expect(okRes.status).toBe(200);
    const body = z
      .object({
        thread: z.string(),
        requested_thread: z.string(),
        interval: z.string(),
        assets: z.array(z.string()),
        simulated: z.boolean(),
        intervals: z.array(z.string()),
        bars: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])),
      })
      .parse(await okRes.json());

    expect(body.thread).toBe("paper-net");
    expect(body.requested_thread).toBe("paper-net");
    expect(body.interval).toBe("5m");
    expect(body.assets).toEqual(["paper:sol", "paper:usdc"]);
    expect(body.simulated).toBe(true);
    expect(body.intervals).toContain("5m");
    expect(body.bars).toEqual([
      [1_795_800_000_000, 142.1, 143.0, 141.8, 142.6, 1234.5],
      [1_795_800_300_000, 143, 144, 142, 143.5, 222],
    ]);
    expect(calls[0]?.name).toBe("paper-net.bars");

    const badRes = await handleMarketBars({
      db,
      req: new Request("http://localhost/market/bars?thread=paper-net&assets=paper:sol,paper:usdc&interval=2m"),
      tools,
    });
    expect(badRes.status).toBe(400);
    const badBody = z.object({ error: z.string(), intervals: z.array(z.string()) }).parse(await badRes.json());
    expect(badBody.error).toContain("2m");
    expect(badBody.intervals).toContain("5m");
  });
});

describe("orb room resolution (W1-S4f)", () => {
  test("bars on a paper trade resolve to the orb's network thread", () => {
    const { db } = makeDb();
    expect(resolveRoomPattern("market.{assets}.bar.1m", "main", { main: { orb: "paper-net" } })).toBe("market.paper-net.{assets}.bar.1m");
  });

  test("neighbour: a network thread that serves bars resolves to itself", () => {
    const { db } = makeDb();
    expect(resolveRoomPattern("market.{assets}.bar.5m", "main", { main: { orb: "binance-testnet" } })).toBe("market.binance-testnet.{assets}.bar.5m");
  });

  test("neighbour: a market room with no market_data anywhere is refused at check, by name", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h-paper-net', 'paper-net', '1.0.0', ?, 'installed', ?)", [JSON.stringify({ ...JSON.parse(PAPER_NET), capabilities: { simulated: true } }), now]); // a network that serves no prices
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'cmd-s1', 'Paper', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, name, network, state, created_at) VALUES (1, 1, 'cmd-o1', 'Paper Desk', 'paper-net', 'connected', ?)", [now]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h-paper-net', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
    expect(meetsRooms(db, SIMPLE_PAPER_STRATEGY, [1])).toBe("bars needs 5m bars, and nothing here offers it");
  });
});
