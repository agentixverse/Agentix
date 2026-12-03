// H-S1: GET /missions/:id figures — avg_entry, realized_usd, unrealized_usd,
// fees_usd from the same functions the mission list rows use (mission-list.ts).
// A mission with one filled buy and a fee shows the right four; a mission with
// no fills shows nulls (the list rows do the same); an unpriced coin leaves
// the USD figures null, never 0.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Money } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { append } from "../../src/trading/journal";
import { missionFigures, missionLastPrices, missionsOfSector } from "../../src/trading/mission-list";
import { NoValue, type Valuation } from "../../src/trading/valuation";

const BASE = "paper:eth";
const QUOTE = "paper:usdc";
const ETH = { amount: "10000", asset: BASE, decimals: 4 }; // 1.0 ETH
const FEE = { amount: "2000000", asset: QUOTE, decimals: 6 }; // 2 USDC
const PRICES = new Map<string, number>([
  [BASE, 2000],
  [QUOTE, 1],
]);

function valuation(): Valuation {
  return {
    value: async (m: Money) => {
      const p = PRICES.get(m.asset);
      if (p === undefined) throw new NoValue(`no price for ${m.asset}`);
      const usd = (m.amount * BigInt(p) * 10n ** 8n) / 10n ** BigInt(m.decimals);
      return { usd: Money.of(usd, "fiat:usd", 8), as_of: 1, source: "test", closed: false };
    },
  } as unknown as Valuation;
}

function world(state: string) {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = OFF;");
  migrate(db);
  db.query(
    "INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)",
  ).run();
  db.query(
    "INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)",
  ).run();
  db.query(
    "INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', ?, 'm1', 'h', 1)",
  ).run(state);
  const trade = { spot: { assets: [BASE, QUOTE], side: "buy", type: "market", qty: ETH } };
  db.query(
    "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('act1', 1, 1, 1, 1, 'trade', ?, 'act1', 'done', 'user', 1)",
  ).run(JSON.stringify(trade));
  return { db, trade };
}

describe("missionFigures (H-S1)", () => {
  test("one filled buy and a fee shows the right four", async () => {
    const { db, trade } = world("live");
    append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "fill",
      by: { kind: "thread" },
      cause: "act1",
      content: {
        action_id: "act1",
        mission_id: 1,
        assets: [BASE, QUOTE],
        trade,
        qty: ETH,
        price: "2000",
        fee: FEE,
        moved: [ETH, { amount: "-2002000000", asset: QUOTE, decimals: 6 }],
        simulated: false,
      },
    });
    const v = valuation();
    const figures = await missionFigures(db, { id: 1, sector_id: 1, state: "live" }, v);
    expect(figures.avg_entry).toBe("2000");
    // Net moved priced: 1 ETH ($2000) less 2002 USDC = -$2 (the fee).
    expect(figures.unrealized_usd).toEqual({ amount: "-200000000", asset: "fiat:usd", decimals: 8 });
    // Holding, not closed: the list rows leave realized null too.
    expect(figures.realized_usd).toBeNull();
    expect(figures.fees_usd).toEqual({ amount: "200000000", asset: "fiat:usd", decimals: 8 });
    // The same values the list rows carry: one copy, not two.
    const row = (await missionsOfSector(db, 1, v)).find((r) => r.id === 1)!;
    expect(figures.unrealized_usd).toEqual(row.unrealized_usd);
    expect(figures.realized_usd).toEqual(row.realized_usd);
  });

  test("no fills shows nulls, like the list rows", async () => {
    const { db } = world("exploring");
    const v = valuation();
    const figures = await missionFigures(db, { id: 1, sector_id: 1, state: "exploring" }, v);
    expect(figures).toEqual({ avg_entry: null, unrealized_usd: null, realized_usd: null, fees_usd: null });
    const row = (await missionsOfSector(db, 1, v)).find((r) => r.id === 1)!;
    expect(row.unrealized_usd).toBeNull();
    expect(row.realized_usd).toBeNull();
  });

  test("an unpriced coin leaves USD figures null, never 0, but the fill price still says", async () => {
    const { db, trade } = world("live");
    const NOPE = { amount: "500", asset: "paper:nope", decimals: 0 };
    append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "fill",
      by: { kind: "thread" },
      cause: "act1",
      content: {
        action_id: "act1",
        mission_id: 1,
        assets: [BASE, QUOTE],
        trade,
        qty: ETH,
        price: "2000",
        fee: NOPE,
        moved: [ETH, NOPE],
        simulated: false,
      },
    });
    const figures = await missionFigures(db, { id: 1, sector_id: 1, state: "live" }, valuation());
    expect(figures.avg_entry).toBe("2000");
    expect(figures.unrealized_usd).toBeNull();
    expect(figures.fees_usd).toBeNull();
  });

  test("two fills weight to 103 exactly, no float noise", async () => {
    const { db, trade } = world("live");
    const one = { amount: "10000", asset: BASE, decimals: 4 }; // 1.0 ETH
    const three = { amount: "30000", asset: BASE, decimals: 4 }; // 3.0 ETH
    append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "fill",
      by: { kind: "thread" },
      cause: "act1",
      content: {
        action_id: "act1",
        mission_id: 1,
        assets: [BASE, QUOTE],
        trade,
        qty: one,
        price: "100",
        moved: [one, { amount: "-100000000", asset: QUOTE, decimals: 6 }],
        simulated: false,
      },
    });
    append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "fill",
      by: { kind: "thread" },
      cause: "act1",
      content: {
        action_id: "act1",
        mission_id: 1,
        assets: [BASE, QUOTE],
        trade,
        qty: three,
        price: "104",
        moved: [three, { amount: "-312000000", asset: QUOTE, decimals: 6 }],
        simulated: false,
      },
    });
    const figures = await missionFigures(db, { id: 1, sector_id: 1, state: "live" }, valuation());
    // (1.0*100 + 3.0*104) / 4.0 = 103 exactly: BigInt, so no 103.00000000000001.
    expect(figures.avg_entry).toBe("103");
  });

  test("a closed mission's realized is priced, unrealized stays null", async () => {
    const { db } = world("closed");
    append(db, {
      sector_id: 1,
      mission_id: 1,
      type: "mission.closed",
      by: { kind: "host" },
      content: { realized: [{ amount: "10000", asset: BASE, decimals: 4 }, { amount: "10000000", asset: QUOTE, decimals: 6 }], by: "user" },
    });
    const v = valuation();
    const figures = await missionFigures(db, { id: 1, sector_id: 1, state: "closed" }, v);
    // 1 ETH ($2000) + 10 USDC = $2010.
    expect(figures.realized_usd).toEqual({ amount: "201000000000", asset: "fiat:usd", decimals: 8 });
    expect(figures.unrealized_usd).toBeNull();
    expect(figures.avg_entry).toBeNull();
    expect(figures.fees_usd).toBeNull();
    // The same value the list rows carry: one copy, not two.
    const row = (await missionsOfSector(db, 1, v)).find((r) => r.id === 1)!;
    expect(figures.realized_usd).toEqual(row.realized_usd);
  });
});

function quoteValuation(): Valuation {
  return {
    quoteOf: async (asset: string) => {
      const p = PRICES.get(asset);
      if (p === undefined) throw new NoValue(`no price for ${asset}`);
      return { quote: { bid: String(p - 1), ask: String(p + 1), as_of: 1, closed: false }, source: "test" };
    },
  } as unknown as Valuation;
}

describe("missionLastPrices (H-S2b)", () => {
  test("each asset gets its midpoint via the same valuation quote", async () => {
    const { db } = world("live");
    const prices = await missionLastPrices(db, { sector_id: 1 }, [BASE, QUOTE], quoteValuation());
    expect(prices).toEqual({ [BASE]: "2000", [QUOTE]: "1" });
  });

  test("an unpriced asset is null, the priced one still says", async () => {
    const { db } = world("live");
    const prices = await missionLastPrices(db, { sector_id: 1 }, [BASE, "paper:nope"], quoteValuation());
    expect(prices[BASE]).toBe("2000");
    expect(prices["paper:nope"]).toBeNull();
  });
});
