import { describe, expect, test } from "bun:test";
import * as kit from "../src/kit/thread.js";
import { Says, assetsOfWord, barItem, barList, keep, keptBars, marketRooms, msOf } from "../src/kit/thread.js";

type StoreEntry = { value: string; version: number };

function createMemoryVersionedStore(options: { readOnly?: boolean; delayBeforePutMs?: number; alwaysStale?: boolean } = {}) {
  const rows = new Map<string, StoreEntry>();
  let staleCount = 0;
  let putCalls = 0;

  return {
    rows,
    get staleCount() {
      return staleCount;
    },
    get putCalls() {
      return putCalls;
    },
    async read(key: string): Promise<{ value: string | null; version: string }> {
      const entry = rows.get(key);
      if (!entry) return { value: null, version: "0" };
      return { value: entry.value, version: String(entry.version) };
    },
    async get(key: string): Promise<string | null> {
      return rows.get(key)?.value ?? null;
    },
    async put(key: string, value: string, version: string): Promise<boolean> {
      putCalls++;
      if (options.readOnly) {
        throw new Error("store is read-only (403)");
      }
      if (options.delayBeforePutMs) {
        await new Promise((r) => setTimeout(r, options.delayBeforePutMs));
      }
      if (options.alwaysStale) {
        staleCount++;
        return false;
      }
      const current = rows.get(key);
      const currentVersion = current ? String(current.version) : "0";
      if (currentVersion !== version) {
        staleCount++;
        return false;
      }
      rows.set(key, { value, version: (current?.version ?? 0) + 1 });
      return true;
    },
    async list(prefix = ""): Promise<string[]> {
      return [...rows.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
  };
}

describe("kit/thread.js — versioned candle helper & call() removal", () => {
  test("call() is no longer exported from agentix:thread", () => {
    expect("call" in kit).toBe(false);
    expect((kit as Record<string, unknown>).call).toBeUndefined();
  });

  test("two concurrent keep() writers into the same 500-bar chunk merge cleanly and preserve every bar", async () => {
    const store = createMemoryVersionedStore({ delayBeforePutMs: 5 });
    const ms = msOf("1m");
    const base = 1_700_000_000_000 - (1_700_000_000_000 % (500 * ms));
    const assets = ["ETH", "USDC"];

    const writerA = [
      barItem(base + 0 * ms, ms, { open: 100, high: 101, low: 99, close: 100.5, volume: 10 }),
      barItem(base + 2 * ms, ms, { open: 102, high: 103, low: 101, close: 102.5, volume: 12 }),
    ];
    const writerB = [
      barItem(base + 1 * ms, ms, { open: 101, high: 102, low: 100, close: 101.5, volume: 11 }),
      barItem(base + 3 * ms, ms, { open: 103, high: 104, low: 102, close: 103.5, volume: 13 }),
    ];

    await Promise.all([
      keep(store, { source: "binance-testnet", assets, interval: "1m" }, writerA),
      keep(store, { source: "binance-testnet", assets, interval: "1m" }, writerB),
    ]);

    expect(store.staleCount).toBeGreaterThanOrEqual(1);
    const keys = await store.list("bars/");
    expect(keys).toHaveLength(1);

    const saved = JSON.parse((await store.get(keys[0]!)) ?? "[]");
    expect(saved.map((b: { time: number }) => b.time)).toEqual([
      base + 0 * ms,
      base + 1 * ms,
      base + 2 * ms,
      base + 3 * ms,
    ]);
  });

  test("stale put is refused (false) and retried until it succeeds", async () => {
    const store = createMemoryVersionedStore();
    const ms = msOf("1h");
    const base = 1_700_000_000_000 - (1_700_000_000_000 % (500 * ms));
    const assets = ["BTC", "USDT"];

    let injected = false;
    const originalRead = store.read.bind(store);
    const flakyStore = {
      ...store,
      async read(key: string) {
        const res = await originalRead(key);
        if (!injected) {
          injected = true;
          // Simulate another writer sneaking in between read() and put()
          await store.put(
            key,
            JSON.stringify([barItem(base, ms, { open: 50000, high: 50100, low: 49900, close: 50050, volume: 5 })]),
            res.version,
          );
        }
        return res;
      },
    };

    const incoming = [barItem(base + ms, ms, { open: 50050, high: 50200, low: 50000, close: 50150, volume: 8 })];
    await keep(flakyStore, { source: "binance-testnet", assets, interval: "1h" }, incoming);

    expect(store.staleCount).toBe(1);
    const keys = await store.list("bars/");
    const saved = JSON.parse((await store.get(keys[0]!)) ?? "[]");
    expect(saved).toHaveLength(2);
    expect(saved.map((b: { time: number }) => b.time)).toEqual([base, base + ms]);
  });

  test("persistent version clashes throw Says venue_down after 20 tries", async () => {
    const store = createMemoryVersionedStore({ alwaysStale: true });
    const ms = msOf("1m");
    const item = barItem(1_700_000_040_000, ms, { open: 1, high: 2, low: 1, close: 2, volume: 1 });

    await expect(keep(store, { source: "binance-testnet", assets: ["ETH", "USDC"], interval: "1m" }, [item])).rejects.toThrow(Says);
    expect(store.putCalls).toBe(20);
  });

  test("testnet and mainnet bars of the same asset pair and interval never share a key", async () => {
    const store = createMemoryVersionedStore();
    const ms = msOf("1h");
    const t = 1_700_000_000_000 - (1_700_000_000_000 % ms);
    const assets = ["ETH", "USDT"];

    await keep(store, { source: "binance-testnet", assets, interval: "1h" }, [
      barItem(t, ms, { open: 1000, high: 1010, low: 990, close: 1005, volume: 1 }),
    ]);
    await keep(store, { source: "binance-mainnet", assets, interval: "1h" }, [
      barItem(t, ms, { open: 3000, high: 3010, low: 2990, close: 3005, volume: 99 }),
    ]);

    const keys = await store.list("bars/");
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys.some((k) => k.includes("binance-testnet"))).toBe(true);
    expect(keys.some((k) => k.includes("binance-mainnet"))).toBe(true);

    const testnetBars = await keptBars(
      store,
      { source: "binance-testnet", assets, interval: "1h", from: t, to: t + ms },
      async () => [],
      { now: t + 2 * ms },
    );
    const mainnetBars = await keptBars(
      store,
      { source: "binance-mainnet", assets, interval: "1h", from: t, to: t + ms },
      async () => [],
      { now: t + 2 * ms },
    );

    expect(testnetBars[0]?.body.open).toBe(1000);
    expect(mainnetBars[0]?.body.open).toBe(3000);
  });

  test("missing or empty source is rejected", async () => {
    const store = createMemoryVersionedStore();
    const ms = msOf("1m");
    const item = barItem(1_700_000_040_000, ms, { open: 1, high: 1, low: 1, close: 1, volume: 1 });

    await expect(keep(store, { source: "", assets: ["ETH", "USDC"], interval: "1m" }, [item])).rejects.toThrow(TypeError);
    await expect(keep(store, { source: "   ", assets: ["ETH", "USDC"], interval: "1m" }, [item])).rejects.toThrow(TypeError);
  });

  test("read-only store fails keep() cleanly while keptBars with keepFetched: false still reads", async () => {
    const store = createMemoryVersionedStore({ readOnly: true });
    const ms = msOf("1m");
    const t = 1_700_000_000_000 - (1_700_000_000_000 % ms);
    const assets = ["paper:eth", "paper:usdc"];
    const item = barItem(t, ms, { open: 4200, high: 4210, low: 4190, close: 4205, volume: 50 });

    await expect(keep(store, { source: "paper-net", assets, interval: "1m" }, [item])).rejects.toThrow(/read-only/);

    const bars = await keptBars(
      store,
      { source: "paper-net", assets, interval: "1m", from: t, to: t + ms },
      async () => [item],
      { keepFetched: false, now: t + 2 * ms },
    );
    expect(bars).toHaveLength(1);
    expect(bars[0]?.body.close).toBe(4205);
  });

  test("assetsOfWord, barList, and marketRooms work as expected", async () => {
    expect(assetsOfWord("paper%3Aeth-paper%3Ausdc")).toEqual(["paper:eth", "paper:usdc"]);

    const ms = msOf("1m");
    const items = [
      barItem(60_000, ms, { open: 1, high: 2, low: 1, close: 2, volume: 10 }),
      barItem(120_000, ms, { open: 2, high: 3, low: 2, close: 3, volume: 20 }),
    ];
    const [list, meta] = barList(items, 2);
    expect(list.map((b: { time: number }) => b.time)).toEqual([120_000, 60_000]);
    expect(meta).toEqual({ time: 120_000, visible_at: 180_000 });

    const published: Array<{ room: string; body: unknown; meta: unknown }> = [];
    const mr = marketRooms({
      name: "paper-net",
      bars: async () => items,
      quote: async () => ({ bid: "3", ask: "3", as_of: 180_000 }),
      quoteClock: "5s",
    });
    mr.onRooms([
      { name: "market.paper-net.paper%3Aeth-paper%3Ausdc.bar.1m", assets: "paper%3Aeth-paper%3Ausdc", last: 2 },
      { name: "market.paper-net.paper%3Aeth-paper%3Ausdc.quote", assets: "paper%3Aeth-paper%3Ausdc", last: 1 },
    ]);
    await mr.on("clock.1m", [{ time: 180_000 }], {}, (room: string, body: unknown, m: unknown) => {
      published.push({ room, body, meta: m });
    });
    await mr.on("clock.5s", [{ time: 180_000 }], {}, (room: string, body: unknown, m: unknown) => {
      published.push({ room, body, meta: m });
    });
    expect(published).toHaveLength(2);
    expect(published[0]?.room).toBe("market.paper-net.paper%3Aeth-paper%3Ausdc.bar.1m");
    expect(published[1]?.room).toBe("market.paper-net.paper%3Aeth-paper%3Ausdc.quote");
  });
});
