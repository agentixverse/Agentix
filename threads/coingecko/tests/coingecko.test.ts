import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Assets, Bars, Instrument, Instruments, Manifest, Quote } from "../../../packages/spec/index.ts";
import {
  FLAGSHIP_POOLS,
  INTERVAL_SPECS,
  REGISTRY_KEY,
  assetsPageFromRegistry,
  buildInstrument,
  clearCoingeckoCache,
  fetchPoolBars,
  fetchPoolQuote,
  fetchSolBenchmarkTool,
  plainDecimal,
  readPoolRegistry,
  resolvePoolTool,
  resolveSourceConfig,
  sanitizeErrorMessage,
} from "../logic/coingecko-core.js";

const THREAD_DIR = join(import.meta.dir, "..");
const REPO_ROOT = join(THREAD_DIR, "../..");
const TEMPLATES_DIR = join(REPO_ROOT, "templates");
const COMPOSER_WASM = join(REPO_ROOT, "packages/composer/dist/composer.wasm");

function createMemoryStore() {
  const data = new Map<string, { value: string; version: number }>();
  return {
    async read(key: string) {
      const hit = data.get(key);
      return hit ? { value: hit.value, version: hit.version } : { value: null, version: 0 };
    },
    async put(key: string, value: string, expectedVersion: number) {
      const hit = data.get(key);
      const currentVersion = hit ? hit.version : 0;
      if (currentVersion !== expectedVersion) return false;
      data.set(key, { value, version: currentVersion + 1 });
      return true;
    },
    snapshot() {
      return new Map(data);
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function loadComposerCheck() {
  if (!existsSync(COMPOSER_WASM)) {
    throw new Error(`Missing composer wasm at ${COMPOSER_WASM}`);
  }
  const module = new WebAssembly.Module(readFileSync(COMPOSER_WASM));
  const instance = new WebAssembly.Instance(module, {});
  const exports = instance.exports as Record<string, any>;
  const memory = exports.memory as WebAssembly.Memory;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const take = (result: bigint): string => {
    const ptr = Number(result >> 32n);
    const len = Number(result & 0xffffffffn);
    const text = dec.decode(new Uint8Array(memory.buffer, ptr, len));
    exports.composer_free(ptr, len);
    return text;
  };

  return (strategyObj: unknown, surfaceObj: unknown = {}) => {
    const parts = [JSON.stringify(strategyObj), JSON.stringify(surfaceObj)].map((text) => {
      const bytes = enc.encode(text);
      const ptr = exports.composer_alloc(bytes.length);
      new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
      return { ptr, len: bytes.length };
    });
    const result = exports.composer_check(...parts.flatMap((p) => [p.ptr, p.len])) as bigint;
    for (const p of parts) exports.composer_free(p.ptr, p.len);
    return JSON.parse(take(result));
  };
}

beforeEach(() => {
  clearCoingeckoCache();
});

describe("coingecko manifest & schemas", () => {
  test("agx.json validates cleanly against @agentix/spec Manifest schema", () => {
    const raw = JSON.parse(readFileSync(join(THREAD_DIR, "agx.json"), "utf8"));
    const parsed = Manifest.parse(raw);
    expect(parsed.name).toBe("coingecko");
    expect(parsed.capabilities?.simulated).toBe(true);
    expect(parsed.hosts).toEqual([
      "https://api.geckoterminal.com",
      "https://api.coingecko.com",
      "https://pro-api.coingecko.com",
    ]);
    expect(parsed.capabilities?.market_data?.intervals).toEqual(["5m", "15m", "1h", "4h", "1d"]);
    expect(parsed.capabilities?.market_data?.history_days).toBe(90);
    expect(parsed.capabilities?.market_data?.quotes).toBe(true);
    expect(parsed.tools?.resolve_pool).toBeDefined();
    expect(parsed.tools?.benchmark).toBeDefined();
  });

  test("all flagship instruments and assets conform to @agentix/spec schemas", async () => {
    const registry = await readPoolRegistry(null);
    const instruments = [...registry.values()].map(buildInstrument);

    expect(instruments.length).toBe(FLAGSHIP_POOLS.length);
    for (const inst of instruments) {
      expect(() => Instrument.parse(inst)).not.toThrow();
    }
    expect(() => Instruments.parse(instruments)).not.toThrow();

    const bonk = instruments.find((i) => i.assets[0] === "spl:bonk")!;
    expect(bonk.tick_size).toBe("0.0000000001");
    expect(bonk.lot_step).toBe("1");
    expect(bonk.min_qty).toBe("1");
    expect(bonk.tick_size).not.toMatch(/e/i);

    const sol = instruments.find((i) => i.assets[0] === "spl:sol")!;
    expect(sol.tick_size).toBe("0.0001");
    expect(sol.lot_step).toBe("0.001");
    expect(sol.min_qty).toBe("0.001");

    const assetsPage = assetsPageFromRegistry(registry, {});
    expect(() => Assets.parse(assetsPage)).not.toThrow();
    expect(assetsPage.items.some((a) => a.asset === "spl:usdc")).toBe(true);
    expect(assetsPage.items.some((a) => a.asset === "spl:bonk")).toBe(true);
  });

  test("plainDecimal never emits scientific notation for tiny prices", () => {
    expect(plainDecimal(1.842e-5, 12)).toBe("0.00001842");
    expect(plainDecimal(1.879043e-6, 12)).toBe("0.000001879043");
    expect(plainDecimal(142.350000, 6)).toBe("142.35");
    expect(plainDecimal(0, 6)).toBe("0");
    expect(plainDecimal(1.842e-5, 12)).toMatch(/^\d+(\.\d{1,18})?$/);
  });
});

describe("coingecko core unit tests (mocked fetch)", () => {
  test("resolve_pool prefers verified CoinGecko token over higher-reserve spoof and persists to store", async () => {
    const store = createMemoryStore();
    const mockFetch = async (url: string) => {
      expect(url).toContain("/search/pools?query=POPCAT");
      return jsonResponse({
        data: [
          {
            id: "solana_FakePool111111111111111111111111111111111",
            attributes: {
              address: "FakePool111111111111111111111111111111111",
              name: "POPCAT / SOL",
              base_token_price_usd: "0.0005",
              reserve_in_usd: "99999999",
              volume_usd: { h24: "50000" },
            },
            relationships: {
              base_token: { data: { id: "solana_FakeMint111" } },
              quote_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
              dex: { data: { id: "raydium" } },
            },
          },
          {
            id: "solana_RealPool222222222222222222222222222222222",
            attributes: {
              address: "RealPool222222222222222222222222222222222",
              name: "POPCAT / SOL",
              base_token_price_usd: "0.42",
              reserve_in_usd: "4500000",
              volume_usd: { h24: "1200000" },
            },
            relationships: {
              base_token: { data: { id: "solana_RealMint222" } },
              quote_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
              dex: { data: { id: "raydium" } },
            },
          },
        ],
        included: [
          {
            id: "solana_FakeMint111",
            attributes: { symbol: "POPCAT", name: "Fake Popcat", address: "FakeMint111", coingecko_coin_id: null },
          },
          {
            id: "solana_RealMint222",
            attributes: { symbol: "POPCAT", name: "Popcat", address: "RealMint222", coingecko_coin_id: "popcat" },
          },
          {
            id: "solana_So11111111111111111111111111111111111111112",
            attributes: { symbol: "SOL", name: "Wrapped SOL", address: "So11111111111111111111111111111111111111112" },
          },
          {
            id: "raydium",
            attributes: { name: "Raydium" },
          },
        ],
      });
    };

    const res = await resolvePoolTool({ query: "POPCAT", days: 30 }, { store }, { fetch: mockFetch as any });
    expect(res.pool_address).toBe("RealPool222222222222222222222222222222222");
    expect(res.asset_id).toBe("spl:popcat");
    expect(res.assets).toEqual(["spl:popcat", "spl:usdc"]);
    expect(res.dex).toBe("Raydium");
    expect(res.price_usd).toBeCloseTo(0.42, 6);

    // Persisted in store under registry/pools.json
    const stored = await store.read(REGISTRY_KEY);
    expect(stored.value).not.toBeNull();
    const registry = await readPoolRegistry(store);
    expect(registry.get("spl:popcat")?.pool_address).toBe("RealPool222222222222222222222222222222222");
    expect(() => Instrument.parse(buildInstrument(registry.get("spl:popcat")!))).not.toThrow();
  });

  test("fetchPoolBars paginates backward, filters open candles, and validates against Bars schema", async () => {
    const hourMs = INTERVAL_SPECS["1h"].stepMs;
    const nowMs = 1_760_000_000_000;
    const closedEnd = Math.floor(nowMs / hourMs) * hourMs;
    const from = closedEnd - 4 * hourMs;
    const to = closedEnd + hourMs; // includes an unclosed bar window that must be excluded

    const urls: string[] = [];
    const mockFetch = async (url: string) => {
      urls.push(url);
      if (!url.includes("before_timestamp")) {
        // Page 1: newest 2 closed bars + 1 unclosed bar (at closedEnd)
        return jsonResponse({
          data: {
            attributes: {
              ohlcv_list: [
                [closedEnd / 1000, 102, 104, 101, 103, 500], // unclosed (bar.time + hourMs > nowMs)
                [(closedEnd - hourMs) / 1000, 101, 103, 100, 102, 400],
                [(closedEnd - 2 * hourMs) / 1000, 100, 102, 99, 101, 300],
              ],
            },
          },
        });
      }
      // Page 2: older 2 closed bars
      return jsonResponse({
        data: {
          attributes: {
            ohlcv_list: [
              [(closedEnd - 3 * hourMs) / 1000, 99, 101, 98, 100, 200],
              [(closedEnd - 4 * hourMs) / 1000, 98, 100, 97, 99, 100],
            ],
          },
        },
      });
    };

    const bars = await fetchPoolBars(
      "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
      { interval: "1h", from, to },
      { fetch: mockFetch as any, now: nowMs, bypassCache: true },
    );

    expect(urls.length).toBe(2);
    expect(urls[1]).toContain("before_timestamp=");
    expect(bars.length).toBe(4);
    expect(bars.every((b) => b.time + hourMs <= nowMs)).toBe(true);
    expect(bars[0].time).toBe(closedEnd - 4 * hourMs);
    expect(bars[3].time).toBe(closedEnd - hourMs);
    // GeckoTerminal row[5] is USD volume (400 USD at close 102 -> ~3.92 base units)
    expect(bars[3].volume).toBeCloseTo(400 / 102, 6);

    const toolOutput = {
      items: bars
        .map((b) => ({
          time: b.time,
          visible_at: b.time + hourMs,
          body: { open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume },
        }))
        .reverse(),
    };
    expect(() => Bars.parse(toolOutput)).not.toThrow();
  });

  test("fetchPoolQuote formats tiny BONK prices as plain decimals and validates against Quote schema", async () => {
    const mockFetch = async () =>
      jsonResponse({
        data: {
          attributes: {
            base_token_price_usd: "0.000001879043",
          },
        },
      });

    const quote = await fetchPoolQuote("5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9", {
      fetch: mockFetch as any,
      now: 1_760_000_000_000,
      bypassCache: true,
    });

    expect(() => Quote.parse(quote)).not.toThrow();
    expect(quote.bid).not.toMatch(/e/i);
    expect(quote.ask).not.toMatch(/e/i);
    expect(Number(quote.ask)).toBeGreaterThan(Number(quote.bid));
  });

  test("fetchSolBenchmarkTool parses sorted points and redacts API keys on error", async () => {
    const okFetch = async () =>
      jsonResponse({
        prices: [
          [1_760_003_600_000, 151.2],
          [1_760_000_000_000, 149.8],
        ],
      });

    const res = await fetchSolBenchmarkTool({ days: 7 }, {}, { fetch: okFetch as any, bypassCache: true });
    expect(res.points).toEqual([
      { time: 1_760_000_000_000, price: 149.8 },
      { time: 1_760_003_600_000, price: 151.2 },
    ]);

    const secret = "CG-SuperSecretKey1234567890";
    const cfg = resolveSourceConfig({ COINGECKO_API_KEY: secret, COINGECKO_PLAN: "pro" });
    expect(cfg.mode).toBe("coingecko-pro");
    expect(cfg.dexHeaders["x-cg-pro-api-key"]).toBe(secret);

    const redacted = sanitizeErrorMessage(`Failed with x-cg-pro-api-key=${secret} and token=${secret}`, [secret]);
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("[REDACTED]");
  });
});

describe("composer_check validation of starter templates", () => {
  test("all 3 templates in templates/*.json pass composer_check with zero refusals", () => {
    const check = loadComposerCheck();
    const templateFiles = [
      "bonk-rsi-reversion.json",
      "sol-ema-pullback.json",
      "wif-dip-buyer.json",
    ];

    for (const file of templateFiles) {
      const strategy = JSON.parse(readFileSync(join(TEMPLATES_DIR, file), "utf8"));
      const answer = check(strategy, {});
      expect(answer.passed, `${file} failed composer_check: ${JSON.stringify(answer)}`).toBe(true);
    }
  });
});

describe("live public API smoke test (GeckoTerminal)", () => {
  test("resolves BONK and SOL live and fetches real closed 1h bars", async () => {
    const store = createMemoryStore();
    const bonk = await resolvePoolTool({ query: "BONK", days: 7 }, { store }, { bypassCache: true });
    expect(bonk.asset_id).toBe("spl:bonk");
    expect(bonk.pool_address.length).toBeGreaterThan(20);
    expect(bonk.price_usd).toBeGreaterThan(0);

    const sol = await resolvePoolTool({ query: "SOL", days: 7 }, { store }, { bypassCache: true });
    expect(sol.asset_id).toBe("spl:sol");
    expect(sol.pool_address.length).toBeGreaterThan(20);
    expect(sol.price_usd).toBeGreaterThan(0);

    const nowMs = Date.now();
    const from = nowMs - 48 * 3_600_000;
    const bars = await fetchPoolBars(bonk.pool_address, { interval: "1h", from, to: nowMs }, { now: nowMs, bypassCache: true });
    expect(bars.length).toBeGreaterThan(5);
    expect(bars.every((b) => b.time + 3_600_000 <= nowMs && b.close > 0)).toBe(true);

    const quote = await fetchPoolQuote(bonk.pool_address, { now: nowMs, bypassCache: true });
    expect(() => Quote.parse(quote)).not.toThrow();
    expect(quote.bid).not.toMatch(/e/i);
    expect(quote.ask).not.toMatch(/e/i);
  }, 20_000);
});
