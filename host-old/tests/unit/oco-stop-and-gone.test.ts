// Step 9.4f: activeStop includes oco (moves & whole closes), gone fires for lost oco
// (including partial fill, never after sibling fill or our own cancel), and lanes/replay match.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { orderRequirementsOf } from "../../src/reflex/lanes";
import { replayBatch } from "../../src/reflex/replay";
import { batchEvents } from "../../src/reflex/studio";
import { surfaceOf } from "../../src/composer/surface";
import type { Bar } from "../../src/reflex/bars";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { fillLegs, post } from "../../src/trading/books";
import { activeStop, admitClose, missionView } from "../../src/trading/door";
import { append } from "../../src/trading/journal";
import { actionsOf, getMission, tradeOf } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";
import { installEverything } from "../fixtures/install";

const THREADS = join(import.meta.dir, "../../../threads");
const PAPER_NET = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-net/agx.json"), "utf8")));
const BINANCE_RAW = JSON.parse(readFileSync(join(THREADS, "binance-testnet/agx.json"), "utf8"));
delete BINANCE_RAW.capabilities.simulated;
const LIVE_NET = Manifest.parse({
  ...BINANCE_RAW,
  name: "live-net",
  group: "paper",
  network: { id: "paper", custody: "thread" },
});
const OCO_DEX = Manifest.parse({
  ...JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")),
  name: "oco-dex",
  capabilities: {
    ...JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")).capabilities,
    trade: {
      spot: {
        order_types: ["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"],
        brackets: false,
      },
    },
  },
});

const PAIR = ["paper:eth", "paper:usdc"];
const INST = {
  assets: PAIR,
  display: "ETH/USDC",
  kind: "spot" as const,
  base: "paper:eth",
  quote: "paper:usdc",
  quote_decimals: 6,
  settle: "paper:usdc",
  price_asset: "paper:usdc",
  qty_asset: "paper:eth",
  qty_decimals: 0,
  contract_size: "1",
  contract_asset: "paper:eth",
  lot_step: "1",
  min_qty: "1",
  tick_size: "0.01",
};

function setupDb(mode: "paper" | "live" = "paper") {
  const db = new Database(":memory:");
  migrate(db);
  admit(db, PAPER_NET, {}, sha256("paper-net"), () => {});
  admit(db, LIVE_NET, {}, sha256("live-net"), () => {});
  admit(db, OCO_DEX, {}, sha256("oco-dex"), () => {});
  const { sector } = createSector(db, { command_id: "s1", name: "S", mode });
  installEverything(db, sector.id);
  const { orb } = createOrb(db, {
    command_id: "o1",
    sector_id: sector.id,
    name: "O",
    network: mode === "live" ? "live-net" : "paper-net",
    extensions: mode === "live" ? [] : ["oco-dex"],
    ...(mode === "paper" ? { starting: [{ amount: "1000000000", asset: "paper:usdc", decimals: 6 }] } : {}),
  });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);
  const threadName = mode === "live" ? "live-net" : "oco-dex";
  const threadId = (db.query("SELECT id FROM threads WHERE orb_id = ? AND name = ?").get(orb.id, threadName) as { id: number }).id;
  db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, NULL, 'user', 'live', 'm1', 'hm1', 1)").run(sector.id);
  const buyTrade = { spot: { assets: PAIR, side: "buy", type: "market", qty: { amount: "100", asset: "paper:eth", decimals: 0 } } };
  db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('e1', ?, ?, 1, ?, 'trade', ?, 'e1', 'done', 'user', 1)").run(sector.id, orb.id, threadId, JSON.stringify(buyTrade));
  const qty = { amount: "100", asset: "paper:eth", decimals: 0 };
  const moved = [{ amount: "100", asset: "paper:eth", decimals: 0 }];
  const seq = append(db, { sector_id: sector.id, mission_id: 1, type: "fill", by: { kind: "thread" }, cause: "e1", content: { mission_id: 1, action_id: "e1", assets: PAIR, trade: buyTrade, qty, moved, price: "100", simulated: true } });
  post(db, { sectorId: sector.id, orbId: orb.id, seq, entry: "fill:e1", legs: fillLegs({ missionId: 1, opens: true, qty, moved }) });
  return { db, sector, orb, threadId };
}

function insertRestingOco(db: Database, sectorId: number, orbId: number, threadId: number, opts: { id?: string; askId?: string; qty?: string; stopTrigger?: string; tpTrigger?: string } = {}) {
  const id = opts.id ?? "oco1";
  const trade = {
    spot: {
      assets: PAIR,
      side: "sell",
      type: "oco",
      qty: { amount: opts.qty ?? "100", asset: "paper:eth", decimals: 0 },
      stop_loss: { trigger_price: opts.stopTrigger ?? "95.00" },
      take_profit: { trigger_price: opts.tpTrigger ?? "110.00" },
    },
  };
  db.query(
    "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, ask_id, ask_to, created_at) VALUES (?, ?, ?, 1, ?, 'trade', ?, 'e1', 'resting', 'composer', ?, 'venue', 2)"
  ).run(id, sectorId, orbId, threadId, JSON.stringify(trade), opts.askId ?? "ask-oco-1");
  return id;
}

function makeTrading(db: Database, sandboxes: unknown, log: (ev: string, d?: Record<string, unknown>) => void = () => {}) {
  return createTrading({
    db: () => db,
    sandboxes: sandboxes as any,
    log,
    drainMs: 0,
    valuation: { value: async () => null } as any,
    evaluate: async () => ({ ok: true }) as any,
    dataDir: "/tmp",
  });
}

describe("9.4f: activeStop, moves, whole closes, and gone for OCO", () => {
  test("activeStop includes resting oco and missionView exposes its stop_loss.trigger_price", () => {
    const { db, sector, orb, threadId } = setupDb();
    insertRestingOco(db, sector.id, orb.id, threadId, { stopTrigger: "95.00" });
    const m = getMission(db, 1)!;
    const stop = activeStop(db, m, "paper:eth", orb.id);
    expect(stop?.id).toBe("oco1");
    const view = missionView(db, m, orb.id, PAIR);
    expect(view.stop?.id).toBe("oco1");
    expect(view.stop?.triggerPrice).toBe("95.00");
  });

  test("whole close over resting oco cancels the oco first", () => {
    const { db, sector, orb, threadId } = setupDb();
    insertRestingOco(db, sector.id, orb.id, threadId);
    const actions = admitClose(db, 1, { kind: "user" });
    expect(actions).not.toBeNull();
    expect(actions!.length).toBe(1);
    expect(actions![0]!.kind).toBe("cancel");
    expect(actions![0]!.target_id).toBe("oco1");
  });

  test("armStop moves a resting oco when tighter, and refuses when looser without cancelling", async () => {
    const { db, sector, orb, threadId } = setupDb();
    insertRestingOco(db, sector.id, orb.id, threadId, { stopTrigger: "95.00" });

    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const dispatch = async (_scope: unknown, tool: string, args: Record<string, unknown>) => {
      calls.push({ tool, args });
      if (tool === "quote") return { bid: "100.00", ask: "100.10", as_of: Date.now() };
      if (tool === "instruments") return { instruments: [INST] };
      if (tool === "cancel") {
        const targetId = String(args.target);
        db.query("UPDATE actions SET state = 'done' WHERE id = ?").run(targetId);
        return { action_id: args.action_id, state: "cancelled", at: Date.now() };
      }
      if (tool === "trade") return { action_id: args.action_id, state: "resting", filled: { amount: "0", asset: "paper:eth", decimals: 0 }, at: Date.now() };
      throw new Error(`unexpected tool ${tool}`);
    };
    const logs: unknown[] = [];
    const trading = makeTrading(db, { ask: dispatch, call: dispatch, instrument: async () => INST }, (ev, d) => { logs.push([ev, d]); });

    // Looser trigger (94.00 < 95.00) must be refused and leave oco1 resting!
    await expect(trading.armStop(1, "94.00", { kind: "composer" }, { qty: "held", coin: PAIR, orbId: orb.id, instrument: INST as any })).rejects.toThrow(/95\.00/);
    expect(actionsOf(db, 1).filter((a) => a.kind === "cancel").length).toBe(0);

    // Tighter trigger (97.00 > 95.00, < 100.00) cancels oco1 and places new stop_loss for 100!
    await trading.armStop(1, "97.00", { kind: "composer" }, { qty: "held", coin: PAIR, orbId: orb.id, instrument: INST as any });
    const cancels = actionsOf(db, 1).filter((a) => a.kind === "cancel");
    expect(cancels.length).toBe(1);
    expect(cancels[0]!.target_id).toBe("oco1");
    const newStops = actionsOf(db, 1).filter((a) => a.kind === "trade" && a.id !== "e1" && a.id !== "oco1");
    expect(newStops.length, JSON.stringify({ calls, logs, actions: actionsOf(db, 1).map((a) => ({ id: a.id, kind: a.kind, state: a.state })) })).toBe(1);
    expect(tradeOf(newStops[0]!).ticket.type).toBe("stop_loss");
    expect((tradeOf(newStops[0]!).ticket as { trigger_price?: string }).trigger_price).toBe("97.00");
    expect((tradeOf(newStops[0]!).ticket as { qty?: { amount: string } }).qty?.amount).toBe("100");
  });

  test("gone fires for unexpected oco loss and partial-fill-then-loss, never for sibling fill, and marks by_us on our cancel", async () => {
    const goneEvents: { missionId: number; ask: string; by_us: boolean }[] = [];

    // Case 1: Unexpected cancellation with 0 filled -> gone with by_us: false
    {
      const { db, sector, orb, threadId } = setupDb();
      insertRestingOco(db, sector.id, orb.id, threadId, { id: "oco-lost", askId: "ask-lost" });
      const trading = makeTrading(db, { ask: async () => ({ action_id: "oco-lost", state: "cancelled", filled: { amount: "0", asset: "paper:eth", decimals: 0 }, at: Date.now() }) });
      trading.onGone((missionId, g) => goneEvents.push({ missionId, ...g }));
      await trading.askAbout("oco-lost");
      expect(goneEvents).toEqual([{ missionId: 1, ask: "ask-lost", by_us: false }]);
    }

    // Case 2: Partial fill (40 of 100) then venue cancels remaining 60 -> gone with by_us: false, and "held" closes 60!
    {
      goneEvents.length = 0;
      const { db, sector, orb, threadId } = setupDb("live");
      insertRestingOco(db, sector.id, orb.id, threadId, { id: "oco-part", askId: "ask-part", qty: "100" });
      const trading = makeTrading(db, {
        ask: async () => ({
          action_id: "oco-part",
          state: "cancelled",
          filled: { amount: "40", asset: "paper:eth", decimals: 0 },
          price: "110.00",
          moved: [{ amount: "-40", asset: "paper:eth", decimals: 0 }, { amount: "4400000000", asset: "paper:usdc", decimals: 6 }],
          at: Date.now(),
        }),
      });
      trading.onGone((missionId, g) => goneEvents.push({ missionId, ...g }));
      await trading.askAbout("oco-part");
      expect(goneEvents).toEqual([{ missionId: 1, ask: "ask-part", by_us: false }]);
      // Remaining 60 can be re-placed with qty: "held".
      const rearmed = admitClose(db, 1, { kind: "composer" }, undefined, undefined, undefined, {
        exit: { type: "oco", stop_loss: { trigger_price: "95.00" }, take_profit: { trigger_price: "110.00" } },
        instrument: INST as any,
        asked: "held",
      }, orb.id);
      expect(rearmed).not.toBeNull();
      expect((tradeOf(rearmed![0]!).ticket as { qty?: { amount: string } }).qty?.amount).toBe("60");
    }

    // Case 3: Sibling leg executes completely (state: "filled") -> NO gone event!
    {
      goneEvents.length = 0;
      const { db, sector, orb, threadId } = setupDb();
      insertRestingOco(db, sector.id, orb.id, threadId, { id: "oco-filled", askId: "ask-filled", qty: "100" });
      const trading = makeTrading(db, {
        ask: async () => ({
          action_id: "oco-filled",
          state: "filled",
          filled: { amount: "100", asset: "paper:eth", decimals: 0 },
          price: "110.00",
          moved: [{ amount: "-100", asset: "paper:eth", decimals: 0 }, { amount: "11000000000", asset: "paper:usdc", decimals: 6 }],
          at: Date.now(),
        }),
      });
      trading.onGone((missionId, g) => goneEvents.push({ missionId, ...g }));
      await trading.askAbout("oco-filled");
      expect(goneEvents).toEqual([]);
    }

    // Case 4: Our own cancel -> gone with by_us: true
    {
      goneEvents.length = 0;
      const { db, sector, orb, threadId } = setupDb();
      insertRestingOco(db, sector.id, orb.id, threadId, { id: "oco-us", askId: "ask-us" });
      db.query(
        "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, trade_id, state, started_by, created_at) VALUES ('c1', ?, ?, 1, ?, 'cancel', 'oco-us', NULL, 'e1', 'done', 'user', 3)"
      ).run(sector.id, orb.id, threadId);
      const trading = makeTrading(db, { ask: async () => ({ action_id: "oco-us", state: "cancelled", filled: { amount: "0", asset: "paper:eth", decimals: 0 }, at: Date.now() }) });
      trading.onGone((missionId, g) => goneEvents.push({ missionId, ...g }));
      await trading.askAbout("oco-us");
      expect(goneEvents).toEqual([{ missionId: 1, ask: "ask-us", by_us: true }]);
    }
  });

  test("orderRequirementsOf does not require brackets for an oco order block", () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "oco-req",
      uses: { main: { orb: "oco-dex" } },
      tree: {
        id: "t1",
        kind: "call",
        tool: "main.trade",
        input: {
          spot: {
            side: "sell",
            type: "oco",
            qty: { cel: "entry.qty" },
            stop_loss: { trigger_price: { cel: "95.0" } },
            take_profit: { trigger_price: { cel: "110.0" } },
          },
        },
      },
    });
    const reqs = orderRequirementsOf(file);
    expect(reqs.get("main")?.types.has("oco")).toBe(true);
    expect(reqs.get("main")?.brackets).toBe(false);
  });

  test("replay: moving a held stop_loss over a resting oco replaces both oco legs", async () => {
    const parityManifest = Manifest.parse(
      JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
    );
    const surf = surfaceOf([parityManifest]).surface;
    const INSTRU = JSON.parse(
      '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
    );
    const TRADE = {
      spot: {
        assets: ["x:OPEN", "x:USDC"],
        side: "buy",
        qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
        type: "market",
      },
    } as any;
    const strategy = JSON.stringify({
      agentix: 2,
      name: "move-over-oco",
      directions: "Buy, arm oco, then move stop higher.",
      explore: "once",
      uses: { main: { orb: "parity-net" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 2, wake: "each" },
      },
      tree: {
        id: "r_top",
        kind: "line",
        title: "top",
        children: [
          { id: "r_first", kind: "wait", title: "first-bar", if: "bars.body[0].close > 0.0" },
          {
            id: "r_buy",
            kind: "call",
            title: "buy",
            tags: ["entry"],
            tool: "main.trade",
            deadline: "1h",
            input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } },
            as: "entry",
          },
          {
            id: "r_oco",
            kind: "call",
            title: "oco",
            tool: "main.trade",
            deadline: "1h",
            input: {
              spot: {
                assets: { cel: "pair" },
                side: "sell",
                type: "oco",
                qty: { cel: "entry.qty" },
                stop_loss: { trigger_price: { cel: "95.0" } },
                take_profit: { trigger_price: { cel: "110.0" } },
              },
            },
            as: "oco_ord",
          },
          { id: "r_wait", kind: "wait", title: "wait-up", if: "bars.body[0].close >= 105.0" },
          {
            id: "r_cancel_oco",
            kind: "call",
            title: "cancel-oco",
            tool: "main.cancel",
            try: true,
            input: { handle: { cel: "oco_ord.handle" } },
          },
          {
            id: "r_move",
            kind: "call",
            title: "move-stop",
            tags: ["stop"],
            tool: "main.trade",
            deadline: "1h",
            input: {
              spot: {
                assets: { cel: "pair" },
                side: "sell",
                type: "stop_loss",
                qty: { cel: "entry.qty" },
                trigger_price: { cel: "102.0" },
              },
            },
            as: "stop_ord",
          },
          { id: "r_hold", kind: "wait", title: "hold", if: "stop_ord.state == 'filled'" },
        ],
      },
    });
    const T0 = 1_700_000_000_000;
    const H = 3_600_000;
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 102, 99, 101, 1_000_000],
      [T0 + 2 * H, 105, 106, 104, 105, 1_000_000],
      [T0 + 3 * H, 105, 115, 104, 112, 1_000_000],
      [T0 + 4 * H, 103, 104, 100, 101, 1_000_000],
    ];
    const events = batchEvents({
      file: strategy,
      interval: "1h",
      from: T0,
      to: T0 + bars.length * H,
      ms: H,
      bars,
      others: {},
      data: {},
      thread: "parity-net",
      assets: ["x:OPEN", "x:USDC"],
      missions: [],
    });
    const [report] = await replayBatch({
      assets: ["x:OPEN", "x:USDC"],
      thread: "parity-net",
      trade: TRADE,
      bars,
      ms: H,
      first: 0,
      others: {},
      data: {},
      fingerprint: "x",
      rules: { orb: {}, sector: {} },
      allowed: {
        modes: ["spot"],
        stop: true,
        oco: true,
        kinds: ["spot"],
      },
      instrument: INSTRU,
      starting: null,
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file: strategy,
      surface: surf,
      events,
      toolAnswered: {},
      scoutAnswered: {},
    });
    expect(report!.refused).toEqual([]);
    const sells = report!.fills.filter((f: any) => f.side === "sell");
    expect(sells.length, JSON.stringify(report)).toBe(1);
    expect(Number(sells[0]!.price)).toBeCloseTo(102, 1);
  });

  test("live door refuses a wrong-side oco exit (stop or take_profit leg would fire at once)", async () => {
    const { db } = setupDb();
    const dispatch = async (_scope: unknown, tool: string) => {
      if (tool === "quote") return { bid: "100.00", ask: "100.10", as_of: Date.now() };
      throw new Error(`unexpected tool ${tool}`);
    };
    const trading = makeTrading(db, {
      instrument: async () => INST,
      ask: dispatch,
      call: dispatch,
      statementOf: async () => ({ as_of: Date.now(), balances: [{ amount: "100", asset: "paper:eth", decimals: 0 }] }),
    });
    // Quote is bid=100, ask=100.10. A sell oco with stop_loss at 105 (>= bid) would fire at once.
    await expect(
      trading.close(1, "user", undefined, {
        exit: { type: "oco", stop_loss: { trigger_price: "105.00" }, take_profit: { trigger_price: "110.00" } },
      }),
    ).rejects.toThrow(/would fire at once/);
    // A sell oco with take_profit at 99 (<= bid) would also fire at once.
    await expect(
      trading.close(1, "user", undefined, {
        exit: { type: "oco", stop_loss: { trigger_price: "95.00" }, take_profit: { trigger_price: "99.00" } },
      }),
    ).rejects.toThrow(/would fire at once/);
  });
});
