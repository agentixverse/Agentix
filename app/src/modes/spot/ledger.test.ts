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
    expect(g.pair).toBe("SOL/USDC");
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
    expect(groups[0]!.pair).toBe("SOL/USDC");
    expect(groups[0]!.exitPrice).toBe(210);
    expect(groups[1]!.pair).toBe("ETH/USDC");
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
    expect(g.pair).toBe("SOL/USDC");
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
      "SOL/USDC@paper",
      "SOL/USDC@binance",
      "ETH/USDC@paper",
    ]);
    expect(groups[0]!.legs).toHaveLength(2);
    expect(groups[1]!.legs).toHaveLength(1);
    expect(groups[2]!.legs).toHaveLength(1);
  });

  test("formatQuoteAmount respects non-USD quote assets instead of hardcoding $", () => {
    expect(formatQuoteAmount(0.1319, "paper:usdc", { signed: true })).toBe("+$0.13");
    expect(formatQuoteAmount(-0.0025, "binance:btc", { signed: true })).toBe("-0.002500 BTC");
  });

  test("12.8h: on-chain DEX swap preserves ETH gas fee in true asset, uses venue (never 'erc20'), and resolves multi-leg realized", () => {
    const WETH = "erc20:eip155:8453:0x4200000000000000000000000000000000000006";
    const USDC = "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const ETH_GAS = "native:eip155:8453";
    const displayOpts = {
      meta: {
        [WETH]: { symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
        [USDC]: { symbol: "USDC", name: "USD Coin", decimals: 6 },
      },
      chains: [{ caip2: "eip155:8453", name: "Base", native: "ETH" }],
    };

    const entries: JournalEntry[] = [
      makeFill(101, 1_700_000_000_000, {
        assets: [WETH, USDC],
        trade: { spot: { assets: [WETH, USDC], side: "buy", type: "market" } },
        qty: { amount: "10000000000000000", asset: WETH, decimals: 18 },
        price: "2500",
        fee: { amount: "200000000000000", asset: ETH_GAS, decimals: 18 },
        moved: [
          { amount: "10000000000000000", asset: WETH, decimals: 18 },
          { amount: "-25000000", asset: USDC, decimals: 6 },
          { amount: "-200000000000000", asset: ETH_GAS, decimals: 18 },
        ],
      }),
      makeFill(102, 1_700_000_060_000, {
        assets: [WETH, USDC],
        trade: { spot: { assets: [WETH, USDC], side: "sell", type: "market" } },
        qty: { amount: "10000000000000000", asset: WETH, decimals: 18 },
        price: "2498",
        fee: { amount: "149000000000000", asset: ETH_GAS, decimals: 18 },
        moved: [
          { amount: "-10000000000000000", asset: WETH, decimals: 18 },
          { amount: "24980000", asset: USDC, decimals: 6 },
          { amount: "-149000000000000", asset: ETH_GAS, decimals: 18 },
        ],
      }),
    ];

    const fills = extractSpotFills(entries, null, {
      defaultVenue: "uniswap",
      assetDisplay: displayOpts,
    });
    expect(fills).toHaveLength(2);
    expect(fills[0]!.pair).toBe("WETH/USDC");
    expect(fills[0]!.venue).toBe("uniswap");
    expect(fills[0]!.feeInQuote).toBeNull();
    expect(fills[0]!.fee).toEqual({ asset: ETH_GAS, amount: 0.0002 });

    const groups = groupSpotTrades(fills);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.venue).toBe("uniswap");
    expect(groups[0]!.feesInQuote).toBeNull();
    expect(groups[0]!.feesByAsset).toHaveLength(1);
    expect(groups[0]!.feesByAsset[0]!.asset).toBe(ETH_GAS);
    expect(groups[0]!.feesByAsset[0]!.amount).toBeCloseTo(0.000349, 6);
    expect(formatQuoteAmount(-groups[0]!.feesByAsset[0]!.amount, ETH_GAS, { display: displayOpts })).toBe("-0.000349 ETH");

    // Prefers host figures.realized_usd when present
    const realizedWithFigures = resolveNetRealized(
      {
        id: 10,
        realized: null,
        assets: [WETH, USDC],
        figures: { realized_usd: { amount: "-89000000", asset: "fiat:usd", decimals: 8 } },
      } as unknown as TradeDetail,
      entries,
    );
    expect(realizedWithFigures!).toBeCloseTo(-0.89, 5);

    // Falls back to quote-asset net when base is flat and valuation figures are absent
    const realizedOffline = resolveNetRealized(
      { id: 10, realized: null, assets: [WETH, USDC] } as unknown as TradeDetail,
      entries,
    );
    expect(realizedOffline!).toBeCloseTo(-0.02, 5);

    // Returns null while position is still open (base asset not flat)
    const realizedOpen = resolveNetRealized(
      { id: 10, realized: null, assets: [WETH, USDC] } as unknown as TradeDetail,
      [entries[0]!],
    );
    expect(realizedOpen).toBeNull();
  });
});
