// F20 (D3): replay runs pure: true tools (such as threads/indicators/) on gather instead of marking them unmatched.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

const parityManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const indicatorsManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../../../threads/indicators/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([parityManifest, indicatorsManifest]).surface;

const T0 = 1_700_000_000_000;
const H = 3_600_000;
const bar1h = (t: number, c: number) => [t, c, c, c, c, 1_000_000] as any;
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

const strategyFile = JSON.stringify({
  agentix: 2,
  name: "native-indicator",
  directions: "native-indicator",
  explore: "once",
  uses: {
    main: { orb: "parity-net" },
    indicators: { thread: "indicators" },
  },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["x:OPEN", "x:USDC"],
    },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 5, wake: "each" },
  },
  tree: {
    id: "n_1",
    kind: "line",
    title: "main",
    children: [
      {
        id: "n_1_1",
        kind: "wait",
        title: "above-sma",
        if: "size(bars.body) >= 3 && indicators.sma({'real': bars.body.map(b, b.close), 'time_period': 3})[0] > 105.0",
      },
      {
        id: "n_1_2",
        kind: "call",
        title: "buy",
        tags: ["entry"],
        tool: "main.trade",
        deadline: "1h",
        input: {
          spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } },
        },
        as: "entry",
      },
      {
        id: "n_1_3",
        kind: "call",
        title: "stop",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "1h",
        input: {
          spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } },
        },
        as: "stop_ord",
      },
      {
        id: "n_1_4",
        kind: "wait",
        title: "stop filled",
        if: "stop_ord.state == 'filled'",
      },
    ],
  },
});

describe("F20 (D3): replay runs pure: true tools on gather", () => {
  test("a native indicator strategy using indicators.sma backtests with zero unmatched tool calls and fills on signal", async () => {
    const bars = [
      bar1h(T0, 100),
      bar1h(T0 + H, 100),
      bar1h(T0 + 2 * H, 100),
      bar1h(T0 + 3 * H, 120),
      bar1h(T0 + 4 * H, 120),
    ];
    const events = batchEvents({
      file: strategyFile,
      interval: "1h",
      from: T0,
      to: T0 + 5 * H,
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
      costs: [{ fee_bps: 0, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file: strategyFile,
      surface,
      events,
      toolAnswered: {},
      scoutAnswered: {},
    } as any;
    const [r] = await replayBatch(batch);
    expect(r).toBeDefined();
    expect(r!.unmatched.filter((u) => u.connection === "indicators.sma")).toEqual([]);
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).basis).toBe("open");
  });

  test("runPureTool handles jobs batching and returns null for non-indicator tools", async () => {
    const { runPureTool } = await import("../../src/reflex/pure-tools");
    const single = runPureTool("indicators.sma", { real: [100, 110, 120], time_period: 3 });
    expect(single).toEqual({ output: [110] });
    const batched = runPureTool("indicators.sma", {
      jobs: [
        { real: [100, 110, 120], time_period: 3 },
        { real: [100], time_period: 3 },
      ],
    });
    expect(batched && "output" in batched).toBe(true);
    const jobs = (batched as { output: { jobs: unknown[] } }).output.jobs;
    expect(jobs[0]).toEqual([110]);
    expect((jobs[1] as { error?: { kind?: string } }).error?.kind).toBe("refused");
    expect(runPureTool("other.tool", {})).toBeNull();
  });
});
