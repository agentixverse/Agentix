// R3 (build plan 6.10a, Q2): the replay in a Bun Worker.
//
// Same batch twice → same report hash (the program is deterministic, the replay is not reading
// the clock). A stop whose trigger never enters the bar does not fire. A stop inside a bar fires
// at its trigger inside that bar — never at the next open — and its fill is taken before the next
// bar's close. And the host keeps answering while a year-long replay runs in the Worker, and a
// cancel (`worker.terminate()`) lands well inside 1 second.
//
// All of it runs against a hand-crafted five-bar Batch over the parity-net instrument (the same
// shape the parity worlds hand the replay in R4).
import { describe, expect, test } from "bun:test";

import { batchEvents } from "../../src/reflex/studio";
import { makeInProcessInstance, replayBatch, runReplay } from "../../src/reflex/replay";
import type { Batch } from "../../src/reflex/replay";

const T0 = 1_700_000_000_000;

function strategy(trigger: string) {
  return JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: {
      type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        {
          type: "order", title: "buy", via: "venue", bound: "once",
          fields: { side: "buy", type: "market", qty: { cel: "100.0" }, stop_loss: { trigger_price: { cel: trigger } } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
        },
      ],
    },
  });
}

const bar = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as any;

// bar0 flat 110 (the buy fills at its open). bar1 open 110, tracks 112..100 (crosses the 105 stop),
// then flat 101. The stop ends the mission inside bar1.
const bars = [
  bar(T0, 110, 110, 110, 110),
  bar(T0 + 60_000, 110, 112, 100, 101),
  bar(T0 + 120_000, 101, 101, 101, 101),
  bar(T0 + 180_000, 101, 101, 101, 101),
];

const instrument = JSON.parse(
  '{"assets":["x:OPEN","x:USDC"],"display":"OPEN/USDC","kind":"spot","base":"paper:eth","quote":"paper:usdc","quote_decimals":6,"settle":"paper:usdc","price_asset":"paper:usdc","qty_asset":"paper:eth","qty_decimals":18,"contract_size":"1","contract_asset":"paper:eth","min_qty":"0.001","lot_step":"0.001","tick_size":"0.01"}',
);

function batchFor(trigger: string): Batch {
  const file = strategy(trigger);
  const events = batchEvents({
    file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
    others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
  });
  return {
    assets: ["x:OPEN", "x:USDC"], thread: "parity-net",
    trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
    bars, ms: 60_000, first: 0, others: {}, data: {}, fingerprint: "x",
    blocks: [], entry: null as never, rules: { orb: {}, sector: {} } as never,
    allowed: { modes: ["spot"], stop: true, oco: true, kinds: ["spot", "perp"] },
    instrument: instrument as never, starting: null, thresholds: [], usd: null, hasUsdLimit: false,
    recorded: [], disarmed: [], gaps: [], costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 }],
    feeIn: "received", values: {}, sweep: [], cost_sources: {},
    file, surface: "{}", events, toolAnswered: {}, scoutAnswered: {},
  } as never;
}

describe("the replay (R3)", () => {
  test("the same batch twice gives the same report hash, in-process and in the Worker", async () => {
    const batch = batchFor("105.0");
    const first = await replayBatch(batch);
    const second = await replayBatch(batch);
    expect(second[0]!.hash).toBe(first[0]!.hash);
    const worker = runReplay(batch);
    const reported = await worker.report;
    worker.stop();
    expect(reported!.reports[0]!.hash).toBe(first[0]!.hash);
  }, 60_000);

  test("a stop below the low does not fire", async () => {
    const [report] = await replayBatch(batchFor("95.0"));
    expect(report!.fills.filter((f) => f.basis === "stop")).toEqual([]);
    expect(report!.still_open).toBe(1);
    expect(BigInt(report!.held_at_end)).toBeGreaterThan(0n);
    expect(report!.refused).toEqual([]);
  }, 60_000);

  test("a stop inside a bar fires at its trigger, taken before the next bar's close", async () => {
    const [report] = await replayBatch(batchFor("105.0"));
    expect(report!.fills).toHaveLength(2);
    const [buy, sell] = report!.fills as unknown as { at: number; side: string; price: string; basis: string }[];
    expect(buy!.side).toBe("buy");
    expect(buy!.basis).toBe("open");
    expect(buy!.price).toBe("110.055"); // bar0 open 110, slippage 5bps.
    expect(sell!.side).toBe("sell");
    expect(sell!.basis).toBe("stop");
    // The trigger is 105, the sell slips by 5bps: 105 * 0.9995 = 104.9475.
    expect(sell!.price).toBe("104.9475");
    // Fired inside bar1, so taken before bar2's close event at T0+180000.
    expect(sell!.at).toBe(T0 + 120_000);
    expect(report!.still_open).toBe(0);
    expect(report!.held_at_end).toBe("0");
    expect(report!.refused).toEqual([]);
  }, 60_000);

  test("the host keeps answering while the Worker replays, and a cancel lands within 1 second", async () => {
    // A long batch: 120k one-minute bars of a deterministic walk (the spike's arm-1 batch did 525,600 in ~26s).
    const many: [number, number, number, number, number, number][] = [];
    let price = 100;
    for (let i = 0; i < 120_000; i++) {
      price += ((i * 48271) % 97) - 48;
      if (price < 50) price = 50;
      if (price > 150) price = 150;
      many.push([T0 + i * 60_000, price, price + 1, price - 1, price + 0.5, 1_000_000]);
    }
    const file = strategy("95.0");
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 120_000 * 60_000, ms: 60_000, bars: many,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const batch = {
      ...batchFor("95.0"),
      bars: many, events,
    } as never;

    const run = runReplay((batch as unknown) as Batch);
    let last = performance.now();
    let longestGap = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - last);
      last = now;
    }, 10);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const t0 = performance.now();
    run.stop();
    const cancelMs = performance.now() - t0;
    clearInterval(timer);
    expect(longestGap).toBeLessThan(250);
    expect(cancelMs).toBeLessThan(1000);
  }, 120_000);
});

// Red tests for the helper's R3 hold findings (fail before the fixes land).

// A three-order line: buy, then a standalone stop order, then an exit sell. The composer descends
// to the second order block only because the first order's `done` answer reached it parseable
// (numeric price, decimal filled, trade id, and a terminal status). If the fill payload is
// malformed (the composer drops it), no stop and no exit ask ever fire and the mission stays open.
function threeOrderStrategy() {
  return JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: {
      type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        {
          type: "order", title: "buy", via: "venue", bound: "once",
          fields: { side: "buy", type: "market", qty: { cel: "100.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
        },
        {
          type: "order", title: "stop", via: "venue", bound: "once",
          fields: { side: "sell", type: "stop_loss", qty: { cel: "99.9" }, trigger_price: { cel: "105.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_3",
        },
        {
          type: "order", title: "exit", via: "venue", bound: "once",
          fields: { side: "sell", type: "market", qty: { cel: "100.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_4",
        },
      ],
    },
  });
}

test("buy, stop, exit in sequence: the composer acts on the numeric fill payload", async () => {
  const file = threeOrderStrategy();
  const events = batchEvents({
    file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
    others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
  });
  const batch = {
    ...batchFor("105.0"),
    file, events,
  } as never;
  const [report] = await replayBatch(batch as never);
  // The composer descends to the stop and exit asks only because the buy's done report parsed. With a malformed payload it drops it, and only the buy would ever fill.
  expect(report!.fills).toHaveLength(2);
  const bases = (report!.fills as unknown as { basis: string; side: string }[]).map((f) => `${f.side}:${f.basis}`);
  expect(bases).toEqual(["buy:open", "sell:open"]);
  expect(report!.still_open).toBe(0);
  expect(report!.held_at_end).toBe("0");
  expect(report!.refused).toEqual([]);
}, 60_000);

// A standalone stop (armed at the bar-N boundary its arming event closes, with a trigger inside that same bar) is still taken inside that bar: the arming drain evaluates the containing bar now (`fireStopAt(-1)`), so the stop fires at the containing bar's close. Without it the stop would only be checked from the next bar onward (never). Here the stop is placed mid-bar1 — a clock event inside bar1 [T0+60s, T0+120s) — and still fires at bar1's close.
test("a stop armed mid-bar still fires inside that bar", async () => {
  const file = JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: {
      type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "100.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "99.9" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ],
    },
  });
  const events = batchEvents({
    file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
    others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
  }).map((e) => ({ ...e, time: (e as { time?: number }).time ?? 0, visible_at: (e as { visible_at?: number }).visible_at ?? (e as unknown as { time?: number }).time ?? 0 }));
  events.push({ kind: "clock", id: "mid", room: "clock.1m", time: T0 + 90_000, visible_at: T0 + 90_000 } as never);
  const batch = { ...batchFor("105.0"), file, events } as never;
  const [report] = await replayBatch(batch as never);
  const sell = (report!.fills as unknown as { basis: string; at: number }[]).find((f) => f.basis === "stop");
  expect(sell).toBeDefined();
  // Bar1 closes at T0+120s; the stop fill is stamped at bar1's close, before bar2's close event at T0+180s.
  expect(sell!.at).toBe(T0 + 120_000);
}, 60_000);

// Cost basis must not leak from one mission into the next (decision 20, priced): each mission's
// start resets `spent`. Two identical full rounds (with exits that leave lot dust) must therefore
// realize identical P&L; with the leak, round 2's realized is higher by the dust leftover's cost.
test("the second mission's realized does not include the first mission's dust cost", async () => {
  const file = JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: {
      type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        {
          type: "order", title: "b1", via: "venue", bound: "once",
          fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
        },
        {
          type: "order", title: "stop1", via: "venue", bound: "once",
          fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "90.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_3",
        },
        {
          type: "order", title: "s1", via: "venue", bound: "once",
          fields: { side: "sell", type: "market", qty: { cel: "0.9995" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_4",
        },
        {
          type: "order", title: "b2", via: "venue", bound: "once",
          fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_5",
        },
        {
          type: "order", title: "stop2", via: "venue", bound: "once",
          fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "90.0" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_6",
        },
        {
          type: "order", title: "s2", via: "venue", bound: "once",
          fields: { side: "sell", type: "market", qty: { cel: "0.9995" } },
          ask: { deadline: "1h", catch: "up" }, id: "n_1_7",
        },
      ],
    },
  });
  const events = batchEvents({
    file, interval: "1m", from: T0, to: T0 + 420_000, ms: 60_000,
    bars: [
      bar(T0, 110, 110, 110, 110),
      bar(T0 + 60_000, 110, 110, 110, 110),
      bar(T0 + 120_000, 110, 110, 110, 110),
      bar(T0 + 180_000, 110, 110, 110, 110),
      bar(T0 + 240_000, 110, 110, 110, 110),
      bar(T0 + 300_000, 110, 110, 110, 110),
    ],
    others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 1 }, { at: T0 + 200_000, mission: 2 }],
  });
  const batch = { ...batchFor("105.0"), file, events, bars: [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 110, 110, 110), bar(T0 + 240_000, 110, 110, 110, 110), bar(T0 + 300_000, 110, 110, 110, 110)] } as never;
  const [report] = await replayBatch(batch as never);
  const fills = report!.fills as unknown as { mission: number; pnl?: { amount: string } }[];
  expect(fills).toHaveLength(4);
  const realized = fills.filter((f) => f.pnl).map((f) => BigInt(f.pnl!.amount));
  expect(realized).toHaveLength(2);
  expect(realized[1]).toBe(realized[0]);
}, 60_000);

// Two cost combos over the same batch must each get their own composer instance (concurrent runs
// over one shared instance interleave its memory and contaminate each other's reports).
test("two cost combos over one batch produce clean, distinct reports", async () => {
  const batch = {
    ...batchFor("105.0"),
    costs: [
      { fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 },
      { fee_bps: 20, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 },
    ],
  } as never;
  const reports = await replayBatch(batch as never);
  expect(reports).toHaveLength(2);
  expect(reports[0]!.hash).not.toBe(reports[1]!.hash);
  expect(reports[0]!.fills).toHaveLength(2);
  expect(reports[1]!.fills).toHaveLength(2);
}, 60_000);

// A cancelled replay must settle its `report` promise instead of leaving it pending forever.
test("cancelling a replay settles its report", async () => {
  const run = runReplay(batchFor("105.0"));
  const deadline = new Promise((_, reject) => setTimeout(() => reject(new Error("report never settled")), 5_000));
  run.stop();
  await expect(Promise.race([run.report, deadline])).rejects.toThrow(/cancel/);
}, 60_000);

describe("R3 hold fixes (manager 21 Nov)", () => {
  test("a standalone stop sells only its fitted quantity, not the whole position", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events } as never);
    const stop = (report!.fills as unknown as { basis: string; qty: { amount: string } }[]).find((f) => f.basis === "stop");
    expect(stop).toBeDefined();
    expect(stop!.qty.amount).toBe("500000000000000000");
    expect(report!.held_at_end).toBe("499000000000000000");
    expect(report!.still_open).toBe(1);
    expect(report!.dust_left).toBe(0);
    expect(report!.refused).toEqual([]);
  }, 60_000);

  test("a quantity-limited exit leaves the sellable residue open, not dust", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "90.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
        { type: "order", title: "s1", via: "venue", bound: "once", fields: { side: "sell", type: "market", qty: { cel: "0.5" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    const flat = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 110, 110, 110)];
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 260_000, ms: 60_000, bars: flat,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events, bars: flat } as never);
    expect(report!.fills).toHaveLength(2);
    expect(report!.held_at_end).toBe("499000000000000000");
    expect(report!.still_open).toBe(1);
    expect(report!.dust_left).toBe(0);
    expect(report!.refused).toEqual([]);
  }, 60_000);

  test("the terminal filled uses the instrument's quantity precision", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.005" }, stop_loss: { trigger_price: { cel: "95.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const link = await makeInProcessInstance();
    const captured: unknown[] = [];
    const innerTake = link.take;
    link.take = (e) => { captured.push(JSON.parse(JSON.stringify(e))); return innerTake(e); };
    const batch = { ...batchFor("105.0"), file, events, instrument: { ...instrument, qty_decimals: 6 }, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1005000", asset: "paper:eth", decimals: 6 }, type: "market" } } } as never;
    await replayBatch(batch, link);
    const done = (captured as { body?: { status?: string; filled?: string } }[]).find((e) => e.body?.status === "done" && e.body.filled !== undefined);
    expect(done?.body?.filled).toBe("1.005"); // the venue-filled nominal at the instrument's 6 decimals (live reportOf sums the venue's fills, not the settled base)
  }, 60_000);

  test("fills carry the batch's recorded mission id", async () => {
    const file = threeOrderStrategy();
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }],
    });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events } as never);
    expect(report!.fills.length).toBeGreaterThan(0);
    expect((report!.fills as { mission: number }[]).every((f) => f.mission === 7)).toBe(true);
    expect(report!.still_open).toBe(0);
  }, 60_000);

  test("unmatched labels journal and scout asks apart", async () => {
    // One-way asks stay labelled by their own connection: a cant_say report is on the journal, and a scout call for a
    // mission the program doesn't hold is answered back on the scout - neither is answered.
    const file = JSON.stringify({
      agentix: 1, name: "r3-scout", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        scout: { channel: "scout" },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
      ] },
    });
    const events = batchEvents({ file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
    const batch = { ...batchFor("105.0"), file, events, scoutAnswered: { sx: [{ cause: "sx", at: T0, tool: "fill", input: {}, mission: 99 }] } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.unmatched.some((u) => u.connection === "journal")).toBe(true);
    expect(report!.unmatched.some((u) => u.connection === "scout")).toBe(true);
    expect(report!.unmatched.every((u) => u.connection !== "scout" || u.tool !== "journal.ask_x")).toBe(true);
  }, 60_000);
  test("an entry placed at T0+60s fills at T0+60s, like priced()", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "100.0" }, stop_loss: { trigger_price: { cel: "95.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 340_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const [report] = await replayBatch({ ...batchFor("95.0"), file, events } as never);
    const buy = (report!.fills as unknown as { at: number; side: string }[])[0];
    expect(buy?.side).toBe("buy");
    expect(buy?.at).toBe(T0 + 60_000);
  }, 60_000);
  test("a stop armed mid-bar fires inside its containing bar, at the bar's close", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const withBar2 = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 110, 112, 100, 110), bar(T0 + 180_000, 110, 110, 110, 110), bar(T0 + 240_000, 110, 110, 110, 110)];
    let events = (batchEvents({
      file, interval: "1m", from: T0, to: T0 + 340_000, ms: 60_000, bars: withBar2,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    }) as any[]) as { kind: string; id: string; room?: string; time: number; visible_at: number }[];
    // bar1 (the bar the arm must NOT be attributed to) crosses the stop trigger: low 100 against trigger 105. A stale
    // arm would charge bar1 and fire the stop at bar1's close (T0+120s, the same stamp as the buy) — the genuine arm
    // inside bar2 fires at bar2's close (T0+180s), so the stamps distinguish the honest path from the stale one.
    // Delay 59s: the buy's notBefore is T0+119s, so it fills at bar2's open (T0+120s) during the data@120 event's own
    // walk. The fill's delivery in that event's drain arms the stop with lastEventAt = T0+120s — genuinely inside bar2
    // (containing index 2), never in a pre-take drain while lastEventAt was still T0+60s (which would arm it inside
    // bar1 with the stop firing at bar1's close, before the buy fills). It fires at bar2's close (T0+180s).
    const batch = { ...batchFor("105.0"), file, events, bars: withBar2, costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 59_000, volume_share_bps: 10_000 }] } as never;
    const [report] = await replayBatch(batch);
    const buy = (report!.fills as unknown as { at: number; side: string }[]).find((f) => f.side === "buy");
    const stop = (report!.fills as unknown as { at: number; side: string; basis: string }[]).find((f) => f.basis === "stop");
    expect(buy?.at).toBe(T0 + 120_000);
    expect(stop?.at).toBe(T0 + 180_000);
  }, 60_000);

  test("a gather that returns a buy commit produces fills", async () => {
    const { canonicalHash } = await import("@agentix/kernel");
    const file = JSON.stringify({
      agentix: 1, name: "r3-gather", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        sma: { function: "paper-dex.sma", when: "bars", deadline: "2s", input: "{'values': bars.body.map(b, b.close)}" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "sma.body > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "95.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const surface = JSON.stringify({
      rooms: { "market.parity-net.x:OPEN-x:USDC.bar.1m": { body: { type: "object", properties: { open: { type: "number" }, high: { type: "number" }, low: { type: "number" }, close: { type: "number" }, volume: { type: "number" } }, required: ["open", "high", "low", "close", "volume"] } } },
      tools: { "paper-dex.sma": { input: { type: "object", properties: { values: { type: "array", items: { type: "number" } } }, required: ["values"] }, output: { type: "number" }, pure: false } },
      trading: { "parity-net": { spot: { order_types: ["market", "stop_loss"] } } },
    });
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const cause = `e2:sma:paper-dex.sma:${canonicalHash({ values: [110] })}`;
    const batch = { ...batchFor("105.0"), file, surface, events, toolAnswered: { [cause]: { cause, at: T0 + 60_000, connection: "sma", tool: "paper-dex.sma", answer: 42 } } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.fills.length).toBeGreaterThan(0);
    expect((report!.fills as { side: string }[]).some((f) => f.side === "buy")).toBe(true);
  }, 60_000);
});

describe("R3 hold fixes (manager 21 Nov, round 3)", () => {
  test("a stop larger than the position is refused at admission, like live `decideStop`; a zero-quantity stop is never answered done", async () => {
    const zeroQty = JSON.stringify({
      agentix: 1, name: "r3-q0", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "100.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.0" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const [zero] = await replayBatch({ ...batchFor("105.0"), file: zeroQty, events: batchEvents({ file: zeroQty, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }) } as never);
    // The composer refuses to assemble a zero-quantity order at all before the door (its block-level discipline);
    // the observable contract is: no stop fill, whatever the fire-path would have answered.
    expect(zero!.fills.filter((f) => (f as { basis: string }).basis === "stop")).toEqual([]);
    expect(zero!.unmatched.some((u) => u.tool.includes("no_stop"))).toBe(true);
    expect(zero!.still_open).toBe(1);

    const oversized = JSON.stringify({
      agentix: 1, name: "r3-q200", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "100.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "200.0" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const [big] = await replayBatch({ ...batchFor("105.0"), file: oversized, events: batchEvents({ file: oversized, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }) } as never);
    expect(big!.refused.some((r) => r.reason === "only 99900000000000000000 is left to lock on this coin" && r.step === "policy")).toBe(true);
    expect(big!.still_open).toBe(1);
  }, 60_000);

  test("the mission alias is resolved by the ask's mission", async () => {
    // Two recorded missions (7, 8). Mission 7 stays asleep (its gate never sees a close > 150.0 until the wide bars);
    // mission 8's buy is the only trade. The book's first started must alias to the ASK's mission (8), not to the
    // first recorded start (7).
    const file = JSON.stringify({
      agentix: 1, name: "r3-alias", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 150.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "95.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const wide = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 200, 200, 200), bar(T0 + 240_000, 110, 200, 200, 200), bar(T0 + 300_000, 110, 200, 200, 200)];
    // Mission events are taken in the order [8, 7] (8 at T0, 7 at T0+200s), but the buy's gate only opens at
    // data@T0+240s, after BOTH are taken. The composer evaluates instances in mission-id order (BTreeMap), so instance
    // 7 buys, not 8. Alias-by-start-order (old FIFO) would label that fill 8 (first recorded this run); the fill must
    // carry the mission whose instance actually bought: 7.
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 360_000, ms: 60_000, bars: wide,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 8 }, { at: T0 + 200_000, mission: 7 }],
    });
    const [report] = await replayBatch({ ...batchFor("95.0"), file, events, bars: wide } as never);
    expect(report!.fills.length).toBeGreaterThan(0);
    expect((report!.fills as { mission: number }[]).every((f) => f.mission === 7)).toBe(true);
  }, 60_000);

  test("a stop armed in the final bar fires at its close", async () => {
    // The buy's gate (bars.body[0].close > 150.0) only passes when the newest bar is bar2, whose close is 200 —
    // delivered by the data event at T0+180s. In that event's own iteration the buy arms (lastEventAt = T0+180s,
    // the final bar's open) and, with delay 0, fills at the final bar's open in that same walk; the delivery during
    // its drain arms the stop with lastEventAt = T0+180s. The first bar whose close exceeds that is the final bar
    // itself (index 3; bar2's close is T0+180s, not > T0+180s), so the arm genuinely sits in the final bar — no
    // pre-take walk can arm it with an earlier lastEventAt, and no cursor advance past the final bar is needed for
    // the charge (it fires at the final bar's own close, T0+240s).
    const file = JSON.stringify({
      agentix: 1, name: "r3-finalbar", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 150.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const finalBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110), bar(T0 + 120_000, 200, 210, 200, 200), bar(T0 + 180_000, 110, 112, 100, 110)];
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars: finalBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events, bars: finalBars } as never);
    const buy = (report!.fills as { side: string; at: number }[]).find((f) => f.side === "buy");
    const stop = (report!.fills as { side: string; basis: string; at: number }[]).find((f) => f.basis === "stop");
    expect(buy?.at).toBe(T0 + 180_000);
    expect(stop?.at).toBe(T0 + 240_000);
  }, 60_000);

  test("a bar's volume cap is not replenished by a second fillAt on the same bar", async () => {
    // Buy gated by data at T0+60s; the order spans two tick walks inside the same bar (an extra clock at T0+61s).
    // With volume 1 and a 25% share, the cap is 0.25 units; filling twice at bar1's open must not double it.
    const file = JSON.stringify({
      agentix: 1, name: "r3-cap", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "0.5" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "top", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.0005" }, trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const capBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 110, 110, 110)];
    capBars.forEach((b) => { b[5] = 1; });
    let events = (batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: capBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    }) as any[]) as { kind: string; id: string; room?: string; time: number; visible_at: number }[];
    events.push({ kind: "clock", id: "inside", room: "clock.1m", time: T0 + 61_000, visible_at: T0 + 61_000 });
    events.sort((a, b) => (a.visible_at ?? a.time) - (b.visible_at ?? b.time));
    const batch = { ...batchFor("1.0"), file, events, bars: capBars, costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 2500 }] } as never;
    const [report] = await replayBatch(batch);
    const atBar1 = (report!.fills as { side: string; at: number; qty: { amount: string } }[]).filter((f) => f.side === "buy" && f.at === T0 + 60_000);
    const total = atBar1.reduce((n, f) => n + BigInt(f.qty.amount), 0n);
    expect(total).toBe(250_000_000_000_000_000n); // exactly one 0.25 cap
    // The order is 0.5 nominal and it fills 0.5 over both capped windows, but the settled position under feeIn
    // 'received' at 10 bps is 0.4995: the engine (decision 20) deducts the fee from the fill.
    expect(BigInt(report!.held_at_end)).toBe(499_500_000_000_000_000n);
  }, 60_000);
});

describe("R3 hold fixes (manager 21 Nov, round 3) — scout ordering", () => {
  test("same-timestamp scout rows are replayed in journal seq order across different causes", async () => {
    // Journal order at the same timestamp: A (serial 1), B (serial 2), A (serial 3). Every tool is for a mission
    // the composer doesn't hold, so each row makes a one-way ask on the scout connection; `unmatched` therefore
    // lists them in the order the replay processed them.
    const file = JSON.stringify({
      agentix: 1, name: "r3-seq", directions: "t", explore: "once",
      connections: { scout: { channel: "scout" } },
      tree: { type: "line", title: "t", id: "n_1", children: [{ type: "logic", title: "gate", pass: "true", id: "n_1_1" }] },
    });
    const events = batchEvents({ file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
    const batch = {
      ...batchFor("105.0"), file, events,
      // Scout ToolEvents only accept select/read/fill/set (cycle.rs ToolEvent variants);
      // an unreadable one is dropped with a note, never answered.
      scoutAnswered: {
        A: [
          { cause: "A", at: T0, seq: 1, tool: "read", input: {}, mission: 99 },
          { cause: "A", at: T0, seq: 3, tool: "set", input: {}, mission: 99 },
        ],
        B: [{ cause: "B", at: T0, seq: 2, tool: "fill", input: {}, mission: 99 }],
      },
    } as never;
    const [report] = await replayBatch(batch);
    const askIds = report!.unmatched.filter((u) => u.connection === "scout").map((u) => u.tool);
    expect(askIds).toHaveLength(3);
    expect(askIds[0]).toContain("read");
    expect(askIds[1]).toContain("fill");
    expect(askIds[2]).toContain("set");
  }, 60_000);
});

function batchForFile(file: string, bars: any[], extra?: Partial<Batch>): Batch {
  const events = batchEvents({
    file, interval: "1m", from: T0, to: T0 + 360_000, ms: 60_000, bars,
    others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
  });
  return {
    assets: ["x:OPEN", "x:USDC"], thread: "parity-net",
    trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
    bars, ms: 60_000, first: 0, others: {}, data: {}, fingerprint: "x",
    blocks: [], entry: null as never, rules: { orb: {}, sector: {} } as never,
    allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot", "perp"] },
    instrument: instrument as never, starting: null, thresholds: [], usd: null, hasUsdLimit: false,
    recorded: [], disarmed: [], gaps: [], costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 }],
    feeIn: "received", values: {}, sweep: [], cost_sources: {},
    file, surface: "{}", events, toolAnswered: {}, scoutAnswered: {},
    ...extra,
  } as never;
}

describe("fourth-round reds", () => {
  test("a stop from mission 8 is refused when mission 7 is the one holding", async () => {
    // The exact-helper's probe (read in full, reported at the R3 STOP):`, the two-line `all` strategy lets
    // mission 8 reach a standalone stop without its own entry — the exit line gates on `close < 105.0` and mission 8
    // starts at T0+130s with 7 already holding 0.999. The stop must be refused for mission 8, never sold from mission 7.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "all", title: "both", id: "n_both", children: [
          { type: "line", title: "entry", id: "n_entry", children: [
            { type: "logic", title: "high", id: "n_high", pass: "bars.body[0].close > 105.0" },
            { type: "order", title: "buy", via: "venue", bound: "once",
              fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "80.0" } } },
              ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
              on_pass: [["order[title=stop]", "active", false]] },
          ] },
          { type: "line", title: "exit", id: "n_exit", children: [
            { type: "logic", title: "low", id: "n_low", pass: "bars.body[0].close < 105.0" },
            { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "100.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_stop" },
          ] },
        ] },
      ] },
    });
    const ownBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 101, 101), bar(T0 + 120_000, 101, 102, 98, 99), bar(T0 + 180_000, 99, 99, 99, 99), bar(T0 + 240_000, 99, 99, 99, 99)];
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: ownBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }, { at: T0 + 130_000, mission: 8 }],
    });
    const [report] = await replayBatch({ ...batchForFile(file, ownBars), events } as never);
    expect(report!.refused.some((r) => r.step === "mission" && r.reason === "mission 8 has no trade to stop")).toBe(true);
    expect(report!.refused).toHaveLength(1);
    expect(report!.fills).toHaveLength(1);
    expect((report!.fills as { mission: number; side: string; price: string }[])[0]).toMatchObject({ mission: 7, side: "buy", price: "110.055" });
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
    expect(report!.still_open).toBe(1);
  }, 60_000);

  test("an off-lot standalone stop is refused, not floored", async () => {
    // The stop asks 0.5005 on a 0.001 lot step: live's fit with asked:true refuses it. The replay must not floor it to 0.5.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.5005" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const crossBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 110, 110, 110)];
    const batch = batchForFile(file, crossBars);
    const [report] = await replayBatch(batch);
    expect(report!.refused.some((r) => r.step === "instrument" && r.reason.includes("lot steps"))).toBe(true);
    expect(report!.fills.some((f) => f.basis === "stop")).toBe(false);
    expect(report!.fills.some((f) => f.side === "buy")).toBe(true);
    expect(report!.still_open).toBe(1);
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
  }, 60_000);

  test("an attached stop cannot sell before its entry fills", async () => {
    // The buy arms at T0+60s with 119s of delay and fills at the bar3 open (T0+180s). Bar1 crosses the stop (lows to 100),
    // but the sale must wait for the entry's fill bar — priced() checks the stop only after the fill.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "105.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const armBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 112, 100, 110)];
    const batch = { ...batchForFile(file, armBars), costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 119_000, volume_share_bps: 10_000 }] } as never;
    const [report] = await replayBatch(batch);
    const buy = (report!.fills as { side: string; at: number }[]).find((f) => f.side === "buy");
    const stop = (report!.fills as { side: string; basis: string; at: number }[]).find((f) => f.basis === "stop");
    expect(buy?.at).toBe(T0 + 180_000);
    expect((report!.fills as { basis: string; at: number }[]).every((f) => !(f.basis === "stop" && buy !== undefined && f.at < buy.at))).toBe(true);
    expect(stop?.at).toBe(T0 + 240_000);
  }, 60_000);
});

describe("fifth-round reds", () => {
  test("recorded mission 1's stop is refused when mission 7 holds (no fallback to raw ask.mission)", async () => {
    // The exact-helper's probe (verified RED on the pre-fix tree): missions 7@T0 and 1@T0+130s, same two-line entry/exit
    // strategy. The lookup must never fall back to raw ask.mission: recorded 1 is book mission 7's internal id, so the old
    // `missionBook.get(ask.mission) ?? ask.mission` sold 7's position on 1's ask.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "all", title: "both", id: "n_both", children: [
          { type: "line", title: "entry", id: "n_entry", children: [
            { type: "logic", title: "high", id: "n_high", pass: "bars.body[0].close > 105.0" },
            { type: "order", title: "buy", via: "venue", bound: "once",
              fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "80.0" } } },
              ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
              on_pass: [["order[title=stop]", "active", false]] },
          ] },
          { type: "line", title: "exit", id: "n_exit", children: [
            { type: "logic", title: "low", id: "n_low", pass: "bars.body[0].close < 105.0" },
            { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "100.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_stop" },
          ] },
        ] },
      ] },
    });
    const ownBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 101, 101), bar(T0 + 120_000, 101, 102, 98, 99), bar(T0 + 180_000, 99, 99, 99, 99), bar(T0 + 240_000, 99, 99, 99, 99)];
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: ownBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }, { at: T0 + 130_000, mission: 1 }],
    });
    const [report] = await replayBatch({ ...batchForFile(file, ownBars), events } as never);
    expect(report!.refused.some((r) => r.step === "mission" && r.reason === "mission 1 has no trade to stop")).toBe(true);
    expect(report!.fills).toHaveLength(1);
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
  }, 60_000);

  test("an excess-precision stop quantity is refused, never rounded", async () => {
    // door-bridge.ts:68 unitsOf: a value with more places than the qty asset's decimals is refused, never rounded. Here:
    // a 6-decimal instrument, a stop asking 0.0500001 (7 places).
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.0500001" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const crossBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 110, 110, 110, 110)];
    const q6 = { amount: "1000000", asset: "paper:eth", decimals: 6 };
    const batch = { ...batchForFile(file, crossBars), instrument: { ...batchForFile(file, crossBars).instrument, qty_decimals: 6, lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01" }, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: q6, type: "market" } } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.refused.some((r) => r.reason.includes("has more places"))).toBe(true);
    expect(report!.fills.some((f) => f.basis === "stop")).toBe(false);
    expect(report!.fills.filter((f) => f.side === "buy")).toHaveLength(1);
  }, 60_000);

  test("a standalone stop is refused when allowed.stop is false", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
      ] },
    });
    const crossBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 110, 110, 110, 110)];
    const batch = { ...batchForFile(file, crossBars), allowed: { modes: ["spot"], stop: false, oco: false, kinds: ["spot", "perp"] } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.refused.some((r) => r.step === "kind" && r.reason.includes("doesn't declare"))).toBe(true);
    expect(report!.fills.some((f) => f.basis === "stop")).toBe(false);
    expect(report!.still_open).toBe(1);
  }, 60_000);

  test("a second stop is refused when the resting one already reserves the quantity", async () => {
    // door.test.ts:899: two stops of 0.7 on 0.999 held — the second is refused ('only 0.299 is left to lock'), not replaced.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.7" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
        { type: "order", title: "stop2", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.7" }, trigger_price: { cel: "106.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    const crossBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 110), bar(T0 + 120_000, 108, 108, 105.5, 107), bar(T0 + 180_000, 110, 110, 110, 110)];
    const [report] = await replayBatch(batchForFile(file, crossBars));
    expect(report!.refused.some((r) => r.step === "policy" && r.reason === "only 299000000000000000 is left to lock on this coin")).toBe(true);
    expect(report!.fills.filter((f) => f.basis === "stop")).toHaveLength(1);
  }, 60_000);

  test("an attached trigger off the tick is refused at entry, not rounded", async () => {
    // spot.ts:91 strict fit: a 105.004 trigger on a 0.01 tick is refused by the live entry fit — replay must not accept and set it at 104.957495.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "105.004" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const crossBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 110, 110)];
    const [report] = await replayBatch(batchForFile(file, crossBars));
    expect(report!.fills).toHaveLength(0);
    expect(report!.refused.some((r) => r.step === "instrument")).toBe(true);
  }, 60_000);

  test("an attached stop never backdates past the first partial fill", async () => {
    // The exact-helper's partial-rejection probe: delay 119s, low bars (crossing the 105.0 stop) before the entry fills,
    // a volume-capped bar, and a starting balance that can fund only the first installment. The refusal releases the order,
    // and the stop must not then charge bars before the first fill.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "105.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ] },
    });
    const bs = [bar(T0, 110, 110, 100, 110), bar(T0 + 60_000, 110, 110, 100, 110), bar(T0 + 120_000, 110, 110, 110, 110), bar(T0 + 180_000, 110, 110, 110, 110), bar(T0 + 240_000, 110, 110, 110, 110)];
    bs[3]![5] = 0.5 as never;
    const batch = { ...batchForFile(file, bs), starting: [{ asset: "paper:usdc", decimals: 6, amount: "60000000" }], costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 119_000, volume_share_bps: 10_000 }] } as never;
    const [report] = await replayBatch(batch);
    const buys = (report!.fills as { side: string; at: number }[]).filter((f) => f.side === "buy");
    expect(buys).toHaveLength(1);
    expect(buys[0]?.at).toBe(T0 + 180_000);
    expect((report!.fills as { basis: string; at: number }[]).every((f) => f.basis !== "stop")).toBe(true);
    expect(report!.refused.some((r) => r.step === "venue")).toBe(true);
  }, 60_000);
});

describe("sixth-round reds", () => {
  const twoStopStrategy = (sellType: string, sellQty: string, trigger: string) => JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: { type: "line", title: "t", id: "n_1", children: [
      { type: "all", title: "both", id: "n_both", children: [
        { type: "line", title: "entry", id: "n_entry", children: [
          { type: "logic", title: "high", id: "n_high", pass: "bars.body[0].close > 105.0" },
          { type: "order", title: "buy", via: "venue", bound: "once",
            fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "80.0" } } },
            ask: { deadline: "1h", catch: "up" }, id: "n_1_2",
            on_pass: [["order[title=stop]", "active", false]] },
        ] },
        { type: "line", title: "exit", id: "n_exit", children: [
          { type: "logic", title: "low", id: "n_low", pass: "bars.body[0].close < 105.0" },
          { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: sellType, qty: { cel: sellQty }, ...(sellType === "stop_loss" ? { trigger_price: { cel: trigger } } : {}) }, ask: { deadline: "1h", catch: "up" }, id: "n_stop" },
        ] },
      ] },
    ] },
  });
  const wideBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 110, 101, 101), bar(T0 + 120_000, 101, 102, 98, 99), bar(T0 + 180_000, 99, 99, 99, 99), bar(T0 + 240_000, 99, 99, 99, 99)];

  test("a market sell from mission 1 is refused when mission 7 holds (no openMission shortcut)", async () => {
    // The verdict's probe with the stop changed to a 0.5 market sell: the sell asks the asks' mission (1), never the
    // position in the book (7's). Live routes it to the asking mission's own close; replay must not sell 7's position.
    const file = twoStopStrategy("market", "0.5", "100.0");
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: wideBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }, { at: T0 + 130_000, mission: 1 }],
    });
    const [report] = await replayBatch({ ...batchForFile(file, wideBars), events } as never);
    expect(report!.fills).toHaveLength(1);
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
    expect(report!.refused.some((r) => r.step === "mission" && r.reason === "mission 1 has no trade to close")).toBe(true);
  }, 60_000);

  test("a branch close from mission 1 naming trade '1' is refused, never guessed (Link boundary)", async () => {
    // The verdict's own probe was at the replay Link boundary: a close ask from mission 1 naming trades [\"1\"] — a raw
    // id that collides with mission 7's book id. The lookup must not fall back to raw ids.
    const file = twoStopStrategy("stop_loss", "0.5", "100.0");
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: wideBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }, { at: T0 + 130_000, mission: 1 }],
    });
    const { replayBatch: replayBatch2, makeInProcessInstance: make2 } = await import("../../src/reflex/replay");
    const real = await make2();
    let injected = false;
    const link = {
      ...real,
      next() {
        const ans = real.next() as { outbox?: { id: string; mission: number; to: string; body: unknown }[] } & Record<string, unknown>;
        if (!injected && (ans.outbox ?? []).length) {
          injected = true;
          (ans.outbox ?? []).push({ id: "fabricated_close", mission: 1, to: "venue", body: { close: "x:OPEN-x:USDC", trades: ["1"] } });
        }
        return ans;
      },
    } as never;
    const [report] = await replayBatch2({ ...batchForFile(file, wideBars), events } as never, link as never);
    expect(injected).toBe(true);
    expect(report!.fills).toHaveLength(1);
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
    expect(report!.refused.some((r) => r.step === "scope" && r.reason === "nothing is open to close")).toBe(true);
  }, 60_000);

  test("two valid stops both rest: the remainder is admitted and not dropped", async () => {
    // door.test.ts:899 restated for the two shapes that stay legal: 0.7 @ 105 and 0.299 @ 106 against 0.999 held. Only
    // the second goes second; the first must not be dropped — each fires on its own crossing bar.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.7" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
        { type: "order", title: "stop2", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.299" }, trigger_price: { cel: "106.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    const stopBars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 104, 108), bar(T0 + 120_000, 108, 108, 105, 106), bar(T0 + 180_000, 106, 106, 105.5, 105.5), bar(T0 + 240_000, 105.5, 105.5, 105.5, 105.5)];
    const [report] = await replayBatch(batchForFile(file, stopBars));
    const stops = (report!.fills as { side: string; basis: string; qty: { amount: string }; at: number }[]).filter((f) => f.basis === "stop");
    expect(stops).toHaveLength(2);
    expect(stops.some((f) => BigInt(f.qty.amount) === 700_000_000_000_000_000n)).toBe(true);
    expect(stops.some((f) => BigInt(f.qty.amount) === 299_000_000_000_000_000n)).toBe(true);
    expect(BigInt(report!.held_at_end)).toBe(0n);
    expect(report!.refused).toHaveLength(0);
  }, 60_000);

  test("an excess-precision market-exit quantity is refused, not thrown", async () => {
    // The verdict's crash: the same 0.0500001 quantity on an exit of the HOLDING mission (mission 7 itself) threw out of
    // replayBatch. Live refuses it at the bridge (door-bridge.ts:68 unitsOf); replay must return an instrument refusal.
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gatein", pass: "bars.body[0].close > 105.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" }, stop_loss: { trigger_price: { cel: "80.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "logic", title: "gateout", pass: "bars.body[0].close < 105.0", id: "n_1_3" },
        { type: "order", title: "sell", via: "venue", bound: "once", fields: { side: "sell", type: "market", qty: { cel: "0.0500001" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    const events = batchEvents({
      file, interval: "1m", from: T0, to: T0 + 300_000, ms: 60_000, bars: wideBars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }],
    });
    const q6 = { amount: "1000000", asset: "paper:eth", decimals: 6 };
    const batch = { ...batchForFile(file, wideBars), events, instrument: { ...batchForFile(file, wideBars).instrument, qty_decimals: 6, lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01" }, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: q6, type: "market" } } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.refused.some((r) => r.step === "instrument" && r.reason.includes("has more places"))).toBe(true);
    expect(BigInt(report!.held_at_end)).toBe(999000n);
  }, 60_000);
  test("a stop armed after the final bar closed never fires on it (late-visible final bar)", async () => {
    // The verdict's edge: the final bar closed at T0+120s but first became visible at T0+121s. The stop armed at T0+121s
    // must be attributed past the end (no bar closes after the arm); the old fallback returned the last bar and filled
    // the stop into a bar that was already gone (stop at T0+120s, zero held).
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "high", pass: "bars.body[0].close > 105.0", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "logic", title: "low", pass: "bars.body[0].close < 105.0", id: "n_1_3" },
        { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "105.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    const bars = [bar(T0, 110, 110, 110, 110), bar(T0 + 60_000, 110, 112, 100, 101)];
    const events = (batchEvents({
      file, interval: "1m", from: T0, to: T0 + 180_000, ms: 60_000, bars,
      others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [{ at: T0, mission: 7 }],
    }) as any[]).map((event) => event.kind === "data" && event.visible_at === T0 + 120_000 ? { ...event, visible_at: T0 + 121_000 } : event) as never;
    const batch = { ...batchForFile(file, bars), events, costs: [{ fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 }] } as never;
    const [report] = await replayBatch(batch);
    const buy = (report!.fills as { basis: string; side: string; at: number }[]).find((f) => f.side === "buy");
    expect(buy?.at).toBe(T0 + 60_000); // the final bar's open: the buy was armed before it
    expect((report!.fills as { basis: string }[]).every((f) => f.basis !== "stop")).toBe(true);
    expect(BigInt(report!.held_at_end)).toBe(999_000_000_000_000_000n);
    expect(report!.still_open).toBe(1);
  }, 60_000);
});

describe("R4 spike-2 refusals", () => {
  test("an entry refused by policy carries the bare engine reason", async () => {
    const batch = { ...batchFor("105.0"), rules: { orb: { assets: [["x:OTHER", "x:USDC"]] }, sector: {} } } as never;
    const [report] = await replayBatch(batch);
    expect(report!.fills).toHaveLength(0);
    expect(report!.refused.some((r) => r.step === "policy" && r.reason === "x:OPEN / x:USDC isn't allowed on this orb")).toBe(true);
  }, 60_000);
});

// F1: a cost range preserves `results`, and a value sweep ranks combinations by the first
// set's realized quote, descending.
import { runInSandbox } from "../../src/reflex/studio";
import { convertTemplate } from "../../src/composer/convert";
import { materializeOpen, readsTick, tickValues } from "../../src/composer/store";

const sub = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1] as any;


describe("cost ranges and sweeps", () => {
  const sweepBatch = async (costs: any[], sweep: any[]) => {
    const t = T0 + 2 * 3_600_000;
    const bars = [
      [T0, 100, 100, 100, 100, 1_000_000] as any,
      [T0 + 3_600_000, 100, 100, 100, 105, 1_000_000] as any,
      [t, 100, 115, 95, 100, 1_000_000] as any,
    ];
    const trade: any = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } };
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > threshold + 90" }, { kind: "auto_exit", name: "x", code: "false" }, { kind: "value", name: "threshold", code: "0", default: 0 }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: { threshold: 3 } },
      trade, interval: "1h", venue: "parity-net", values: { threshold: 3 },
      // like the tie fixtures, this entry's target rests as a standing order so replay can settle it;
      targetKind: "take_profit",
    });
    const file = JSON.stringify(strategy);
    return {
      assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade, bars, ms: 3_600_000, first: 0, others: {}, data: {},
      fingerprint: "x", blocks: [], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] }, instrument,
      starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
      costs, feeIn: "received", values: { threshold: 3 }, sweep, cost_sources: {}, file,
      surface: "{}", events: batchEvents({ file, interval: "1h", from: T0, to: t + 3_600_000, ms: 3_600_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }),
      toolAnswered: {}, scoutAnswered: {},
    } as any;
  };
  const head = async (costs: any[], sweep: any[]) => JSON.parse(await runInSandbox({ id: 42, batch: await sweepBatch(costs, sweep), cancelled: () => false }));

  test("a cost range keeps each set in results and the first up top", async () => {
    const r = await head(
      [
        { fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 },
        { fee_bps: 0, slippage_bps: 50, delay_ms: 0, volume_share_bps: 10000 },
      ],
      [],
    );
    expect(r.results).toHaveLength(2);
    expect(r.results[0].realized["paper:usdc"]).toBe("-1199000");
    expect(r.results[1].realized["paper:usdc"]).toBe("-1995000");
    expect(r.realized["paper:usdc"]).toBe("-1199000");
  });

  test("a parameter sweep ranks combinations by realized quote, descending", async () => {
    const r = await head(
      [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }],
      [{ threshold: 3 }, { threshold: 9 }, { threshold: 13 }],
    );
    expect(r.sweep).toHaveLength(3);
    // Ranked by realized quote, descending: threshold 13 (a later entry, exiting at 110.25) earns most.
    expect(r.sweep.map((x: any) => x.values.threshold)).toEqual([13, 3, 9]);
    const made = r.sweep.map((x: any) => BigInt(x.realized));
    for (let i = 1; i < made.length; i++) expect(made[i]! <= made[i - 1]!).toBe(true);
    expect(r.sweep.every((x: any) => typeof x.fills === "number")).toBe(true);
  });

  // Round 2 (F1b): the whole sweep runs in the Worker so cancelling it terminates the Worker;
  // the main thread never replays from studio.ts.
  test("the host keeps answering through a whole sweep (the sweep runs in the Worker, not here)", async () => {
    const t = T0 + 2 * 3_600_000;
    const bars: any[] = [];
    for (let i = 0; i < 6_000; i++) bars.push([T0 + i * 3_600_000, 100, 100, 100, 100, 1_000_000]);
    const trade: any = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } };
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > threshold + 90" }, { kind: "auto_exit", name: "x", code: "false" }, { kind: "value", name: "threshold", code: "0", default: 0 }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: { threshold: 3 } },
      trade, interval: "1h", venue: "parity-net", values: { threshold: 3 }, targetKind: "take_profit",
    });
    const file = JSON.stringify(strategy);
    const batch = {
      assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade, bars, ms: 3_600_000, first: 0, others: {}, data: {},
      fingerprint: "x", blocks: [], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] }, instrument,
      starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }], feeIn: "received", values: { threshold: 3 },
      sweep: [{ threshold: 3 }, { threshold: 9 }, { threshold: 13 }, { threshold: 5 }, { threshold: 7 }, { threshold: 11 }], cost_sources: {}, file,
      surface: "{}", events: batchEvents({ file, interval: "1h", from: T0, to: T0 + bars.length * 3_600_000, ms: 3_600_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }),
      toolAnswered: {}, scoutAnswered: {},
    } as any;
    let last = performance.now();
    let longestGap = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - last);
      last = now;
    }, 10);
    const r = JSON.parse(await runInSandbox({ id: 42, batch, cancelled: () => false }));
    clearInterval(timer);
    expect(r.sweep).toHaveLength(6);
    expect(longestGap).toBeLessThan(250);
  }, 120_000);

  test("a cancel mid-sweep rejects with cancelled and no report", async () => {
    const t = T0 + 2 * 3_600_000;
    const bars: any[] = [];
    for (let i = 0; i < 12_000; i++) bars.push([T0 + i * 3_600_000, 100, 100, 100, 100, 1_000_000]);
    const trade: any = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } };
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > threshold + 90" }, { kind: "auto_exit", name: "x", code: "false" }, { kind: "value", name: "threshold", code: "0", default: 0 }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: { threshold: 3 } },
      trade, interval: "1h", venue: "parity-net", values: { threshold: 3 }, targetKind: "take_profit",
    });
    const file = JSON.stringify(strategy);
    const batch = {
      assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade, bars, ms: 3_600_000, first: 0, others: {}, data: {},
      fingerprint: "x", blocks: [], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] }, instrument,
      starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }], feeIn: "received", values: { threshold: 3 },
      sweep: [{ threshold: 3 }, { threshold: 9 }, { threshold: 13 }, { threshold: 5 }, { threshold: 7 }, { threshold: 11 }], cost_sources: {}, file,
      surface: "{}", events: batchEvents({ file, interval: "1h", from: T0, to: T0 + bars.length * 3_600_000, ms: 3_600_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }),
      toolAnswered: {}, scoutAnswered: {},
    } as any;
    // The caller cancels mid-run from the caller's own cancelled callback (runInSandbox's watch,
    // the same setInterval across the base replay and every sweep combination, phase-uniform by
    // design: a run that would otherwise report must instead reject with no half sweep).
    const done = runInSandbox({ id: 42, batch, cancelled: () => true });
    await expect(done).rejects.toThrow(/cancel/);
  }, 120_000);

  test("the worker's own cancelAfter path cancels the sweep inside the Worker", async () => {
    const { runInSandbox } = await import("../../src/reflex/studio");
    const bars = Array.from({ length: 2500 }, (_, i) => [T0 + i * 3_600_000, 100 + (i % 7), 115, 95, 100 + ((i * 7) % 20), 1_000_000] as [number, number, number, number, number, number]);
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > 99.5" }, { kind: "auto_exit", name: "x", code: "false" }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: {} },
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
      interval: "1h", venue: "parity-net", values: { threshold: 3 }, targetKind: "take_profit",
    });
    const file = JSON.stringify(strategy);
    const batch = {
      assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } }, bars, ms: 3_600_000, first: 0, others: {}, data: {},
      fingerprint: "x", blocks: [], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] }, instrument,
      starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }], feeIn: "received", values: { threshold: 3 },
      sweep: [{ threshold: 3 }, { threshold: 9 }, { threshold: 13 }], cost_sources: {}, file,
      surface: "{}", events: batchEvents({ file, interval: "1h", from: T0, to: T0 + bars.length * 3_600_000, ms: 3_600_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }),
      toolAnswered: {}, scoutAnswered: {},
    } as any;
    // cancelAfter: 1 makes the worker itself throw inside its sweep loop; runInSandbox never
    // touches the caller's watch. A regression that dropped the worker's check would hand back a
    // full sweep instead of rejecting.
    const done = runInSandbox({ id: 42, batch, cancelled: () => false, cancelAfter: 1 });
    await expect(done).rejects.toThrow(/cancel/);
  }, 120_000);

  test("a venue declaring take_profit converts a standing target, so the tie descends on it", async () => {
    const { readFileSync } = await import("node:fs");
    const { Manifest } = await import("../../src/threads/manifest");
    const binance = Manifest.parse(JSON.parse(readFileSync(new URL("../../../threads/binance-testnet/agx.json", import.meta.url), "utf8")));
    const kind: "take_profit" | "exit_line" = (binance.capabilities.trade as any)?.spot?.order_types?.includes("take_profit") ? "take_profit" : "exit_line";
    expect(kind).toBe("take_profit");
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > 99.5" }, { kind: "auto_exit", name: "x", code: "false" }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: {} },
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
      interval: "1h", venue: "parity-net", targetKind: kind,
    });
    const file = JSON.stringify(strategy);
    // a standing resting target (never the close line), so the 9.4b tie can settle intra-bar:
    expect(file).toContain('"type":"take_profit"');
    expect(file).not.toContain("t_levels");
    const t = T0 + 2 * 3_600_000;
    const bars = [
      [T0, 100, 100, 100, 100, 1_000_000] as any,
      [T0 + 3_600_000, 100, 100, 100, 95, 1_000_000] as any,
      [t, 100, 115, 95, 95, 1_000_000] as any,
    ];
    const small = [sub(t, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t + (i + 1) * 60_000, 100, 100, 100, 100))];
    const batch = {
      assets: ["x:OPEN", "x:USDC"], thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } }, bars, ms: 3_600_000, first: 0, others: { "1m": { ms: 60_000, bars: small } }, data: {},
      fingerprint: "x", blocks: [], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, rules: { orb: {}, sector: {} },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot"] }, instrument,
      starting: null, thresholds: [], usd: null, hasUsdLimit: false, recorded: [], disarmed: [], gaps: [],
      costs: [{ fee_bps: 0, slippage_bps: 10, delay_ms: 0, volume_share_bps: 10000 }], feeIn: "received", values: {}, sweep: [], cost_sources: {}, file,
      surface: "{}", events: batchEvents({ file, interval: "1h", from: T0, to: t + 3_600_000, ms: 3_600_000, bars, others: { "1m": { ms: 60_000, bars: small } }, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] }),
      toolAnswered: {}, scoutAnswered: {},
    } as any;
    const [report] = await replayBatch(batch);
    // D4 (take-profit.mdx rule 3): trigger 105 less 10 bps adverse slippage = 104.895
    expect((report!.fills as any[]).some((f: any) => f.basis === "target" && f.price === "104.895")).toBe(true);
  }, 120_000);

  // Round 3 (Sol #1, live first): the door routes a sized target through `close`, and `decideClose`
  // refuses it while the stop rests (engine.ts:225), so a live deployment keeps the close-triggered
  // exit line; only the studio's template replay models the intrabar target.
  test("deployments keep the close-triggered exit line even on a take_profit venue", async () => {
    const { readFileSync } = await import("node:fs");
    const { Manifest } = await import("../../src/threads/manifest");
    const binance = Manifest.parse(JSON.parse(readFileSync(new URL("../../../threads/binance-testnet/agx.json", import.meta.url), "utf8")));
    expect((binance.capabilities.trade as any)?.spot?.order_types?.includes("take_profit")).toBe(true);
    // the deployment conversion passes no targetKind: the default is the close-triggered exit.
    const strategy = convertTemplate({
      name: "tie",
      version: { blocks: [{ kind: "probe", name: "p", code: "close(0) > 99.5" }, { kind: "auto_exit", name: "x", code: "false" }] as any, entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: {} },
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as any,
      interval: "1h", venue: "parity-net",
    });
    const serialized = JSON.stringify(strategy);
    // The deployment conversion (convertOldDeployments, the only production call site) never passes a
    // standing target either — a source-level pin, since it needs a live DB to drive directly:
    const convertSrc = readFileSync(new URL("../../src/composer/convert.ts", import.meta.url), "utf8");
    expect(convertSrc).not.toContain("targetKind: venueThread");
    expect(serialized).not.toContain("\"type\":\"take_profit\"");
    expect(serialized).toContain("t_levels");
    expect(serialized).toContain("t_exit_line");
  });
});

  // Round 3 (Sol #3): OCO sibling identity follows placement. With 1 held, a standalone stop for 0.2
  // arms first, then an OCO for 0.6. When the OCO target wins a tie, only the OCO pair leaves; the
  // standalone stop stays armed and sells its 0.2 later — never does the first opposite-kind arm get
  // cancelled in place of the winner's own sibling (OCO rule 1).
  test("a tie won by an OCO target cancels its own sibling, not the stand-alone stop armed before it", async () => {
    const file = JSON.stringify({
      agentix: 1, name: "r3", directions: "t", explore: "once",
      connections: {
        bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1h", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
        venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
      },
      tree: { type: "line", title: "t", id: "n_1", children: [
        { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
        { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
        { type: "order", title: "stand-alone stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.2" }, trigger_price: { cel: "99.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
        { type: "order", title: "oco", via: "venue", bound: "once", fields: { side: "sell", type: "oco", qty: { cel: "0.6" }, stop_loss: { trigger_price: { cel: "99.0" } }, take_profit: { trigger_price: { cel: "105.0" } } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_4" },
      ] },
    });
    // bar0 (1h): flat 100 (the buy fills). bar1: 100/115/95/95 touches both OCO levels and the
    // standalone stop; the 1m descent shows the 106 high before the 99 low, so the OCO target wins.
    // bar2 touches 99 again so the surviving standalone stop sells.
    const H = 3_600_000, M = 60_000;
    const t1 = T0 + H;
    const flat = [bar(T0, 100, 100, 100, 100), bar(t1, 100, 115, 95, 95), bar(t1 + H, 98, 98, 97, 98), bar(t1 + 2 * H, 98, 98, 97, 98)];
    const sub = (t: number, o: number, h: number, l: number, c: number) => bar(t, o, h, l, c);
    const small = [sub(t1, 100, 106, 99.5, 100), ...Array.from({ length: 59 }, (_, i) => sub(t1 + (i + 1) * M, 100, 100, 100, 100))];
    const events = batchEvents({
      file, interval: "1h", from: T0, to: T0 + 5 * H, ms: H, bars: flat,
      others: { "1m": { ms: M, bars: small } }, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [],
    });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events, bars: flat, ms: H, others: { "1m": { ms: M, bars: small } } } as never);
    const fills = report!.fills as unknown as { basis: string; qty: { amount: string } }[];
    // The standalone stop charges first and solo-sells 0.2; the OCO pair then tie-charges separately
    // and its target wins, taking its own sibling with it — never the standalone stop.
    expect(fills).toHaveLength(3);
    expect(fills[1]!.basis).toBe("stop");
    expect(fills[1]!.qty.amount).toBe("200000000000000000");
    expect(fills[2]!.basis).toBe("target");
    expect(fills[2]!.qty.amount).toBe("600000000000000000");
  }, 60_000);

  // Round 3 (Sol #2): the target kind follows the ATTACHED release hash (what the orb is pinned
  // to), never the newest release installed under the venue's name.
  // A Sol-round refinement: the test must exercise studio, not duplicate byHash + targetKind.
  // Driving prepareBatch with release_hash='old' — if studio consulted the newest release by name
  // (the venue's installed release, whose manifest does NOT declare take_profit), the standing
  // target would become an exit line and this test would go red.
  //
  // Fixture geometry: the pin row carries the take_profit declaration (it must be installed for
  // prepareBatch's composerCheck surface to accept a standing target), under a DIFFERENT registry
  // name than the newest installed release. The newest row's registry name is setup.thread itself
  // ("binance-testnet"), so a lookup keyed by setup.thread — including a newest-by-name lookup
  // with a fallback to the pin — finds the fault manifest (the no-take_profit row) before any
  // fallback: the pin alone can produce the standing target, so a by-current lookup goes red.
  // A lookup by manifest.name cannot be covered by a pin fixture: the only manifest that names
  // itself "binance-testnet" is the pinned one, so such a lookup resolves to the pin by
  // construction (production code never selects a test's release by manifest name).
  test("an orb pinned to an older release decides the target by that release's manifest, not the newest", async () => {
    const { Database } = await import("bun:sqlite");
    const { readFileSync } = await import("node:fs");
    // a manifest that declares take_profit (older pinned release), versus one that doesn't (newest-by-name).
    const withTp = readFileSync(new URL("../../../threads/binance-testnet/agx.json", import.meta.url), "utf8");
    const withoutTp = readFileSync(new URL("../fixtures/fault-threads/fault-dex/agx.json", import.meta.url), "utf8");
    const { migrate } = await import("../../src/infrastructure/database");
    const db = new Database(":memory:");
    migrate(db);
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('new', 'binance-testnet', '2.0.0', ?, 'installed', 2)").run(withoutTp);
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('old', 'venue-pin', '1.0.0', ?, 'installed', 1)").run(withTp);
    const { prepareBatch } = await import("../../src/reflex/studio");
    // a sandbox that serves the one market series the test reads and the instrument it settles on.
    const H = 3_600_000;
    const bars = Array.from({ length: 6 }, (_, i) => ({ time: T0 + i * H, body: { open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 } }));
    const sandboxes = {
      ask: async (_scope: unknown, tool: string, _input: unknown) => tool === "bars" ? { items: bars } : { items: [] },
      instrument: async () => ({ assets: ["x:OPEN", "x:USDC"], display: "OPEN/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01" }),
      statementOf: async () => ({ as_of: Date.now(), balances: [], positions: [] }),
    } as never;
    const version = {
      blocks: [{ kind: "probe", name: "p", code: "close(0) > 99.5" }, { kind: "auto_exit", name: "x", code: "false" }] as any,
      entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, needs: {}, defaults: {},
    };
    const setup = (releaseHash: string) => ({
      thread: "binance-testnet", release_hash: releaseHash,
      trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } } as never,
      interval: "1h", from: T0, to: T0 + 6 * H,
    });
    // pinned to the older release (which declares take_profit): the generated strategy carries the standing target.
    const pinned = await prepareBatch(db, sandboxes, setup("old"), version);
    expect(pinned.file ?? "").toContain('"type":"take_profit"');
    expect(pinned.file ?? "").not.toContain("t_levels");
    // pinned to the newest release by name (no take_profit): the close-triggered exit returns.
    const newest = await prepareBatch(db, sandboxes, setup("new"), version);
    expect(newest.file ?? "").not.toContain('"type":"take_profit"');
    expect(newest.file ?? "").toContain("t_levels");
    db.close();
  });

describe('9.4d a resting exit sized "held", in the replay as at the door', () => {
  const heldStop = (trigger: string) => JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: { type: "line", title: "t", id: "n_1", children: [
      { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
      { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      { type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: trigger } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_3" },
    ] },
  });
  const run = async (trigger: string) => {
    const file = heldStop(trigger);
    const events = batchEvents({ file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
    // A 15 bps fee taken in the coin bought leaves 0.9985 of the 1.0 bought: off the 0.001 lot step.
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events, costs: [{ fee_bps: 15, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 }] } as never);
    return report!;
  };

  test('a "held" stop rests for what the fee left, floored onto the lot step, and fires for it', async () => {
    // proves: laws/door.29
    const report = await run("105.0");
    expect(report.refused).toEqual([]);
    const stop = (report.fills as unknown as { basis: string; qty: { amount: string } }[]).find((f) => f.basis === "stop");
    expect(stop).toBeDefined();
    expect(stop!.qty.amount).toBe("998000000000000000");
  }, 60_000);

  test('a "held" stop with its trigger off the tick is refused, as the door refuses it', async () => {
    const report = await run("105.005");
    expect(report.refused.map((r: { reason: string }) => r.reason)).toEqual(["105.005 isn't on the tick of 0.01 on OPEN/USDC"]);
    expect((report.fills as unknown as { basis: string }[]).filter((f) => f.basis === "stop")).toEqual([]);
  }, 60_000);
});

describe('9.4d a "held" exit over a resting stop, in the replay as at the door', () => {
  const tree = (exits: object[]) => JSON.stringify({
    agentix: 1, name: "r3", directions: "t", explore: "once",
    connections: {
      bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    },
    tree: { type: "line", title: "t", id: "n_1", children: [
      { type: "logic", title: "gate", pass: "true", id: "n_1_1" },
      { type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" }, id: "n_1_2" },
      ...exits.map((fields, i) => ({ type: "order", title: `exit${i}`, via: "venue", bound: "once", fields, ask: { deadline: "1h", catch: "up" }, id: `n_1_${i + 3}` })),
    ] },
  });
  const run = async (exits: object[]) => {
    const file = tree(exits);
    const events = batchEvents({ file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
    const [report] = await replayBatch({ ...batchFor("105.0"), file, events, costs: [{ fee_bps: 15, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10_000 }] } as never);
    return report!;
  };

  test('a second "held" stop is a move (door rule 27): the first is cancelled, and the new one rests for all of it', async () => {
    // proves: laws/door.29, laws/door.27
    const report = await run([
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "106.0" } },
    ]);
    expect(report.refused).toEqual([]);
    const stops = (report.fills as unknown as { basis: string; qty: { amount: string }; price: string }[]).filter((f) => f.basis === "stop");
    expect(stops.map((f) => [f.qty.amount, f.price])).toEqual([["998000000000000000", "106"]]);
  }, 60_000);

  for (const fields of [
    { side: "sell", type: "limit", qty: "held", price: { cel: "111.0" } },
    { side: "sell", type: "take_profit_limit", qty: "held", trigger_price: { cel: "111.0" }, price: { cel: "110.5" } },
  ]) {
    test(`a "held" ${fields.type} sell over a resting stop is refused, as the door refuses it, before any sale at market`, async () => {
      const report = await run([{ side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } }, fields]);
      expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("a stop is resting; close the whole position or cancel it first");
      const exits = (report.fills as unknown as { basis: string; qty: { amount: string } }[]).filter((f) => f.basis !== "open");
      expect(exits.map((f) => [f.basis, f.qty.amount])).toEqual([["stop", "998000000000000000"]]);
    }, 60_000);
  }

  test('a "held" move whose new trigger is off the tick is refused before the old stop is taken off: the old one still fires', async () => {
    const report = await run([
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "106.005" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("106.005 isn't on the tick of 0.01 on OPEN/USDC");
    const stops = (report.fills as unknown as { basis: string; price: string }[]).filter((f) => f.basis === "stop");
    expect(stops.map((f) => f.price)).toEqual(["105"]);
  }, 60_000);

  test('a "held" stop counts what a resting take profit locks: what is left after it is too small to rest', async () => {
    // Live: the resting take profit is a sell in flight, so the trade's closable is what it leaves: 0.9985 - 0.998.
    const report = await run([
      { side: "sell", type: "take_profit", qty: { cel: "0.998" }, trigger_price: { cel: "120.0" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("500000000000000 is below the minimum of 0.001 on OPEN/USDC, once on its lot step of 0.001");
  }, 60_000);

  test('a "held" limit sell with no stop resting is sized as the door sizes it: net of a resting take profit, refused below the minimum', async () => {
    // Live: the resting take profit is a sell in flight, so the trade's closable is 0.9985 - 0.998 = 0.0005, under 0.001.
    const report = await run([
      { side: "sell", type: "take_profit", qty: { cel: "0.998" }, trigger_price: { cel: "120.0" } },
      { side: "sell", type: "limit", qty: "held", price: { cel: "111.0" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "50.0" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("500000000000000 is below the minimum of 0.001 on OPEN/USDC, once on its lot step of 0.001");
    expect((report.fills as unknown as { basis: string }[]).filter((f) => f.basis === "close")).toEqual([]);
  }, 60_000);

  test('a "held" limit sell is fitted with its own price, as the door fits it: off the tick it is refused, and nothing is sold', async () => {
    const report = await run([
      { side: "sell", type: "limit", qty: "held", price: { cel: "111.005" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "50.0" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("111.005 isn't on the tick of 0.01 on OPEN/USDC");
    expect((report.fills as unknown as { basis: string }[]).filter((f) => f.basis !== "open")).toEqual([]);
  }, 60_000);

  test('a "held" stop_loss_limit move that passes the door\'s checks replaces the stop: all of it is sold (9.4e), and the old stop no longer rests', async () => {
    // Live: admitStopMove credits the old stop's lock, cancels it, and rests the new one for all of it; the replay can
    // only sell it at market (build plan 9.4e), and says so.
    const report = await run([
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
      { side: "sell", type: "stop_loss_limit", qty: "held", trigger_price: { cel: "106.0" }, price: { cel: "105.5" } },
    ]);
    expect(report.refused).toEqual([]);
    // A sale at market fills at the bar's open; the old stop at 105 never fires.
    const sells = (report.fills as unknown as { side: string; basis: string; qty: { amount: string } }[]).filter((f) => f.side === "sell");
    expect(sells.map((f) => [f.basis, f.qty.amount])).toEqual([["open", "998000000000000000"]]);
    expect((report as any).fidelity_gaps).toContain("a stop_loss_limit sell was replayed as a sale at market: the replay can't rest it at its price yet (build plan 9.4e)");
  }, 60_000);

  test('with two stops resting, a "held" move replaces the oldest, as the door\'s activeStop does', async () => {
    // The 0.5 at 105 is the oldest; the 0.4 at 104 keeps resting. 0.9985 - 0.9 locked + 0.5 back = 0.5985 → 0.598 at 106.
    const report = await run([
      { side: "sell", type: "stop_loss", qty: { cel: "0.5" }, trigger_price: { cel: "105.0" } },
      { side: "sell", type: "stop_loss", qty: { cel: "0.4" }, trigger_price: { cel: "104.0" } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "106.0" } },
    ]);
    expect(report.refused).toEqual([]);
    const stops = (report.fills as unknown as { basis: string; qty: { amount: string }; price: string }[]).filter((f) => f.basis === "stop");
    expect(stops.map((f) => [f.price, f.qty.amount]).sort()).toEqual([["104", "400000000000000000"], ["106", "598000000000000000"]]);
  }, 60_000);

  test('a "held" stop over a resting oco is a stop of its own, not a move: no move check, and the oco keeps resting, as it does live', async () => {
    // Live's activeStop sees no oco, so a stop below the oco's own 95 is admitStop for what the oco leaves, never refused
    // as a move further from the price: 0.9985 - 0.5 = 0.4985 → 0.498 at 94, which these bars never reach.
    const report = await run([
      { side: "sell", type: "oco", qty: { cel: "0.5" }, stop_loss: { trigger_price: { cel: "95.0" } }, take_profit: { trigger_price: { cel: "120.0" } } },
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "94.0" } },
    ]);
    expect(report.refused).toEqual([]);
    expect(report.held_at_end).toBe("998500000000000000");
  }, 60_000);

  test('a "held" stop_loss_limit over a resting stop is a move, checked as the door checks it: further from the price is refused', async () => {
    const report = await run([
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
      { side: "sell", type: "stop_loss_limit", qty: "held", trigger_price: { cel: "104.0" }, price: { cel: "103.5" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("the new trigger 104 is further from the price than the resting 105");
    const exits = (report.fills as unknown as { basis: string }[]).filter((f) => f.basis !== "open");
    expect(exits.map((f) => f.basis)).toEqual(["stop"]);
  }, 60_000);

  for (const fields of [
    { side: "sell", type: "limit", qty: "held", price: { cel: "111.0" } },
    { side: "sell", type: "take_profit_limit", qty: "held", trigger_price: { cel: "111.0" }, price: { cel: "110.5" } },
  ]) {
    test(`a ${fields.type} sell the replay can only sell at market is said, as a fidelity gap (build plan 9.4e)`, async () => {
      // The sell comes before its stop, so no stop rests yet: the door admits it, and the replay can only sell it at market.
      const report = await run([fields, { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "50.0" } }]);
      expect((report as any).fidelity_gaps).toContain(`a ${fields.type} sell was replayed as a sale at market: the replay can't rest it at its price yet (build plan 9.4e)`);
    }, 60_000);
  }

  test('a "held" take profit over a resting stop is refused, as the door refuses it, and the stop stays to fire', async () => {
    // Manager ruling 2026-11-23 (round 3, i): mirror the door. A sized close while a stop rests is refused (decideClose).
    const report = await run([
      { side: "sell", type: "stop_loss", qty: "held", trigger_price: { cel: "105.0" } },
      { side: "sell", type: "take_profit", qty: "held", trigger_price: { cel: "111.0" } },
    ]);
    expect(report.refused.map((r: { reason: string }) => r.reason)).toContain("a stop is resting; close the whole position or cancel it first");
    const exits = (report.fills as unknown as { basis: string; qty: { amount: string } }[]).filter((f) => f.basis !== "open");
    expect(exits.map((f) => [f.basis, f.qty.amount])).toEqual([["stop", "998000000000000000"]]);
  }, 60_000);
});

describe("9.4d a converted template's stop: sized held, its trigger snapped onto the tick by its own modifier", () => {
  // Manager rulings 2026-11-23 ((a), then (B)): the converted trade connection snaps its exits' triggers with an out
  // modifier reading the `open` values tick and tick_places, which whoever runs it fits from the instrument; the door
  // never snaps (spot rule 8), and nothing of the instrument is written by the conversion.
  // Unfitted, the snap can't say, so the stop is never sent: the studio and the composer manager each fit the tick
  // before the strategy runs, or refuse to run it.
  const converted = async (tick: string | null, stop = "close(0) - 1.234567", deployedTick?: string) => {
    const trade: any = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } };
    const strategy = convertTemplate({
      name: "snap", version: { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }] as any, entry: { stop }, needs: {}, defaults: {} },
      trade, interval: "1m", venue: "parity-net",
    });
    let file = JSON.stringify(strategy);
    if (deployedTick !== undefined) file = materializeOpen(file, tickValues(deployedTick));
    else if (tick !== null) file = materializeOpen(file, tickValues(tick));
    const events = batchEvents({ file, interval: "1m", from: T0, to: T0 + 280_000, ms: 60_000, bars, others: {}, data: {}, thread: "parity-net", assets: ["x:OPEN", "x:USDC"], missions: [] });
    const run = await replayBatch({ ...batchFor("105.0"), trade, instrument: { ...instrument, tick_size: tick ?? instrument.tick_size }, file, events, costs: [{ fee_bps: 15, slippage_bps: 0, delay_ms: 0, volume_share_bps: 10_000 }] } as never).then(([r]) => r!);
    return { strategy: strategy as any, run };
  };
  const stopFill = (report: any) => (report.fills as { basis: string; qty: { amount: string }; price: string }[]).find((f) => f.basis === "stop");

  test("the tick's decimal places come from the instrument's own tick_size text", () => {
    expect([tickValues("0.01"), tickValues("0.07"), tickValues("0.10"), tickValues("1"), tickValues("0.00000001")]).toEqual([
      { instrument_tick: 0.01, instrument_tick_places: 2 }, { instrument_tick: 0.07, instrument_tick_places: 2 }, { instrument_tick: 0.1, instrument_tick_places: 1 }, { instrument_tick: 1, instrument_tick_places: 0 }, { instrument_tick: 1e-8, instrument_tick_places: 8 },
    ]);
  });

  test("a tick finer than 12 places is refused: f64 can't put a price on it exactly, so the door would refuse its stop", () => {
    // Manager ruling 2026-11-23 (round 3, a): refused at fitting, so nothing is bought whose stop can't rest.
    expect(() => tickValues("0.000000000000000007")).toThrow("the tick 0.000000000000000007 has 18 decimal places; a stop can be put on a tick of at most 12");
  });

  test("only the conversion's own names are fitted: a strategy's own open value named tick is its author's", () => {
    const own = JSON.stringify({ connections: { tick: { value: { type: "number" }, set_by: "open" } } });
    expect(readsTick(own)).toBe(false);
  });

  test("a deployment's file, already fitted, is fitted again from the test's own instrument", async () => {
    // The deployment ran with a 0.05 tick; the instrument the test reads says 0.01: 108.765433 snaps up to 108.77, not 108.80.
    const { run } = await converted("0.01", undefined, "0.05");
    expect([stopFill(run)!.qty.amount, stopFill(run)!.price]).toEqual(["998000000000000000", "108.77"]);
  }, 60_000);

  test("the conversion writes the tick as open values, never the instrument's own", async () => {
    const { strategy } = await converted("0.01");
    expect(strategy.connections.instrument_tick).toEqual({ value: { type: "number", exclusiveMinimum: 0 }, set_by: "open" });
    expect(strategy.connections.instrument_tick_places).toEqual({ value: { type: "number", minimum: 0, maximum: 12 }, set_by: "open" });
    expect(JSON.stringify(strategy)).not.toContain("0.01");
  });

  test("fitted with the instrument's tick, the stop rests on the tick, rounded up, for what is held, and fires", async () => {
    // proves: laws/door.29
    const { run } = await converted("0.01");
    expect(run.refused).toEqual([]);
    // 110 - 1.234567 = 108.765433 → up to 108.77; it fires at its trigger in bar1 for the 0.998 the fee left.
    expect([stopFill(run)!.qty.amount, stopFill(run)!.price]).toEqual(["998000000000000000", "108.77"]);
  }, 60_000);

  test("a tick whose multiples aren't exact doubles still lands on the tick (3 × 0.07 is 0.21, not 0.21000000000000002)", async () => {
    const { run } = await converted("0.07", "close(0) * 0.0 + 0.2");
    expect(run.refused).toEqual([]);
    // 0.2 rounds up to 3 ticks: 0.21. The stop rests there and never fires on these bars.
    expect(run.refused.filter((r: { reason: string }) => r.reason.includes("tick"))).toEqual([]);
  }, 60_000);

});

