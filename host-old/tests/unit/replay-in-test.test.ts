// F21 (D2): `in_test` at run time is the composer's job via `unsupplied: string[]` in load/run context.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";
import { batchEvents, unsuppliedConnections } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";

const parityManifest = Manifest.parse(
  JSON.parse(readFileSync(new URL("../fixtures/parity-threads/parity-net/agx.json", import.meta.url), "utf8")),
);
const surface = surfaceOf([parityManifest]).surface;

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

function makeBatch(file: string, extra: {
  bars?: any[];
  events?: any[];
  unsupplied?: string[];
} = {}) {
  const bars = extra.bars ?? [
    bar1h(T0, 100),
    bar1h(T0 + H, 100),
    bar1h(T0 + 2 * H, 100),
    bar1h(T0 + 3 * H, 100),
  ];
  const events = extra.events ?? batchEvents({
    file,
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
  return {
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
    file,
    surface,
    events,
    toolAnswered: {},
    scoutAnswered: {},
    ...(extra.unsupplied !== undefined ? { unsupplied: extra.unsupplied } : {}),
  } as any;
}

function baseConnections(extra: Record<string, unknown>) {
  return {
    bars: { room: "market.parity-net.x:OPEN-x:USDC.bar.1h", assets: [["x:OPEN", "x:USDC"]], last: 2, wake: "each" },
    venue: { trade: "parity-net", mode: "spot", assets: ["x:OPEN", "x:USDC"] },
    ...extra,
  };
}

function buyAndStop(stopTrigger = "80.0") {
  return [
    {
      type: "order",
      title: "buy",
      via: "venue",
      bound: "once",
      fields: { side: "buy", type: "market", qty: { cel: "1.0" } },
      ask: { deadline: "1h", catch: "up" },
      id: "n_buy",
    },
    {
      type: "order",
      title: "stop",
      via: "venue",
      bound: "once",
      fields: { side: "sell", type: "stop_loss", qty: { cel: "1.0" }, trigger_price: { cel: stopTrigger } },
      ask: { deadline: "1h", catch: "up" },
      id: "n_stop",
    },
  ];
}

describe("F21 (D2): composer in_test via unsupplied: string[]", () => {
  test("1. unsupplied connection with in_test: pass disarms logic/listen/guard as pass", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-pass",
      directions: "in-test-pass",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "logic", title: "quote-check", pass: "q.body[0].bid > 0.0", id: "n_1_1" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q"] }));
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).basis).toBe("open");
  });

  test("2. unsupplied connection with in_test: block disarms block as block", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-block",
      directions: "in-test-block",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "logic", title: "quote-check", pass: "q.body[0].bid > 0.0", id: "n_1_1" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q"] }));
    expect(r!.fills).toHaveLength(0);
  });

  test("3. mixed pass + block unsupplied connections in one block: block wins", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-mixed",
      directions: "in-test-mixed",
      explore: "once",
      connections: baseConnections({
        q_pass: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
        q_block: { room: "market.parity-net.x:OPEN-x:USDC.bar.5m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "logic", title: "mixed-check", pass: "q_pass.body[0].bid > 0.0 && q_block.body[0].close > 0.0", id: "n_1_1" },
          ...buyAndStop(),
        ],
      },
    });
    const [r] = await replayBatch(makeBatch(file, { unsupplied: ["q_pass", "q_block"] }));
    expect(r!.fills).toHaveLength(0);
  });

  test("4. unsupplied connection with missing in_test is refused at composer load", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-missing",
      directions: "in-test-missing",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "logic", title: "quote-check", pass: "q.body[0].bid > 0.0", id: "n_1_1" },
          ...buyAndStop(),
        ],
      },
    });
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 100)];
    const events = [
      { kind: "data", id: "e0", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + H, visible_at: T0 + H, body: [{ time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
    ];
    await expect(replayBatch(makeBatch(file, { bars, events, unsupplied: ["q"] }))).rejects.toThrow(/in_test/);
  });

  test("5. stop or target order reading an unsupplied connection is refused at composer load", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-order-refused",
      directions: "in-test-order-refused",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "listen", title: "wait-bar", on: "bars", pass: "bars.body[0].close > 0.0", id: "n_1_1" },
          ...buyAndStop("q.body[0].bid * 0.9"),
        ],
      },
    });
    await expect(replayBatch(makeBatch(file, { unsupplied: ["q"] }))).rejects.toThrow(/unsupplied|disarm/i);
  });

  test("6. a supplied pass connection is NOT disarmed and still cant_say before its first event", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-supplied-pass",
      directions: "in-test-supplied-pass",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "listen", title: "wait-quote", on: "bars", pass: "q.body[0].bid > 95.0", id: "n_1_1" },
          ...buyAndStop(),
        ],
      },
    });
    const bars = [bar1h(T0, 100), bar1h(T0 + H, 100), bar1h(T0 + 2 * H, 100), bar1h(T0 + 3 * H, 100)];
    // Quote arrives only at T0 + 2*H (bar 3), NOT on bar 1 or bar 2:
    const events = [
      { kind: "data", id: "e0", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + H, visible_at: T0 + H, body: [{ time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
      { kind: "data", id: "e1", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + 2 * H, visible_at: T0 + 2 * H, body: [{ time: T0 + H, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
      { kind: "data", id: "e2", room: "market.parity-net.x:OPEN-x:USDC.quote", time: T0 + 2 * H + 1, visible_at: T0 + 2 * H + 1, body: [{ bid: 99, ask: 101 }] },
      { kind: "data", id: "e3", room: "market.parity-net.x:OPEN-x:USDC.bar.1h", time: T0 + 3 * H, visible_at: T0 + 3 * H, body: [{ time: T0 + 2 * H, open: 100, high: 100, low: 100, close: 100, volume: 1_000_000 }] },
    ];
    // q IS supplied -> unsupplied is []. Before e2, q must be cant_say (no fill at T0 + H or T0 + 2*H).
    const [r] = await replayBatch(makeBatch(file, { bars, events, unsupplied: [] }));
    expect(r!.fills).toHaveLength(1);
    expect((r!.fills[0] as any).at).toBe(T0 + 3 * H);
  });

  test("7. listen and if-guard blocks disarm without evaluating (pass vs block) and unsuppliedConnections refuses missing in_test / order reads", async () => {
    const file = JSON.stringify({
      agentix: 1,
      name: "in-test-listen-and-guard",
      directions: "in-test-listen-and-guard",
      explore: "once",
      connections: baseConnections({
        q_pass: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
        q_block: { room: "market.parity-net.x:OPEN-x:USDC.bar.5m", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "block" },
      }),
      tree: {
        type: "line",
        title: "main",
        id: "n_1",
        children: [
          { type: "listen", title: "listen-pass", on: "q_pass", pass: "q_pass.body[0].bid > 0.0", id: "n_1_1" },
          {
            type: "if",
            title: "regime",
            id: "n_1_2",
            children: [
              {
                guard: "q_block.body[0].close > 0.0",
                title: "blocked-branch",
                id: "n_1_2_a",
                children: [
                  { type: "logic", title: "never", pass: "false", id: "n_1_2_a_1" },
                ],
              },
              {
                title: "else-branch",
                id: "n_1_2_b",
                children: [...buyAndStop()],
              },
            ],
          },
        ],
      },
    });
    const batch = makeBatch(file, { unsupplied: ["q_pass", "q_block"] });
    expect(unsuppliedConnections(file, batch.events, ["x:OPEN", "x:USDC"])).toEqual(["q_block", "q_pass"]);
    const [r] = await replayBatch(batch);
    // listen-pass passes, q_block guard blocks so if takes else-branch and fills!
    expect(r!.fills).toHaveLength(1);

    // prepareBatch-level unsuppliedConnections refuses missing in_test and order reading unsupplied:
    const badOrderFile = JSON.stringify({
      agentix: 1,
      name: "bad-order",
      directions: "bad-order",
      explore: "once",
      connections: baseConnections({
        q: { room: "market.parity-net.x:OPEN-x:USDC.quote", assets: [["x:OPEN", "x:USDC"]], last: 1, wake: "each", in_test: "pass" },
      }),
      tree: { type: "line", title: "main", id: "n_1", children: [...buyAndStop("q.body[0].bid * 0.9")] },
    });
    expect(() => unsuppliedConnections(badOrderFile, batch.events, ["x:OPEN", "x:USDC"])).toThrow(/unsupplied|disarm/i);
  });
});
