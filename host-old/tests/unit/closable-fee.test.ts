// F3 (10.1d): closableOfTrade / heldOfTrade must net a fee taken in the base coin,
// matching fillLegs (books.ts) so summed per-trade closable equals the mission's position.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { fillLegs, post } from "../../src/trading/books";
import { append } from "../../src/trading/journal";
import { closableOf, closableOfTrade, heldOfTrade, positionOf } from "../../src/trading/positions";

describe("closableOfTrade base-coin fee netting (F3)", () => {
  test("two-trade mission with fees taken in the base coin nets fees per trade so summed closable matches positionOf", () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    const pair = ["binance:ETH", "binance:USDT"];
    const t1 = "act_trade_1";
    const t2 = "act_trade_2";
    const tradeJson = (amount: string) => JSON.stringify({ spot: { assets: pair, side: "buy", type: "market", qty: { amount, asset: "binance:ETH", decimals: 8 } } });

    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm1', 'hm1', 1)").run();
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'done', 'user', 1)").run(t1, tradeJson("5000000"), t1);
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'done', 'user', 2)").run(t2, tradeJson("3000000"), t2);

    const recordFill = (actionId: string, qtyAmt: string, feeAmt: string, netAmt: string) => {
      const qty = { amount: qtyAmt, asset: "binance:ETH", decimals: 8 };
      const fee = { amount: feeAmt, asset: "binance:ETH", decimals: 8 };
      const moved = [{ amount: netAmt, asset: "binance:ETH", decimals: 8 }, { amount: "-10000000000", asset: "binance:USDT", decimals: 8 }];
      const trade = { spot: { assets: pair, side: "buy", type: "market", qty } };
      const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "thread" }, cause: actionId, content: { mission_id: 1, action_id: actionId, assets: pair, trade, qty, fee, moved, price: "2000", simulated: false } });
      post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:${actionId}`, legs: fillLegs({ missionId: 1, opens: true, qty, fee, moved }) });
    };

    recordFill(t1, "5000000", "5000", "4995000");
    recordFill(t2, "3000000", "3000", "2997000");

    // Mission's book position already nets both base fees: 4995000 + 2997000 = 7992000.
    expect(positionOf(db, 1, "binance:ETH", 1)).toBe(7_992_000n);
    expect(closableOf(db, 1, "binance:ETH", 1)).toBe(7_992_000n);

    // Per-trade held and closable must also net each trade's base-coin fee.
    expect(heldOfTrade(db, t1)).toBe(4_995_000n);
    expect(heldOfTrade(db, t2)).toBe(2_997_000n);
    expect(closableOfTrade(db, t1)).toBe(4_995_000n);
    expect(closableOfTrade(db, t2)).toBe(2_997_000n);
    expect(closableOfTrade(db, t1) + closableOfTrade(db, t2)).toBe(closableOf(db, 1, "binance:ETH", 1));
  });
});
