// Build plan 1.2: the books, against docs/reference/laws/reconciliation.mdx#double-entry.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../src/infrastructure/database";
import { balancesOf, fillLegs, post, Unbalanced } from "../src/trading/books";
import { positionOf } from "../src/trading/positions";

const ETH = (amount: string) => ({ amount, asset: "erc20:eth", decimals: 18 });
const USDC = (amount: string) => ({ amount, asset: "erc20:usdc", decimals: 6 });

function books() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
  return db;
}
const rowsOf = (db: Database) => db.query("SELECT account, asset, amount FROM postings ORDER BY id").all();

describe("double entry", () => {
  test("the page's example is one entry that cancels out coin by coin", () => {
    // Buying 5 ETH for 15,000 USDC with a 15 USDC fee.
    const legs = fillLegs({ missionId: 42, opens: true, qty: ETH("5"), fee: USDC("15"), moved: [ETH("5"), USDC("-15015")] });
    const table = Object.fromEntries(legs.map((l) => [`${l.account} ${l.money.asset}`, l.money.amount]));
    expect(table).toEqual({
      "position:42 erc20:eth": "5",
      "asset:erc20:eth erc20:eth": "5",
      "asset:erc20:usdc erc20:usdc": "-15015",
      "fees erc20:usdc": "15",
      "trading:erc20:eth erc20:eth": "-10",
      "trading:erc20:usdc erc20:usdc": "15000",
    });
    const db = books();
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:a:1", legs });
    expect(rowsOf(db)).toHaveLength(6);
  });

  test("an entry that doesn't balance is refused, and nothing of it is written", () => {
    const db = books();
    expect(() => post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "bad", legs: [{ account: "asset:erc20:eth", money: ETH("5") }, { account: "external", money: ETH("-4") }] })).toThrow(Unbalanced);
    expect(() => post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "mixed", legs: [{ account: "asset:erc20:eth", money: ETH("5") }, { account: "external", money: { ...ETH("-5"), decimals: 6 } }] })).toThrow(Unbalanced);
    expect(rowsOf(db)).toEqual([]);
  });

  test("postings are never changed or deleted", () => {
    const db = books();
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:a:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5") }) });
    expect(() => db.run("UPDATE postings SET amount = '6'")).toThrow();
    expect(() => db.run("DELETE FROM postings")).toThrow();
  });

  test("a position and an orb's coins are read from the books", () => {
    const db = books();
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:a:1", legs: fillLegs({ missionId: 7, opens: true, qty: ETH("5"), moved: [ETH("5"), USDC("-15000")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:b:2", legs: fillLegs({ missionId: 7, opens: false, qty: ETH("2"), moved: [ETH("-2"), USDC("6100")] }) });
    expect(positionOf(db, 7)).toBe(3n);
    expect(balancesOf(db, 1).toRecord()).toEqual({ "erc20:eth": "3", "erc20:usdc": "-8900" });
    // Only what moved after a moment: what reconciliation adds to its baseline.
    expect(balancesOf(db, 1, 1).toRecord()).toEqual({ "erc20:eth": "-2", "erc20:usdc": "6100" });
  });
});
