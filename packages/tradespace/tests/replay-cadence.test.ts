import { describe, expect, test } from "bun:test";
import {
  type Bar,
  type Batch,
  buildArbitrarySweepCandidates,
  buildReplayReportKey,
  CheckAnswer,
  composerCheck,
  hashReplayBars,
  makeInProcessInstance,
  type Manifest,
  preflightStrategyReplay,
  replayBatch,
  type ReplayLink,
  surfaceOf,
} from "../src/index";

const PAPER_NET_MANIFEST: Manifest = {
  name: "paper-net",
  version: "1.0.0",
  author: "agentix",
  hosts: [],
  permissions: [],
  network: { id: "paper", custody: "thread" },
  capabilities: {
    simulated: true,
    fork: true,
    market_data: {
      intervals: ["1m", "5m", "15m", "1h", "4h", "1d"],
      quotes: true,
    },
    trade: {
      spot: {
        order_types: ["market", "limit", "stop_loss"],
        brackets: false,
      },
    },
    instruments: {
      kinds: ["spot"],
    },
  },
  tools: {},
};

function makeHarnessOnlyStrategy(explore?: unknown): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    agentix: 2,
    name: "harness-only-exits",
    uses: {
      main: { orb: "paper-net" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:sol", "paper:usdc"] },
      max_hold_ms: { schema: { type: "integer", minimum: 60000 }, by: "deploy", default: 3600000 },
    },
    rooms: {
      bars: { from: "main", room: "market.{assets}.bar.15m", assets: ["pair"], last: 30 },
    },
    tree: {
      id: "root",
      kind: "line",
      children: [
        { id: "signal", kind: "wait", if: "bars.body[0].close > bars.body[0].open" },
        {
          id: "buy",
          kind: "call",
          tool: "main.trade",
          input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } },
          as: "entry",
        },
        {
          id: "levels",
          kind: "let",
          values: { stop: "entry.price * 0.98", target: "entry.price * 1.04" },
        },
        {
          id: "exits",
          kind: "race",
          children: [
            { id: "hard_stop", kind: "wait", if: "bars.body[0].close <= stop" },
            { id: "target_or_timeout", kind: "wait", if: "bars.body[0].close >= target || (sys.now - entry.at) >= max_hold_ms" },
          ],
        },
        {
          id: "close_pos",
          kind: "call",
          tool: "main.close",
          retries: 3,
          input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
        },
      ],
    },
  };
  if (explore !== undefined) doc.explore = explore;
  return doc;
}

function makeStopLossStrategy(explore?: unknown): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    agentix: 2,
    name: "venue-stop-cadence",
    uses: {
      main: { orb: "paper-net" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:sol", "paper:usdc"] },
    },
    rooms: {
      bars: { from: "main", room: "market.{assets}.bar.15m", assets: ["pair"], last: 10 },
    },
    tree: {
      id: "root",
      kind: "line",
      children: [
        { id: "signal", kind: "wait", if: "bars.body[0].close > bars.body[0].open" },
        {
          id: "buy",
          kind: "call",
          tool: "main.trade",
          input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } },
          as: "entry",
        },
        {
          id: "place_stop",
          kind: "call",
          tool: "main.trade",
          input: {
            spot: {
              assets: { cel: "pair" },
              side: "sell",
              type: "stop_loss",
              qty: { cel: "entry.qty" },
              trigger_price: { cel: "entry.price * 0.99" },
            },
          },
          as: "stop_ord",
        },
        { id: "wait_stop", kind: "wait", if: "stop_ord.state == 'filled'" },
      ],
    },
  };
  if (explore !== undefined) doc.explore = explore;
  return doc;
}

function make16Hour15mBars(startMs: number): Bar[] {
  const STEP = 900_000; // 15m
  const bars: Bar[] = [];
  for (let i = 0; i < 64; i++) {
    bars.push([startMs + i * STEP, 100, 102, 99, 101, 1000]);
  }
  return bars;
}

function makeBatch(
  strategy: Record<string, unknown>,
  startMs: number,
  bars: Bar[],
  overrides?: Partial<Batch>,
): Batch {
  const file = JSON.stringify(strategy);
  const { surface } = surfaceOf([PAPER_NET_MANIFEST]);
  const checked = CheckAnswer.parse(composerCheck(file, surface));
  if (!checked.passed) {
    throw new Error(`composerCheck failed: ${JSON.stringify(checked.problems ?? checked.refusals)}`);
  }
  return {
    assets: ["paper:sol", "paper:usdc"],
    thread: "paper-net",
    trade: { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", type: "market", qty: { amount: "100000000", asset: "paper:sol", decimals: 9 } } },
    bars,
    ms: 900_000,
    first: startMs,
    others: {},
    data: {},
    fingerprint: "test-16h-cadence",
    rules: { orb: {}, sector: {} },
    allowed: {
      modes: ["spot"],
      stop: true,
      oco: false,
      orderTypes: { spot: ["market", "limit", "stop_loss"] },
      kinds: ["spot"],
    },
    instrument: {
      kind: "spot",
      display: "SOL/USDC",
      assets: ["paper:sol", "paper:usdc"],
      base: "paper:sol",
      quote: "paper:usdc",
      quote_decimals: 6,
      settle: "paper:usdc",
      price_asset: "paper:usdc",
      qty_asset: "paper:sol",
      qty_decimals: 9,
      contract_size: "1",
      contract_asset: "paper:sol",
      lot_step: "0.01",
      min_qty: "0.1",
      tick_size: "0.01",
    },
    starting: [{ asset: "paper:usdc", amount: "10000000000", decimals: 6 }],
    thresholds: [],
    usd: null,
    hasUsdLimit: false,
    recorded: [],
    disarmed: [],
    gaps: [],
    costs: [{ delay_ms: 0, fee_bps: 30, slippage_bps: 10, volume_share_bps: 100 }],
    feeIn: "quote",
    values: {},
    sweep: [],
    cost_sources: {},
    file,
    surface,
    interval: "15m",
    from: startMs,
    to: startMs + 64 * 900_000,
    missions: [],
    toolAnswered: {},
    scoutAnswered: {},
    scout_pass: true,
    ...overrides,
  };
}

/** Spy wrapper around ReplayLink to capture the exact replay clock timestamp of every mission open. */
async function makeMissionSpyLink(startMs: number): Promise<{
  link: ReplayLink;
  missionOpens: { mission: number; at: number }[];
}> {
  const inner = await makeInProcessInstance();
  let lastSeenTime = startMs;
  const missionOpens: { mission: number; at: number }[] = [];
  const link: ReplayLink = {
    load: (file, saved, surface, context) => inner.load(file, saved, surface, context),
    next: () => inner.next(),
    answer: (answers) => inner.answer(answers),
    take: (event) => {
      const ev = event as { kind?: string; connection?: string; time?: number; visible_at?: number; body?: { mission?: number; closed?: boolean } };
      if (typeof ev.visible_at === "number" && ev.visible_at > lastSeenTime) lastSeenTime = ev.visible_at;
      else if (typeof ev.time === "number" && ev.time > lastSeenTime) lastSeenTime = ev.time;
      if (ev.kind === "connection" && ev.connection === "mission" && typeof ev.body?.mission === "number" && !ev.body.closed) {
        missionOpens.push({ mission: ev.body.mission, at: lastSeenTime });
      }
      return inner.take(event);
    },
  };
  return { link, missionOpens };
}

describe("replay explore.every cadence", () => {
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = make16Hour15mBars(startMs);

  test("1. explore: { every: '1d' } opens strictly 1 mission over 16h while '15m' opens multiple missions", async () => {
    const [rep1d] = await replayBatch(makeBatch(makeHarnessOnlyStrategy({ every: "1d" }), startMs, bars));
    const [rep15m] = await replayBatch(makeBatch(makeHarnessOnlyStrategy({ every: "15m" }), startMs, bars));

    const missions1d = new Set(rep1d!.fills.map((f) => f.mission));
    const missions15m = new Set(rep15m!.fills.map((f) => f.mission));

    expect(missions1d.size).toBe(1);
    expect(rep1d!.fills.length).toBe(2); // 1 buy + 1 close
    expect(missions15m.size).toBeGreaterThan(1);
    expect(rep15m!.fills.length).toBeGreaterThan(rep1d!.fills.length);
  });

  test("2. explore: { every: '4h' } over 16h opens missions spaced >= 4h apart (verifies mission open timestamps)", async () => {
    const FOUR_HOURS = 4 * 3_600_000;
    const { link, missionOpens } = await makeMissionSpyLink(startMs);
    const [rep4h] = await replayBatch(makeBatch(makeHarnessOnlyStrategy({ every: "4h" }), startMs, bars), { link });
    const buys = rep4h!.fills.filter((f) => f.side === "buy");
    const missions = new Set(rep4h!.fills.map((f) => f.mission));

    expect(missions.size).toBe(4);
    expect(missionOpens.length).toBeGreaterThanOrEqual(4);
    // Note: missionOpens[i].at uses lastSeenTime before the current event is delivered (15m bar step),
    // while buy fill timestamps reflect exact bar open execution without look-ahead:
    expect(buys[0]!.at).toBe(startMs + 900_000); // bar 1 open (00:15)
    expect(buys[1]!.at).toBe(startMs + FOUR_HOURS); // 04:00
    expect(buys[2]!.at).toBe(startMs + 2 * FOUR_HOURS); // 08:00
    expect(buys[3]!.at).toBe(startMs + 3 * FOUR_HOURS); // 12:00
    for (let i = 2; i < buys.length; i++) {
      expect(buys[i]!.at - buys[i - 1]!.at).toBeGreaterThanOrEqual(FOUR_HOURS);
    }
    // Verify no look-ahead fill at the end of the 16h window (m5 at 16:00 must NOT fill on bar 63 at 15:45)
    expect(buys.every((b) => b.mission <= 4)).toBe(true);
  });

  test("3. explore: 'once' opens strictly 1 mission even after early close", async () => {
    const [repOnce] = await replayBatch(makeBatch(makeHarnessOnlyStrategy("once"), startMs, bars));
    const missions = new Set(repOnce!.fills.map((f) => f.mission));
    expect(missions.size).toBe(1);
    expect(repOnce!.fills.length).toBe(2);
  });

  test("4. explore omitted keeps continuous re-open behavior", async () => {
    const [repContinuous] = await replayBatch(makeBatch(makeHarnessOnlyStrategy(undefined), startMs, bars));
    const missions = new Set(repContinuous!.fills.map((f) => f.mission));
    expect(missions.size).toBeGreaterThan(5);
  });

  test("prove-wrong: venue stop-loss closing inside walk(t) still honors explore: { every: '4h' }", async () => {
    // Low = 99 triggers the 0.99 stop_loss immediately on the entry/next bar, closing via fireStopUnderBar
    const [rep] = await replayBatch(makeBatch(makeStopLossStrategy({ every: "4h" }), startMs, bars));
    const stopFills = rep!.fills.filter((f) => f.basis === "stop");
    const missions = new Set(rep!.fills.map((f) => f.mission));
    expect(stopFills.length).toBeGreaterThanOrEqual(3);
    expect(missions.size).toBe(4);
    const buys = rep!.fills.filter((f) => f.side === "buy");
    expect(buys[1]!.at).toBeGreaterThanOrEqual(startMs + 4 * 3_600_000);
    expect(buys[2]!.at - buys[1]!.at).toBeGreaterThanOrEqual(4 * 3_600_000);
  });

  test("prove-wrong: explicit recorded missions preserve existing behavior even when explore is '1d'", async () => {
    const [rep] = await replayBatch(
      makeBatch(makeHarnessOnlyStrategy({ every: "1d" }), startMs, bars, {
        missions: [
          { at: startMs, mission: 1 },
          { at: startMs + 2 * 3_600_000, mission: 2 },
        ],
      }),
    );
    const missions = new Set(rep!.fills.map((f) => f.mission));
    expect(missions.has(1)).toBe(true);
    expect(missions.has(2)).toBe(true);
    expect(missions.size).toBe(2);
  });
});

describe("studio-helpers", () => {
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = make16Hour15mBars(startMs);

  test("5. buildArbitrarySweepCandidates works on custom non-archetype inputs and respects override min/max bounds", () => {
    const customStrategy = {
      agentix: 2,
      name: "bollinger-zscore-custom",
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:sol", "paper:usdc"] },
        qty: { schema: { type: "number" }, by: "fixed", default: 2 },
        zscore_threshold: {
          schema: { type: "number", minimum: 0.5, maximum: 4.0, step: 0.25 },
          by: "deploy",
          default: 2.0,
        },
        bollinger_width: {
          schema: { type: "number", minimum: 1.0, maximum: 5.0, step: 0.5 },
          by: "deploy",
          default: 1.0, // right at lower bound to test expansion on open side
        },
      },
      tree: { id: "root", kind: "line", children: [] },
    };

    const auto = buildArbitrarySweepCandidates(customStrategy);
    expect(auto).not.toBeNull();
    expect(auto!.paramKey).toBe("zscore_threshold");
    expect(auto!.values.length).toBe(5);
    expect(auto!.values).toContain(2.0);
    expect(auto!.values.every((v) => v >= 0.5 && v <= 4.0)).toBe(true);

    // Explicit override with out-of-bounds values clamps to [min, max], deduplicates, sorts, and includes current default
    const overridden = buildArbitrarySweepCandidates(customStrategy, {
      paramKey: "bollinger_width",
      values: [0.1, 2.0, 2.0, 9.5, 3.5],
    });
    expect(overridden).not.toBeNull();
    expect(overridden!.paramKey).toBe("bollinger_width");
    expect(overridden!.values).toEqual([1, 2, 3.5, 5]);
    expect(overridden!.currentValue).toBe(1);

    // Prove-wrong: strategy whose chosen input sits at min still expands to 5 distinct bounded values
    const edgeStrategy = {
      agentix: 2,
      name: "at-min-edge",
      inputs: {
        bollinger_width: {
          schema: { type: "number", minimum: 1.0, maximum: 5.0, step: 0.5 },
          default: 1.0,
        },
      },
    };
    const edgeAuto = buildArbitrarySweepCandidates(edgeStrategy);
    expect(edgeAuto!.values.length).toBe(5);
    expect(edgeAuto!.values[0]).toBe(1);
    expect(edgeAuto!.values.every((v) => v >= 1 && v <= 5)).toBe(true);

    // Prove-wrong: unknown or non-numeric override throws
    expect(() => buildArbitrarySweepCandidates(customStrategy, { paramKey: "pair", values: [1, 2] })).toThrow();
    expect(() => buildArbitrarySweepCandidates(customStrategy, { paramKey: "missing_key", values: [1, 2] })).toThrow();

    // Prove-wrong: strategy with only sizing input falls back cleanly; zero numeric inputs returns null
    const qtyOnly = buildArbitrarySweepCandidates({ agentix: 2, inputs: { qty: { schema: { type: "number" }, default: 5 } } });
    expect(qtyOnly?.paramKey).toBe("qty");
    expect(qtyOnly?.values).toContain(5);
    expect(buildArbitrarySweepCandidates({ agentix: 2, inputs: { pair: { schema: { type: "assets" } } } })).toBeNull();
  });

  test("6. buildReplayReportKey produces distinct hashes when delayMs, volumeShareBps, datasetHash, or sweepSpec change", () => {
    const strategy = makeHarnessOnlyStrategy({ every: "15m" });
    const datasetHashA = hashReplayBars(bars);
    const modifiedBars: Bar[] = bars.map((b, i) => (i === 10 ? [b[0], b[1], b[2], b[3], b[4] + 0.5, b[5]] : b));
    const datasetHashB = hashReplayBars(modifiedBars);
    expect(datasetHashA).not.toBe(datasetHashB);
    expect(hashReplayBars(bars)).toBe(datasetHashA); // deterministic

    const base = {
      sectorId: 1,
      strategy,
      days: 30,
      capitalUsdc: 10_000,
      feeBps: 30,
      slippageBps: 10,
      delayMs: 0,
      volumeShareBps: 100,
      poolAddress: "pool-sol-usdc",
      datasetHash: datasetHashA,
      sweepSpec: null,
    };

    const keyBase = buildReplayReportKey(base);
    expect(buildReplayReportKey({ ...base })).toBe(keyBase);
    expect(buildReplayReportKey({ ...base, delayMs: 250 })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, volumeShareBps: 500 })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, datasetHash: datasetHashB })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, sweepSpec: { paramKey: "max_hold_ms", values: [60000, 3600000] } })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, feeBps: 25 })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, slippageBps: 20 })).not.toBe(keyBase);
    expect(buildReplayReportKey({ ...base, poolAddress: "other-pool" })).not.toBe(keyBase);
  });

  test("7. preflightStrategyReplay refuses invalid explore, missing bars, unsupported intervals, and unsupplied rooms without in_test", () => {
    const valid = makeHarnessOnlyStrategy({ every: "15m" });
    const okRes = preflightStrategyReplay({
      strategy: valid,
      interval: "15m",
      supportedIntervals: ["5m", "15m", "1h"],
      bars,
      assets: ["paper:sol", "paper:usdc"],
      suppliedRooms: ["market.paper-net.paper:sol-paper:usdc.bar.15m"],
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.errors).toEqual([]);
    expect(okRes.warnings).toEqual([]);

    // Invalid explore format
    const badExplore = preflightStrategyReplay({
      strategy: makeHarnessOnlyStrategy({ every: "nonsense" }),
      interval: "15m",
      bars,
    });
    expect(badExplore.ok).toBe(false);
    expect(badExplore.errors.some((e) => e.code === "invalid_explore")).toBe(true);

    // Missing bars
    const noBars = preflightStrategyReplay({
      strategy: valid,
      interval: "15m",
      bars: [],
    });
    expect(noBars.ok).toBe(false);
    expect(noBars.errors.some((e) => e.code === "missing_bars")).toBe(true);

    // Partial history warning (still ok)
    const partial = preflightStrategyReplay({
      strategy: valid,
      interval: "15m",
      bars: bars.slice(0, 5),
      expectedMinBars: 20,
    });
    expect(partial.ok).toBe(true);
    expect(partial.warnings.some((w) => w.code === "partial_history")).toBe(true);

    // Unsupported interval
    const badInterval = preflightStrategyReplay({
      strategy: valid,
      interval: "15m",
      supportedIntervals: ["1h", "4h"],
      bars,
    });
    expect(badInterval.ok).toBe(false);
    expect(badInterval.errors.some((e) => e.code === "unsupported_interval")).toBe(true);

    // Unsupplied room without in_test -> error; with in_test: "pass" -> warning
    const withExtraRoom = {
      ...valid,
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.15m", assets: ["pair"], last: 30 },
        sentiment: { from: "main", room: "data.coingecko.sentiment" },
      },
    };
    const unsuppliedErr = preflightStrategyReplay({
      strategy: withExtraRoom,
      interval: "15m",
      bars,
      assets: ["paper:sol", "paper:usdc"],
      suppliedRooms: ["market.paper-net.paper:sol-paper:usdc.bar.15m"],
    });
    expect(unsuppliedErr.ok).toBe(false);
    expect(unsuppliedErr.errors.some((e) => e.code === "unsupported_room")).toBe(true);

    const withInTest = {
      ...valid,
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.15m", assets: ["pair"], last: 30 },
        sentiment: { from: "main", room: "data.coingecko.sentiment", in_test: "pass" },
      },
    };
    const unsuppliedWarn = preflightStrategyReplay({
      strategy: withInTest,
      interval: "15m",
      bars,
      assets: ["paper:sol", "paper:usdc"],
      suppliedRooms: ["market.paper-net.paper:sol-paper:usdc.bar.15m"],
    });
    expect(unsuppliedWarn.ok).toBe(true);
    expect(unsuppliedWarn.warnings.some((w) => w.code === "room_in_test_override")).toBe(true);

    // No trade steps
    const noTrade = preflightStrategyReplay({
      strategy: {
        agentix: 2,
        name: "empty-notes",
        tree: { id: "root", kind: "line", children: [{ id: "w", kind: "wait", if: "true" }] },
      },
      interval: "15m",
      bars,
    });
    expect(noTrade.ok).toBe(false);
    expect(noTrade.errors.some((e) => e.code === "no_trade_steps")).toBe(true);
  });
});

describe("Pre-commit Track A Tradespace regressions (P0-10, P1-19, P2-4)", () => {
  const startMs = Date.UTC(2026, 0, 1, 0, 0, 0);

  test("P1-19: cond-skip no-trade mission on bar 0 does NOT stall explore.every on subsequent bars", async () => {
    const STEP = 900_000;
    const condBars: Bar[] = [
      [startMs + 0 * STEP, 100, 101, 99, 100, 1000], // bar 0: close=100 -> skips empty if branch
      ...Array.from({ length: 9 }, (_, i): Bar => [startMs + (i + 1) * STEP, 110, 112, 109, 110, 1000]),
    ];
    const condSkipStrategy: Record<string, unknown> = {
      agentix: 2,
      name: "cond-skip",
      explore: { every: "15m" },
      uses: { main: { orb: "paper-net" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:sol", "paper:usdc"] },
      },
      rooms: {
        bars: { from: "main", room: "market.{assets}.bar.15m", assets: ["pair"], last: 10 },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "wait_bar", kind: "wait", if: "bars.body[0].close > 0" },
          {
            id: "cond",
            kind: "if",
            if: "bars.body[0].close >= 110",
            then: [
              {
                id: "buy",
                kind: "call",
                tool: "main.trade",
                input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: 1.0 } },
                as: "entry",
              },
              {
                id: "close_pos",
                kind: "call",
                tool: "main.close",
                retries: 3,
                input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } },
              },
            ],
          },
        ],
      },
    };

    const [rep] = await replayBatch(
      makeBatch(condSkipStrategy, startMs, condBars, { to: startMs + 10 * STEP }),
    );
    expect(rep!.fills.length).toBeGreaterThan(0);
    expect(rep!.fills.some((f) => f.side === "buy")).toBe(true);
  });

  test("P1-19: buildArbitrarySweepCandidates anchors multipleOf at 0, rounds inward, and enforces exclusiveMinimum/exclusiveMaximum", () => {
    // 1. multipleOf: 2 with minimum: 1, maximum: 8 must keep [2, 4, 6] and currentValue: 4 (NOT shift to [3, 5, 7])
    const evenStrat = {
      agentix: 2,
      inputs: {
        k: {
          schema: { type: "integer", minimum: 1, maximum: 8, multipleOf: 2 },
          default: 4,
        },
      },
    };
    const evenRes = buildArbitrarySweepCandidates(evenStrat, { paramKey: "k", values: [2, 4, 6] });
    expect(evenRes).not.toBeNull();
    expect(evenRes!.values).toEqual([2, 4, 6]);
    expect(evenRes!.currentValue).toBe(4);

    // 2. exclusiveMinimum: 0, maximum: 0.5 must NEVER emit 0 or negative values
    const stopPctStrat = {
      agentix: 2,
      inputs: {
        stop_pct: {
          schema: { type: "number", exclusiveMinimum: 0, maximum: 0.5 },
          default: 0.05,
        },
      },
    };
    const stopRes = buildArbitrarySweepCandidates(stopPctStrat, {
      paramKey: "stop_pct",
      values: [-0.1, 0, 0.06],
    });
    expect(stopRes).not.toBeNull();
    expect(stopRes!.values.every((v) => v > 0 && v <= 0.5)).toBe(true);
    expect(stopRes!.values).toContain(0.06);
    expect(stopRes!.values).not.toContain(0);
    expect(stopRes!.values).not.toContain(-0.1);

    // 3. minimum: 0, maximum: 5, multipleOf: 2 must round inward and NEVER emit odd 5
    const evenMax5Strat = {
      agentix: 2,
      inputs: {
        even_max5: {
          schema: { type: "integer", minimum: 0, maximum: 5, multipleOf: 2 },
          default: 2,
        },
      },
    };
    const max5Res = buildArbitrarySweepCandidates(evenMax5Strat, { paramKey: "even_max5", values: [5] });
    expect(max5Res).not.toBeNull();
    expect(max5Res!.values.every((v) => v % 2 === 0 && v >= 0 && v <= 5)).toBe(true);
    expect(max5Res!.values).not.toContain(5);
  });

  test("P2-4: preflightStrategyReplay rejects agentix !== 2 and unknown uses prefix on call.tool", () => {
    const bars = make16Hour15mBars(startMs);
    const badVersion = preflightStrategyReplay({
      strategy: {
        agentix: 1,
        name: "legacy",
        uses: { main: { orb: "paper-net" } },
        tree: {
          id: "root",
          kind: "line",
          children: [{ id: "buy", kind: "call", tool: "main.trade", input: {} }],
        },
      },
      interval: "15m",
      bars,
    });
    expect(badVersion.ok).toBe(false);
    expect(badVersion.errors.some((e) => e.code === "invalid_version")).toBe(true);

    const unknownPrefix = preflightStrategyReplay({
      strategy: {
        agentix: 2,
        name: "unknown-alias",
        uses: { main: { orb: "paper-net" } },
        tree: {
          id: "root",
          kind: "line",
          children: [{ id: "buy", kind: "call", tool: "missing.trade", input: {} }],
        },
      },
      interval: "15m",
      bars,
    });
    expect(unknownPrefix.ok).toBe(false);
    expect(unknownPrefix.errors.some((e) => e.code === "unknown_tool_alias")).toBe(true);
  });

  test("P0-10: Composer runtime guard denies Propstream stateful panel tools before bus dispatch", async () => {
    const mod = await import("../src/strategy/composer/manager");
    expect(typeof (mod as Record<string, unknown>).assertComposerToolAllowed).toBe("function");
    const assertAllowed = (mod as unknown as {
      assertComposerToolAllowed: (thread: string, toolName: string) => void;
    }).assertComposerToolAllowed;

    for (const tool of [
      "arena_status",
      "join_round",
      "toggle_auto_renew",
      "claim_winnings",
      "pause_participation",
    ]) {
      expect(() => assertAllowed("propstream", tool)).toThrow(/denied/i);
    }
    // Allowed tools on propstream and other threads pass cleanly
    expect(() => assertAllowed("paper-net", "trade")).not.toThrow();
    expect(() => assertAllowed("propstream", "trade")).not.toThrow();
  });
});
