import { describe, expect, test } from "bun:test";

import type { JournalEntry, TradeDetail } from "@/api/types";
import { formatQuoteAmount } from "@/modes/format";
import { extractSpotFills, groupSpotTrades, resolveNetRealized } from "./ledger";

function makeFill(id: number, at: number, content: Record<string, unknown>): JournalEntry {
  return {
    id,
    type: "fill",
    content,
    created_at: new Date(at).toISOString(),
  } as unknown as JournalEntry;
}

describe("spot mode ledger grouping & net realized math", () => {
  test("Mission #8 exact round-trip separates gross (+0.55), fees (-0.42), and net (+0.13)", () => {
    const entries: JournalEntry[] = [
      makeFill(93, 1795704194932, {
        assets: ["paper:sol", "paper:usdc"],
        trade: {
          spot: {
            assets: ["paper:sol", "paper:usdc"],
            side: "buy",
            qty: { amount: "1000000000000000000", asset: "paper:sol", decimals: 18 },
            type: "market",
          },
        },
        qty: { amount: "1000000000000000000", asset: "paper:sol", decimals: 18 },
        price: "209.343421401",
        fee: { amount: "1000000000000000", asset: "paper:sol", decimals: 18 },
        moved: [
          { amount: "999000000000000000", asset: "paper:sol", decimals: 18 },
          { amount: "-209343422", asset: "paper:usdc", decimals: 6 },
        ],
      }),
      makeFill(134, 1795708020000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: {
          spot: {
            assets: ["paper:sol", "paper:usdc"],
            side: "sell",
            qty: { amount: "999000000000000000", asset: "paper:sol", decimals: 18 },
            type: "stop_loss",
            trigger_price: "210",
          },
        },
        qty: { amount: "999000000000000000", asset: "paper:sol", decimals: 18 },
        price: "209.894954023",
        fee: { amount: "209686", asset: "paper:usdc", decimals: 6 },
        pnl: { amount: "131951", asset: "paper:usdc", decimals: 6 },
        moved: [
          { amount: "-999000000000000000", asset: "paper:sol", decimals: 18 },
          { amount: "209475373", asset: "paper:usdc", decimals: 6 },
        ],
      }),
    ];

    const fills = extractSpotFills(entries, "SOL/USDC");
    expect(fills).toHaveLength(2);

    const groups = groupSpotTrades(fills);
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.pair).toBe("SOLUSDC");
    expect(g.grossInQuote!).toBeCloseTo(0.55098, 3);
    expect(g.feesInQuote!).toBeCloseTo(0.41903, 3);
    expect(g.netInQuote!).toBeCloseTo(0.131951, 5);
    expect(g.stopTrigger).toBe(210);
    expect(g.durationMs).toBe(1795708020000 - 1795704194932);

    const realized = resolveNetRealized({ id: 8, realized: null } as unknown as TradeDetail, entries);
    expect(realized!).toBeCloseTo(0.131951, 5);
  });

  test("groups multiple concurrent & sequential trades cleanly without collapsing them", () => {
    const entries: JournalEntry[] = [
      makeFill(1, 1000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 1,
        price: "200",
      }),
      makeFill(2, 2000, {
        assets: ["paper:eth", "paper:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 0.5,
        price: "3000",
      }),
      makeFill(3, 3000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "sell", type: "limit" } },
        qty: 1,
        price: "210",
      }),
    ];

    const groups = groupSpotTrades(extractSpotFills(entries, null));
    expect(groups).toHaveLength(2);
    expect(groups[0]!.pair).toBe("SOLUSDC");
    expect(groups[0]!.exitPrice).toBe(210);
    expect(groups[1]!.pair).toBe("ETHUSDC");
    expect(groups[1]!.exitPrice).toBeNull();
  });

  test("nests multiple entries, adds, partial exits, and stop-loss exits under 1 (pair + venue) position group", () => {
    const entries: JournalEntry[] = [
      makeFill(10, 1000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 1,
        price: "200",
      }),
      makeFill(11, 2000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "buy", type: "limit" } },
        qty: 1,
        price: "204",
      }),
      makeFill(12, 3000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "sell", type: "limit" } },
        qty: 0.5,
        price: "210",
      }),
      makeFill(13, 4000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "sell", type: "stop_loss", trigger_price: "208" } },
        qty: 1.5,
        price: "208",
      }),
    ];

    const groups = groupSpotTrades(extractSpotFills(entries, null));
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.pair).toBe("SOLUSDC");
    expect(g.venue).toBe("paper");
    expect(g.qty).toBe(2);
    expect(g.entryPrice).toBeCloseTo(202, 5);
    expect(g.exitPrice!).toBeCloseTo(208.5, 5);
    expect(g.fillCount).toBe(4);
    expect(g.legs.map((l) => l.role)).toEqual(["entry", "add", "partial_exit", "exit"]);
    expect(g.stopTrigger).toBe(208);
  });

  test("separates same pair on different venues and different pairs on same venue into distinct top-level position groups", () => {
    const entries: JournalEntry[] = [
      makeFill(21, 1000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 1,
        price: "200",
      }),
      makeFill(22, 1500, {
        assets: ["binance:sol", "binance:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 2,
        price: "201",
      }),
      makeFill(23, 2000, {
        assets: ["paper:eth", "paper:usdc"],
        trade: { spot: { side: "buy", type: "market" } },
        qty: 0.5,
        price: "3000",
      }),
      makeFill(24, 3000, {
        assets: ["paper:sol", "paper:usdc"],
        trade: { spot: { side: "sell", type: "limit" } },
        qty: 1,
        price: "210",
      }),
    ];

    const groups = groupSpotTrades(extractSpotFills(entries, null));
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => `${g.pair}@${g.venue}`)).toEqual([
      "SOLUSDC@paper",
      "SOLUSDC@binance",
      "ETHUSDC@paper",
    ]);
    expect(groups[0]!.legs).toHaveLength(2);
    expect(groups[1]!.legs).toHaveLength(1);
    expect(groups[2]!.legs).toHaveLength(1);
  });

  test("formatQuoteAmount respects non-USD quote assets instead of hardcoding $", () => {
    expect(formatQuoteAmount(0.1319, "paper:usdc", { signed: true })).toBe("+$0.13");
    expect(formatQuoteAmount(-0.0025, "binance:btc", { signed: true })).toBe("-0.002500 BTC");
  });
});
