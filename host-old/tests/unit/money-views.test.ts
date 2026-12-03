// Build plan 8.1a: money views and the dashboard's figures.
// A holding with no price is named in coverage.unpriced and adds nothing to usd;
// a view's as_of is the oldest price it used; a paper orb lists its five cant_show
// items; a win rate over one win and one break-even counts 1 win, 0 losses and
// 1 break-even; every figure validates against its schema.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { post } from "../../src/trading/books";
import { createMoneyViews, INFLATION, CAN_SHOW } from "../../src/trading/figures";
import { MoneyView } from "@agentix/spec";

const NOW = 1_800_000_000_000;

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
  const prices = new Map<string, number>();
  // A two-sided quote, as the price source gives it; `prices` is one with bid and ask the same.
  const quotes = new Map<string, { bid: string | null; ask: string | null }>();
  const views = createMoneyViews({
    db,
    price: async (asset) => {
      const q = quotes.get(asset);
      if (q) return { ...q, as_of: NOW };
      const p = prices.get(asset);
      return p === undefined ? null : { bid: String(p), ask: String(p) };
    },
  });
  return { db, prices, quotes, views };
}

function posting(db: Database, asset: string, amount: bigint, decimals = 18) {
  post(db, {
    sectorId: 1,
    orbId: 1,
    seq: 1,
    entry: "test",
    legs: [
      { account: `asset:${asset}`, money: { amount: String(amount), asset, decimals } },
      { account: `trading:${asset}`, money: { amount: String(-amount), asset, decimals } },
    ],
  });
}

describe("money views", () => {
  // valuation.mdx rule 4, by quote.mdx rules 10 and 12: valued at the midpoint between bid and ask, and a quote
  // with one side, or crossed, is refused: the holding is unpriced, never guessed.
  test("a holding is valued at the midpoint, and a one-sided or crossed quote leaves it unpriced", async () => {
    const { db, quotes, views } = world();
    quotes.set("paper:eth", { bid: "99", ask: "101" });
    quotes.set("paper:btc", { bid: null, ask: "50000" });
    quotes.set("paper:sol", { bid: "21", ask: "20" });
    posting(db, "paper:eth", 1n * 10n ** 18n);
    posting(db, "paper:btc", 1n * 10n ** 18n);
    posting(db, "paper:sol", 1n * 10n ** 18n);
    const view = await views.sectorValue(1, NOW);
    expect(view.usd.amount).toBe("10000000000"); // 1 ETH at 100, the midpoint, at 8 decimals
    expect(view.coverage.priced).toEqual(["paper:eth"]);
    expect(view.coverage.unpriced.map((u) => u.asset).sort()).toEqual(["paper:btc", "paper:sol"]);
    const rows = await views.orbBalances(1, NOW);
    expect(rows.find((r) => r.asset === "paper:eth")!.usd!.amount).toBe("10000000000");
    expect(rows.find((r) => r.asset === "paper:btc")!.unpriced).toContain("one side");
    expect(rows.find((r) => r.asset === "paper:sol")!.unpriced).toContain("crossed");
  });

  test("a holding with no price adds nothing to usd and is named in coverage.unpriced", async () => {
    const { db, prices, views } = world();
    prices.set("paper:eth", 100);
    posting(db, "paper:eth", 10n * 10n ** 18n);
    posting(db, "paper:nope", 5n * 10n ** 18n);
    const view = await views.sectorValue(1, NOW);
    expect(view.usd.amount).toBe("100000000000"); // 10 * 100 USD at 8 decimals
    expect(view.coverage.priced).toEqual(["paper:eth"]);
    expect(view.coverage.unpriced[0]!.asset).toBe("paper:nope");
    expect(view.coverage.unpriced[0]!.why.length).toBeGreaterThan(0);
    expect(MoneyView.parse(view)).toBeTruthy();
  });

  test("a view's as_of is the oldest price it used", async () => {
    const { db, prices, views } = world();
    prices.set("paper:eth", 100);
    posting(db, "paper:eth", 10n * 10n ** 18n);
    const view = await views.sectorValue(1, NOW);
    expect(view.as_of).toBe(NOW);
    expect(view.source).toBe("paper-net");
  });

  test("a paper orb's view lists all five cant_show items", async () => {
    const { prices, views } = world();
    prices.set("paper:eth", 100);
    const view = await views.orbValue(1, NOW);
    expect((view as { cant_show?: unknown }).cant_show).toEqual([...CAN_SHOW]);
    expect(((view as { cant_show?: unknown }).cant_show as unknown[])!.length).toBe(5);
  });
});

describe("figures", () => {
  test("a win rate over one win and one break-even shows 1 win, 0 losses and 1 break-even", async () => {
    const { db, prices, views } = world();
    prices.set("paper:usdc", 1);
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'closed', 'c1', 'h1', ?), (2, 1, 'user', 'closed', 'c2', 'h2', ?)", [NOW - 2000, NOW - 2000]);
    const closed = (mission: number, realized: number) =>
      db.run("INSERT INTO journal (sector_id, mission_id, seq, at, visible_at, by_kind, type, content) VALUES (1, ?, ?, ?, ?, 'host', 'mission.closed', ?)", [mission, mission, NOW - 500, NOW - 500, JSON.stringify({ realized: [{ amount: String(realized), asset: "paper:usdc", decimals: 6 }] })]);
    closed(1, 100_0000);
    closed(2, 0);
    const f = await views.figures(1, NOW);
    expect(f.win_rate).toMatchObject({ wins: 1, losses: 0, breakeven: 1, decided: 1, rate: 1 });
  });

  test("inflation shows its configured rate and source; drawdown says why when it can't be worked out", async () => {
    const { views } = world();
    const f = await views.figures(1, NOW);
    expect(f.against_inflation.annual_pct).toBe(INFLATION.annual_pct);
    expect(f.against_inflation.source).toBe(INFLATION.source);
    expect(f.deepest_loss.why).toBeString();
    for (const figure of Object.values(f)) {
      expect(figure).toMatchObject({ as_of: expect.any(Number), window_days: expect.any(Number) });
    }
  });
  test("against_inflation realized is a MoneyWire with explicit decimals, not a bare atom string", async () => {
    const { db, views } = world();
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'closed', 'c1', 'h1', ?)", [NOW - 2000]);
    db.run("INSERT INTO journal (sector_id, mission_id, seq, at, visible_at, by_kind, type, content) VALUES (1, 1, 1, ?, ?, 'host', 'mission.closed', ?)", [NOW - 500, NOW - 500, JSON.stringify({ realized: [{ amount: "150000000", asset: "fiat:usd", decimals: 8 }] })]);
    const f = await views.figures(1, NOW);
    for (const w of f.against_inflation.windows) {
      expect(w.realized_usd).toMatchObject({ asset: "fiat:usd", decimals: 8 });
      expect(typeof w.realized_usd.amount).toBe("string");
    }
    expect(f.against_inflation.windows[0]!.realized_usd.amount).toBe("150000000");
  });
  test("6-decimal paper:usdc 50000000 realized gain values to 5000000000 fiat:usd (8 decimals = $50.00)", async () => {
    const { db, prices, views } = world();
    prices.set("paper:usdc", 1);
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (2, 1, 'user', 'closed', 'c2', 'h2', ?)", [NOW - 2000]);
    db.run("INSERT INTO journal (sector_id, mission_id, seq, at, visible_at, by_kind, type, content) VALUES (1, 2, 1, ?, ?, 'host', 'mission.closed', ?)", [NOW - 500, NOW - 500, JSON.stringify({ realized: [{ amount: "50000000", asset: "paper:usdc", decimals: 6 }] })]);
    const f = await views.figures(1, NOW);
    expect(f.against_inflation.windows[0]!.realized_usd).toEqual({ amount: "5000000000", asset: "fiat:usd", decimals: 8 });
  });
});

describe("Gemini review fixes", () => {
  test("a live orb omits cant_show", async () => {
    const { db, views } = world();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (2, 1, 'l', 'L', 'live', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 2, 'lo', 'n', 'lo', 'connected', 1)");
    const view = await views.orbValue(2, NOW);
    expect((view as { cant_show?: unknown }).cant_show).toBeUndefined();
  });
  test("win rate with no decided missions says why, not zero", async () => {
    const { views } = world();
    const f = await views.figures(1, NOW);
    expect(f.win_rate.rate).toBeNull();
    expect(f.win_rate.why).toBeString();
    expect(JSON.parse(JSON.stringify(f))).toBeTruthy();
  });
  test("a fill is valued at its own price and time", async () => {
    const { views } = world();
    const out = await views.fillValue({ qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, price: "100", at: NOW }, { sectorId: 1, orbId: 1 });
    expect(out.view?.usd.amount).toBe("10000000000");
  });
});
