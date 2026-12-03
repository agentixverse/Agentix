import { describe, expect, test } from "bun:test";

import { makeInProcessInstance, replayBatch, type Batch } from "../../src/reflex/replay";
import { batchEvents } from "../../src/reflex/studio";

const T0 = 1_700_000_000_000;
const M = 60_000;
const bar = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;

const instrument = JSON.parse(
  '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
);

// F10: While a close is in flight in replay, a second close ask must mirror live (`door-bridge.ts`):
// answer `status: "failed"` ("nothing to sell until what is in flight settles"), never a phantom
// `status: "resting"` that leaves the ask hanging.
describe("F10: replay closeMission while a close is in flight", () => {
  test("answers failed instead of resting when a close is already in flight", async () => {
    const file = JSON.stringify({
      agentix: 2,
      name: "f10-in-flight",
      directions: "t",
      explore: "once",
      uses: {
        main: { orb: "parity-net" },
      },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.1m", assets: ["pair"], last: 1, wake: "each" },
      },
      tree: {
        id: "n_top",
        kind: "all",
        title: "top",
        children: [
          {
            id: "n_sell_line",
            kind: "line",
            title: "sell-side",
            children: [
              { id: "n_sell_gate", kind: "wait", title: "sell-gate", if: "bars.body[0].close == 90.0" },
              {
                id: "n_sell",
                kind: "call",
                title: "sell",
                tags: ["exit"],
                tool: "main.close",
                deadline: "1h",
                input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
              },
            ],
          },
          {
            id: "n_sell_line_2",
            kind: "line",
            title: "sell-side-2",
            children: [
              { id: "n_sell_gate_2", kind: "wait", title: "sell-gate-2", if: "bars.body[0].close == 90.0" },
              {
                id: "n_sell_2",
                kind: "call",
                title: "sell-2",
                tags: ["exit"],
                tool: "main.close",
                try: true,
                deadline: "1h",
                input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
              },
            ],
          },
          {
            id: "n_if",
            kind: "if",
            title: "pick",
            if: "bars.body[0].close >= 100.0",
            then: [
              {
                id: "n_buy",
                kind: "call",
                title: "buy",
                tags: ["entry"],
                tool: "main.trade",
                deadline: "1h",
                input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "50.0" } } } },
                as: "entry",
              },
              { id: "n_hold", kind: "wait", title: "hold", if: "bars.body[0].close > 1000.0" },
            ],
            else: [
              { id: "n_noop", kind: "wait", title: "noop", if: "true" },
            ],
          },
        ],
      },
    });

    const bars = [
      bar(T0 + 0 * M, 110, 110, 110, 110),
      bar(T0 + 1 * M, 110, 110, 110, 110),
      bar(T0 + 2 * M, 110, 110, 110, 110),
      bar(T0 + 3 * M, 110, 110, 100, 100),
      bar(T0 + 4 * M, 100, 100, 90, 90),
      bar(T0 + 5 * M, 90, 90, 90, 90),
      bar(T0 + 6 * M, 90, 90, 90, 90),
      bar(T0 + 7 * M, 90, 90, 90, 90),
    ];

    const events = batchEvents({
      file,
      interval: "1m",
      from: T0,
      to: T0 + 8 * M,
      ms: M,
      bars,
      others: {},
      data: {},
      thread: "parity-net",
      assets: ["x:OPEN", "x:USDC"],
      missions: [],
    });

    const batch: Batch = {
      assets: ["x:OPEN", "x:USDC"],
      thread: "parity-net",
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
      bars,
      ms: M,
      first: 0,
      others: {},
      data: {},
      fingerprint: "f10",
      blocks: [],
      entry: null as never,
      rules: { orb: {}, sector: {} } as never,
      allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot"] },
      instrument: instrument as never,
      starting: null,
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 0, delay_ms: 120_000, volume_share_bps: 10_000 }],
      feeIn: "received",
      values: {},
      sweep: [],
      cost_sources: {},
      file,
      surface: "{}",
      events,
      toolAnswered: {},
      scoutAnswered: {},
    } as never;

    const link = await makeInProcessInstance();
    const replies: { connection?: string; body?: { ask?: string; status?: string; reason?: string }; error?: { kind?: string; message?: string } }[] = [];
    const innerTake = link.take;
    link.take = (e: unknown) => {
      replies.push(JSON.parse(JSON.stringify(e)));
      return innerTake(e);
    };

    const [report] = await replayBatch(batch, link);
    expect(report!.fills).toHaveLength(2);

    // A failed order reaches the strategy as an error, as live's runtime sends it; a resting one as a body.
    const venueReplies = replies
      .filter((r) => r.connection === "main")
      .map((r) => r.body ?? { status: "failed", reason: r.error?.message });

    const failed = venueReplies.find((r) => r.status === "failed");
    expect(failed?.reason).toBe("nothing to sell until what is in flight settles");
    expect(venueReplies.filter((r) => r.status === "resting")).toHaveLength(0);
  }, 30_000);
});
