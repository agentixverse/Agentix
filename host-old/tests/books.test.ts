// Build plan 1.2: the books, against docs/reference/laws/reconciliation.mdx#double-entry.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../src/infrastructure/database";
import { balancesOf, fillLegs, post, Unbalanced } from "../src/trading/books";
import { positionOf } from "../src/trading/positions";
import { statementHeard } from "../src/reflex/reconcile";
import { standingKills } from "../src/trading/kills";

const ETH = (amount: string) => ({ amount, asset: "erc20:eth", decimals: 18 });
const USDC = (amount: string) => ({ amount, asset: "erc20:usdc", decimals: 6 });
const SOL = (amount: string) => ({ amount, asset: "erc20:sol", decimals: 9 });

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
  test("one mission's positions are read coin by coin, never added together", () => {
    const db = books();
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 8, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:2", legs: fillLegs({ missionId: 8, opens: true, qty: SOL("7"), moved: [SOL("7")] }) });
    expect(positionOf(db, 8, "erc20:eth")).toBe(5n);
    expect(positionOf(db, 8, "erc20:sol")).toBe(7n);
    expect(positionOf(db, 8, "erc20:usdc")).toBe(0n);
  });
});
describe("6.8a: summing every trade on a coin", () => {
  test("three entries on one coin in one mission raise no foreign_position", async () => {
    const db = books();
    db.run("INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, NULL, 'user', 'live', 'm-spike', 'h', 1)");
    for (const id of ["a-1", "a-2", "a-3"]) db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'done', 'user', 1)", [id, JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: { amount: "1", asset: "erc20:eth", decimals: 18 }, type: "market" } }), id]);
    for (const seq of [1, 2, 3]) post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:spike:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1"), USDC("-100")] }) });
    expect(positionOf(db, 1, "erc20:eth")).toBe(3n);
    const statement = { as_of: 1, next: "2", balances: [ETH("3"), USDC("-300")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("3") }], open_orders: [] };
    await statementHeard(db, { statementSaid() {}, instrument: async () => null } as any, { id: 1, sector_id: 1 }, statement);
    expect(standingKills(db, 1).some((k) => k.reason === "foreign_position")).toBe(false);
  });
});

describe("6.8a: aggregate shortfalls", () => {
  const defs = [
    { id: "a-eth", hold: ETH("1"), asset: "erc20:eth" },
    { id: "a-sol", hold: SOL("1"), asset: "erc20:sol" },
  ];
  const hold = (db: Database, missionId: number, actionId: string, amount: string) => {
    db.run("INSERT INTO missions (id, sector_id, orb_id, thread_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 1, 1, 'user', 'live', ?, 'x', 1)", [missionId, `m-${missionId}`]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, 'done', 'user', 1)", [actionId, missionId, JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: { amount, asset: "erc20:eth", decimals: 18 }, type: "market" } }), actionId]);
    post(db, { sectorId: 1, orbId: 1, seq: missionId, entry: `fill:hold:${missionId}`, legs: fillLegs({ missionId, opens: true, qty: ETH(amount), moved: [ETH(amount), USDC("-100")] }) });
  };
  const anon = (db: Database) => ({ statementSaid() {}, instrument: async () => null }) as any;

  test("two missions holding 1 ETH each with only 1 ETH at the venue are both disputed", async () => {
    const db = books();
    hold(db, 1, "a-1", "1");
    hold(db, 2, "a-2", "1");
    const statement = { as_of: 2, next: "3", balances: [ETH("2"), USDC("-200")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, statement);
    const disputes = standingKills(db, 1).filter((k) => k.reason === "position_disputed");
    expect(disputes.map((k) => (k.scope as { id: number }).id)).toEqual([1, 2]);
  });

  test("two missions holding 1 ETH each with 2 ETH at the venue raise nothing", async () => {
    const db = books();
    hold(db, 1, "a-1", "1");
    hold(db, 2, "a-2", "1");
    const statement = { as_of: 2, next: "3", balances: [ETH("2"), USDC("-200")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("2") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, statement);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed" || k.reason === "foreign_position")).toBe(false);
  });

  test("a matching coin does not lift a dispute while another coin is short", async () => {
    const db = books();
    hold(db, 1, "a-1", "1");
    const solId = "a-sol";
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, 'done', 'user', 1)", [solId, JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: SOL("1"), type: "market" } }), solId]);
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:hold:sol", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1"), USDC("-100")] }) });
    const statement = { as_of: 2, next: "3", balances: [ETH("1"), SOL("1"), USDC("-200")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("1") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, statement);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const id = "position_disputed:mission-1";
    const before = db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'kill.lifted' AND json_extract(content, '$.id') = ?").get(id) as { n: number };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, { ...statement, as_of: 3, next: "4" });
    const after = db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'kill.lifted' AND json_extract(content, '$.id') = ?").get(id) as { n: number };
    expect(after.n).toBe(before.n);
    expect(standingKills(db, 1).some((k) => k.id === id)).toBe(true);
  });
});

describe("an unknown action's coins stay out of the comparison (reconciliation rule 1)", () => {
  const anon = (db: Database) => ({ statementSaid() {}, instrument: async () => null }) as any;
  const tradeOf = (side: string, amount: string) =>
    JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side, qty: { amount, asset: "erc20:eth", decimals: 18 }, type: "market" } });
  // Mission 1 holds 1 ETH. The second action is `unknown`: its reply was lost, so it says
  // nothing of its coin until it is answered. A sell models a close that may have filled;
  // a buy models a fill the venue may already hold.
  const held = (side: "sell" | "buy") => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-open', 1, 1, 1, 1, 'trade', ?, 'a-open', 'done', 'user', 1)", [tradeOf("buy", "1")]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-next', 1, 1, 1, 1, 'trade', ?, ?, 'unknown', 'user', 1)", [tradeOf(side, "1"), side === "sell" ? "a-open" : "a-next"]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:open:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1"), USDC("-100")] }) });
    return db;
  };

  test("a close unknown on a coin short by its size raises no dispute, and compares again once answered", async () => {
    const db = held("sell");
    const statement = { as_of: 2, next: "3", balances: [ETH("0"), USDC("-100")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, statement);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    // The reply arrives: the close is done with no fill recorded, so the books still
    // hold what the venue no longer does. The next statement compares again and disputes it.
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-next'");
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, { ...statement, as_of: 3, next: "4" });
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a fill unknown on a coin the venue holds more of raises no foreign_position, and compares again once answered", async () => {
    const db = held("buy");
    const statement = { as_of: 2, next: "3", balances: [ETH("2"), USDC("-100")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("2") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, statement);
    expect(standingKills(db, 1).some((k) => k.reason === "foreign_position")).toBe(false);
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-next'");
    await statementHeard(db, anon(db), { id: 1, sector_id: 1 }, { ...statement, as_of: 3, next: "4" });
    expect(standingKills(db, 1).some((k) => k.reason === "foreign_position")).toBe(true);
  });
});
