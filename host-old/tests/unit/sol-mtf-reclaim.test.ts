import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { discoverReleases, listReleases, trustRelease } from "../../src/threads/releases";
import { composerCheck } from "../../src/composer/wasm";
import { installedSurface } from "../../src/composer/surface";
import { batchEvents, inTestOfFile, unsuppliedConnections } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";
import { Manifest } from "../../src/threads/manifest";

const THREADS_DIR = resolve(import.meta.dir, "../../../threads");
const STRATEGY_PATH = resolve(import.meta.dir, "../../../templates/sol-mtf-reclaim.json");
const STRATEGY = JSON.parse(readFileSync(STRATEGY_PATH, "utf8"));

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-sol-mtf-test-"));
  const db = openDatabase(join(dir, "agentix.db"));
  migrate(db);
  discoverReleases(db, THREADS_DIR, dir, () => {});
  for (const name of ["binance-testnet", "indicators"]) {
    const rel = listReleases(db).find((r) => r.name === name && r.state === "scanned");
    if (rel) trustRelease(db, rel.hash);
  }
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("sol-mtf-reclaim strategy on binance-testnet", () => {
  test("templates/sol-mtf-reclaim.json passes Composer checks with 0 refusals and venue_and_harness posture", () => {
    const { db, cleanup } = freshDb();
    try {
      const { surface } = installedSurface(db);
      const file = JSON.stringify(STRATEGY);
      const check = composerCheck(file, surface) as {
        passed: boolean;
        refusals?: unknown[];
        warnings?: unknown[];
        protection?: Array<{ posture: string; survives_offline: boolean; venue_stop_updates_on?: string }>;
      };
      expect(check.refusals ?? []).toEqual([]);
      expect(check.warnings ?? []).toEqual([]);
      expect(check.passed).toBe(true);
      expect(check.protection?.[0]?.posture).toBe("venue_and_harness");
      expect(check.protection?.[0]?.survives_offline).toBe(true);
      expect(check.protection?.[0]?.venue_stop_updates_on).toBe("bars");
    } finally {
      cleanup();
    }
  });

  test("replays 15m + 1h multi-timeframe bars cleanly with profit-gated trailing stop and zero refusals", async () => {
    const { db, cleanup } = freshDb();
    try {
      const { surface } = installedSurface(db);
      const file = JSON.stringify(STRATEGY);
      const binanceManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/binance-testnet/agx.json`, "utf8")));
      const indicatorsManifest = Manifest.parse(JSON.parse(readFileSync(`${THREADS_DIR}/indicators/agx.json`, "utf8")));

      const { disarmed } = inTestOfFile(file, {
        market: binanceManifest,
        trade: binanceManifest.capabilities.trade ?? {},
        dataThreads: [indicatorsManifest],
      });
      expect(disarmed.some((d) => d.block === "quotes" && d.in_test === "block")).toBe(true);

      // Build 260 15m bars (65 hours = 65 1h bars):
      // 0..209: steady uptrend so 1h EMA20 > EMA50 and 15m EMA20 > EMA50
      // 210: pullback bar dipping below 15m EMA20
      // 211: green reclaim bar closing above EMA20 with rising RSI < 60
      // 212..219: modest sub-+1R wiggle (profit-gated trailing stop must NOT move)
      // 220..259: strong rally past +1R (trailing stop activates) and up to +3R target
      const T0 = Date.UTC(2026, 0, 1);
      const M15 = 15 * 60_000;
      const H1 = 60 * 60_000;
      const bars15m: [number, number, number, number, number, number][] = [];
      for (let i = 0; i < 260; i++) {
        let open: number;
        let close: number;
        let low: number;
        let high: number;
        if (i < 206) {
          // Oscillating uptrend so 1h & 15m EMA20 > EMA50 while RSI14 stays realistic (~52-62)
          close = 150 + i * 0.22 + Math.sin(i * 0.9) * 1.4;
          open = i === 0 ? close - 0.1 : bars15m[i - 1]![4];
          high = Math.max(open, close) + 0.5;
          low = Math.min(open, close) - 0.5;
        } else if (i <= 210) {
          // 5-bar pullback dipping below 15m EMA20 and pulling RSI14 down to ~38-45
          open = bars15m[i - 1]![4];
          close = open - 0.95;
          low = close - 0.6;
          high = open + 0.15;
        } else if (i === 211) {
          // Bullish reclaim bar: green candle closing back above 15m EMA20 with rising RSI < 60
          open = bars15m[i - 1]![4];
          close = open + 3.4;
          low = open - 0.2;
          high = close + 0.3;
        } else if (i < 220) {
          // Sub-+1R chop (profit-gated trailing stop must NOT move yet)
          open = bars15m[i - 1]![4];
          close = open + (i % 2 === 0 ? 0.25 : -0.15);
          high = Math.max(open, close) + 0.35;
          low = Math.min(open, close) - 0.25;
        } else {
          // Rally past +1R (trailing stop activates) and up to +3R target
          open = bars15m[i - 1]![4];
          close = open + 0.95;
          high = close + 0.45;
          low = open - 0.2;
        }
        bars15m.push([T0 + i * M15, +open.toFixed(2), +high.toFixed(2), +low.toFixed(2), +close.toFixed(2), 500_000]);
      }

      const bars1h: [number, number, number, number, number, number][] = [];
      for (let i = 0; i + 3 < bars15m.length; i += 4) {
        const chunk = bars15m.slice(i, i + 4);
        bars1h.push([
          chunk[0]![0],
          chunk[0]![1],
          Math.max(...chunk.map((b) => b[2])),
          Math.min(...chunk.map((b) => b[3])),
          chunk[3]![4],
          chunk.reduce((s, b) => s + b[5], 0),
        ]);
      }

      const events = batchEvents({
        file,
        interval: "15m",
        from: T0,
        to: T0 + 260 * M15,
        ms: M15,
        bars: bars15m,
        others: { "1h": { bars: bars1h, ms: H1 } },
        data: {},
        thread: "binance-testnet",
        assets: ["binance:SOL", "binance:USDT"],
        missions: [],
      });

      const unsupplied = unsuppliedConnections(file, events, ["binance:SOL", "binance:USDT"]);
      expect(unsupplied).toContain("quotes");

      const instrument = {
        assets: ["binance:SOL", "binance:USDT"],
        display: "SOL/USDT",
        kind: "spot",
        base: "binance:SOL",
        quote: "binance:USDT",
        quote_decimals: 6,
        settle: "binance:USDT",
        price_asset: "binance:USDT",
        qty_asset: "binance:SOL",
        qty_decimals: 8,
        contract_size: "1",
        contract_asset: "binance:SOL",
        lot_step: "0.001",
        min_qty: "0.001",
        tick_size: "0.01",
      };

      const batch = {
        assets: ["binance:SOL", "binance:USDT"],
        thread: "binance-testnet",
        trade: {
          spot: {
            assets: ["binance:SOL", "binance:USDT"],
            side: "buy",
            type: "market",
            qty: { amount: "100000000", asset: "binance:SOL", decimals: 8 },
          },
        },
        bars: bars15m,
        ms: M15,
        first: 0,
        others: { "1h": { bars: bars1h, ms: H1 } },
        data: {},
        fingerprint: "sol-mtf-reclaim-test",
        blocks: [],
        entry: {},
        rules: { orb: {}, sector: {} },
        allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot"] },
        instrument,
        starting: [{ asset: "binance:USDT", amount: "10000000000", decimals: 6 }],
        thresholds: [],
        usd: null,
        hasUsdLimit: false,
        recorded: [],
        disarmed,
        gaps: [],
        costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000 }],
        feeIn: "received",
        values: { max_hold_ms: 86_400_000 },
        sweep: [],
        cost_sources: {},
        file,
        surface,
        events,
        toolAnswered: {},
        scoutAnswered: {},
        scout_pass: true,
        unsupplied,
      } as any;

      const [result] = await replayBatch(batch);
      expect(result).toBeDefined();
      expect(result!.refused).toEqual([]);
      expect(Array.isArray(result!.fills)).toBe(true);
      expect(result!.fills.length).toBeGreaterThanOrEqual(2);
    } finally {
      cleanup();
    }
  });
});
