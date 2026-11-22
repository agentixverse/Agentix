// Build plan 1.2: the books, against docs/reference/laws/reconciliation.mdx#double-entry.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { balancesOf, fillLegs, post, Unbalanced } from "../../src/trading/books";
import { positionOf, positionsOf, settleMission } from "../../src/trading/positions";
import { statementHeard } from "../../src/reflex/reconcile";
import { standingKills } from "../../src/trading/kills";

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
  test("a mission holding 1 on orb 1 and 2 on orb 2 reads 1 and 2, never 3", () => {
    const db = books();
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [Date.now()]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 9, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 2, entry: "fill:two:2", legs: fillLegs({ missionId: 9, opens: true, qty: ETH("2"), moved: [ETH("2")] }) });
    expect(positionOf(db, 9, "erc20:eth", 1)).toBe(1n);
    expect(positionOf(db, 9, "erc20:eth", 2)).toBe(2n);
    expect([...positionsOf(db, 9, 1).values()]).toEqual([1n]);
    expect([...positionsOf(db, 9, 2).values()]).toEqual([2n]);
    expect(balancesOf(db, 1).toRecord()).toEqual({ "erc20:eth": "1" });
    expect(balancesOf(db, 2).toRecord()).toEqual({ "erc20:eth": "2" });
  });
  test("a mission with -2 on orb 1 and +2 on orb 2 is not flat, and only closes when every orb is flat", () => {
    // reconciliation.mdx "Double entry": position:<mission> is what one mission holds on this orb. The settle check
    // reads that (orb, coin) balance, so +2 on one orb can't net -2 on another into a close.
    const db = books();
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [Date.now()]);
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-o1', 1, 1, 1, 1, 'trade', ?, 'a-o1', 'done', 'user', 1)", [JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } })]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-o2', 1, 2, 1, 1, 'trade', ?, 'a-o2', 'done', 'user', 1)", [JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } })]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:o2:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("2"), moved: [ETH("2")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:o1:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("2"), moved: [ETH("-2")] }) });
    expect(settleMission(db, 1)).toBe("live");
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    post(db, { sectorId: 1, orbId: 1, seq: 3, entry: "fill:o1:3", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("2"), moved: [ETH("2")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 4, entry: "fill:o2:4", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("2"), moved: [ETH("-2")] }) });
    expect(settleMission(db, 1)).toBe("closed");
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
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-spike', 'h', 1)");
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
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 'user', 'live', ?, 'x', 1)", [missionId, `m-${missionId}`]);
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
    const id = "position_disputed:mission-1:orb-1";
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
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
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

  test("a statement on orb 2 raises nothing on orb 1, and its shortfall changes only orb 2", async () => {
    // Mission 1 lives on orb 1 holding 1 ETH there. Mission 2 lives on orb 2 but holds on both orbs: 1 ETH on
    // orb 1, 2 ETH on orb 2. The statement on orb 2 is a non-home statement for mission 1 and only reads orb 2's
    // part of mission 2: it is processed (baseline, then a shortfall the venue explains with a liquidation line),
    // and everything it changes lands on orb 2 only — the correction posting itself carries orb_id 2.
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, NULL, 'user', 'live', 'm-2', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-one', 1, 1, 1, 1, 'trade', ?, 'a-one', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two-one', 1, 1, 2, 1, 'trade', ?, 'a-two-one', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two-two', 1, 2, 2, 1, 'trade', ?, 'a-two-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1"), USDC("-100")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:m2:one:2", legs: fillLegs({ missionId: 2, opens: true, qty: ETH("1"), moved: [ETH("1"), USDC("-100")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 3, entry: "fill:m2:two:3", legs: fillLegs({ missionId: 2, opens: true, qty: ETH("2"), moved: [ETH("2"), USDC("-200")] }) });
    const baseline = { as_of: 2, next: "3", balances: [ETH("2"), USDC("-200")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("2") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 2, sector_id: 1 }, baseline);
    expect(db.query("SELECT 1 FROM journal WHERE type = 'reconcile.baseline' AND json_extract(content, '$.orb_id') = 2").get()).toBeTruthy();
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed" || k.reason === "foreign_position" || k.reason === "unexplained_money")).toBe(false);
    const short = { as_of: 3, next: "4", balances: [ETH("0"), USDC("-200")], lines: [{ id: "liq-1", kind: "liquidation", moved: [ETH("-2")] }], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    await statementHeard(db, anon(db), { id: 2, sector_id: 1 }, short);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed" || k.reason === "foreign_position" || k.reason === "unexplained_money" || k.reason === "close_failed")).toBe(false);
    // The explained shortfall corrected orb 2 only: mission 2's orb-2 balance is 0 while it still holds its orb-1 1
    // (and stays live), and the correction posting itself carries orb_id 2.
    expect(positionOf(db, 2, "erc20:eth", 2)).toBe(0n);
    expect(positionOf(db, 2, "erc20:eth", 1)).toBe(1n);
    expect((db.query("SELECT state FROM missions WHERE id = 2").get() as { state: string }).state).toBe("live");
    expect(db.query("SELECT orb_id FROM postings WHERE account = 'position:2' AND entry LIKE 'position:2:%' AND amount = '-2'").all()).toEqual([{ orb_id: 2 }]);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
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

describe("6.9 (M2a): approving a position correction that names no coin", () => {
  test("on an orb holding more than one coin it is refused, naming the coins, and nothing moves", async () => {
    // reconciliation.mdx "What each case becomes": a disputed mission is disputed until the user decides. A proposal
    // that names no coin and is approved on the first position key would clear the dispute for whichever coin
    // sorts first and leave the disputed one standing. So it refuses, naming the coins.
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = (asset: string, amount: string, pair: string[]) =>
      JSON.stringify({ spot: { assets: pair, side: "buy", qty: { amount, asset, decimals: 18 }, type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson("erc20:eth", "1", ["erc20:eth", "erc20:usdc"])]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'done', 'user', 1)", [tradeJson("erc20:sol", "1", ["erc20:sol", "erc20:usdc"])]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:2", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    // The dispute is about SOL (the venue holds 0 of it); ETH sorts first in the position keys.
    const { raiseKill } = await import("../../src/trading/kills");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:sol, and the venue says 0" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we hold 1 of erc20:sol, and the venue says 0', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow(Refusal);
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow("erc20:eth and erc20:sol");
    expect(db.query("SELECT state FROM adjustments WHERE id = 1").get()).toEqual({ state: "proposed" });
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(1n);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'adjustment.posted'").get()).toEqual({ n: 0 });
  });
});

describe("6.9 (M2a): approving a position correction naming a coin this orb doesn't hold", () => {
  test("a proposal naming SOL held only on orb 2 is refused against an orb 1 dispute, and nothing moves", async () => {
    // A zero gap is only "resolved" if the named coin actually sits on the dispute's orb. Naming a coin held
    // elsewhere must refuse, or the adjustment posts with no correction and lifts the wrong orb's freeze.
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = (asset: string, amount: string, pair: string[]) =>
      JSON.stringify({ spot: { assets: pair, side: "buy", qty: { amount, asset, decimals: 18 }, type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson("erc20:eth", "1", ["erc20:eth", "erc20:usdc"])]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 2, 1, 1, 'trade', ?, 'a-sol', 'done', 'user', 1)", [tradeJson("erc20:sol", "1", ["erc20:sol", "erc20:usdc"])]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 2, entry: "fill:sol:2", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    // The orb-1 dispute is about ETH; a clerk proposes a correction naming SOL (held only on orb 2).
    const { raiseKill } = await import("../../src/trading/kills");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth, and the venue says 0" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we hold 1 of erc20:eth, and the venue says 0', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', 'erc20:sol', 9, '1', 'platform', 'the venue is right', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("1") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow(Refusal);
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow("erc20:sol");
    expect(db.query("SELECT state FROM adjustments WHERE id = 1").get()).toEqual({ state: "proposed" });
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'adjustment.posted'").get()).toEqual({ n: 0 });
  });
});

describe("6.9 (M2a redo #1): approving a coin that agrees can't clear a dispute about a coin that doesn't", () => {
  test("SOL on both orbs, ETH short on orb 1: approving SOL is refused, the kill still stands", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = (asset: string, amount: string, pair: string[]) =>
      JSON.stringify({ spot: { assets: pair, side: "buy", qty: { amount, asset, decimals: 18 }, type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson("erc20:eth", "1", ["erc20:eth", "erc20:usdc"])]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol-1', 1, 1, 1, 1, 'trade', ?, 'a-sol-1', 'done', 'user', 1)", [tradeJson("erc20:sol", "1", ["erc20:sol", "erc20:usdc"])]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol-2', 1, 2, 1, 1, 'trade', ?, 'a-sol-2', 'done', 'user', 1)", [tradeJson("erc20:sol", "1", ["erc20:sol", "erc20:usdc"])]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 3, entry: "fill:sol:2", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    // The orb-1 dispute is about ETH (venue holds 0, we hold 1). The venue agrees about SOL on orb 1 in full.
    const { raiseKill } = await import("../../src/trading/kills");
    const HOST = { kind: "host" } as const;
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth, and the venue says 0" }, HOST);
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we hold 1 of erc20:eth, and the venue says 0', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', 'erc20:sol', 9, '1', 'platform', 'the venue is right about SOL', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("1") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow(Refusal);
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow("erc20:eth");
    expect(db.query("SELECT state FROM adjustments WHERE id = 1").get()).toEqual({ state: "proposed" });
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'adjustment.posted'").get()).toEqual({ n: 0 });
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(true);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
  });
});

describe("6.9 (M2a redo #2): a correction that zeroes the last balance approves, closes and lifts in one commit", () => {
  test("the venue says 0 and we hold 1 on the only coin: approval posts, the mission closes, the kill lifts", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth, and the venue says 0" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we hold 1 of erc20:eth, and the venue says 0', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    const result = await approveAdjustment(db, sandboxes, 1);
    expect(result.state).toBe("posted");
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("closed");
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
  });
});

describe("6.9 (M2a redo #3): a correction may never raise a position on a trade that never succeeded", () => {
  test("only a failed entry and a zero-net history: the venue says 2, acceptance refuses, nothing moves", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: SOL("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'failed', 'user', 1)", [tradeJson]);
    // A zero-net history for SOL: 1 in, 1 out before the failed trade.
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:sol:in:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:out:1", legs: fillLegs({ missionId: 1, opens: false, qty: SOL("1"), moved: [SOL("-1")] }) });
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("2") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow("erc20:sol");
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    const { closableOf } = await import("../../src/trading/positions");
    expect(closableOf(db, 1, "erc20:sol", 1)).toBe(0n);
  });
});

describe("6.9 (M2a redo ii #1): a statement without positions mustn't zero anything", () => {
  test("the venue omits positions: approval refuses and nothing moves", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we hold 1 of erc20:eth', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], open_orders: [] }; // no positions field
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(db.query("SELECT state FROM adjustments WHERE id = 1").get()).toEqual({ state: "proposed" });
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(true);
  });
});

describe("6.9 (M2a redo ii #2): when the statement agrees in full, a coin-less proposal approves", () => {
  test("two coins held, venue agrees about both: the unnamed proposal posts and the kill lifts", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = (asset: string, amount: string) =>
      JSON.stringify({ spot: { assets: [asset, "erc20:usdc"], side: "buy", qty: { amount, asset, decimals: 18 }, type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson("erc20:eth", "1")]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'done', 'user', 1)", [tradeJson("erc20:sol", "1")]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "a disputed reading" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'a disputed reading', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    // Everything agrees: ETH 1, SOL 1 on the venue too. No coin needs naming.
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("1") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    const result = await approveAdjustment(db, sandboxes, 1);
    expect(result.state).toBe("posted");
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(1n);
  });
});

describe("6.9 (M2a redo iii #1): approving a fully settled orb's proposal settles it", () => {
  test("the disputed orb is already flat but the mission lives on another orb: approval posts and lifts", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    // The dispute stands on orb 1 but the orb-1 coin is long gone; the mission still lives on orb 2.
    const tradeJson = (amount: string) => JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH(amount), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson("1")]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we held 2 of erc20:eth on this orb" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1', 'position_disputed', 'open', 'we held 2 of erc20:eth on this orb', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    const result = await approveAdjustment(db, sandboxes, 1);
    expect(result.state).toBe("posted");
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(false);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(1n);
  });
});

describe("6.9 (M2a redo iii #2): an explained shortfall can close a disputed mission without rolling back the statement", () => {
  test("standing dispute, then the venue explains the exit and the books must follow", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const anon = () => ({ statementSaid() {}, instrument: async () => null }) as any;
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:eth:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    // A baseline so the statement is compared rather than absorbed as the first look, then the standing
    // dispute is raised after it (raised before, the agreeing baseline would lift it before the exit).
    await statementHeard(db, anon(), { id: 1, sector_id: 1 }, { as_of: 2, next: "3", balances: [ETH("1")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth" }, { kind: "host" });
    // The next statement says 0 and explains it: a liquidation line moved the same -1.
    const explained = { as_of: 3, next: "4", balances: [ETH("0")], lines: [{ id: "liq-1", kind: "liquidation", moved: [ETH("-1")] }], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 1, sector_id: 1 }, explained);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(false);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("closed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
  });
});

describe("6.9 (M2a redo iii #3): an entry that never left the host justifies no increase", () => {
  test("a sole requested entry: the venue says 2, acceptance refuses, nothing moves", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: SOL("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'requested', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:sol:in:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:out:1", legs: fillLegs({ missionId: 1, opens: false, qty: SOL("1"), moved: [SOL("-1")] }) });
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("2") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    const { closableOf } = await import("../../src/trading/positions");
    expect(closableOf(db, 1, "erc20:sol", 1)).toBe(0n);
  });
});

describe("6.9 M2b: disputes ride on their orb, not the mission's home", () => {
  const anon = () => ({ statementSaid() {}, instrument: async () => null }) as any;
  test("a mission with holdings on orb 2 but home orb 1: a matching orb-2 statement raises nothing false, a vanished one raises on orb 2", async () => {
    // Docs: reconciliation "Double entry" — position:<mission> = what one mission holds on this orb.
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    const baseline = { as_of: 2, next: "3", balances: [ETH("1")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 2, sector_id: 1 }, baseline);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed" || k.reason === "foreign_position")).toBe(false);
    const short = { as_of: 3, next: "4", balances: [ETH("0")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 2, sector_id: 1 }, short);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
    const journal = db.query("SELECT json_extract(content, '$.orb_id') AS orb_id FROM journal WHERE type = 'reconcile.disputed' AND mission_id = 1").get();
    expect(journal).toEqual({ orb_id: 2 });
  });

  test("a statement on orb 1 never lifts a dispute standing on orb 2", async () => {
    // Docs: kill-switch "Scope" — a kill is lifted only by its own condition.
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "we hold 1 of erc20:eth on orb 2" }, { kind: "host" });
    const clean = { as_of: 2, next: "3", balances: [], lines: [], positions: [], open_orders: [] };
    await statementHeard(db, anon(), { id: 1, sector_id: 1 }, clean);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
  });

  test("an old-style kill (no orb in the key) lifts on the home orb's statement, and an issue on it resolves", async () => {
    // Upgrade path: pre-6.9 kills stand as the home orb.
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const { syncIssues } = await import("../../src/reflex/adjustments");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-one', 1, 1, 1, 1, 'trade', ?, 'a-one', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 1 of erc20:eth" }, { kind: "host" });
    syncIssues(db, 1);
    expect(db.query("SELECT orb_id, key FROM issues WHERE state = 'open'").all()).toEqual([{ orb_id: 1, key: "position_disputed:mission-1" }]);
    const baseline = { as_of: 2, next: "3", balances: [ETH("1")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 1, sector_id: 1 }, baseline);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(false);
  });

  test("syncIssues opens a per-orb dispute's issue on the orb in its key", async () => {
    const { raiseKill } = await import("../../src/trading/kills");
    const { syncIssues } = await import("../../src/reflex/adjustments");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "we hold 1 of erc20:eth on orb 2" }, { kind: "host" });
    syncIssues(db, 1);
    expect(db.query("SELECT orb_id, key FROM issues WHERE state = 'open'").all()).toEqual([{ orb_id: 2, key: "position_disputed:mission-1:orb-2" }]);
  });

  test("acceptPosition with no orb arg accepts on the dispute's orb and corrects there", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    // The mission holds on orb 2; the venue says 0 there.
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "we hold 1 of erc20:eth on orb 2" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await acceptPosition(db, sandboxes, 1);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(0n);
  });

  test("a routed correction posts on the trade's orb when home orb differs", async () => {
    // The routing fixture must use home orb != trade orb: home 1, trade on orb 2.
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const baseline = { as_of: 2, next: "3", balances: [ETH("1")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 2, sector_id: 1 }, baseline);
    const short = { as_of: 3, next: "4", balances: [ETH("0")], lines: [{ id: "liq-1", kind: "liquidation", moved: [ETH("-1")] }], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    await statementHeard(db, anon(), { id: 2, sector_id: 1 }, short);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(0n);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
    expect(db.query("SELECT orb_id FROM postings WHERE account = 'position:1' AND entry LIKE 'position:1:%' AND amount = '-1'").all()).toEqual([{ orb_id: 2 }]);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
  });

  test("a legacy dispute plus an orb-2 dispute: unqualified acceptance refuses, orb-qualified clears only its own", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    // The mission's first action is on orb 1, so its home orb is 1; the legacy key stands for orb 1.
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-one', 1, 1, 1, 1, 'trade', ?, 'a-one', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    // Two disputes: the pre-6.9 home-orb key, and the new orb-2 key.
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "home orb dispute" }, { kind: "host" });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "orb 2 dispute" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(1n);
    await acceptPosition(db, sandboxes, 1, 2);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(true);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(0n);
  });

  test("an explicit orb_id with no standing dispute refuses before any fetch", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    let fetched = false;
    const sandboxes = { statementOf: async () => { fetched = true; return { as_of: 2, next: "3", balances: [], lines: [], positions: [], open_orders: [] }; } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 2)).rejects.toThrow(Refusal);
    expect(fetched).toBe(false);
  });

  test("a dispute that stops standing while the statement is fetched posts nothing", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill, liftKill } = await import("../../src/trading/kills");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "orb 2 dispute" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => { liftKill(db, 1, "position_disputed:mission-1:orb-2", "the condition is met", { kind: "host" }, "conditionMet"); return statement; } } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(1n);
  });
});

describe("6.9 M2b fix round 4", () => {
  test("a first dispute raised during the fetch is not cleared by the in-flight acceptance", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => {
      raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "a first dispute, raised mid-fetch" }, { kind: "host" });
      return statement;
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(1n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a long-lifted legacy dispute does not block a valid home-orb acceptance", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill, liftKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-one', 1, 1, 1, 1, 'trade', ?, 'a-one', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    // Legacy key raised and lifted long ago; only the per-orb home key stands.
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "old legacy dispute" }, { kind: "host" });
    liftKill(db, 1, "position_disputed:mission-1", "the condition is met", { kind: "host" }, "conditionMet");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "home orb dispute" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await acceptPosition(db, sandboxes, 1, 1);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
  });
});

describe("6.9 M2b fix round 5", () => {
  test("a newer statement already checked refuses and leaves books and kill unchanged", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // Books 5, venue 4: the dispute.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(10, "4"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const fetched = mk(10, "4");
    const sandboxes = { statementOf: async () => {
      // A newer statement says 2 while the fetch is in flight.
      await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(11, "2"));
      return fetched;
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });
});

describe("6.9 M2b fix round 7", () => {
  test("clock rollback: a newer statement applied during the fetch still refuses", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(10, "4"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const realNow = Date.now;
    const fetched = mk(10, "4");
    const sandboxes = { statementOf: async () => {
      Date.now = () => 1; // clock steps backward before the newer statement lands
      await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(11, "2"));
      Date.now = realNow;
      return fetched;
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("an older reply than the newest applied evidence refuses", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // venue 2 is applied first; the dispute's recorded evidence says 2.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(11, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // The venue then hands back an older snapshot saying 4.
    const sandboxes = { statementOf: async () => mk(10, "4") } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a statement applied during the approval's fetch keeps the adjustment proposed", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const line = { id: "l-1", kind: "buy", moved: [] };
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: as_of >= 10 ? [line] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(10, "4"));
    syncIssues(db, 1);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(10, "4") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    const sandboxes = { statementOf: async () => {
      // venue says 2 while the approval reads 4
      await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(11, "2"));
      return mk(10, "4");
    } } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    const adj = db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any;
    expect(adj.state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });
});

describe("6.9 M2b fix round 8", () => {
  const F = (as_of: number) => ({ as_of, next: String(as_of + 1), balances: [ETH("4")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("4") }], open_orders: [] }) as any;

  function setup() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    return db;
  }

  // Balances always match the books ([ETH("5")]) so a mid-fetch statement posts nothing: the only
  // difference between fetch and reply is the generation, never the posting sequence.
  const STABLE = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;

  test("same-as_of race: a statement applied during the acceptance fetch refuses even with equal as_of", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = STABLE;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "4"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const sandboxes = { statementOf: async () => {
      await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "4")); // same as_of, SAME venue: only the generation can refuse
      return mk(20, "4");
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("same-as_of race: a statement applied during the approval fetch keeps the adjustment proposed", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "4"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(20, "4") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    const sandboxes = { statementOf: async () => {
      await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "4")); // same-as_of, identical venue: gen alone
      return mk(20, "4");
    } } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("home-orb fallback with no dispute refuses a stale reply", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // Newest applied evidence agrees with books 5: no dispute is standing when acceptance starts.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(11, "5"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    // Item (5) requires the old statement had already been escorted into standing; instead a fetch of
    // an older snapshot still refuses from the watermark alone.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(10, "2")); // blocked as older
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    const sandboxes = { statementOf: async () => mk(10, "4") } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
  });

  test("a fill posted during the acceptance fetch refuses (books and kill untouched)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "3"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    const sandboxes = { statementOf: async () => {
      post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:late:1", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("1"), moved: [ETH("1")] }) });
      return mk(20, "3");
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a fill posted during the approval fetch keeps the adjustment proposed", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "3"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(20, "3") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    const sandboxes = { statementOf: async () => {
      post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:late:1", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("1"), moved: [ETH("1")] }) });
      return mk(20, "3");
    } } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("an older statement cannot lift a newer shortfall on orb 2", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 2, 1, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // venue 2 on orb 2 (not the home orb) -> dispute on orb 2
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(11, "2"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
    // an older statement saying 5 must not lift it (it would otherwise agree with books 5)
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(10, "5"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
  });

  test("an older statement cannot raise a false dispute on orb 2", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 2, 1, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // Newest statement agrees with orb-2 books 5 and raises nothing.
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(11, "5"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    // An older statement saying 2 against actual orb-2 holdings would raise a dispute without the age
    // gate (it disagrees with books 5); with the gate it is skipped and no freeze appears.
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(10, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
  });
  // An unsolicited fill: a journal fill row whose cause matches no action, with postings on the orb.
  // lastMoved must find it through the (sector_id, seq) postings join, not the cause->action join.
  const unsolicitedFill = async (db: Database, orbId: number) => {
    const { append } = await import("../../src/trading/journal");
    let seq = 0;
    db.transaction(() => {
      seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "external-venue", content: { action_id: "external-venue", mission_id: 1, assets: ["erc20:eth", "erc20:usdc"], trade: { spot: { assets: ["erc20:eth", "erc20:usdc"], side: "sell", qty: ETH("2"), type: "market" } }, qty: ETH("1"), price: "100", simulated: false } });
      post(db, { sectorId: 1, orbId, seq, entry: `unsolicited:external-venue:${seq}`, legs: fillLegs({ missionId: 1, opens: false, qty: ETH("1"), moved: [ETH("1")] }) });
    }).immediate();
    return seq;
  };

  test("a reply predating a settled unsolicited fill refuses in acceptance", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "3"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // unsolicited close fill after the dispute, before the fetch: books 5 -> 4 (visible_at = now)
    await unsolicitedFill(db, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    // reply as_of=30: 20 (dispute) < 30 < the fill's visible_at -> the fill guard, not the age guard, refuses
    const sandboxes = { statementOf: async () => mk(30, "3") } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a reply predating a settled unsolicited fill keeps the adjustment proposed", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(20, "3"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(20, "3") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    await unsolicitedFill(db, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    const sandboxes = { statementOf: async () => mk(30, "3") } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });


  test("a statement that goes stale while awaiting instrument metadata is skipped", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    // an unknown SOL action on orb 1 with a thread: makes the handler await instrument() after its
    // freshness checks; SOL is excluded from the comparison, ETH is not.
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: { amount: "2", asset: "erc20:sol", decimals: 18 }, type: "market" } });
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 't', '1', '{}', 'trusted', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 't', 'network', 'attached', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk', 1, 1, 1, 1, 'trade', ?, 'a-unk', 'unknown', 'user', 1)", [tradeJson]);
    const { raiseKill } = await import("../../src/trading/kills");
    const { fillLegs: FL, post: P } = await import("../../src/trading/books");
    P(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: FL({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 5, venue says 0" }, { kind: "host" });
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    let instrumented = 0;
    const sandboxes = { statementSaid() {}, instrument: async () => { instrumented++; P(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:two:1", legs: FL({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) }); return null; } } as any;
    // venue says 6: if applied after the fill (books 6), the dispute would lift. The fill during the
    // instrument wait must make it skip, leaving the kill standing and no posting from the statement.
    await statementHeard(db, sandboxes, { id: 1, sector_id: 1 } as any, mk(20, "6"));
    expect(instrumented).toBe(1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(6n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    expect((db.query("SELECT COUNT(*) AS n FROM postings WHERE orb_id = 1").get() as any).n).toBe(6);
  });

  test("a statement goes stale when only the unknown set changes (no postings) during instrument wait", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: { amount: "2", asset: "erc20:sol", decimals: 18 }, type: "market" } });
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 't', '1', '{}', 'trusted', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 't', 'network', 'attached', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk', 1, 1, 1, 1, 'trade', ?, 'a-unk', 'unknown', 'user', 1)", [tradeJson]);
    const { raiseKill } = await import("../../src/trading/kills");
    const { fillLegs: FL, post: P } = await import("../../src/trading/books");
    P(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: FL({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 5, venue says 0" }, { kind: "host" });
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    const seqBefore = (db.query("SELECT MAX(seq) AS s FROM postings WHERE orb_id = 1").get() as any).s;
    const sandboxes = { statementSaid() {}, instrument: async () => { db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk-2', 1, 1, 1, 1, 'trade', ?, 'a-unk-2', 'unknown', 'user', 1)", [tradeJson]); return null; } } as any;
    await statementHeard(db, sandboxes, { id: 1, sector_id: 1 } as any, mk(20, "5"));
    const seqAfter = (db.query("SELECT MAX(seq) AS s FROM postings WHERE orb_id = 1").get() as any).s;
    expect(seqAfter).toBe(seqBefore);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    expect((db.query("SELECT statement_next FROM orbs WHERE id = 1").get() as any).statement_next).toBe(null);
  });
  test("an unchanged unknown action lets other coins be judged", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: { amount: "2", asset: "erc20:sol", decimals: 18 }, type: "market" } });
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 't', '1', '{}', 'trusted', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 't', 'network', 'attached', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk', 1, 1, 1, 1, 'trade', ?, 'a-unk', 'unknown', 'user', 1)", [tradeJson]);
    const ETH_JSON = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-eth', 1, 1, 1, 1, 'trade', ?, 'a-eth', 'done', 'user', 1)", [ETH_JSON]);
    const { fillLegs: FL, post: P } = await import("../../src/trading/books");
    P(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: FL({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("2") }], open_orders: [] }) as any;
    const sandboxes = { statementSaid() {}, instrument: async () => null } as any;
    await statementHeard(db, sandboxes, { id: 1, sector_id: 1 } as any, mk(20, "2"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });

  test("the orb watermark advances after a successful acceptance; an older room statement does not re-raise", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(30, "4"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // accept at an UNRECORDED timestamp (35): the watermark must advance to 35 on acceptance.
    const sandboxes = { statementOf: async () => mk(35, "4") } as any;
    await acceptPosition(db, sandboxes, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    // a room statement at 32 (newer than the journal evidence 30!) saying 2 against books 4 would
    // raise a fresh dispute without the acceptance watermark advance; with it, 32 < 35 -> skipped.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(32, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("equal-as_of conflicting snapshots defer the decision until a strictly newer read", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(30, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // same as_of, now agreeing: applying it would lift; the tie is deferred.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(30, "5"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // strictly newer read: decided.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(31, "5"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("legacy dispute evidence (no orb_id) blocks an older room statement after restart", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { append: journalAppend } = await import("../../src/trading/journal");
    const { raiseKill: rk } = await import("../../src/trading/kills");
    const db = setup();
    rk(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, why: "we hold 5, venue says 2" }, { kind: "host" });
    journalAppend(db, { sector_id: 1, mission_id: 1, type: "reconcile.disputed", by: { kind: "host" }, cause: "1", content: { mission_id: 1, ours: "5", venue: "2", as_of: 10 } });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // older statement (9) agreeing with books 5 would lift the legacy dispute; the journal evidence
    // (10) as home orb 1 blocks it.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(9, "5"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1")).toBe(true);
  });

  test("a flat secondary lane lifts its kill on a fresh agreeing statement; the home lane stays live", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 2, 1, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // orb-2 venue says 0, books 5 -> dispute on orb 2
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(10, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
    // close out orb 2: books 0; venue 0 confirms it -> only the flat secondary kill lifts
    post(db, { sectorId: 1, orbId: 2, seq: 2, entry: "fill:two:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("5"), moved: [ETH("5")] }) });
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(11, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(1n);
  });
  test("restart floor: a newer dispute on another mission+coin of the same orb refuses acceptance (in-memory empty)", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { append: journalAppend } = await import("../../src/trading/journal");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, NULL, 'user', 'live', 'm-2', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    const SOL_JSON = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: { amount: "2", asset: "erc20:sol", decimals: 18 }, type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 1, 2, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [SOL_JSON]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    // journal evidence only: dispute on mission 2 (SOL) at as_of=30; in-memory map empty (restart)
    journalAppend(db, { sector_id: 1, mission_id: 2, type: "reconcile.disputed", by: { kind: "host" }, cause: "2", content: { mission_id: 2, orb_id: 1, ours: "5", venue: "2", as_of: 30 } });
    // acceptance for mission 1 (ETH) with an older reply (20) must refuse even though mission 1 has
    // no dispute of its own: the orb floor (30) governs.
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    const sandboxes = { statementOf: async () => mk(20, "4") } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
  });

  test("restart floor: approval for mission 1 refuses an older reply against mission 2's newer dispute", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { append: journalAppend } = await import("../../src/trading/journal");
    const { raiseKill } = await import("../../src/trading/kills");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, NULL, 'user', 'live', 'm-2', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    // Mission 2 holds a REAL SOL position on the same orb (different coin).
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:two:1", legs: fillLegs({ missionId: 2, opens: true, qty: SOL("3"), moved: [SOL("3")] }) });
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(qty)], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // Genuinely empty memory: this db never receives a statement, so the in-memory map is cold.
    // Evidence exists ONLY in the journal (restart fallback): mission 1's dispute at as_of=40, and
    // mission 2's newer dispute at 50 (different mission, different coin, same orb).
    journalAppend(db, { sector_id: 1, mission_id: 1, type: "reconcile.disputed", by: { kind: "host" }, cause: "1", content: { mission_id: 1, orb_id: 1, ours: "5", venue: "4", as_of: 40 } });
    journalAppend(db, { sector_id: 1, mission_id: 2, type: "reconcile.disputed", by: { kind: "host" }, cause: "2", content: { mission_id: 2, orb_id: 1, ours: "3", venue: "2", as_of: 50 } });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 5, venue says 4" }, { kind: "host" });
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "4") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    // approval against an as_of=42 reply (< 50 orb floor) refuses even though the gen is unchanged —
    // note 42 > 40, so without the orb floor this would pass the per-mission check.
    const sandboxes = { statementOf: async () => mk(42, "4") } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("equal-as_of conflicting user reply refuses in acceptance; identical replay proceeds", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // watermark fingerprint = venue 2 at as_of 40
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // conflicting equal-as_of reply (4) -> refuse
    await expect(acceptPosition(db, { statementOf: async () => mk(40, "4") } as any, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    // identical replay (2) proceeds
    await acceptPosition(db, { statementOf: async () => mk(40, "2") } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
  });

  test("equal-as_of conflicting room snapshot cannot reverse a user acceptance", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    // user accepts 4 at the same as_of... but acceptance needs a strictly newer reply to be accepted
    // now (conflict): fetching 4 at 40 refuses. Acceptance at 41 settles 4.
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    await acceptPosition(db, { statementOf: async () => mk(41, "4") } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    // room replays a CONFLICTING snapshot at the SAME as_of (41, venue 2 vs decisive 4): skipped
    // exactly at the watermark, not by the older-than-watermark gate.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(4n);
  });

  test("a flat secondary lane with an unknown coin defers until the action resolves", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 2, 1, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 't', '1', '{}', 'trusted', 1)");
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 2, 'h', 't', 'network', 'attached', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk', 1, 2, 1, 1, 'trade', ?, 'a-unk', 'unknown', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    post(db, { sectorId: 1, orbId: 2, seq: 2, entry: "fill:two:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("0")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // orb2 flat (0). an unknown ETH action blinds the coin: the flat-lane agreement is moot and the
    // kill stays standing even though the venue AGREES (0). Without the blind, the agreement alone would lift.
    const { raiseKill } = await import("../../src/trading/kills");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "we hold 5, venue says 0" }, { kind: "host" });
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(10, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
    // resolves: fresh agreeing statement (0) lifts it.
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'");
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(11, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
  });

  test("a final close's verified dispute cleanup lifts the kill and advances the cursor", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-2', 1, 2, 1, 1, 'trade', ?, 'a-2', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("0")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // dispute stands on orb 2: books 5, venue 0.
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(10, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(true);
    // books flat (5 -> 0) and the mission closes. Venue read at 11 still 0.
    post(db, { sectorId: 1, orbId: 2, seq: 2, entry: "fill:two:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("5"), moved: [ETH("5")] }) });
    db.run("UPDATE missions SET state = 'closed' WHERE id = 1");
    const before = (db.query("SELECT statement_next FROM orbs WHERE id = 2").get() as any).statement_next;
    await statementHeard(db, anon, { id: 2, sector_id: 1 } as any, mk(11, "0"));
    const after = (db.query("SELECT statement_next FROM orbs WHERE id = 2").get() as any).statement_next;
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-2")).toBe(false);
    expect(after).toBe("12");
    expect(before).toBe("11");
  });
  test("quote-asset swap at the same as_of is a different market, not a replay (acceptance)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    // watermark = ETH/USDC 2 at as_of 40; dispute stands.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // fetch replies USDT 2 at the same as_of: a different market pair, not a replay of the watermark.
    await expect(acceptPosition(db, { statementOf: async () => mk(40, "2", ["erc20:eth", "erc20:usdt"]) } as any, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("quote-asset swap at the same as_of is a different market, not a replay (approval)", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "4"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "4") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    // approve against a USDT 4 at the same as_of: a different market than the recorded USDC 4.
    const sandboxes = { statementOf: async () => mk(40, "4", ["erc20:eth", "erc20:usdt"]) } as any;
    await expect(approveAdjustment(db, sandboxes, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("quote-asset swap at the same as_of cannot re-raise a dispute the user just settled", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    // user settles at 41: USDC 2, books 2, kill lifts.
    await acceptPosition(db, { statementOf: async () => mk(41, "2") } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    const cursor = (db.query("SELECT statement_next FROM orbs WHERE id = 1").get() as any).statement_next;
    // room replays 41 with a USDT position instead: another market, cursor and kill unchanged.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "2", ["erc20:eth", "erc20:usdt"]));
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    expect((db.query("SELECT statement_next FROM orbs WHERE id = 1").get() as any).statement_next).toBe(cursor);
  });

  test("a flat dispute orb whose venue still says 2 does not approve after the mission closes", async () => {
    const { approveAdjustment } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    // Books flat: 5 in, 5 out on orb 1.
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:one:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("5"), moved: [ETH("5")] }) });
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
    // The dispute still stands (venue once said it held something), and the correction was proposed
    // before the mission closed.
    const { raiseKill } = await import("../../src/trading/kills");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 0, venue says 2" }, { kind: "host" });
    db.run("INSERT INTO issues (id, sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (1, 1, 1, 1, 'position_disputed:mission-1:orb-1', 'position_disputed', 'open', 'we hold 0, venue says 2', 'automatic actions freeze', 0, ?)", [now]);
    db.run("INSERT INTO adjustments (id, issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (1, 1, 1, 1, 'position', NULL, NULL, NULL, NULL, 'the venue is right', '[]', 'proposed', ?)", [now]);
    db.run("UPDATE missions SET state = 'closed' WHERE id = 1");
    // Fresh venue reading: it says 2, the books say 0. Approval must refuse, nothing moves.
    const statement = { as_of: 2, next: "3", balances: [ETH("0")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("2") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(approveAdjustment(db, sandboxes, 1)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = 1").get() as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });
  test("assets in a different order are a different market snapshot, not a replay (acceptance)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
    // USDC/ETH (assets reversed): sameAssets is ordered JSON, so stated() reads it as a different
    // market. It must not be treated as an identical replay of the ETH/USDC watermark.
    await expect(acceptPosition(db, { statementOf: async () => mk(40, "2", ["erc20:usdc", "erc20:eth"]) } as any, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("assets in a different order are a different market snapshot, not a replay (approval)", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "4"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "4") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    await expect(approveAdjustment(db, { statementOf: async () => mk(40, "4", ["erc20:usdc", "erc20:eth"]) } as any, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a reversed-list replay cannot re-raise a settled dispute (room)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string, assets = ["erc20:eth", "erc20:usdc"]) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets, side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    await acceptPosition(db, { statementOf: async () => mk(41, "2") } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    const cursor = (db.query("SELECT statement_next FROM orbs WHERE id = 1").get() as any).statement_next;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "2", ["erc20:usdc", "erc20:eth"]));
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(false);
    expect((db.query("SELECT statement_next FROM orbs WHERE id = 1").get() as any).statement_next).toBe(cursor);
  });

  test("an upward gap on the selected coin sends the adjustment stale, even beside another gapping coin", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, eth: string, sol: string) =>
      ({ as_of, next: String(as_of + 1), balances: [ETH(eth)], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(eth) }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL(sol) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "4", "0"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "4", "0") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    // SOL closes to zero in the books with a historical zero-net key; the venue insists 2.
    const SOL_TRADE = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: SOL("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'done', 'user', 1)", [SOL_TRADE]);
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:0:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 3, entry: "fill:sol:0:2", legs: fillLegs({ missionId: 1, opens: false, qty: SOL("1"), moved: [SOL("1")] }) });
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    // Approve: ETH book 5 venue 6 (upward on the selected coin — the proposal must go stale), SOL book 0 venue 2.
    await expect(approveAdjustment(db, { statementOf: async () => mk(42, "6", "2") } as any, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("stale");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.reason === "position_disputed")).toBe(true);
  });

  test("a zero-net coin disagreeing on the orb keeps the dispute standing (room)", async () => {
    const { raiseKill } = await import("../../src/trading/kills");
    const db = setup();
    // Orb 1: ETH holds 5 open; SOL opened and closed (zero-net history, still a held key).
    const SOL_TRADE = JSON.stringify({ spot: { assets: ["erc20:sol", "erc20:usdc"], side: "buy", qty: SOL("1"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-sol', 1, 1, 1, 1, 'trade', ?, 'a-sol', 'done', 'user', 1)", [SOL_TRADE]);
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:sol:1", legs: fillLegs({ missionId: 1, opens: true, qty: SOL("1"), moved: [SOL("1")] }) });
    post(db, { sectorId: 1, orbId: 1, seq: 3, entry: "fill:sol:2", legs: fillLegs({ missionId: 1, opens: false, qty: SOL("1"), moved: [SOL("1")] }) });
    expect(positionOf(db, 1, "erc20:sol", 1)).toBe(0n);
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 5, venue says less" }, { kind: "host" });
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("5") }, { assets: ["erc20:sol", "erc20:usdc"], side: "long", qty: SOL("2") }], open_orders: [] }) as any;
    // ETH agrees 5 == 5. SOL books 0 but the venue insists 2: the dispute must not lift.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(10));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });
});

describe("6.9 M2b fix round 3", () => {
  test("a dispute lifted and re-raised during the fetch is not cleared by the in-flight acceptance", async () => {
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill, liftKill } = await import("../../src/trading/kills");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-two', 1, 2, 1, 1, 'trade', ?, 'a-two', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:two:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "old dispute" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("0") }], open_orders: [] };
    const sandboxes = { statementOf: async () => {
      liftKill(db, 1, "position_disputed:mission-1:orb-2", "the condition is met", { kind: "host" }, "conditionMet");
      raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-2", why: "replacement dispute" }, { kind: "host" });
      return statement;
    } } as any;
    await expect(acceptPosition(db, sandboxes, 1, 2)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 2)).toBe(1n);
    expect(standingKills(db, 1).some((k) => k.why === "replacement dispute")).toBe(true);
  });
});

describe("6.9 M2b fix round 13", () => {
  const ETH = (a: string) => ({ amount: a, asset: "erc20:eth", decimals: 18 });
  const SOL = (a: string) => ({ amount: a, asset: "erc20:sol", decimals: 18 });
  const TRADE = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
  function setup() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [TRADE]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    return db;
  }
  const mkRow = (qty: string) => ({ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) });
  const mkTwo = (as_of: number, rows: any[]) =>
    ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: as_of >= 20 ? [{ id: "l-1", kind: "buy", moved: [] }] : [], positions: rows, open_orders: [] }) as any;

  test("a conflicting room statement at the same as_of cannot settle the dispute (acceptance)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const wb = { statementOf: async () => mkTwo(40, [mkRow("0")]) } as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkTwo(40, [mkRow("2")]));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // The room applies a conflicting same-as_of statement (2 then 0). The tie guard keeps the freeze,
    // but the recorded evidence must not let a 0@40 acceptance settle with the deferred figures.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkTwo(40, [mkRow("0")]));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    await expect(acceptPosition(db, wb, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // A strictly newer statement resumes: accept at 41.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkTwo(41, [mkRow("2")]));
    await acceptPosition(db, { statementOf: async () => mkTwo(41, [mkRow("2")]) } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });

  test("a conflicting room statement at the same as_of cannot settle the dispute (approval)", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, qty: string) => mkTwo(as_of, [mkRow(qty)]);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "2") } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    await expect(approveAdjustment(db, { statementOf: async () => mk(40, "0") } as any, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // resumes at 41
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "2"));
    await approveAdjustment(db, { statementOf: async () => mk(41, "2") } as any, proposed.adjustment_id);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });

  test("duplicate position rows in a different order are a different snapshot (acceptance)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    // stated() reads the FIRST matching row: [2, 0] says 2, [0, 2] says 0.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkTwo(40, [mkRow("2"), mkRow("0")]));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    await expect(acceptPosition(db, { statementOf: async () => mkTwo(40, [mkRow("0"), mkRow("2")]) } as any, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // An identical replay (same order) is still allowed.
    await acceptPosition(db, { statementOf: async () => mkTwo(40, [mkRow("2"), mkRow("0")]) } as any, 1, 1);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(2n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });

  test("duplicate position rows in a different order are a different snapshot (approval)", async () => {
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, rows: string[]) => mkTwo(as_of, rows.map(mkRow));
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, ["2", "0"]));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, ["2", "0"]) } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    await expect(approveAdjustment(db, { statementOf: async () => mk(40, ["0", "2"]) } as any, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });
});

describe("6.9 M2b fix round 14", () => {
  const F = (as_of: number) => ({ as_of, next: String(as_of + 1), balances: [ETH("4")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("4") }], open_orders: [] }) as any;

  function setup() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    return db;
  }

  const mk = (as_of: number, qty: string, lines: any[] = []) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines, positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;

  test("a contradicted timestamp cannot settle through an explained shortfall (room)", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    // Books 5 vs venue 2: dispute stands. Then the same timestamp contradicts itself (0) AND explains the
    // shortfall with a liquidation line: the correction must NOT post; neither reading settles anything.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0", [{ id: "liq-1", kind: "liquidation", moved: [ETH("-5")] }]));
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // The contradiction waits for a strictly newer statement: 0@41 with a fresh liquidation line settles.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "0", [{ id: "liq-2", kind: "liquidation", moved: [ETH("-5")] }]));
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("closed");
  });

  test("the first-fingerprint retry still refuses while the instant is contradicted (acceptance)", async () => {
    const { acceptPosition, statementHeard } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2")); // first fingerprint
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0")); // contradicted
    // The retry matches the FIRST fingerprint exactly: the fingerprint rule alone would pass it.
    const sandboxes = { statementOf: async () => mk(40, "2") } as any;
    await expect(acceptPosition(db, sandboxes, 1, 1)).rejects.toThrow(Refusal);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });

  test("the first-fingerprint retry still refuses while the instant is contradicted (approval)", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const { approveAdjustment, proposePosition, syncIssues } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0"));
    syncIssues(db, 1);
    const issue = db.query("SELECT * FROM issues WHERE kind = 'position_disputed'").get() as any;
    const proposed = await proposePosition(db, { sandboxes: { statementOf: async () => mk(40, "2", [{ id: "l-1", kind: "buy", moved: [] }]) } as any }, issue.id, { explanation: "the venue is right", cites: ["l-1"] });
    if ("refused" in proposed) throw new Error(proposed.refused);
    await expect(approveAdjustment(db, { statementOf: async () => mk(40, "2") } as any, proposed.adjustment_id)).rejects.toThrow(Refusal);
    expect((db.query("SELECT state FROM adjustments WHERE id = ?").get(proposed.adjustment_id) as any).state).toBe("proposed");
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });

  test("balances fingerprint the same in either order, even for Unicode-tie asset IDs", async () => {
    const { fingerprintOf } = await import("../../src/reflex/reconcile");
    const a = { as_of: 1, next: "2", balances: [{ asset: "demo:\u00e9", amount: "1" }, { asset: "demo:e\u0301", amount: "1" }], lines: [], positions: [], open_orders: [] } as any;
    const b = { as_of: 1, next: "2", balances: [{ asset: "demo:e\u0301", amount: "1" }, { asset: "demo:\u00e9", amount: "1" }], lines: [], positions: [], open_orders: [] } as any;
    expect(fingerprintOf(b)).toBe(fingerprintOf(a));
  });
});

describe("6.9 M2b fix round 15", () => {
  const F = (as_of: number) => ({ as_of, next: String(as_of + 1), balances: [ETH("4")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("4") }], open_orders: [] }) as any;

  function setup() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    return db;
  }

  const mk = (as_of: number, qty: string, lines: any[] = []) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines, positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;

  test("an already-contradicted instant cannot settle through a first-fingerprint replay (room)", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0")); // first fingerprint 0, dispute raised
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2")); // contradicted: instance 40 is marked
    // Replay the FIRST fingerprint, exactly, but now with a liquidation line that explains the shortfall:
    // the marker, not the fingerprint, must block the settlement.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0", [{ id: "liq-1", kind: "liquidation", moved: [ETH("-5")] }]));
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n);
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("live");
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
  });

  test("a contradictory snapshot cannot lift an older flat-lane dispute (room)", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    // Raise at 39 while booked 5 vs venue 2 (journal row at 39).
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(39, "2"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // Flatten the booked lane; the kill (and its 39 journal) outlives the new out-of-balance holds.
    post(db, { sectorId: 1, orbId: 1, seq: 2, entry: "fill:one:2", legs: fillLegs({ missionId: 1, opens: false, qty: ETH("5"), moved: [ETH("5")] }) });
    // Contradictory pair at 40: 2 then 0. The 0 agrees (both flat); only the contradiction must hold the freeze.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "2"));
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // An agreeing newer statement lifts.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "0"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });
});

describe("6.9 M2b fix round 16", () => {
  const F = (as_of: number) => ({ as_of, next: String(as_of + 1), balances: [ETH("4")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("4") }], open_orders: [] }) as any;
  const M = (as_of: number, amount: string) => ({ as_of, next: String(as_of + 1), balances: [ETH(amount)], lines: [], positions: [], open_orders: [] }) as any;

  function setup() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'c-o2', 'paper-net', 'Other', 'connected', ?)", [now]);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, NULL, 'user', 'live', 'm-1', 'h', 1)");
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-1', 1, 1, 1, 1, 'trade', ?, 'a-1', 'done', 'user', 1)", [tradeJson]);
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a-unk', 1, 1, 1, 1, 'trade', ?, 'a-unk', 'unknown', 'user', 1)", [tradeJson]);
    post(db, { sectorId: 1, orbId: 1, seq: 1, entry: "fill:one:1", legs: fillLegs({ missionId: 1, opens: true, qty: ETH("5"), moved: [ETH("5")] }) });
    return db;
  }

  const mk = (as_of: number, qty: string) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;

  test("a contradictory balance snapshot cannot lift unexplained money (room)", async () => {
    const { statementHeard, suspenseOf } = await import("../../src/reflex/reconcile");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // unblind the coin: balances are judged below
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // opening baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // 10 in suspense, reduce kill
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // contradicted at 40: neither reading settles
    expect(suspenseOf(db, 1).length).toBeGreaterThan(0);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // agreeing newer: lifts
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });

  test("a contradictory snapshot cannot lift a holders-loop dispute (room)", async () => {
    const { statementHeard } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const { raiseKill } = await import("../../src/trading/kills");
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 5 of erc20:eth, and the venue says 2" }, { kind: "host" });
    // Record the 40 fingerprint with the coin blinded (no dispute journal at 40).
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "3"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'");
    // Contradict 40: venue now agrees (5 vs book 5). Only the holders-loop contradicted gate may hold the freeze.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40, "5"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    // A strictly newer, agreeing statement lifts.
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41, "5"));
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });

  test("a fresh discrepancy at a contradicted instant freezes without posting suspense (room)", async () => {
    const { statementHeard, suspenseOf } = await import("../../src/reflex/reconcile");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // balance sees the coin
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // opening baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // agrees; records 40 fingerprint
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // fresh discrepancy, contradicted instant
    expect(suspenseOf(db, 1)).toEqual([]);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // agreeing newer statement lifts
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });
  test("accept_balances refuses while the instant is contradicted (room)", async () => {
    const { statementHeard, acceptBalances, evidenceAt } = await import("../../src/reflex/reconcile");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // unblind the coin
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // agrees; records 40
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // contradicts
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    expect(() => acceptBalances(db, { id: 1, sector_id: 1 })).toThrow(Refusal);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // newer agrees and clears
    expect(evidenceAt(db, 1).conflictAt).toBeNull();
    expect(() => acceptBalances(db, { id: 1, sector_id: 1 })).not.toThrow();
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });

  test("clearDust skips suspense while the instant is contradicted (room)", async () => {
    const { statementHeard, suspenseOf, evidenceAt } = await import("../../src/reflex/reconcile");
    const { clearDust } = await import("../../src/reflex/adjustments");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // unblind the coin
    db.run("UPDATE sectors SET policy = ? WHERE id = 1", [JSON.stringify({ dust_usd: "100000000" })]);
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const valuation = { value: async () => ({ usd: { amount: 0n } }) } as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // suspense and kill
    expect(suspenseOf(db, 1).length).toBeGreaterThan(0);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // contradicts
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    await clearDust(db, valuation, { id: 1, sector_id: 1 });
    expect(suspenseOf(db, 1).length).toBeGreaterThan(0);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // newer agrees; lifts
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });
  test("an in-flight clearDust cannot post while the instant is contradicted (room)", async () => {
    const { statementHeard, suspenseOf, evidenceAt } = await import("../../src/reflex/reconcile");
    const { clearDust } = await import("../../src/reflex/adjustments");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // unblind the coin
    db.run("UPDATE sectors SET policy = ? WHERE id = 1", [JSON.stringify({ dust_usd: "100000000" })]);
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    let resolveVal: ((v: unknown) => void) | null = null;
    const valuation = { value: () => new Promise((resolve) => { resolveVal = resolve; }) } as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // suspense and kill
    const p = clearDust(db, valuation, { id: 1, sector_id: 1 }); // valuation now in flight
    const seen = [...suspenseOf(db, 1)]; // amount-identity still true at contradiction time
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // contradicts while dust is in flight
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    resolveVal!({ usd: { amount: 0n }, as_of: 40, source: "test", closed: false });
    await p;
    expect(suspenseOf(db, 1).length).toBe(seen.length); // no reconcile.dust posting happened
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // agrees; lifts
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });

  test("balance adjustments cannot post while the instant is contradicted (auto + manual) (room)", async () => {
    const { statementHeard, suspenseOf, evidenceAt } = await import("../../src/reflex/reconcile");
    const { proposeBalance, approveAdjustment, syncIssues, issuesList } = await import("../../src/reflex/adjustments");
    const { Refusal } = await import("../../src/tradespace/errors");
    const db = setup();
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // unblind the coin
    db.run("UPDATE sectors SET policy = ? WHERE id = 1", [JSON.stringify({ dust_usd: "100000000", auto_approve_usd: "100000000" })]);
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const statement = { balances: [], positions: [], open_orders: [], lines: [{ id: "f1", kind: "funding", moved: [{ asset: "erc20:eth", amount: "10", decimals: 18 }] }], as_of: 40 };
    const deps = { sandboxes: { statementOf: async () => statement }, valuation: { value: async () => ({ usd: { amount: 0n }, as_of: 40, source: "test", closed: false }) } } as any;
    const proposal = { asset: "erc20:eth", amount: "10", account: "platform", explanation: "funding covers", cites: ["f1"] } as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(39, "100")); // baseline
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "90")); // suspense and kill
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(40, "100")); // contradicts
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    syncIssues(db, 1);
    const issue = issuesList(db, { state: "open" }).find((i) => i.kind === "unexplained_money");
    expect(issue).toBeDefined();
    // AUTO path: small + platform-cited → postBalance → 409 Refusal, no post or lift.
    let autoErr: unknown = null;
    try { await proposeBalance(db, deps, issue!.id, proposal); } catch (e) { autoErr = e; }
    expect(autoErr).toBeInstanceOf(Refusal);
    expect((autoErr as InstanceType<typeof Refusal>).status).toBe(409);
    expect(suspenseOf(db, 1).length).toBeGreaterThan(0);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    // Disable auto-approval: the proposal lands as proposed...
    db.run("UPDATE sectors SET policy = ? WHERE id = 1", [JSON.stringify({ dust_usd: "100000000" })]);
    const ans = await proposeBalance(db, deps, issue!.id, proposal) as any;
    expect(ans.posted).toBe(false);
    // ...but manual approval still refuses 409 while contradicted.
    let manualErr: unknown = null;
    try { await approveAdjustment(db, deps.sandboxes, ans.adjustment_id); } catch (e) { manualErr = e; }
    expect(manualErr).toBeInstanceOf(Refusal);
    expect((manualErr as InstanceType<typeof Refusal>).status).toBe(409);
    expect(suspenseOf(db, 1).length).toBeGreaterThan(0);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, M(41, "100")); // newer agrees; clears contradiction
    expect(evidenceAt(db, 1).conflictAt).toBeNull();
    // The newer statement resolved the recorded 10 via its own diff; suspense empties and the kill lifts.
    expect(suspenseOf(db, 1)).toEqual([]);
    expect(standingKills(db, 1).some((k) => k.id === "unexplained_money:orb-1")).toBe(false);
  });

  test("a contradicted statement does not consume an explanation line (room)", async () => {
    const { statementHeard, evidenceAt } = await import("../../src/reflex/reconcile");
    const { positionOf } = await import("../../src/trading/positions");
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const db = setup();
    const liq = [{ id: "liq-1", kind: "liquidation", moved: [{ asset: "erc20:eth", amount: "-5", decimals: 18 }] }];
    const mkL = (as_of: number, qty: string, lines: any[] = []) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines, positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH(qty) }], open_orders: [] }) as any;
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkL(39, "5"));
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkL(40, "5"));
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // positions are read from this point
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkL(40, "0", liq)); // contradicts; blocks correction post
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(5n); // not corrected away
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mkL(41, "0", liq)); // strictly newer; line still available and explains
    expect(positionOf(db, 1, "erc20:eth", 1)).toBe(0n);
    expect(standingKills(db, 1).some((k) => k.id === "position_disputed:mission-1:orb-1")).toBe(false);
  });
  test("a contradicted statement cannot lift a foreign position (room)", async () => {
    const { statementHeard, evidenceAt } = await import("../../src/reflex/reconcile");
    const db = setup();
    const anon = ({ statementSaid() {}, instrument: async () => null }) as any;
    const mk = (as_of: number, positions: any[] = []) => ({ as_of, next: String(as_of + 1), balances: [ETH("5")], lines: [], positions, open_orders: [] }) as any;
    const solo = (as_of: number) => mk(as_of, [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("7") }]);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(39)); // opening baseline, no position
    db.run("UPDATE actions SET state = 'done' WHERE id = 'a-unk'"); // foreign positions are read from now on
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, solo(40)); // venue holds more than the booked position
    expect(standingKills(db, 1).some((k) => k.id === "foreign_position:orb-1:[\"erc20:eth\",\"erc20:usdc\"]")).toBe(true);
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(40)); // empty at the same instant contradicts
    expect(evidenceAt(db, 1).conflictAt).toBe(40);
    expect(standingKills(db, 1).some((k) => k.id === "foreign_position:orb-1:[\"erc20:eth\",\"erc20:usdc\"]")).toBe(true); // both readings are disputed
    await statementHeard(db, anon, { id: 1, sector_id: 1 } as any, mk(41)); // strictly newer absence lifts
    expect(standingKills(db, 1).some((k) => k.id === "foreign_position:orb-1:[\"erc20:eth\",\"erc20:usdc\"]")).toBe(false);
  });
});

describe("accepting a shared position (build plan 6.9, found in M2b's review 3)", () => {
  test("two missions, 1 ETH each, the venue says 1 ETH: accepting one on its own is refused until the split is agreed", async () => {
    // Docs: reconciliation "disputed until the user decides". Clearing each mission's dispute on its
    // own would leave the books at 2 ETH against the venue's 1.
    const { acceptPosition } = await import("../../src/reflex/reconcile");
    const { raiseKill } = await import("../../src/trading/kills");
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    const tradeJson = JSON.stringify({ spot: { assets: ["erc20:eth", "erc20:usdc"], side: "buy", qty: ETH("2"), type: "market" } });
    for (const [mission, entry] of [[1, "fill:one:1"], [2, "fill:two:1"]] as const) {
      db.run("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, NULL, 'user', 'live', ?, 'h', 1)", [mission, `m-${mission}`]);
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, 'done', 'user', 1)", [`a-${mission}`, mission, tradeJson, `a-${mission}`]);
      post(db, { sectorId: 1, orbId: 1, seq: 1, entry, legs: fillLegs({ missionId: mission, opens: true, qty: ETH("1"), moved: [ETH("1")] }) });
    }
    raiseKill(db, 1, { reason: "position_disputed", scope: { kind: "mission", id: 1 }, detail: "orb-1", why: "we hold 1 of erc20:eth on orb 1" }, { kind: "host" });
    const statement = { as_of: 2, next: "3", balances: [ETH("1")], lines: [], positions: [{ assets: ["erc20:eth", "erc20:usdc"], side: "long", qty: ETH("1") }], open_orders: [] };
    const sandboxes = { statementOf: async () => statement } as any;
    await expect(acceptPosition(db, sandboxes, 1)).rejects.toThrow(/missions 1 and 2/);
  });
});
