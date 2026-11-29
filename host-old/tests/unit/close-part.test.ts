// 9.2b Q1: POST /missions/:id/close with { part } (0 to 1) — the fraction is
// of EACH coin's closable, converted inside the door beside sendCloses.
// app/screens.7: "Close all or part ... with part from 0 to 1, through the
// door as you." The door's absolute-qty path stays for the bridge/scout.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { append } from "../../src/trading/journal";
import { fillLegs, post } from "../../src/trading/books";
import { createTrading } from "../../src/trading/trading";
import { ThreadUnavailable } from "../../src/sandbox/sandboxes";
import { Instrument } from "../../src/threads/market";
import { askedOf } from "../../src/trading/positions";

const FAULT_DEX = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8")) as any;
const ASSETS = ["paper:eth", "paper:usdc"] as const;
const now = Date.now();

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(FAULT_DEX), now]);
  db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'fault-dex', 'extension', 'attached', ?)", [now]);
  const net = { ...FAULT_DEX, name: "paper-net", capabilities: {} };
  db.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (2, 'h-net', 'paper-net', '1.0.0', ?, 'installed', ?)", [JSON.stringify(net), now]);
  db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (2, 1, 'h-net', 'paper-net', 'network', 'attached', ?)", [now]);
  return db;
}

function mission(db: Database, id = 1) {
  db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 'user', 'live', ?, 'x', ?)", [id, `c-part-${id}`, now]);
}

const tradeJson = (amount: string, assets: readonly string[] = ASSETS) => JSON.stringify({ spot: { assets: [...assets], side: "buy", qty: { amount, asset: assets[0], decimals: 0 }, type: "market" } });

function entryFill(db: Database, id: string, amount: string, assets: readonly string[] = ASSETS) {
  const qty = { amount, asset: assets[0]!, decimals: 0 };
  db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'done', 'user', ?)", [id, tradeJson(amount, assets), id, now]);
  const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: id, content: { action_id: id, mission_id: 1, assets: [...assets], trade: JSON.parse(tradeJson(amount, assets)), qty, price: "100", simulated: true } });
  post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:${id}:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty }) });
}

function trading(db: Database, lot = "0.01") {
  const gone = async () => { throw new ThreadUnavailable("fake"); };
  const instrument = async (_scope: unknown, assets: string[]) => Instrument.parse({ assets, display: `${assets[0]}/${assets[1]}`, kind: "spot", base: assets[0]!, quote: assets[1]!, quote_decimals: 6, settle: assets[1]!, price_asset: assets[1]!, qty_asset: assets[0]!, qty_decimals: 18, contract_size: "1", contract_asset: assets[0]!, lot_step: lot, min_qty: "0.01", tick_size: "0.01" });
  return createTrading({ db: () => db, sandboxes: { call: gone, statementOf: gone, instrument } as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
}

/** The sell trades the close placed, and how much each sells. */
function sells(db: Database): string[] {
  const rows = db.query("SELECT trade FROM actions WHERE kind = 'trade'").all() as { trade: string }[];
  return rows.map((r) => JSON.parse(r.trade) as { spot: { side: string; qty: { amount: string } } })
    .filter((t) => t.spot.side === "sell")
    .map((t) => t.spot.qty.amount);
}

describe("close with { part } (9.2b Q1, app/screens.7)", () => {
  test("part 0.5 on one coin sells half of it", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    await trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual(["5"]);
  });

  test("part 1 closes everything, the existing whole-close semantics", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    await trading(db).close(1, undefined, { kind: "user" }, { part: 1 });
    expect(sells(db)).toEqual(["10"]);
  });

  test("part 0.5 on two coins sells half of EACH coin", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    entryFill(db, "t-sol", "7", ["paper:sol", "paper:usdc"]);
    await trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db).sort()).toEqual(["4", "5"]); // 10/2 = 5; 7/2 = 3.5, half-up 4
  });

  // Door rules 13, 27 and 29 (host-issues-threads E2d): a part close over a resting stop is limited only by what the
  // stop leaves unlocked, where v1 refused any part close while a stop rested.
  test("a partial close with a resting stop sells within what the stop leaves, and the stop keeps resting", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t-stop', 1, 1, 1, 1, 'trade', ?, 't-stop', 'resting', 'user', ?)", [JSON.stringify({ spot: { assets: [...ASSETS], side: "sell", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "stop_loss", trigger_price: "1" } }), now]);
    await trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 });
    // The resting stop's own 1, unchanged, and the part close's 5, inside the 9 the stop leaves.
    expect(sells(db)).toEqual(["1", "5"]);
    expect(db.query("SELECT state FROM actions WHERE id = 't-stop'").get()).toEqual({ state: "resting" });
  });
});

  test("a tiny part does not throw, and sells the minimum of one", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    await trading(db).close(1, undefined, { kind: "user" }, { part: 1e-7 });
    expect(sells(db)).toEqual(["1"]);
  });

  test("a coin with nothing closable does not refuse the whole multi-coin close", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    // A trade that never filled: nothing of this coin is closable.
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t-sol', 1, 1, 1, 1, 'trade', ?, 't-sol', 'done', 'user', ?)", [tradeJson("7", ["paper:sol", "paper:usdc"]), now]);
    await trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual(["5"]);
  });

  test("qty and part are not both allowed", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    let error: Error | null = null;
    try { await trading(db).close(1, "5", { kind: "user" }, { part: 0.5 }); } catch (e) { error = e as Error; }
    expect(error).not.toBeNull();
    expect((error as unknown as { message: string }).message).toContain("qty or a part");
  });

  test("an absolute quantity above what is held is still refused at the door", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    let error: Error | null = null;
    try { await trading(db).close(1, "11"); } catch (e) { error = e as Error; }
    expect(error).not.toBeNull();
    expect((error as unknown as { message: string }).message).toContain("only 10 is left");
  });

  test("two half-closes in a race sell half then half of what is left", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth", "10");
    await Promise.all([
      trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 }),
      trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 }),
    ]);
    // 10 in cap, half is 5 sold, half of the remaining 5 is 2.5, half-up 3.
    expect(sells(db).sort()).toEqual(["3", "5"]);
  });

  test("two pairs sharing one base asset are never sized twice", async () => {
    const db = world();
    mission(db);
    entryFill(db, "t-eth-usdc", "10", ["paper:eth", "paper:usdc"]);
    entryFill(db, "t-eth-usdt", "10", ["paper:eth", "paper:usdt"]);
    await trading(db).close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual(["5", "5"]);
  });

  test("each order is on its lot step and never above the rounded budget", async () => {
    const db = world();
    mission(db);
    // Pair closable 10 on lot 2: half is 5, floored to 4. Two trades (6, 4) FIFO.
    entryFill(db, "t-eth-1", "6");
    entryFill(db, "t-eth-2", "4");
    await trading(db, "2").close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual(["4"]);
  });

  test("FIFO holdings of 3 and 7 with a lot step of 2 mint 2 + 2, not 3", async () => {
    const db = world();
    mission(db);
    // Settled budget 5, first trade closable 3 (off-lot under the clamp), second 7.
    entryFill(db, "t-eth-1", "3");
    entryFill(db, "t-eth-2", "7");
    await trading(db, "2").close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db).sort()).toEqual(["2", "2"]);
  });

  test("a lot step finer than a ticket unit floors in ticket units, not at-scale", async () => {
    const db = world();
    mission(db);
    // Lot 0.03 on whole-coin tickets: on a whole-coin grid the step is 3 coins.
    // Half of 4 is 2, which is under one step: nothing is sold (not 1 from 1.98).
    entryFill(db, "t-eth", "4");
    await trading(db, "0.03").close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual([]);
  });

  test("a FIFO slice under one lot is skipped without consuming the budget", async () => {
    const db = world();
    mission(db);
    // First trade closable 1 on lot 2 floors to zero; the budget stays for the next trade.
    entryFill(db, "t-eth-1", "1");
    entryFill(db, "t-eth-2", "10");
    await trading(db, "2").close(1, undefined, { kind: "user" }, { part: 0.5 });
    expect(sells(db)).toEqual(["4"]);
  });
