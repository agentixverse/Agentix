// Build plan 9.4e: the replay rests limit, stop_loss_limit, and take_profit_limit sells
// using the paper venue's fill rule, cancels them on a whole close, and checks declared order types.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";
import { decimal, firedInBar } from "../../src/threads/kit/fill.js";
import type { Bar } from "../../src/reflex/bars";

const parityManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([parityManifest]).surface;

const T0 = 1_700_000_000_000;
const H = 3_600_000;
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

function strategyWithOrders(extraChildren: Record<string, unknown>[]) {
  return JSON.stringify({
    agentix: 2,
    name: "limit-sells-94e",
    directions: "limit-sells-94e",
    explore: "once",
    uses: {
      main: { orb: "parity-net" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] },
    },
    rooms: {
      bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 2, wake: "each" },
    },
    tree: {
      id: "n_1",
      kind: "line",
      title: "main",
      children: [
        { id: "n_1_0", kind: "wait", title: "first-bar", if: "bars.body[0].close > 0.0" },
        {
          id: "n_1_buy",
          kind: "call",
          title: "buy",
          tags: ["entry"],
          tool: "main.trade",
          deadline: "1h",
          input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } },
          as: "entry",
        },
        ...extraChildren,
      ],
    },
  });
}

async function runReplay(
  file: string,
  bars: Bar[],
  opts: { slippage_bps?: number; orderTypes?: Record<string, readonly string[]> } = {},
) {
  const events = batchEvents({
    file,
    interval: "1h",
    from: T0,
    to: T0 + bars.length * H,
    ms: H,
    bars,
    others: {},
    data: {},
    thread: "parity-net",
    assets: ["x:OPEN", "x:USDC"],
    missions: [],
  });
  const [report] = await replayBatch({
    assets: ["x:OPEN", "x:USDC"],
    thread: "parity-net",
    trade: TRADE,
    bars,
    ms: H,
    first: 0,
    others: {},
    data: {},
    fingerprint: "x",
    rules: { orb: {}, sector: {} },
    allowed: {
      modes: ["spot"],
      stop: true,
      oco: true,
      ...(opts.orderTypes ? { orderTypes: opts.orderTypes } : {}),
      kinds: ["spot"],
    },
    instrument: INSTRU,
    starting: null,
    thresholds: [],
    usd: null,
    hasUsdLimit: false,
    recorded: [],
    disarmed: [],
    gaps: [],
    costs: [{ fee_bps: 0, slippage_bps: opts.slippage_bps ?? 0, delay_ms: 0, volume_share_bps: 10000 }],
    feeIn: "received",
    values: {},
    sweep: [],
    cost_sources: {},
    file,
    surface,
    events,
    toolAnswered: {},
    scoutAnswered: {},
  } as any);
  return report!;
}

describe("9.4e: replay rests limit, stop_loss_limit, and take_profit_limit sells", () => {
  test("(a) a limit sell above the market rests and does not fill until a bar crosses it (no fidelity gap)", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_lim",
        kind: "call",
        title: "limit-sell",
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "limit", qty: { cel: "1.0" }, price: { cel: "115.0" } } },
        as: "lim_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "done", if: "lim_ord.state == 'filled'" },
    ]);
    const bars: Bar[] = [
      [T0, 100, 102, 99, 100, 1_000_000],
      [T0 + H, 100, 112, 99, 105, 1_000_000],
      [T0 + 2 * H, 105, 114, 104, 110, 1_000_000],
      [T0 + 3 * H, 110, 118, 109, 116, 1_000_000],
    ];
    const r = await runReplay(file, bars);
    expect(r.refused).toEqual([]);
    expect(r.fidelity_gaps).toEqual([]);
    const sells = r.fills.filter((f: any) => f.side === "sell");
    expect(sells).toHaveLength(1);
    expect((sells[0] as any).at).toBe(T0 + 4 * H);
    expect((sells[0] as any).price).toBe("115");
  });

  test("(b) a stop_loss_limit triggers on one bar, rests at its limit, and fills on a later bar that reaches the limit", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_sll",
        kind: "call",
        title: "sll",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss_limit", qty: { cel: "entry.qty" }, trigger_price: { cel: "95.0" }, price: { cel: "94.0" } } },
        as: "sll_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "done", if: "sll_ord.state == 'filled'" },
    ]);
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 102, 98, 100, 1_000_000],
      [T0 + 2 * H, 90, 92, 88, 91, 1_000_000],
      [T0 + 3 * H, 93, 96, 92, 95, 1_000_000],
    ];
    const r = await runReplay(file, bars);
    expect(r.refused).toEqual([]);
    expect(r.fidelity_gaps).toEqual([]);
    const sells = r.fills.filter((f: any) => f.side === "sell");
    expect(sells).toHaveLength(1);
    expect((sells[0] as any).at).toBe(T0 + 4 * H);
    expect((sells[0] as any).price).toBe("94");
  });

  test("(c) a take_profit_limit triggers on one bar, rests at its limit, and fills on a later bar that reaches the limit", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_tpl",
        kind: "call",
        title: "tpl",
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "take_profit_limit", qty: { cel: "1.0" }, trigger_price: { cel: "110.0" }, price: { cel: "112.0" } } },
        as: "tpl_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "done", if: "tpl_ord.state == 'filled'" },
    ]);
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 105, 99, 104, 1_000_000],
      [T0 + 2 * H, 104, 111, 103, 109, 1_000_000],
      [T0 + 3 * H, 109, 114, 108, 113, 1_000_000],
    ];
    const r = await runReplay(file, bars);
    expect(r.refused).toEqual([]);
    expect(r.fidelity_gaps).toEqual([]);
    const sells = r.fills.filter((f: any) => f.side === "sell");
    expect(sells).toHaveLength(1);
    expect((sells[0] as any).at).toBe(T0 + 4 * H);
    expect((sells[0] as any).price).toBe("112");
  });

  test("(d) a whole close cancels resting limit-type sells first, so they never fill later", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_lim",
        kind: "call",
        title: "limit-sell",
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "limit", qty: { cel: "0.5" }, price: { cel: "120.0" } } },
        as: "lim_ord",
      },
      {
        id: "n_1_stop",
        kind: "call",
        title: "stop",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "50.0" } } },
        as: "stop_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "exit-signal", if: "bars.body[0].close <= 95.0" },
      {
        id: "n_1_close",
        kind: "call",
        title: "market-close",
        tags: ["exit"],
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "market", qty: { cel: "1.0" } } },
      },
    ]);
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 101, 94, 95, 1_000_000],
      [T0 + 2 * H, 95, 96, 94, 95, 1_000_000],
      [T0 + 3 * H, 125, 130, 124, 128, 1_000_000],
    ];
    const r = await runReplay(file, bars);
    expect(r.refused).toEqual([]);
    const sells = r.fills.filter((f: any) => f.side === "sell");
    expect(sells).toHaveLength(1);
    expect((sells[0] as any).price).toBe("95");
    expect((sells[0] as any).at).toBe(T0 + 2 * H);
  });

  test("(e) replay refuses a limit-type sell whose order type is not declared in batch.allowed.orderTypes", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_lim",
        kind: "call",
        title: "limit-sell",
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "limit", qty: { cel: "1.0" }, price: { cel: "115.0" } } },
        as: "lim_ord",
      },
      {
        id: "n_1_stop",
        kind: "call",
        title: "stop",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } } },
        as: "stop_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "done", if: "lim_ord.state == 'filled' || stop_ord.state == 'filled'" },
    ]);
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 120, 99, 118, 1_000_000],
      [T0 + 2 * H, 118, 125, 117, 122, 1_000_000],
    ];
    const r = await runReplay(file, bars, { orderTypes: { spot: ["market", "stop_loss"] } });
    expect(r.refused.map((x) => `${x.step}:${x.reason}`)).toContain("kind:parity-net doesn't declare limit orders");
    // composer/missions rule 6: the refused sell has no `try`, so the mission, holding money, is flattened at market.
    expect(r.kills.some((k: any) => k.id.startsWith("mission_aborted:") && k.level === "flatten")).toBe(true);
    expect(r.fills.filter((f: any) => f.side === "sell" && f.basis !== "open")).toEqual([]);
  });

  test("(f) replay and paper venue (firedInBar) agree on limit sell fill price with slippage and bar-open gap", async () => {
    const file = strategyWithOrders([
      {
        id: "n_1_lim",
        kind: "call",
        title: "limit-sell",
        tool: "main.trade",
        deadline: "1h",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "limit", qty: { cel: "1.0" }, price: { cel: "110.0" } } },
        as: "lim_ord",
      },
      {
        id: "n_1_stop",
        kind: "call",
        title: "stop",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "1h",
        // The limit sell already holds the quantity, so this stop is refused; the strategy handles that (try) and waits
        // on its limit, so the test is about the limit's fill price, not about an abort.
        try: true,
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: "80.0" } } },
        as: "stop_ord",
      },
      { id: "n_1_wait", kind: "wait", title: "done", if: "lim_ord.state == 'filled' || (stop_ord.ok && stop_ord.value.state == 'filled')" },
    ]);
    const capBar: Bar = [T0 + 2 * H, 110.2, 112, 109, 111, 1_000_000];
    const bars: Bar[] = [
      [T0, 100, 101, 99, 100, 1_000_000],
      [T0 + H, 100, 105, 99, 104, 1_000_000],
      capBar,
    ];
    const slippageBps = 50;
    const paperFill = firedInBar({ order_type: "limit", side: "sell", price: "110" }, capBar, slippageBps, { openSide: "buy", closeSide: "sell" });
    expect(paperFill).not.toBeNull();
    expect(decimal(paperFill!)).toBe("110");
    const r = await runReplay(file, bars, { slippage_bps: slippageBps });
    const sells = r.fills.filter((f: any) => f.side === "sell");
    expect(sells).toHaveLength(1);
    expect((sells[0] as any).price).toBe(decimal(paperFill!));
  });
});
