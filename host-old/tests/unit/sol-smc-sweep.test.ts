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
const STRATEGY_PATH = resolve(import.meta.dir, "../../../templates/sol-smc-sweep.json");
const STRATEGY = JSON.parse(readFileSync(STRATEGY_PATH, "utf8"));

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-sol-smc-sweep-test-"));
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

describe("sol-smc-sweep strategy on binance-testnet", () => {
  test("templates/sol-smc-sweep.json passes Composer checks with 0 refusals, 0 warnings, and venue_and_harness posture", () => {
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

  test("replays 5m sell-side liquidity sweep + bullish OB reclaim + trailing stop with >=2 fills and 0 refusals", async () => {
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

      // Build 80 5m bars:
      // 0..34: range consolidation around 180 (establishes 9-bar SSL low around ~178.5, ATR ~1.0 -> atr/close ~0.0055 >= 0.0025)
      // 35: sweep bar dipping cleanly below SSL low (~177.8)
      // 36: bullish OB reclaim bar closing above SSL low (~179.6) with strong green body (>= 0.3 * ATR) & RSI < 65
      // 37..42: sub-+1R consolidation (profit-gated trailing stop holds)
      // 43..79: steady rally past +1R (trailing stop activates) and up to +2.8R target
      const T0 = Date.UTC(2026, 0, 1);
      const M5 = 5 * 60_000;
      const bars5m: [number, number, number, number, number, number][] = [];
      for (let i = 0; i < 80; i++) {
        let open: number;
        let close: number;
        let low: number;
        let high: number;
        if (i < 35) {
          close = 180.0 + Math.sin(i * 0.8) * 0.9;
          open = i === 0 ? 180.0 : bars5m[i - 1]![4];
          high = Math.max(open, close) + 0.45;
          low = Math.min(open, close) - 0.45;
        } else if (i === 35) {
          // Sweep below 9-bar SSL low (range < 2.5%)
          open = bars5m[i - 1]![4];
          close = 178.2;
          low = 177.6;
          high = open + 0.2;
        } else if (i === 36) {
          // Bullish OB reclaim bar closing above SSL low
          open = bars5m[i - 1]![4];
          close = 179.9;
          low = 178.0;
          high = 180.1;
        } else if (i < 43) {
          // Sub-+1R chop
          open = bars5m[i - 1]![4];
          close = open + (i % 2 === 0 ? 0.25 : -0.1);
          high = Math.max(open, close) + 0.3;
          low = Math.min(open, close) - 0.25;
        } else {
          // Rally past +1R and to +2.8R target
          open = bars5m[i - 1]![4];
          close = open + 0.75;
          high = close + 0.35;
          low = open - 0.15;
        }
        bars5m.push([T0 + i * M5, +open.toFixed(2), +high.toFixed(2), +low.toFixed(2), +close.toFixed(2), 250_000]);
      }

      const events = batchEvents({
        file,
        interval: "5m",
        from: T0,
        to: T0 + 80 * M5,
        ms: M5,
        bars: bars5m,
        others: {},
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
        bars: bars5m,
        ms: M5,
        first: 0,
        others: {},
        data: {},
        fingerprint: "sol-smc-sweep-test",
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
        values: { max_hold_ms: 14_400_000 },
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
