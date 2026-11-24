// F22 (D1 part 1): replay builds events lazily inside the worker from compact bars,
// omits unsubscribed clock.<interval> events, and hashes off the main thread.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents } from "../../src/reflex/studio";
import { replayBatch, streamBatchEvents } from "../../src/reflex/replay";
import type { Bar } from "../../src/reflex/bars";

const parityManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([parityManifest]).surface;

const T0 = 1_700_000_000_000;
const H = 3_600_000;
const bar1h = (t: number, c: number): Bar => [t, c, c + 1, c - 1, c, 1_000_000];
const INSTRU = JSON.parse(
  '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
);
const TRADE = {
  spot: {
    assets: ["x:OPEN", "x:USDC"],
    side: "buy",
    qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
    type: "market",
  },
} as any;

const barOnlyStrategy = JSON.stringify({
  agentix: 1,
  name: "bar-only",
  directions: "bar-only",
  explore: "once",
  connections: {
    bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1h", assets: [["x:OPEN", "x:USDC"]], last: 2, wake: "each" },
    venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
  },
  tree: {
    type: "line",
    title: "main",
    id: "n_1",
    children: [
      { type: "listen", title: "rise", on: "bars", pass: "size(bars.body) >= 2 && bars.body[0].close > bars.body[1].close", id: "n_1_1" },
      {
        type: "order",
        title: "buy",
        via: "venue",
        bound: "once",
        fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
        ask: { deadline: "1h", catch: "up" },
        id: "n_1_2",
      },
      {
        type: "order",
        title: "stop",
        via: "venue",
        bound: "once",
        fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } },
        ask: { deadline: "1h", catch: "up" },
        id: "n_1_3",
      },
    ],
  },
});

const clockStrategy = JSON.stringify({
  agentix: 1,
  name: "clock-sub",
  directions: "clock-sub",
  explore: "once",
  connections: {
    bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1h", assets: [["x:OPEN", "x:USDC"]], last: 2, wake: { every: "1h" } },
    venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
  },
  tree: {
    type: "line",
    title: "main",
    id: "n_1",
    children: [
      { type: "listen", title: "rise", on: "bars", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
    ],
  },
});

describe("F22 (D1 part 1): worker-side lazy event building & unsubscribed clock suppression", () => {
  test("streamBatchEvents omits clock.<interval> when unsubscribed and emits it when subscribed", () => {
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 110), bar1h(T0 + 2 * H, 120)];
    const baseInput = {
      interval: "1h",
      from: T0,
      to: T0 + 3 * H,
      ms: H,
      bars,
      others: {},
      data: {},
      thread: "parity-net",
      assets: ["x:OPEN", "x:USDC"] as [string, string],
      missions: [],
    };
    const noClock = [...streamBatchEvents({ ...baseInput, file: barOnlyStrategy })];
    expect(noClock.filter((e) => e.kind === "clock")).toEqual([]);
    expect(noClock.filter((e) => e.kind === "data")).toHaveLength(3);

    const withClock = [...streamBatchEvents({ ...baseInput, file: clockStrategy })];
    expect(withClock.filter((e) => e.kind === "clock").map((e) => e.time)).toEqual([T0, T0 + H, T0 + 2 * H]);
  });

  test("replayBatch produces identical results when batch.events is omitted (compact bars only)", async () => {
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 110), bar1h(T0 + 2 * H, 120), bar1h(T0 + 3 * H, 120)];
    const events = batchEvents({
      file: barOnlyStrategy,
      interval: "1h",
      from: T0,
      to: T0 + 4 * H,
      ms: H,
      bars,
      others: {},
      data: {},
      thread: "parity-net",
      assets: ["x:OPEN", "x:USDC"],
      missions: [],
    });
    const baseBatch = {
      assets: ["x:OPEN", "x:USDC"],
      thread: "parity-net",
      trade: TRADE,
      bars,
      ms: H,
      first: 0,
      others: {},
      data: {},
      fingerprint: "x",
      blocks: [],
      entry: {},
      rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot"] },
      instrument: INSTRU,
      starting: null,
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file: barOnlyStrategy,
      surface,
      toolAnswered: {},
      scoutAnswered: {},
    } as any;

    const [eager] = await replayBatch({ ...baseBatch, events });
    const [lazy] = await replayBatch({
      ...baseBatch,
      events: undefined,
      interval: "1h",
      from: T0,
      to: T0 + 4 * H,
      missions: [],
    });
    expect(lazy!.fills).toEqual(eager!.fills);
    expect(lazy!.realized).toEqual(eager!.realized);
    expect(lazy!.fees).toEqual(eager!.fees);
    expect(lazy!.hash).toBe(eager!.hash);
  });
});
