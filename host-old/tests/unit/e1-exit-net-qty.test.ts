// Step E1 (host-issues-threads): a v2 strategy sizes its stop as `entry.qty`, the NET filled base after a fee
// in base (tool-outputs.mdx:57). 1.005 bought at a 0.1% fee in base is 1.003995, off a 0.001 lot step.
// What the live door does with that stop today, through admitStop → closingTrade → mode.fit.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Instrument } from "@agentix/spec";
import { migrate } from "../../src/infrastructure/database";
import { fillLegs, post } from "../../src/trading/books";
import { admitClose, admitStop } from "../../src/trading/door";
import { modeOf } from "../../src/modes";
import { append } from "../../src/trading/journal";

// fault-dex, declaring every spot exit type, so a resting sell is refused only by its size.
const MANIFEST = (() => {
  const m = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8"));
  m.capabilities.trade.spot.order_types = ["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"];
  return JSON.stringify(m);
})();
const ASSETS = ["x:SOL", "x:USDC"];
const GROSS = { amount: "1005000", asset: "x:SOL", decimals: 6 }; // 1.005 asked and filled
const NET = { amount: "1003995", asset: "x:SOL", decimals: 6 }; // 1.005 less 0.1% (0.001005) in base
const SOL = Instrument.parse({ assets: ASSETS, display: "SOL/USDC", kind: "spot", base: "x:SOL", quote: "x:USDC", quote_decimals: 6, settle: "x:USDC", price_asset: "x:USDC", qty_asset: "x:SOL", qty_decimals: 6, contract_size: "1", contract_asset: "x:SOL", lot_step: "0.001", min_qty: "0.001", tick_size: "0.01" });

function world(net = NET) {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'live', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('rel-a', 'fault-dex', '1.0.0', ?, 'installed', ?)", [MANIFEST, now]);
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, (SELECT sector_id FROM orbs WHERE id = 1), 'fault-dex', 'rel-a', 'attached', ?)", [now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'composer', 'live', 'c-m1', 'x', ?)", [now]);
  const trade = { spot: { assets: ASSETS, side: "buy", qty: GROSS, type: "market" } };
  db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e1', 1, 1, 1, 1, 'trade', ?, 'act_e1', 'done', 'composer', ?)", [JSON.stringify(trade), now]);
  // What the books hold is the net: the fee in base never reached the account.
  const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "act_e1", content: { action_id: "act_e1", mission_id: 1, assets: ASSETS, trade, qty: net, price: "100", simulated: false } });
  post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:act_e1:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: net }) });
  return db;
}

describe("E1: a v2 stop sized `entry.qty` (net, off the lot) on the live door", () => {
  test("is placed fitted DOWN onto the lot step (1.003), never refused and never above what the trade holds", () => {
    const db = world();
    // The composer's stop: qty = entry.qty = 1.003995, trigger on the tick.
    const stop = admitStop(db, 1, "90.00", { kind: "composer" } as never, SOL, BigInt(NET.amount));
    const qty = (stop.trade as { spot: { qty: { amount: string } } }).spot.qty;
    expect(qty.amount).toBe("1003000");
  });

});

// The one place both paths decide: spot.fit, as each path calls it. Live exits pass `asked: true` (door.ts:423 via
// closingTrade); replay passes `false` (replay.ts:905, :1116). Door rule 4: an exit's prices are put onto the tick on
// the side that never loosens them (a sell's up, a buy's down); an entry's are refused off it. Live and replay agree.
describe("E2c: an exit's prices fit onto the tick by side; an entry's are refused", () => {
  const spot = modeOf("spot")!;
  const qty = { amount: "500000", asset: "x:SOL", decimals: 6 };
  const stop = { assets: ASSETS, side: "sell", type: "stop_loss", qty, trigger_price: "105.005" };
  const limit = { assets: ASSETS, side: "sell", type: "limit", qty, price: "111.005" };
  const of = (t: unknown) => t as unknown as { trigger_price?: string; price?: string };
  test("live: a sell stop trigger of 90.005 is placed at 90.01", () => {
    const db = world({ amount: "1003995", asset: "x:SOL", decimals: 6 });
    const placed = admitStop(db, 1, "90.005", { kind: "composer" } as never, SOL, 500000n);
    expect((placed.trade as { spot: { trigger_price: string } }).spot.trigger_price).toBe("90.01");
  });
  for (const [path, asked] of [["live", true], ["replay", false]] as const) {
    test(`${path}: a sell limit of 111.005 is placed at 111.01 (rule 4)`, () => {
      expect(of(spot.fit(limit as never, SOL, null, "close", asked)).price).toBe("111.01");
    });
    test(`${path}: a sell stop trigger of 105.005 is placed at 105.01 (rule 4)`, () => {
      expect(of(spot.fit(stop as never, SOL, null, "stop", asked)).trigger_price).toBe("105.01");
    });
  }
  test("a sell stop-limit's price of 104.995 is placed at 105.00", () => {
    const sl = { ...stop, type: "stop_loss_limit", trigger_price: "105.01", price: "104.995" };
    expect(of(spot.fit(sl as never, SOL, null, "stop", true)).price).toBe("105");
  });
  test("a price already on the tick is unchanged", () => {
    expect(of(spot.fit({ ...limit, price: "111.01" } as never, SOL, null, "close", true)).price).toBe("111.01");
  });
  test("a buy exit's trigger and price go down", () => {
    const buyStop = { ...stop, side: "buy", type: "stop_loss_limit", trigger_price: "105.005", price: "105.019" };
    const f = of(spot.fit(buyStop as never, SOL, null, "stop", true));
    expect([f.trigger_price, f.price]).toEqual(["105", "105.01"]);
    expect(of(spot.fit({ ...limit, side: "buy" } as never, SOL, null, "close", true)).price).toBe("111");
  });
  test("an off-tick entry price is still refused", () => {
    const entry = { assets: ASSETS, side: "buy", type: "limit", qty: { amount: "1003000", asset: "x:SOL", decimals: 6 }, price: "99.995" };
    expect(() => spot.fit(entry as never, SOL, null, "open")).toThrow(/tick/);
  });
});

// S11b on the live door: the buy nets 0.999; a 0.5 stop rests; then a 0.6 resting sell. Rules 13 and 27: resting sells
// may not lock more than the trade holds, less what is already locked. 0.5 + 0.6 > 0.999.
describe("E1: resting sells over-committing the trade, live", () => {
  const BY = { kind: "composer" } as never;
  for (const exit of [{ type: "limit", price: "111.00" }, { type: "take_profit_limit", trigger_price: "111.00", price: "110.50" }]) {
    test(`a 0.6 ${exit.type} over a resting 0.5 stop is refused`, () => {
      const db = world({ amount: "999000", asset: "x:SOL", decimals: 6 });
      const stop = admitStop(db, 1, "90.00", BY, SOL, 500000n);
      db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop.id]);
      expect(() => admitClose(db, 1, BY, 600000n, undefined, undefined, { exit: exit as never, instrument: SOL, asked: true })).toThrow("only 499000 is left to close");
      // 0.499 still fits under the stop: the check is the locked quantity, not a refusal of any second sell.
      expect(admitClose(db, 1, BY, 499000n, undefined, undefined, { exit: exit as never, instrument: SOL, asked: true })!.length).toBe(1);
    });
  }
});

// E2b: an exit's size floors onto the lot (door rule 4) and is capped to its own trade (rule 13); entries stay strict.
describe("E2b: exit sizes fitted down, capped to their trade", () => {
  const spot = modeOf("spot")!;
  const BY = { kind: "composer" } as never;
  test("an entry off the lot is still refused", () => {
    const buy = { assets: ASSETS, side: "buy", type: "market", qty: NET };
    expect(() => spot.fit(buy as never, SOL, null, "open")).toThrow("1003995 isn't a whole number of lot steps of 0.001 on SOL/USDC");
  });
  test("an exit under the minimum once on the lot is refused, by name", () => {
    const db = world({ amount: "1003995", asset: "x:SOL", decimals: 6 });
    expect(() => admitStop(db, 1, "90.00", BY, SOL, 999n)).toThrow("999 is below the minimum of 0.001 on SOL/USDC, once on its lot step of 0.001");
  });
  test("two trades on one coin: a requested stop naming its trade is capped to that trade, then floored", () => {
    const db = world({ amount: "1003995", asset: "x:SOL", decimals: 6 });
    // A second trade on the same coin holds 0.4004.
    const trade = { spot: { assets: ASSETS, side: "buy", qty: { amount: "400400", asset: "x:SOL", decimals: 6 }, type: "market" } };
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act_e2', 1, 1, 1, 1, 'trade', ?, 'act_e2', 'done', 'composer', ?)", [JSON.stringify(trade), Date.now()]);
    const q = { amount: "400400", asset: "x:SOL", decimals: 6 };
    const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "act_e2", content: { action_id: "act_e2", mission_id: 1, assets: ASSETS, trade, qty: q, price: "100", simulated: false } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:act_e2:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: q }) });
    // 1.003995 asked of trade 2, which holds 0.4004: capped to 0.4004, floored to 0.4.
    const stop = admitStop(db, 1, "90.00", BY, SOL, 1003995n, "act_e2");
    expect(stop.trade_id).toBe("act_e2");
    expect((stop.trade as { spot: { qty: { amount: string } } }).spot.qty.amount).toBe("400000");
  });
});

describe("E2b prove-wrong", () => {
  const spot = modeOf("spot")!;
  const BY = { kind: "composer" } as never;
  test("1. a buy exit (a short's cover) can't arise: spot refuses a sell entry, so the cap's trade is always a long", () => {
    expect(spot.openProblem({ assets: ASSETS, side: "sell", type: "market", qty: NET } as never)).toBe("spot can't open with a sell: shorting is a mode of its own, and it isn't built");
  });
  test("1b. a requested stop above the whole position is refused, never sent larger (decideStop, rule 13)", () => {
    const db = world({ amount: "1003995", asset: "x:SOL", decimals: 6 });
    expect(() => admitStop(db, 1, "90.00", BY, SOL, 2000000n)).toThrow("only 1003995 is left to lock on this coin");
  });
  test("2. the floor never rounds up: 1.003999 is placed as 1.003", () => {
    const sell = { assets: ASSETS, side: "sell", type: "stop_loss", qty: { amount: "1003999", asset: "x:SOL", decimals: 6 }, trigger_price: "90.00" };
    expect((spot.fit(sell as never, SOL, null, "stop", true) as unknown as { qty: { amount: string } }).qty.amount).toBe("1003000");
  });
  test('3. a "held" stop is unchanged: the trade\'s closable, floored', () => {
    const db = world({ amount: "1003995", asset: "x:SOL", decimals: 6 });
    const stop = admitStop(db, 1, "90.00", BY, SOL, "held");
    expect((stop.trade as { spot: { qty: { amount: string } } }).spot.qty.amount).toBe("1003000");
  });
});

describe("E2d: a whole close while a stop rests still goes, through its cancel", () => {
  test("a market close of everything cancels the resting stop first, then sells the whole position", () => {
    const db = world({ amount: "999000", asset: "x:SOL", decimals: 6 });
    const BY = { kind: "composer" } as never;
    const stop = admitStop(db, 1, "90.00", BY, SOL, 500000n);
    db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop.id]);
    const first = admitClose(db, 1, BY)!;
    expect(first.map((a) => [a.kind, a.target_id])).toEqual([["cancel", stop.id]]);
    // The cancel done, the stop gone: the same close now sells all 0.999.
    db.run("UPDATE actions SET state = 'done' WHERE id = ?", [first[0]!.id]);
    db.run("UPDATE actions SET state = 'done' WHERE id = ?", [stop.id]); // a cancelled stop ends done, nothing filled
    const sell = admitClose(db, 1, BY)!;
    expect(sell.map((a) => (a.trade as { spot: { type: string; qty: { amount: string } } }).spot)).toMatchObject([{ type: "market", qty: { amount: "999000" } }]);
  });
});
