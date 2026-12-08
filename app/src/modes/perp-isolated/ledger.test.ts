import { describe, expect, test } from "bun:test";

import type { JournalEntry, TradeDetail } from "@/api/types";
import { detectTradeMode, getModeModule } from "@/modes/registry";
import { cantDoLines } from "@/orbs/gaps";
import { summarizePerpOrder } from "./controls";
import {
  extractPerpFills,
  extractPerpFundingTotal,
  groupPerpTrades,
  resolvePerpNetRealized,
} from "./ledger";

function makeEntry(
  id: number,
  at: number,
  type: string,
  content: Record<string, unknown>,
): JournalEntry {
  return {
    id,
    type,
    content,
    created_at: new Date(at).toISOString(),
  } as unknown as JournalEntry;
}

describe("perp::isolated mode ledger, registry, and summary", () => {
  test("detectTradeMode & getModeModule route perp::isolated fills to PerpIsolated module", () => {
    const entries: JournalEntry[] = [
      makeEntry(1, 1_700_000_000_000, "fill", {
        assets: ["phoenix:SOL", "phoenix:USDC"],
        trade: {
          "perp::isolated": {
            assets: ["phoenix:SOL", "phoenix:USDC"],
            side: "long",
            type: "market",
            qty: { amount: "1000000000", asset: "phoenix:SOL", decimals: 9 },
            leverage: 5,
          },
        },
        qty: { amount: "1000000000", asset: "phoenix:SOL", decimals: 9 },
        price: "150",
      }),
    ];

    const mode = detectTradeMode({ id: 1 } as unknown as TradeDetail, entries);
    expect(mode).toBe("perp::isolated");
    expect(getModeModule({ id: 1 } as unknown as TradeDetail, entries).label).toBe("Perp (Isolated)");
  });

  test("groups isolated long open + funding + reduce-only close with exact fees, funding, and net result", () => {
    const entries: JournalEntry[] = [
      makeEntry(10, 1_700_000_000_000, "fill", {
        assets: ["phoenix:SOL", "phoenix:USDC"],
        trade: {
          "perp::isolated": {
            assets: ["phoenix:SOL", "phoenix:USDC"],
            side: "long",
            type: "market",
            qty: { amount: "2000000000", asset: "phoenix:SOL", decimals: 9 },
            leverage: 5,
            margin: { amount: "60000000", asset: "phoenix:USDC", decimals: 6 },
            subaccount: 2,
          },
        },
        qty: { amount: "2000000000", asset: "phoenix:SOL", decimals: 9 },
        price: "150",
        fee: { amount: "150000", asset: "phoenix:USDC", decimals: 6 },
      }),
      makeEntry(11, 1_700_000_360_000, "funding", {
        kind: "funding",
        funding: { amount: "-250000", asset: "phoenix:USDC", decimals: 6 },
      }),
      makeEntry(12, 1_700_000_720_000, "fill", {
        assets: ["phoenix:SOL", "phoenix:USDC"],
        trade: {
          "perp::isolated": {
            assets: ["phoenix:SOL", "phoenix:USDC"],
            side: "short",
            type: "market",
            qty: { amount: "2000000000", asset: "phoenix:SOL", decimals: 9 },
            reduce_only: true,
            subaccount: 2,
          },
        },
        qty: { amount: "2000000000", asset: "phoenix:SOL", decimals: 9 },
        price: "160",
        fee: { amount: "160000", asset: "phoenix:USDC", decimals: 6 },
        pnl: { amount: "20000000", asset: "phoenix:USDC", decimals: 6 },
      }),
    ];

    const fills = extractPerpFills(entries, "SOL/USDC");
    expect(fills).toHaveLength(2);
    expect(fills[0]!.leverage).toBe(5);
    expect(fills[0]!.margin).toBeCloseTo(60, 5);
    expect(fills[0]!.subaccount).toBe(2);
    expect(fills[1]!.reduceOnly).toBe(true);

    const funding = extractPerpFundingTotal(entries);
    expect(funding!).toBeCloseTo(-0.25, 5);

    const groups = groupPerpTrades(fills, funding);
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.direction).toBe("LONG");
    expect(g.openQty).toBe(0);
    expect(g.entryPrice).toBeCloseTo(150, 5);
    expect(g.exitPrice!).toBeCloseTo(160, 5);
    expect(g.leverage).toBe(5);
    expect(g.postedMargin!).toBeCloseTo(60, 5);
    expect(g.feesInQuote!).toBeCloseTo(0.31, 5);
    expect(g.fundingInQuote!).toBeCloseTo(-0.25, 5);
    expect(g.realizedPnlInQuote!).toBeCloseTo(20, 5);
    // Net = realized (20) - fees (0.31) + funding (-0.25) = 19.44
    expect(g.netInQuote!).toBeCloseTo(19.44, 5);
    expect(g.subaccount).toBe(2);
    expect(g.legs.map((l) => l.role)).toEqual(["entry", "close"]);

    const net = resolvePerpNetRealized({ id: 50, realized: null } as unknown as TradeDetail, entries);
    expect(net!).toBeCloseTo(19.44, 5);
  });

  test("summarizePerpOrder produces plain-English open and reduce-only summaries", () => {
    expect(
      summarizePerpOrder(
        { side: "long", qty: "1", leverage: 5 },
        "phoenix:SOL",
        "phoenix:USDC",
      ),
    ).toBe("Open 1.00 SOL Long · 5× isolated");

    expect(
      summarizePerpOrder(
        { side: "short", qty: "2.5", reduce_only: true, subaccount: 3 },
        "phoenix:SOL",
        "phoenix:USDC",
      ),
    ).toBe("Close 2.50 SOL Short · reduce-only · slot #3");
  });

  test("cantDoLines treats perp::isolated as a built mode and does not require spot-only oco", () => {
    const lines = cantDoLines({
      "perp::isolated": {
        order_types: [
          "market",
          "limit",
          "stop_loss",
          "stop_loss_limit",
          "take_profit",
          "take_profit_limit",
        ],
      },
    });
    expect(lines.some((l) => l.startsWith("perp::isolated"))).toBe(false);
    expect(lines).toContain("spot: not declared by this orb's threads");
  });
});
