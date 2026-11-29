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

const strategyJson = (targetLimitPrice?: string) =>
  JSON.stringify({
    agentix: 2,
    name: "tp-fill",
    directions: "tp-fill",
    explore: "once",
    uses: {
      main: { orb: "parity-net" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] },
    },
    rooms: {
      bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 1, wake: "each" },
    },
    tree: {
      id: "n_1",
      kind: "line",
      title: "t",
      children: [
        { id: "n_1_1", kind: "wait", title: "gate", if: "true" },
        {
          id: "n_1_2",
          kind: "call",
          title: "buy",
          tags: ["entry"],
          tool: "main.trade",
          deadline: "1h",
          input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } },
          as: "entry",
        },
        {
          id: "n_1_3",
          kind: "call",
          title: "stand-alone stop",
          tags: ["stop"],
          tool: "main.trade",
          deadline: "1h",
          input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "0.2" }, trigger_price: { cel: "80.0" } } },
          as: "stop_ord",
        },
        targetLimitPrice !== undefined
          ? {
              id: "n_1_4",
              kind: "call",
              title: "oco",
              tool: "main.trade",
              deadline: "1h",
              input: {
                spot: {
                  assets: { cel: "pair" },
                  side: "sell",
                  type: "oco",
                  qty: { cel: "0.6" },
                  stop_loss: { trigger_price: { cel: "80.0" } },
                  take_profit: { trigger_price: { cel: "105.0" }, price: { cel: targetLimitPrice } },
                },
              },
              as: "tp_ord",
            }
          : {
              id: "n_1_4",
              kind: "call",
              title: "tp",
              tool: "main.trade",
              deadline: "1h",
              input: {
                spot: {
                  assets: { cel: "pair" },
                  side: "sell",
                  type: "take_profit",
                  qty: { cel: "0.6" },
                  trigger_price: { cel: "105.0" },
                },
              },
              as: "tp_ord",
            },
        { id: "n_1_5", kind: "wait", title: "done", if: "tp_ord.state == 'filled' || stop_ord.state == 'filled'" },
      ],
    },
  });

const runReplay = async (file: string, bars: any[], slippage_bps = 10) => {
  const events = batchEvents({
    file,
    interval: "1h",
    from: bars[0][0],
    to: bars[bars.length - 1][0] + H,
    ms: H,
    bars,
    others: {},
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
    costs: [{ fee_bps: 0, slippage_bps, delay_ms: 0, volume_share_bps: 10000 }],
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

describe("F17 (D4): plain take_profit gets bar-open gap and adverse slippage", () => {
  test("plain take_profit triggered inside a bar applies adverse slippage", async () => {
    const t = T0 + H;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 100, 108, 99, 106)];
    const r: any = await runReplay(strategyJson(), bars, 10);
    const tp = r.fills.find((f: any) => f.basis === "target");
    expect(tp).toBeDefined();
    expect(tp.price).toBe("104.895");
  });

  test("plain take_profit gapped at bar open fires at open with adverse slippage", async () => {
    const t = T0 + H;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 110, 112, 109, 111)];
    const r: any = await runReplay(strategyJson(), bars, 10);
    const tp = r.fills.find((f: any) => f.basis === "target");
    expect(tp).toBeDefined();
    expect(tp.price).toBe("109.89");
  });

  test("take_profit_limit keeps its capped limit rule (never fills below limit)", async () => {
    const t = T0 + H;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 100, 108, 99, 106)];
    const r: any = await runReplay(strategyJson("105.0"), bars, 10);
    const tp = r.fills.find((f: any) => f.basis === "target");
    expect(tp).toBeDefined();
    expect(tp.price).toBe("105");
  });
});
