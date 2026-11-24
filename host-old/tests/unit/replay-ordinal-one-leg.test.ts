import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

const manifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([manifest]).surface;
const T0 = 1_700_000_000_000;
const H = 3_600_000;
const bar1h = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;
const sub = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1] as any;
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

const strategyJson = (stopLimitPrice: string) =>
  JSON.stringify({
    agentix: 1,
    name: "ordinal-one-leg",
    directions: "ordinal-one-leg",
    explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1h", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: {
      type: "line",
      title: "t",
      id: "n_1",
      children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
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
          title: "stand-alone stop",
          via: "venue",
          bound: "once",
          fields: { side: "sell", type: "stop_loss", qty: { cel: "0.2" }, trigger_price: { cel: "90.0" } },
          ask: { deadline: "1h", catch: "up" },
          id: "n_1_3",
        },
        {
          type: "order",
          title: "oco",
          via: "venue",
          bound: "once",
          fields: {
            side: "sell",
            type: "oco",
            qty: { cel: "0.6" },
            stop_loss: { trigger_price: { cel: "99.0" }, price: { cel: stopLimitPrice } },
            take_profit: { trigger_price: { cel: "105.0" } },
          },
          ask: { deadline: "1h", catch: "up" },
          id: "n_1_4",
        },
      ],
    },
  });

const runReplay = async (file: string, bars: any[], others: any) => {
  const events = batchEvents({
    file,
    interval: "1h",
    from: bars[0][0],
    to: bars[bars.length - 1][0] + H,
    ms: H,
    bars,
    others,
    data: {},
    thread: "parity-net",
    assets: ["x:OPEN", "x:USDC"],
    missions: [],
  });
  const batch = {
    assets: ["x:OPEN", "x:USDC"],
    thread: "parity-net",
    trade: TRADE,
    bars,
    ms: H,
    first: 0,
    others,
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
    file,
    surface,
    events,
    toolAnswered: {},
    scoutAnswered: {},
  } as any;
  return (await replayBatch(batch))[0]!;
};

describe("F16: price-leg ordinal when only one leg executes in the finer bars", () => {
  test("picks the sole executable leg and flags guessed in fidelity_gaps instead of falling back to trigger-only firstTouched", async () => {
    const t = T0 + H;
    const file = strategyJson("107.0");
    // Parent 1h bar passes both legs' gates (low 98 trips stop 99, high 108 reaches stop limit 107 and target 105).
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 100, 108, 98, 105)];
    // In 1m bars: minute 0 touches stop trigger 99 first (so firstTouched = "low"), but never reaches stop limit 107.
    // Minute 1 executes target 105 (high 106 still < 107). Only target executes in the finer bars.
    const small = [
      sub(t, 98.5, 99, 98, 98.5),
      sub(t + 60_000, 105, 106, 105, 106),
    ];
    const r: any = await runReplay(file, bars, { "1m": { ms: 60_000, bars: small } });
    expect(r.fills.filter((f: any) => f.basis === "target")).toHaveLength(1);
    expect(r.fills.filter((f: any) => f.basis === "stop")).toHaveLength(0);
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(true);
  });

  test("keeps the parent bar window whole when coarse data is incomplete and only one leg executes in a coarse bar", async () => {
    const t = T0 + H;
    const file = strategyJson("98.0");
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 100, 106, 98, 105)];
    // Coarse 15m data is incomplete: missing [t, t + 15m), only has the second 15m bar where the stop executes.
    const b15 = [[t + 900_000, 98, 99, 98, 99, 1_000_000]];
    // Fine 1m data has target executing at t (inside the missing first 15m bar) BEFORE stop at t + 15m.
    const small = [
      sub(t, 105, 106, 105, 106),
      sub(t + 900_000, 98, 99, 98, 99),
    ];
    const r: any = await runReplay(file, bars, {
      "15m": { ms: 900_000, bars: b15 },
      "1m": { ms: 60_000, bars: small },
    });
    expect(r.fills.filter((f: any) => f.basis === "target")).toHaveLength(1);
    expect(r.fills.filter((f: any) => f.basis === "stop")).toHaveLength(0);
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });
});
