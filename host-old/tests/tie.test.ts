// 9.4b part 2: a tie inside one bar, settled from smaller bars.
// The pure helpers engines use when a stop and a take profit could both fire in one bar:
// which price was touched first inside the bar (from smaller bars of the same coin), and,
// with none, which loses more ("it fills the one that loses more", strategies.mdx).
import { describe, expect, test } from "bun:test";
import { firstTouched, losesMore } from "../src/threads/kit/fill.js";

// A tie bar of 5 minutes: stop at 95 (the low level), take profit at 108 (the high level).
// Smaller 1-minute bars over [0, 300s): which one touches a level first decides.
const SUB = [
  [0, 100, 105, 98, 101, 1], // neither level (h<108, l>95)
  [60, 101, 110, 97, 108, 1], // high touched first here (h 110 >= 108)
  [120, 108, 109, 91, 95, 1], // low touched afterwards (l 91 <= 95)
  [180, 95, 111, 96, 110, 1], // high again (no low)
  [240, 110, 111, 109, 110, 1], // neither
] as any;

describe("firstTouched", () => {
  test("the high level is touched first, in the 1m bar that reaches it", () => {
    expect(firstTouched(SUB, "95", "108")).toBe("high");
  });

  test("when the low level comes first it's the low, not the high", () => {
    const earlier = [
      [0, 100, 105, 94, 98, 1], // low touched immediately (l 94 <= 95)
      [60, 98, 110, 97, 108, 1], // high afterwards
    ] as any;
    expect(firstTouched(earlier, "95", "108")).toBe("low");
  });

  test("when one smaller bar contains both levels it can't say: null", () => {
    const straddle = [
      [0, 100, 120, 90, 100, 1], // both levels inside one 1m bar
    ] as any;
    expect(firstTouched(straddle, "95", "110")).toBeNull();
  });

  test("when no smaller bar touches either level it's null (the guess rule)", () => {
    const none = [
      [0, 100, 102, 98, 101, 1], // neither level (h<108, l>95)
    ] as any;
    expect(firstTouched(none, "95", "108")).toBeNull();
  });

  test("no smaller bars at all: null", () => {
    expect(firstTouched([], "95", "108")).toBeNull();
  });
});

// With no smaller bars, "the one that loses more": between two exit levels of one trade the
// loser tantamount to a worse price vs the trade's entry. A long trade's exits are sells; the
// lower one loses more. A short's are buys; the higher loses more.
describe("losesMore", () => {
  test("a sell-exit pair: the lower price loses more", () => {
    expect(losesMore("95", "108", "sell")).toBe("a");
    expect(losesMore("108", "95", "sell")).toBe("b");
  });

  test("a buy-exit pair: the higher price loses more", () => {
    expect(losesMore("105", "98", "buy")).toBe("a");
    expect(losesMore("98", "105", "buy")).toBe("b");
  });
});

import { readFileSync } from "node:fs";
import { load, wasmFile } from "../../packages/tradespace/src/strategy/reflex/cel_wasm/load";
import { runBatch, type Reflex } from "../src/reflex/backtest-impl";

const CEL = async () => { await load(readFileSync(wasmFile)); return globalThis as unknown as Reflex; };

// The engine itself (runBatch), not the helpers: stop and target inside one bar, settled from the
// 1m bars read by nothing — the tie path the Engine's stop gating depends on.
const T0 = 1_700_000_000_000;
const M = 3_600_000;
const bar1h = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;
const sub = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1] as any;
const INSTRU = JSON.parse('{\"assets\":[\"x:OPEN\",\"x:USDC\"],\"display\":\"OPEN/USDC\",\"kind\":\"spot\",\"base\":\"paper:eth\",\"quote\":\"paper:usdc\",\"quote_decimals\":6,\"settle\":\"paper:usdc\",\"price_asset\":\"paper:usdc\",\"qty_asset\":\"paper:eth\",\"qty_decimals\":18,\"contract_size\":\"1\",\"contract_asset\":\"paper:eth\",\"min_qty\":\"0.001\",\"lot_step\":\"0.001\",\"tick_size\":\"0.01\"}');
const batchOf = (bars: any[], others: any, entry: any) => ({
  assets: ["x:OPEN", "x:USDC"], thread: "parity-net",
  trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
  bars, ms: M, first: 0, others, data: {}, fingerprint: "x",
  blocks: [{ kind: "probe", name: "p", code: "close(0) > 99.5" }, { kind: "auto_exit", name: "x", code: "false" }] as any,
  entry,
  rules: { orb: {}, sector: {} } as any,
  allowed: { modes: ["spot"], stop: true, kinds: ["spot"] } as any,
  instrument: INSTRU,
  starting: null, thresholds: [], usd: null, hasUsdLimit: false,
  recorded: [], disarmed: [], gaps: [], costs: [{ fee_bps: 10, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }],
  feeIn: "received", values: {}, sweep: [], cost_sources: {},
  file: null, surface: null, events: [], toolAnswered: {}, scoutAnswered: {},
} as any);
describe("the engine, through runBatch", () => {
  test("take profit touched first in the 1m bars: basis target, price exactly the target, no guess", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const r: any = await runBatch(batchOf(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" }), await CEL());
    expect(r.fills).toHaveLength(2);
    expect(r.fills[1].basis).toBe("target");
    expect(r.fills[1].price).toBe("105");
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });
  test("no smaller bars: the engine guesses the stop and says so", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const r: any = await runBatch(batchOf(bars, {}, { stop: "close(0) * 0.99", target: "close(0) * 1.05" }), await CEL());
    expect(r.fills[1].basis).toBe("stop");
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(true);
  });
  test("the tie is measured from the fitted stop's tick-rounded trigger, not the raw level", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 106, 99.008, 95)];
    const small = [sub(t, 100, 100, 99.008, 100), sub(t + 60_000, 100, 106, 99.9, 100)];
    const r: any = await runBatch(batchOf(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99005", target: "close(0) * 1.05" }), await CEL());
    expect(r.fills[1].basis).toBe("stop");
    expect(r.fills[1].price).toBe("98.91099");
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });
  test("a stop whose fitted trigger is never touched does not fire", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 100, 99.9, 95)];
    const r: any = await runBatch(batchOf(bars, {}, { stop: "close(0) * 0.99" }), await CEL());
    expect(r.fills).toHaveLength(1);
    expect(r.fills[0].basis).toBe("open");
    expect(r.still_open).toBe(1);
  });
  test("the engine steps down past a straddling coarse interval to the finer bar", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const r: any = await runBatch(batchOf(bars, { "15m": { ms: 900_000, bars: [[t, 100, 115, 95, 100, 1]] }, "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" }), await CEL());
    expect(r.fills[1].basis).toBe("target");
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });
});
