// W4-P1: the seven figures share one priced view per request. The windows differ
// only in what they filter, not in the prices, so resolvePrices runs once for
// GET /sectors/:id/figures (counted with a spy on the batch price call).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { post } from "../../src/trading/books";
import { createMoneyViews } from "../../src/trading/figures";

const NOW = 1_800_000_000_000;

test("figures prices the sector holdings once per request", async () => {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
  post(db, {
    sectorId: 1,
    orbId: 1,
    seq: 1,
    entry: "test",
    legs: [
      { account: "asset:paper:eth", money: { amount: String(10n * 10n ** 18n), asset: "paper:eth", decimals: 18 } },
      { account: "trading:paper:eth", money: { amount: String(-(10n * 10n ** 18n)), asset: "paper:eth", decimals: 18 } },
    ],
  });
  let calls = 0;
  const views = createMoneyViews({
    db,
    price: async () => ({ bid: "100", ask: "100", as_of: NOW }),
    prices: async (assets) => {
      calls++;
      return new Map(assets.map((a) => [a, { bid: "100", ask: "100", as_of: NOW }]));
    },
  });
  const f = await views.figures(1, NOW);
  expect(calls).toBe(1);
  // The reuse didn't change the numbers: the one priced view is the one the figures show.
  expect(f.deployed.view.usd.amount).toBe("100000000000"); // 10 ETH @100, 8 decimals
});
