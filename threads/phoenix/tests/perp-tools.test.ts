import { afterEach, describe, expect, it, mock } from "bun:test";

// ── Mock agentix:thread (kit) ────────────────────────────────────────────────

class MockSays extends Error {
  kind?: string;
  constructor(message: string, opts?: { kind?: string }) {
    super(message);
    this.kind = opts?.kind;
  }
}

function msOfFake(interval: string): number {
  const m = /^([0-9]+)([smhdw])$/.exec(String(interval));
  if (!m) return NaN;
  const n = Number(m[1]);
  return n * ({ s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 } as Record<string, number>)[m[2]!]!;
}

mock.module("agentix:thread", () => ({
  Says: MockSays,
  publish: () => {},
  publishError: () => {},
  recorded: async (_storage: unknown, initial: unknown) => initial,
  record: async (_storage: unknown, _fn: unknown, initial: unknown) => initial,
  solana: (wallet: unknown) => wallet,
  thread: (def: unknown) => def,
  msOf: msOfFake,
  assetsOfWord: (word: string) => String(word).split("-"),
  barItem: (t: number, ms: number, body: Record<string, unknown>) => ({ time: t, visible_at: t + ms, body }),
  keptBars: async (_store: unknown, _opts: unknown, fetchVenue: (from: number, to: number) => Promise<unknown[]>) => fetchVenue(0, 0),
  keep: async () => {},
  barList: (items: Array<{ time: number; visible_at: number; body: Record<string, unknown> }>, last: number) => {
    const newest = items.slice(-last).reverse();
    const top = newest[0];
    return [newest.map((i) => ({ time: i.time, ...i.body })), top ? { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) } : { time: Date.now() }];
  },
}));

const barsMod = await import("../src/bars");
const workerMod = await import("../src/worker");

const {
  candleToBarItem,
  candlesToBarItems,
  newestFirstToolItems,
  candlePageUrl,
  parseCandlesPage,
  msOfInterval,
  fetchVenueMark,
  markNumberToString,
} = barsMod;

const {
  computeLiquidationPriceString,
  computeUnrealizedPnlQuoteLots,
  priceToLimitTicks,
  limitPacketFor,
  conditionalTriggerFor,
} = workerMod;

const workerDef = (workerMod as { default: { serves: Record<string, (input: unknown, env: unknown) => Promise<unknown>> } }).default;

const BASE = 1_700_000_000_000; // ms epoch
const H1 = 3_600_000;

// ── bars: conversion/filtering ───────────────────────────────────────────────

describe("bars candle conversion", () => {
  it("converts closed candles, drops unfinalised and out-of-range", () => {
    const raw = [
      { time: BASE, open: 100, high: 101, low: 99, close: 100.5, volume: 12.5, isFinal: false },
      { time: BASE + H1, open: 101, high: 102, low: 100, close: 101.5, volume: 20, isFinal: true },
      { time: BASE + 2 * H1, open: 102, high: 103, low: 101, close: 102.5, volume: 30, isFinal: true },
    ];
    const items = candlesToBarItems(raw, H1, BASE + 2 * H1);
    expect(items).toHaveLength(1); // only isFinal && time < end
    expect(items[0]).toEqual({
      time: BASE + H1,
      visible_at: BASE + 2 * H1,
      body: { open: 101, high: 102, low: 100, close: 101.5, volume: 20 },
    });
    // body has no `time`
    expect(items[0]!.body).not.toHaveProperty("time");
  });

  it("maps missing/non-finite volume to null", () => {
    const raw = [
      { time: BASE, open: 1, high: 2, low: 0.5, close: 1.5, volume: undefined, isFinal: true },
      { time: BASE + H1, open: 1, high: 2, low: 0.5, close: 1.5, volume: NaN, isFinal: true },
      { time: BASE + 2 * H1, open: 1, high: 2, low: 0.5, close: 1.5, volume: "7", isFinal: true },
      { time: BASE + 3 * H1, open: 1, high: 2, low: 0.5, close: 1.5, volume: Infinity, isFinal: true },
    ];
    const items = candlesToBarItems(raw, H1, Number.MAX_SAFE_INTEGER);
    expect(items.map((i) => i.body.volume)).toEqual([null, null, null, null]);
  });

  it("drops bars with non-finite OHLC", () => {
    expect(candleToBarItem({ time: BASE, open: NaN, high: 1, low: 1, close: 1, isFinal: true }, H1, BASE + H1)).toBeNull();
    expect(candleToBarItem({ time: BASE, open: 1, high: 1, low: 1, close: 1, isFinal: true }, H1, BASE)).toBeNull();
  });

  it("msOfInterval maps the verified set and rejects others", () => {
    expect(msOfInterval("1m")).toBe(60_000);
    expect(msOfInterval("4h")).toBe(14_400_000);
    expect(msOfInterval("1d")).toBe(86_400_000);
    expect(msOfInterval("2h")).toBe(7_200_000);
    expect(barsMod.VERIFIED_INTERVALS).toEqual(["1m", "5m", "15m", "30m", "1h", "4h", "1d"]);
  });

  it("newestFirstToolItems is newest-first with a next cursor", () => {
    const items = candlesToBarItems(
      [
        { time: BASE, open: 1, high: 1, low: 1, close: 1, isFinal: true },
        { time: BASE + H1, open: 2, high: 2, low: 2, close: 2, isFinal: true },
        { time: BASE + 2 * H1, open: 3, high: 3, low: 3, close: 3, isFinal: true },
      ],
      H1,
      BASE + 3 * H1,
    );
    const out = newestFirstToolItems(items);
    expect(out.items.map((i) => i.time)).toEqual([BASE + 2 * H1, BASE + H1, BASE]);
    expect(out.next).toBeUndefined(); // last page: next omitted
    const limited = newestFirstToolItems(items, 2);
    expect(limited.items.map((i) => i.time)).toEqual([BASE + 2 * H1, BASE + H1]);
    expect(limited.next).toBe(BASE + H1); // exclusive to of the next (older) page
  });

  it("candlePageUrl uses ms epoch, limit=1000, includePartial=false", () => {
    const url = candlePageUrl("SOL", "1h", 1000, 9876543210000);
    expect(url).toContain("/v1/candles_v2/SOL?");
    expect(url).toContain("timeframe=1h");
    expect(url).toContain("from=1000");
    expect(url).toContain("to=9876543210000");
    expect(url).toContain("limit=1000");
    expect(url).toContain("includePartial=false");
  });

  it("parseCandlesPage requires bars array and tolerates missing page", () => {
    const page = parseCandlesPage({ bars: [{ time: BASE, open: 1, high: 1, low: 1, close: 1, isFinal: true }] });
    expect(page.bars).toHaveLength(1);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
    expect(() => parseCandlesPage({})).toThrow();
    expect(() => parseCandlesPage(null)).toThrow();
  });
});

// barList round-trip: room messages flatten body with time at top level
describe("barList", () => {
  it("flattens newest-first with time at top", async () => {
    const { barList } = await import("agentix:thread");
    const items = candlesToBarItems(
      [
        { time: BASE, open: 1, high: 1, low: 1, close: 1, volume: 5, isFinal: true },
        { time: BASE + H1, open: 2, high: 2, low: 2, close: 2, volume: 6, isFinal: true },
      ],
      H1,
      BASE + 2 * H1,
    );
    const [msgs, cursor] = barList(items, 30) as [Array<Record<string, unknown>>, { time: number }];
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ time: BASE + H1, open: 2, close: 2, volume: 6 });
    expect(cursor.time).toBe(BASE + H1);
  });
});

// ── mark / funding / margin via served tools (public API mocked) ─────────────

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

const PUBLIC_MARKETS = [
  {
    symbol: "SOL",
    fundingIntervalSeconds: 3600,
    leverageTiers: [{ maxLeverage: 25, maxSizeBaseLots: "100" }],
    riskFactors: { maintenanceBps: 5000, cancelOrderBps: 7500, backstopBps: 2000, upnlBps: 10000 },
  },
];
const PUBLIC_FUNDING = {
  series: [
    {
      symbol: "SOL",
      points: [
        { timestamp: 1700000000, fundingAmountPerUnit: "0.0001", markPrice: "100.5", fundingRate: "0.001" },
        { timestamp: 1700003600, fundingAmountPerUnit: "0.0002", markPrice: "101.25", fundingRate: "0.002" },
      ],
    },
  ],
};

const originalFetch = globalThis.fetch;
function mockFetch() {
  globalThis.fetch = (async (url: string) => {
    if (url.includes("/v1/view/exchange/markets")) return jsonResponse(PUBLIC_MARKETS);
    if (url.includes("/v1/funding/overview")) return jsonResponse(PUBLIC_FUNDING);
    if (url.includes("/v1/candles_v2/SOL")) {
      return jsonResponse({
        bars: [
          { time: BASE, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, isFinal: true },
          { time: BASE + H1, open: 1.5, high: 2.5, low: 1, close: 2, volume: 11, isFinal: true },
        ],
        page: { hasMore: false },
      });
    }
    throw new Error("unexpected url " + url);
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("fetchVenueMark", () => {
  it("returns the latest closed 1m markClose with as_of = bar close", async () => {
    const now = Date.now();
    const fetchFn = async (_url: string) => ({
      bars: [
        { time: now - 180_000, open: 1, high: 1, low: 1, close: 1, isFinal: false },
        { time: now - 120_000, open: 59.9, high: 59.9, low: 59.9, close: 59.9, markClose: 59.86, isFinal: true },
        { time: now - 60_000, open: 59.92, high: 59.92, low: 59.92, close: 59.92, markClose: 59.9, isFinal: true },
      ],
      page: { hasMore: false },
    });
    const mark = await fetchVenueMark(fetchFn, "SOL");
    expect(mark?.mark).toBe("59.9");
    expect(mark?.as_of).toBe(now - 60_000 + 60_000);
  });

  it("markNumberToString formats scalars and rejects junk", () => {
    expect(markNumberToString(59.86)).toBe("59.86");
    expect(markNumberToString(0.0000001)).toBe("0.0000001");
    expect(markNumberToString(0)).toBeNull();
    expect(markNumberToString(-1)).toBeNull();
    expect(markNumberToString(NaN)).toBeNull();
    expect(markNumberToString("59")).toBeNull();
  });
});

describe("mark tool", () => {
  it("prefers the fresh candle markClose over funding points", async () => {
    globalThis.fetch = (async (url: string) => {
      if (url.includes("/v1/view/exchange/markets")) return jsonResponse(PUBLIC_MARKETS);
      if (url.includes("/v1/funding/overview")) return jsonResponse(PUBLIC_FUNDING);
      if (url.includes("/v1/candles_v2/SOL")) {
        return jsonResponse({
          bars: [{ time: Date.now() - 60_000, open: 100, high: 100, low: 100, close: 100, markClose: 99.5, isFinal: true }],
          page: { hasMore: false },
        });
      }
      throw new Error("unexpected url " + url);
    }) as typeof fetch;
    const out = (await workerDef.serves.mark!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined)) as { mark: string; as_of: number };
    expect(out.mark).toBe("99.5");
    expect(Date.now() - out.as_of).toBeLessThan(61_000);
  });

  it("returns mark from the public API fallback when candles have no markClose", async () => {
    mockFetch();
    const out = (await workerDef.serves.mark!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined)) as {
      mark: string;
      index: string | null;
      as_of: number;
    };
    expect(out.mark).toBe("101.25");
    expect(out.index).toBeNull();
    expect(out.as_of).toBe(1700003600 * 1000); // venue seconds -> ms
    expect(typeof out.as_of).toBe("number");
  });

  it("honours `at` (ms) by picking the latest point at or before it", async () => {
    mockFetch();
    const out = (await workerDef.serves.mark!({ assets: ["phoenix:SOL", "phoenix:USDC"], at: 1700001000 * 1000 }, undefined)) as { mark: string };
    expect(out.mark).toBe("100.5");
  });

  it("throws venue_down when fetch rejects", async () => {
    globalThis.fetch = (async () => {
      throw new Error("ECONNRESET");
    }) as typeof fetch;
    const err = await workerDef.serves.mark!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined).catch((e) => e);
    expect(err).toBeInstanceOf(MockSays);
    expect((err as MockSays).kind).toBe("venue_down");
  });
});

describe("funding tool", () => {
  it("returns next + past with ms timestamps and hourly interval", async () => {
    mockFetch();
    const out = (await workerDef.serves.funding!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined)) as {
      next: { rate: string; at: number | null; interval_ms: number };
      past: Array<{ rate: string; at: number }>;
    };
    expect(out.next.interval_ms).toBe(3_600_000);
    expect(out.next.rate).toBe("0.002");
    expect(out.next.at).toBe(1700003600 * 1000 + 3_600_000);
    expect(out.past).toEqual([
      { rate: "0.001", at: 1700000000 * 1000 },
      { rate: "0.002", at: 1700003600 * 1000 },
    ]);
  });

  it("honours from/to window", async () => {
    mockFetch();
    const out = (await workerDef.serves.funding!({ assets: ["phoenix:SOL", "phoenix:USDC"], from: 1700001800 * 1000 }, undefined)) as {
      past: Array<{ rate: string }>;
    };
    expect(out.past).toHaveLength(1);
    expect(out.past[0]!.rate).toBe("0.002");
  });

  it("positive rate passes through (longs pay shorts, funding.mdx Rule 1)", async () => {
    mockFetch();
    const out = (await workerDef.serves.funding!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined)) as {
      past: Array<{ rate: string }>;
    };
    expect(out.past[0]!.rate).toBe("0.001"); // sign preserved, not abs/floored
  });
});

describe("margin tool", () => {
  it("maps public markets into tiers + risk factors", async () => {
    mockFetch();
    const out = (await workerDef.serves.margin!({ assets: ["phoenix:SOL", "phoenix:USDC"] }, undefined)) as {
      unit: string;
      risk_factors: Record<string, number>;
      tiers: Array<{ up_to_base_lots: string; max_leverage: number; maintenance_rate: number }>;
    };
    expect(out.unit).toBe("base_lots");
    expect(out.risk_factors).toEqual({ maintenance_bps: 5000, cancel_bps: 7500, backstop_bps: 2000, upnl_discount_bps: 10000 });
    expect(out.tiers).toEqual([{ up_to_base_lots: "100", max_leverage: 25, maintenance_rate: 0.5 }]);
  });
});

// ── statement enrichment math ────────────────────────────────────────────────

describe("statement enrichment helpers", () => {
  it("computes uPnL in quote lots for longs and shorts", () => {
    // absBase=100 lots, tickSize=1, entry via virtualQuote=10_000 (price 100), mark 110 ticks * 1
    expect(
      computeUnrealizedPnlQuoteLots({ isLong: true, absBaseLots: 100n, absVirtualQuoteLots: 10_000n, markPriceTicks: 110n, tickSize: 1n }),
    ).toBe(1000n);
    expect(
      computeUnrealizedPnlQuoteLots({ isLong: false, absBaseLots: 100n, absVirtualQuoteLots: 10_000n, markPriceTicks: 110n, tickSize: 1n }),
    ).toBe(-1000n);
  });

  it("liquidation price follows contracts/overview formulas", () => {
    // long: (100*1 - 10) / (1*(1-0.05)) = 90/0.95 = 94.736842...
    expect(computeLiquidationPriceString({ isLong: true, entryPrice: "100", qtyUnits: 1, marginUsd: 10, maintenanceBps: 500 })).toBe("94.736842");
    // short: (100*1 + 10) / (1*(1+0.05)) = 110/1.05 = 104.761904...
    expect(computeLiquidationPriceString({ isLong: false, entryPrice: "100", qtyUnits: 1, marginUsd: 10, maintenanceBps: 500 })).toBe("104.761905");
    // non-positive liquidation -> null
    expect(computeLiquidationPriceString({ isLong: true, entryPrice: "100", qtyUnits: 1, marginUsd: 200, maintenanceBps: 500 })).toBeNull();
    expect(computeLiquidationPriceString({ isLong: true, entryPrice: "abc", qtyUnits: 1, marginUsd: 10, maintenanceBps: 500 })).toBeNull();
  });
});

// ── limit / conditional packet builders ──────────────────────────────────────

describe("limit + conditional builders", () => {
  const market = {
    tickSize: 1n,
    baseLotDecimals: 2,
  } as never;

  it("priceToLimitTicks converts USD to ticks", () => {
    expect(priceToLimitTicks("100", market, "long")).toBe(1_000_000n);
    expect(priceToLimitTicks("59.91", market, "short")).toBe(599_100n);
    expect(priceToLimitTicks("59.91919", market, "long")).toBe(599_191n); // bids floor
    expect(priceToLimitTicks("59.91919", market, "short")).toBe(599_192n); // asks ceil
  });

  it("limitPacketFor builds Limit and PostOnly packets with reduce-only flag", () => {
    const lim = limitPacketFor({ side: "long", priceTicks: 100n, qtyLots: 5n, clientOrderId: 9n, reduceOnly: true, postOnly: false });
    expect(lim.postOnly).toBe(false);
    expect((lim.packet as { side: number }).side).toBe(0);
    expect((lim.packet as { orderFlags: number }).orderFlags).toBe(128);
    expect((lim.packet as { clientOrderId: bigint }).clientOrderId).toBe(9n);

    const po = limitPacketFor({ side: "short", priceTicks: 100n, qtyLots: 5n, clientOrderId: 9n, reduceOnly: false, postOnly: true });
    expect(po.postOnly).toBe(true);
    expect((po.packet as { side: number }).side).toBe(1);
    expect((po.packet as { orderFlags: number }).orderFlags).toBe(0);
  });

  it("conditionalTriggerFor maps TP/SL direction and kind", () => {
    const sl = conditionalTriggerFor({ orderType: "stop_loss", side: "long", triggerTicks: 90n, executionTicks: 90n });
    expect(sl.triggerDirection).toBe(1); // LessThan: long stop loses below trigger
    expect(sl.tradeSide).toBe(1); // sell to close a long
    expect(sl.orderKind).toBe(0); // IOC

    const tp = conditionalTriggerFor({ orderType: "take_profit", side: "long", triggerTicks: 110n, executionTicks: 110n });
    expect(tp.triggerDirection).toBe(0); // GreaterThan
    expect(tp.orderKind).toBe(0);

    const slLimit = conditionalTriggerFor({ orderType: "stop_loss_limit", side: "short", triggerTicks: 110n, executionTicks: 105n });
    expect(slLimit.triggerDirection).toBe(0); // short stop: above trigger
    expect(slLimit.tradeSide).toBe(0); // buy to close a short
    expect(slLimit.orderKind).toBe(1); // Limit

    const tpLimit = conditionalTriggerFor({ orderType: "take_profit_limit", side: "short", triggerTicks: 90n, executionTicks: 95n });
    expect(tpLimit.triggerDirection).toBe(1); // short take-profit: below
    expect(tpLimit.orderKind).toBe(1);
  });
});
