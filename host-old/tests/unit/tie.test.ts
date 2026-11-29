// 9.4b tie descent: when a stop and a take profit could both fire inside one bar — settle
// from smaller bars; with none to read, the exit that loses more wins. In the composer world a
// take profit rests like a place order (a resting take_profit ask), so it touches on a wick
// like the stop does (6.10a-master-r1 restores the 9.4b rule). The pure helpers engines use when
// a stop and a take profit could both fire in one bar: which price was touched first inside the
// bar (from smaller bars of the same coin), and, with none, which loses more ("it fills the one
// that loses more", strategies.mdx).
import { describe, expect, test } from "bun:test";
import { firstTouched, losesMore } from "../../src/threads/kit/fill.js";

// The words these exits speak: the shared fill takes a mode's own sides, so the test names spot's here.
const SPOT = { openSide: "buy", closeSide: "sell" } as const;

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
    expect(losesMore("95", "108", "sell", SPOT)).toBe("a");
    expect(losesMore("108", "95", "sell", SPOT)).toBe("b");
  });

  test("a buy-exit pair: the higher price loses more", () => {
    expect(losesMore("105", "98", "buy", SPOT)).toBe("a");
    expect(losesMore("98", "105", "buy", SPOT)).toBe("b");
  });
});

import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { strategy } from "../fixtures/template";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

// A stop and a close-triggered take profit both armed. When the stop's bar ALSO reaches the
// take-profit level (the close that would ask the exit), the replay charges the stop first.
const manifest = Manifest.parse(JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")));
const surface = surfaceOf([manifest]).surface;
const T0 = 1_700_000_000_000;
const M = 3_600_000;
const bar1h = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;
const sub = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1] as any;
const INSTRU = JSON.parse('{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}');
const TRADE = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any;
// The native strategies buy above 99.5 and rest either a stop or a full-position OCO.
const FILES: Record<string, string> = {
  "close(0) * 0.99|close(0) * 1.05": "tie-engine",
  "close(0) * 0.99005|close(0) * 1.05": "tie-engine-offtick",
  "close(0) * 0.99|": "tie-engine-stop-only",
};
const batchOf = async (bars: any[], others: any, entry: { stop: string; target?: string }, fixture?: string) => {
  const name = fixture ?? FILES[`${entry.stop}|${entry.target ?? ""}`];
  if (!name) throw new Error(`no native strategy for the entry ${JSON.stringify(entry)}`);
  const file = JSON.stringify(strategy(name));
  const events = batchEvents({ file, interval: "1h", from: bars[0][0], to: bars[bars.length - 1][0] + M, ms: M, bars, others, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
  return {
    assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade: TRADE, bars, ms: M, first: 0, others, data: {},
    fingerprint: "x", blocks: [], entry, rules: { orb: {}, sector: {} },
    allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot"] }, instrument: INSTRU,
    starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
    costs: [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }],
    feeIn: "received", values: {}, sweep: [], cost_sources: {}, file, surface,
    events, toolAnswered: {}, scoutAnswered: {},
  } as any;
};
const run = async (bars: any[], others: any, entry: any) => (await replayBatch(await batchOf(bars, others, entry)))[0]!;

test("a stop and a take profit on separate halves both fill in the same bar", async () => {
  const t = T0 + 2 * M;
  const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 100), bar1h(t, 100, 115, 95, 100)];
  const small = [sub(t, 100, 106, 100, 106), sub(t + 60_000, 106, 106, 95, 100),
    ...Array.from({ length: 58 }, (_, i) => sub(t + (i + 2) * 60_000, 100, 100, 100, 100))];
  const batch = await batchOf(bars, { "1m": { ms: 60_000, bars: small } },
    { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, "independent-exits");
  const [report] = await replayBatch(batch);
  expect(report!.refused).toEqual([]);
  expect(report!.fidelity_gaps).toEqual([]);
  const exits = report!.fills.filter((fill) => fill.side === "sell");
  expect(exits.map((fill) => fill.basis).sort()).toEqual(["stop", "target"]);
  expect(exits.map((fill) => fill.qty)).toEqual([
    { amount: "500000000000000000", asset: "paper:eth", decimals: 18 },
    { amount: "500000000000000000", asset: "paper:eth", decimals: 18 },
  ]);
  expect(report!.still_open).toBe(0);
});

describe("the engine, through replayBatch (composer world, 9.4b ties restored)", () => {
  test("take profit touched first in the 1m bars — the target fills at the exact level", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const r: any = await run(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    expect(r.fills).toHaveLength(2);
    expect(r.fills[1].basis).toBe("target");
    // D4 (take-profit.mdx rule 3): a plain take_profit is a market order once fired -> 105 less 10 bps adverse slippage = 104.895
    expect(r.fills[1].price).toBe("104.895");
    expect(r.still_open).toBe(0);
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });

  test("no smaller bars: the engine guesses the exit that loses more, and says so in fidelity_gaps", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const r: any = await run(bars, {}, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    expect(r.fills).toHaveLength(2);
    expect(r.fills[1].basis).toBe("stop");
    expect(r.fills[1].price).toBe("98.901");
    expect(r.still_open).toBe(0);
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(true);
  });

  test("the 15m bar straddles both levels, so the 1m descends to the same target as the first case", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const r: any = await run(
      bars,
      { "15m": { ms: 900_000, bars: [[t, 100, 115, 95, 100, 1]] }, "1m": { ms: 60_000, bars: small } },
      { stop: "close(0) * 0.99", target: "close(0) * 1.05" },
    );
    expect(r.fills).toHaveLength(2);
    expect(r.fills[1].basis).toBe("target");
    // D4: trigger 105 less 10 bps adverse slippage = 104.895
    expect(r.fills[1].price).toBe("104.895");
    expect(r.still_open).toBe(0);
    expect(r.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  });

  test("an off-tick stop formula is snapped onto the tick by the strategy's own modifier, never by the door", async () => {
    // Manager ruling 2026-11-23 (a): the trade connection's own modifier snaps a sell stop's trigger up onto the tick, the
    // side that triggers sooner, so the door, which still refuses off the tick (spot rule 8), never sees it off.
    // 100 × 0.99005 = 99.005 → 99.01, which the 99.008 low reaches: the stop fires there, less its 10 bps slippage.
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 106, 99.008, 95)];
    const small = [sub(t, 100, 100, 99.008, 100), sub(t + 60_000, 100, 106, 99.9, 100)];
    const r: any = await run(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99005", target: "close(0) * 1.05" });
    expect(r.refused.filter((x: any) => x.reason.includes("isn't on the tick"))).toEqual([]);
    expect(r.fills.filter((f: any) => f.basis === "stop").map((f: any) => f.price)).toEqual(["98.91099"]);
    expect(r.still_open).toBe(0);
  });

  test("a stop whose trigger is never touched does not fire", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 100, 99.9, 95)];
    const r: any = await run(bars, {}, { stop: "close(0) * 0.99" });
    expect(r.fills).toHaveLength(1);
    expect(r.fills[0].basis).toBe("open");
    expect(r.still_open).toBe(1);
  });
});

  test("a tie bar that lands while the entry rests (delay_ms > 0) leaves both exits standing for the next bar", async () => {
    const t1 = T0 + M;
    const t2 = T0 + 2 * M;
    // The entry event fires on bar 0 (close 100, so the stop is 99 and the target 105). One 1h delay
    // pushes the entry's settlement to t2; the tie bar at t1 is charged while the order is in flight.
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t1, 100, 115, 95, 95), bar1h(t2, 100, 115, 95, 95)];
    const small = [sub(t2, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t2 + (i + 1) * 60_000, 100, 100, 100, 100))];
    const batch = await batchOf(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    (batch.costs[0] as any).delay_ms = M;
    const r: any = (await replayBatch(batch))[0]!;
    // The tie bar during the delay must NOT settle either exit; the second tie bar settles the target.
    expect(r.fills.filter((f: any) => f.basis === "target").some((f: any) => f.at >= t2)).toBe(true);
    expect(r.fills.filter((f: any) => f.basis === "target").every((f: any) => f.at >= t2)).toBe(true);
    expect(r.fills.filter((f: any) => f.basis === "stop")).toEqual([]);
    expect(r.still_open).toBe(0);
  });

  test("the composer receives the tie exit's done reply", async () => {
    const t = T0 + 2 * M;
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 100, 100, 95), bar1h(t, 100, 115, 95, 95)];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const batch = await batchOf(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    const { makeInProcessInstance } = await import("../../src/reflex/replay");
    const link = await makeInProcessInstance();
    const seen: any[] = [];
    const take = link.take.bind(link);
    link.take = (e: unknown) => { seen.push(e); return take(e); };
    const [r] = await replayBatch(batch, link);
    expect(r).toBeDefined();
    const exit = (r!.fills as any[]).find((f: any) => f.basis === "target");
    expect(exit).toBeDefined();
    const done = seen.find(
      (e: any) =>
        (e?.kind === "order_update" && e?.order?.state === "filled" && e?.order?.price === Number(exit.price)) ||
        (e?.body?.status === "done" && e?.body?.price === Number(exit.price)),
    );
    expect(done).toBeDefined();
  });

  test("a target limit paired with a stop: tangled minutes resolve by each leg's activation", async () => {
    // Minutes 104 -> 97 -> 106 inside one bar: the target's trigger (105) is untouched in minute
    // 1 even though the LIMIT (104) is reached there, so the target must not execute (its limit
    // is inactive until the trigger touches). The stop (99) is executed in minute 2. Venue order:
    // stop fills, target cancels. The tie descent measures activation trip by trip in the scan;
    // a parent-bar latch that leaks into the scan would pre-activate the target in minute 1.
    const t = T0 + 2 * M;
    const entryFile = JSON.stringify({
      agentix: 2, name: "t", directions: "t", explore: "once",
      uses: { main: { orb: "parity-net" } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] } },
      rooms: { bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 1, wake: "each" } },
      tree: { id: "n_1", kind: "line", title: "t", children: [
        { id: "n_1_1", kind: "wait", title: "gate", if: "size(bars.body) > 0" },
        { id: "n_1_2", kind: "call", title: "buy", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } }, as: "entry" },
        { id: "n_1_3", kind: "call", title: "stand-alone stop", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: 0.2, trigger_price: 99.0 } }, as: "s1" },
        { id: "n_1_4", kind: "call", title: "oco", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "oco", qty: 0.6, stop_loss: { trigger_price: 99.0 }, take_profit: { trigger_price: 105.0, price: 104.0 } } }, as: "o1" },
      ] },
    });
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t - M, 104, 106, 97, 106)];
    const small = [sub(t - M, 104, 104, 104, 104), sub(t - M + 60_000, 97, 97, 97, 97), sub(t - M + 120_000, 106, 106, 106, 106)];
    const batch: any = await batchOf(bars, { "1m": { ms: 60_000, bars: small } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    batch.file = entryFile;
    const [r] = await replayBatch(batch);
    expect(r!.fills.filter((f: any) => f.basis === "target")).toEqual([]);
    expect(r!.fills.some((f: any) => f.basis === "stop" && f.price === "98.901" && f.qty.amount === "600000000000000000")).toBe(true);
    expect(r!.still_open).toBe(1);
  });
  test("a stop limit resting from an earlier bar is executable in this bar from the first minute", async () => {
    // The stop limit (trigger 99, limit 98) touches its trigger in an earlier bar (low 95, high
    // 97) and so sits RESTING at the venue when the tie bar arrives: in minute 1 of the tie bar
    // (99.5) it already executes, before the target's trigger minute (106). The ordinal scan
    // must seed from the leg's pre-bar activation, not from a latch invented at the gate.
    const t = T0 + 2 * M;
    const entryFile = JSON.stringify({
      agentix: 2, name: "t", directions: "t", explore: "once",
      uses: { main: { orb: "parity-net" } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] } },
      rooms: { bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 1, wake: "each" } },
      tree: { id: "n_1", kind: "line", title: "t", children: [
        { id: "n_1_1", kind: "wait", title: "gate", if: "size(bars.body) > 0" },
        { id: "n_1_2", kind: "call", title: "buy", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } }, as: "entry" },
        { id: "n_1_3", kind: "call", title: "stand-alone stop", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: 0.2, trigger_price: 99.0 } }, as: "s1" },
        { id: "n_1_4", kind: "call", title: "oco", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "oco", qty: 0.6, stop_loss: { trigger_price: 99.0, price: 98.0 }, take_profit: { trigger_price: 105.0 } } }, as: "o1" },
      ] },
    });
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(T0 + M, 100, 97, 95, 96), bar1h(t, 99.5, 106, 99, 105)];
    const small = [sub(t, 99.5, 99.5, 99.5, 99.5), sub(t + 60_000, 106, 106, 106, 106)];
    // A 15-minute bar straddling both minutes: the coarse bar cannot split the tie (both legs
    // execute inside it), so the scan must descend to the 1m grid inside that same 15m bar.
    const bar15 = [t, 99.5, 106, 99.5, 106, 1_000_000];
    const batch: any = await batchOf(bars, { "1m": { ms: 60_000, bars: small }, "15m": { ms: 900_000, bars: [bar15] } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    batch.file = entryFile;
    const [r] = await replayBatch(batch);
    expect(r!.fills.filter((f: any) => f.basis === "target")).toEqual([]);
    expect(r!.fills.some((f: any) => f.basis === "stop" && f.qty.amount === "600000000000000000")).toBe(true);
    expect(r!.still_open).toBe(1);
  });
  test("the latch carries through the descent: a limit resting from a coarse prefix leg executes in the fine grid", async () => {
    // A stop limit (trigger 99) trips in 15m bar 1 (low 98) and rests at 108 there; the target's
    // trigger (105) only arrives in 15m bar 2's first minute (106), but the stop's resting limit
    // executes in its second minute (109). The comparison must descend into minute resolution
    // carrying the stop's prefix activation with it: the target (minute 1) beats the stop
    // (minute 2). Reseeding at the narrow window would forget the trip and pick the stop.
    const t = T0 + 2 * M;
    const entryFile = JSON.stringify({
      agentix: 2, name: "t", directions: "t", explore: "once",
      uses: { main: { orb: "parity-net" } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:OPEN", "x:USDC"] } },
      rooms: { bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 1, wake: "each" } },
      tree: { id: "n_1", kind: "line", title: "t", children: [
        { id: "n_1_1", kind: "wait", title: "gate", if: "size(bars.body) > 0" },
        { id: "n_1_2", kind: "call", title: "buy", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } }, as: "entry" },
        { id: "n_1_3", kind: "call", title: "stand-alone stop", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: 0.2, trigger_price: 99.0 } }, as: "s1" },
        { id: "n_1_4", kind: "call", title: "oco", tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "oco", qty: 0.6, stop_loss: { trigger_price: 99.0, price: 108.0 }, take_profit: { trigger_price: 105.0 } } }, as: "o1" },
      ] },
    });
    const bars = [bar1h(T0, 100, 100, 100, 100), bar1h(t, 100, 109, 98, 106)];
    const b15 = [t, 101, 102, 98, 100, 1_000_000];
    const b15b = [t + 900_000, 106, 109, 106, 109, 1_000_000];
    const small = [sub(t + 900_000, 106, 106, 106, 106), sub(t + 960_000, 109, 109, 109, 109)];
    const batch: any = await batchOf(bars, { "1m": { ms: 60_000, bars: small }, "15m": { ms: 900_000, bars: [b15, b15b] } }, { stop: "close(0) * 0.99", target: "close(0) * 1.05" });
    batch.file = entryFile;
    const [r] = await replayBatch(batch);
    expect(r!.fills.some((f: any) => f.basis === "target")).toBe(true);
    expect(r!.fills.filter((f: any) => f.basis === "stop" && f.qty.amount === "600000000000000000")).toEqual([]);
    expect(r!.still_open).toBe(1);
  });
