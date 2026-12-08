import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import * as realKit from "../../../packages/sandbox/src/kit/thread.js";

const published: Array<{ room: string; items: unknown[]; opts?: Record<string, unknown> }> = [];
const publishedErrors: Array<{ room: string; error: unknown }> = [];

mock.module("agentix:thread", () => ({
  ...realKit,
  publish: (room: string, items: unknown[], opts?: Record<string, unknown>) => {
    published.push({ room, items, opts });
  },
  publishError: (room: string, error: unknown) => {
    publishedErrors.push({ room, error });
  },
}));

const { Says } = realKit;
const { cmcFetch, fetchCmcQuote, fetchUniswapBars, INTERVAL_MAP } = await import("../src/bars");
const { quote, runBarTick, runClockTick, setWatchedRooms } = await import("../src/worker");

const BASE_WETH = "erc20:eip155:8453:0x4200000000000000000000000000000000000006";
const BASE_USDC = "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_CBBTC = "erc20:eip155:8453:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf";
const BASE_WETH_ADDR = "0x4200000000000000000000000000000000000006";
const BASE_USDC_ADDR = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_CBBTC_ADDR = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";

function makeMemoryStore() {
  const data = new Map<string, { value: string; version: number }>();
  return {
    async read(key: string) {
      const hit = data.get(key);
      return hit ? { value: hit.value, version: hit.version } : { value: null, version: 0 };
    },
    async put(key: string, value: string, expectedVersion?: number) {
      const prev = data.get(key)?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== prev) return false;
      data.set(key, { value, version: prev + 1 });
      return true;
    },
    async write(key: string, value: string) {
      const prev = data.get(key)?.version ?? 0;
      const version = prev + 1;
      data.set(key, { value, version });
      return { ok: true, version };
    },
    keys() {
      return [...data.keys()];
    },
  };
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  published.length = 0;
  publishedErrors.length = 0;
  setWatchedRooms([]);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("CoinMarketCap DEX client (cmcFetch, fetchCmcQuote, fetchUniswapBars)", () => {
  test("keyed vs keyless host and headers", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ url, headers });
      return Response.json({ data: [{ ok: true }], status: { error_code: "0", error_message: "" } });
    }) as typeof fetch;

    await cmcFetch("/v4/dex/pairs/quotes/latest?contract_address=0xabc&network_slug=base", "pro-key-123");
    await cmcFetch("/v4/dex/pairs/quotes/latest?contract_address=0xabc&network_slug=base");

    expect(seen[0]!.url).toBe("https://pro-api.coinmarketcap.com/v4/dex/pairs/quotes/latest?contract_address=0xabc&network_slug=base");
    expect(seen[0]!.headers["X-CMC_PRO_API_KEY"]).toBe("pro-key-123");

    expect(seen[1]!.url).toBe("https://pro-api.coinmarketcap.com/public-api/v4/dex/pairs/quotes/latest?contract_address=0xabc&network_slug=base");
    expect(seen[1]!.headers["X-CMC_PRO_API_KEY"]).toBeUndefined();
  });

  test("lowercases pool address, handles direct and inverted orientation, and never uses quote[0].price", async () => {
    const urls: string[] = [];
    const iso = "2026-12-08T19:07:58.694Z";
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      urls.push(url);
      // Non-USD pair WETH/cbBTC: CMC reports base_asset = WETH, quote_asset = cbBTC
      // price (USD) = 3000, price_by_quote_asset (cbBTC per WETH) = 0.03125
      return Response.json({
        data: [
          {
            contract_address: "0xdeadbeef",
            base_asset_contract_address: BASE_WETH_ADDR,
            quote_asset_contract_address: BASE_CBBTC_ADDR,
            last_updated: "2026-12-08T19:00:00.000Z",
            quote: [
              {
                price: 3000,
                price_by_quote_asset: 0.03125,
                last_updated: iso,
              },
            ],
          },
        ],
        status: { error_code: "0", error_message: "" },
      });
    }) as typeof fetch;

    const store = makeMemoryStore();
    // Direct orientation: WETH/cbBTC -> 0.03125 (NOT 3000 USD!)
    const direct = await fetchCmcQuote([BASE_WETH, BASE_CBBTC], null, store, "key");
    expect(direct.price).toBe("0.03125000");
    expect(direct.as_of).toBe(Date.parse(iso));
    expect(urls[0]).toMatch(/contract_address=0x[0-9a-f]{40}&network_slug=base/);

    // Inverted orientation: cbBTC/WETH -> 1 / 0.03125 = 32.00000000
    const inverted = await fetchCmcQuote([BASE_CBBTC, BASE_WETH], null, store, "key");
    expect(inverted.price).toBe("32.00000000");
    expect(inverted.as_of).toBe(Date.parse(iso));
  });

  test("interval mapping, 7-tuple parsing (ms & sec), reciprocal OHLC high/low swap, closed-only, newest-first, and keptBars caching", async () => {
    expect(INTERVAL_MAP["1m"]!.cmcInterval).toBe("1min");
    expect(INTERVAL_MAP["5m"]!.cmcInterval).toBe("5min");
    expect(INTERVAL_MAP["15m"]!.cmcInterval).toBe("15min");
    expect(INTERVAL_MAP["1h"]!.cmcInterval).toBe("1h");
    expect(INTERVAL_MAP["4h"]!.cmcInterval).toBe("4h");
    expect(INTERVAL_MAP["1d"]!.cmcInterval).toBe("1d");

    const now = 1_760_000_400_000; // aligned to 1m
    const t0 = now - 3 * 60_000; // closed (ms)
    const t1 = now - 2 * 60_000; // closed (sec)
    const tOpen = now - 30_000; // still open (tOpen + 60_000 > now) -> must be excluded

    let candleFetches = 0;
    const candleUrls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v4/dex/pairs/quotes/latest")) {
        // Pool is oriented WETH/USDC, caller will ask USDC/WETH (inverted!)
        return Response.json({
          data: [
            {
              contract_address: "0xd0b53d9277642d899df5c87a3966a349a798f224",
              base_asset_contract_address: BASE_WETH_ADDR,
              quote_asset_contract_address: BASE_USDC_ADDR,
              quote: [{ price: 2000, price_by_quote_asset: 2000, last_updated: "2026-12-08T19:00:00.000Z" }],
            },
          ],
          status: { error_code: "0", error_message: "" },
        });
      }
      candleFetches++;
      candleUrls.push(url);
      return Response.json({
        data: [
          // [open, high, low, close, volume, timestamp, traders]
          [2000, 2500, 1000, 2000, 100, t0, 5],
          [2000, 4000, 2000, 2500, 200, Math.floor(t1 / 1000), 8],
          [2000, 2100, 1900, 2050, 50, tOpen, 2],
        ],
        status: { error_code: "0", error_message: "" },
      });
    }) as typeof fetch;

    const store = makeMemoryStore();
    const out = await fetchUniswapBars(
      { assets: [BASE_USDC, BASE_WETH], interval: "1m", from: t0, to: now },
      null,
      store,
      "pro-key",
      now,
    );

    expect(candleUrls[0]).toContain("platform=base");
    expect(candleUrls[0]).toContain("interval=1min");
    expect(candleUrls[0]).toContain("unit=quote");
    expect(candleUrls[0]).toContain("pm=p");
    expect(candleUrls[0]).toMatch(/address=0x[0-9a-f]{40}/);

    // Closed-only and newest-first
    expect(out.simulated).toBe(false);
    expect(out.items.map((i) => i.time)).toEqual([t1, t0]);
    expect(out.items[0]!.visible_at).toBe(t1 + 60_000);
    // Inverted OHLC for t0: (2000, 2500, 1000, 2000) -> (1/2000, 1/1000, 1/2500, 1/2000)
    expect(out.items[1]!.body.open).toBeCloseTo(1 / 2000, 10);
    expect(out.items[1]!.body.high).toBeCloseTo(1 / 1000, 10);
    expect(out.items[1]!.body.low).toBeCloseTo(1 / 2500, 10);
    expect(out.items[1]!.body.close).toBeCloseTo(1 / 2000, 10);

    // Second call over the exact same [t0, t1 + 60_000) window hits keptBars cache (no extra candle fetch)
    const before = candleFetches;
    const cachedOut = await fetchUniswapBars(
      { assets: [BASE_USDC, BASE_WETH], interval: "1m", from: t0, to: t1 + 60_000 },
      null,
      store,
      "pro-key",
      now,
    );
    expect(candleFetches).toBe(before);
    expect(cachedOut.items.map((i) => i.time)).toEqual([t1, t0]);
  });

  test("error mapping: 429/1022 -> rate_limited, 1002/1013 -> unauthorized, fetch throw -> venue_down", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: { error_code: "1022", error_message: "limit" } }), {
        status: 429,
        headers: { "retry-after": "12" },
      })) as typeof fetch;
    await expect(cmcFetch("/v1/k-line/candles")).rejects.toMatchObject({
      kind: "rate_limited",
      retry_after_ms: 12_000,
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ status: { error_code: "1002", error_message: "API key missing." } }), {
        status: 401,
      })) as typeof fetch;
    await expect(cmcFetch("/v1/k-line/candles")).rejects.toMatchObject({ kind: "unauthorized" });

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ status: { error_code: "1013", error_message: "plan does not support historical data" } }),
        { status: 403 },
      )) as typeof fetch;
    await expect(cmcFetch("/v1/k-line/candles")).rejects.toMatchObject({ kind: "unauthorized" });

    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    await expect(cmcFetch("/v1/k-line/candles")).rejects.toMatchObject({ kind: "venue_down" });
  });
});

describe("Sized-quote honesty and clock.5s / clock.1m split", () => {
  test("sized quote throws Says('sized quote unavailable', { kind: 'venue_down' }) when wallet is absent or QuoterV2 fails", async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return Response.json({ data: [], status: { error_code: "0" } });
    }) as typeof fetch;

    await expect(
      quote({ assets: [BASE_WETH, BASE_USDC], size: { amount: "1000000000000000000", decimals: 18 } }, {}),
    ).rejects.toThrow("sized quote unavailable");
    expect(fetchCalled).toBe(false);

    // Invalid size.amount refused
    await expect(
      quote({ assets: [BASE_WETH, BASE_USDC], size: { amount: "0", decimals: 18 } }, {}),
    ).rejects.toMatchObject({ kind: "refused" });
  });

  test("clock.5s skips .bar.* rooms while clock.1m publishes .bar.* via keptBars/keep/barList", async () => {
    const barRoom = `market.uniswap.${encodeURIComponent(BASE_WETH)}-${encodeURIComponent(BASE_USDC)}.bar.1m`;
    setWatchedRooms([{ name: barRoom, last: 2 }]);

    const now = Date.now();
    const closedTime = Math.floor(now / 60_000) * 60_000 - 60_000;
    let candleCalls = 0;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v4/dex/pairs/quotes/latest")) {
        return Response.json({
          data: [
            {
              contract_address: "0xd0b53d9277642d899df5c87a3966a349a798f224",
              base_asset_contract_address: BASE_WETH_ADDR,
              quote_asset_contract_address: BASE_USDC_ADDR,
              quote: [{ price: 2000, price_by_quote_asset: 2000, last_updated: "2026-12-08T19:00:00.000Z" }],
            },
          ],
          status: { error_code: "0" },
        });
      }
      candleCalls++;
      return Response.json({
        data: [[2000, 2010, 1990, 2005, 500, closedTime, 10]],
        status: { error_code: "0" },
      });
    }) as typeof fetch;

    const store = makeMemoryStore();
    const env = { store, THREAD_ENV: { COINMARKETCAP_API_KEY: "pro-key" } };

    // clock.5s must NOT fetch or publish bar rooms
    await runClockTick(env);
    expect(candleCalls).toBe(0);
    expect(published.filter((p) => p.room === barRoom)).toHaveLength(0);

    // clock.1m fetches and publishes bar room via keptBars/keep/barList
    await runBarTick(env, "1m");
    expect(candleCalls).toBeGreaterThan(0);
    const barPubs = published.filter((p) => p.room === barRoom);
    expect(barPubs).toHaveLength(1);
    expect(barPubs[0]!.items).toHaveLength(1);
    expect((barPubs[0]!.items[0] as { time: number }).time).toBe(closedTime);
  });
});
