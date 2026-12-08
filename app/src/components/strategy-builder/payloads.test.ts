import { describe, expect, test } from "bun:test";
import { Strategy } from "../../../../packages/spec/index";
import solSmcSweep from "../../../../templates/sol-smc-sweep.json";
import solMtfReclaim from "../../../../templates/sol-mtf-reclaim.json";
import solPullback from "../../../../templates/sol-pullback-paper.json";
import oneTrade from "../../../../templates/one-trade.json";
import { ApiError } from "@/api/client";
import {
  extractSupportedIntervalsFromError,
  parseMarketBarTuples,
} from "@/api/hooks/use-market-bars";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import type { Orb } from "@/types/orb";
import { buildAnswerPayload, buildKillScope, buildTradePayload } from "./api-extra";
import {
  parseStrategyChartFeeds,
  pickBacktestInterval,
  resolveMarketDataThread,
} from "@/charts/parse-chart-feeds";
import {
  createBlankDraftStrategy,
  createBlankStrategy,
  createStarterStrategy,
  defaultPairForNetwork,
  describeNode,
  isPairCompatibleWithNetwork,
  nodeReferences,
  parseStrategyDoc,
  primaryBarInterval,
  primaryOrbCapability,
  updateNodeInDoc,
  walkStrategyTree,
  type StrategyDoc,
} from "./types";

describe("strategy-builder host API payload builders", () => {
  test("buildTradePayload wraps trade under a single mode key matching host TradeJson", () => {
    const spot = buildTradePayload({ mode: "spot", thread: "paper-net", assets: ["paper:eth", "paper:usdc"] });
    expect(Object.keys(spot)).toEqual(["spot"]);
    expect(spot.spot).toEqual({
      assets: ["paper:eth", "paper:usdc"],
      side: "buy",
      type: "market",
      qty: { asset: "paper:eth", decimals: 18, amount: "100000000000000000" },
    });

    const normalizedPaper = buildTradePayload({ mode: "spot", thread: "paper-net", assets: ["x:ETH", "x:USDC"] });
    expect(normalizedPaper.spot?.assets).toEqual(["paper:eth", "paper:usdc"]);

    const binance = buildTradePayload({ mode: "spot", thread: "binance-testnet", assets: ["binance:SOL", "binance:USDT"] });
    expect(binance.spot?.qty).toEqual({ asset: "binance:SOL", decimals: 8, amount: "10000000" });

    const fallback = buildTradePayload(null);
    expect(Object.keys(fallback)).toEqual(["spot"]);
    expect(fallback.spot?.assets).toEqual(["paper:eth", "paper:usdc"]);
  });

  test("buildKillScope emits spec-valid strategy/orb/sector scopes with required integer id", () => {
    expect(buildKillScope("strategy", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "strategy", id: 11 });
    expect(buildKillScope("orb", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "orb", id: 5 });
    expect(buildKillScope("sector", { sectorId: 2, orbId: 5, deploymentId: 11 })).toEqual({ kind: "sector", id: 2 });
    expect(buildKillScope("strategy", { sectorId: 2 })).toEqual({ kind: "sector", id: 2 });
  });

  test("buildAnswerPayload includes required block and yes|no answer", () => {
    expect(buildAnswerPayload("ask_entry", "yes")).toEqual({ block: "ask_entry", answer: "yes" });
    expect(buildAnswerPayload("ask_exit", "no")).toEqual({ block: "ask_exit", answer: "no" });
  });
});

describe("agentix: 2 StrategyDoc parser, tree walker, immutable updates & starter", () => {
  test("parses all 4 real templates/*.json files as agentix: 2", () => {
    const smc = parseStrategyDoc(solSmcSweep);
    const mtf = parseStrategyDoc(solMtfReclaim);
    const pb = parseStrategyDoc(solPullback);
    const ot = parseStrategyDoc(oneTrade);

    expect(smc.agentix).toBe(2);
    expect(primaryOrbCapability(smc)).toEqual({
      key: "main",
      thread: "binance-testnet",
      mode: "spot",
      assets: ["binance:SOL", "binance:USDT"],
    });
    expect(primaryBarInterval(smc)).toBe("5m");

    expect(mtf.agentix).toBe(2);
    expect(primaryBarInterval(mtf)).toBe("15m");

    expect(pb.agentix).toBe(2);
    expect(primaryOrbCapability(pb)?.thread).toBe("paper-net");
    expect(primaryBarInterval(pb)).toBe("1m");

    expect(ot.agentix).toBe(2);
    expect(walkStrategyTree(ot.tree).map((n) => n.id)).toEqual([
      "root",
      "entry_buy",
      "place_stop",
      "stop_filled",
    ]);
  });

  test("walkStrategyTree traverses children, then, and else with canonical pointers", () => {
    const doc: StrategyDoc = {
      agentix: 2,
      name: "branch-test",
      uses: { main: { orb: "paper-net" } },
      tree: {
        id: "root",
        kind: "if",
        if: "true",
        then: [{ id: "t_step", kind: "let", values: { x: "1" } }],
        else: [{ id: "e_step", kind: "set", values: { y: "2" } }],
      },
    };
    const flat = walkStrategyTree(doc.tree);
    expect(flat.map((p) => ({ id: p.id, pointer: p.pointer, branch: p.branch }))).toEqual([
      { id: "root", pointer: "/tree", branch: undefined },
      { id: "t_step", pointer: "/tree/then/0", branch: "then" },
      { id: "e_step", pointer: "/tree/else/0", branch: "else" },
    ]);
  });

  test("updateNodeInDoc immutably updates nodes inside then, else, and watch.children", () => {
    const smc = parseStrategyDoc(solSmcSweep);
    const updated = updateNodeInDoc(smc, "amend_stop", (n) => ({
      ...n,
      title: "Trail stop updated",
    }));
    expect(updated).not.toBe(smc);
    const foundOld = walkStrategyTree(smc.tree).find((p) => p.id === "amend_stop");
    const foundNew = walkStrategyTree(updated.tree).find((p) => p.id === "amend_stop");
    expect(foundOld?.node.title).toBeUndefined();
    expect(foundNew?.node.title).toBe("Trail stop updated");
  });

  test("nodeReferences extracts uses, inputs, and rooms referenced by a node", () => {
    const smc = parseStrategyDoc(solSmcSweep);
    const trail = walkStrategyTree(smc.tree).find((p) => p.id === "trail_stop")!;
    const refs = nodeReferences(trail.node, smc);
    expect(refs.rooms).toContain("bars");

    const entry = walkStrategyTree(smc.tree).find((p) => p.id === "entry_buy")!;
    const entryRefs = nodeReferences(entry.node, smc);
    expect(entryRefs.uses).toContain("main");
    expect(entryRefs.inputs).toContain("pair");
  });

  test("createStarterStrategy adapts uses.main.orb and inputs.pair.default for selected orb", () => {
    const starter = createStarterStrategy("My Binance Bot", {
      id: 2,
      name: "Binance Testnet",
      network: "binance-testnet",
      sector_id: 1,
      state: "connected",
    } as never);
    expect(starter.agentix).toBe(2);
    expect(starter.name).toBe("my-binance-bot");
    expect(starter.uses.main).toEqual({ orb: "binance-testnet" });
    expect(starter.inputs?.pair?.default).toEqual(["binance:SOL", "binance:USDT"]);

    const hskStarter = createStarterStrategy("HSK Pullback", {
      id: 3,
      name: "HSK Orb",
      network: "hsk-chain",
      sector_id: 1,
      state: "connected",
    } as never);
    expect(hskStarter.uses.main).toEqual({ orb: "hsk-chain" });
    expect(hskStarter.inputs?.pair?.default).toEqual([
      "erc20:eip155:177:0xB210D2120d57b758EE163cFfb43e73728c471Cf1",
      "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
    ]);

    const tmStarter = createStarterStrategy("TM Pullback", {
      id: 4,
      name: "TrueMarkets Orb",
      network: "truemarkets-uat",
      sector_id: 1,
      state: "connected",
    } as never);
    expect(tmStarter.uses.main).toEqual({ orb: "truemarkets-uat" });
    expect(tmStarter.inputs?.pair?.default).toEqual(["truemarkets:SOL", "truemarkets:USDC"]);
  });

  test("defaultPairForNetwork covers uniswap, binance, hsk, truemarkets, and paper fallback", () => {
    expect(defaultPairForNetwork("uniswap")).toEqual([
      "erc20:eip155:8453:0x4200000000000000000000000000000000000006",
      "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    ]);
    expect(defaultPairForNetwork("binance-testnet")).toEqual(["binance:SOL", "binance:USDT"]);
    expect(defaultPairForNetwork("hsk-chain")).toEqual([
      "erc20:eip155:177:0xB210D2120d57b758EE163cFfb43e73728c471Cf1",
      "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029",
    ]);
    expect(defaultPairForNetwork("truemarkets-uat")).toEqual(["truemarkets:SOL", "truemarkets:USDC"]);
    expect(defaultPairForNetwork("paper-net")).toEqual(["paper:sol", "paper:usdc"]);
    expect(defaultPairForNetwork("custom-unknown")).toEqual(["paper:sol", "paper:usdc"]);
  });

  test("isPairCompatibleWithNetwork accepts same-chain Uniswap pairs and rejects stale foreign-venue pairs", () => {
    const baseWeth = "erc20:eip155:8453:0x4200000000000000000000000000000000000006";
    const baseUsdc = "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const arbUsdc = "erc20:eip155:42161:0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
    expect(isPairCompatibleWithNetwork([baseWeth, baseUsdc], "uniswap")).toBe(true);
    expect(isPairCompatibleWithNetwork(["native:eip155:8453", baseUsdc], "uniswap")).toBe(true);
    expect(isPairCompatibleWithNetwork([baseWeth, arbUsdc], "uniswap")).toBe(false);
    expect(isPairCompatibleWithNetwork(["paper:eth", "paper:usdc"], "uniswap")).toBe(false);
    expect(isPairCompatibleWithNetwork(["paper:eth", "paper:usdc"], "paper-net")).toBe(true);
    expect(isPairCompatibleWithNetwork([baseWeth, baseUsdc], "paper-net")).toBe(false);
  });

  test("createBlankStrategy produces @agentix/spec-valid orb-backed and thread-only drafts", () => {
    const orbBlank = createBlankStrategy({
      name: "SOL Momentum!",
      orb: { id: 1, name: "Binance", network: "binance-testnet", sector_id: 1, state: "connected" } as Orb,
    });
    expect(orbBlank.name).toBe("sol-momentum");
    expect(orbBlank.uses).toEqual({ main: { orb: "binance-testnet" } });
    expect(orbBlank.inputs?.pair?.default).toEqual(["binance:SOL", "binance:USDT"]);
    expect(orbBlank.rooms?.bars?.room).toBe("market.{pair}.bar.15m");
    expect(Strategy.safeParse(orbBlank).success).toBe(true);

    const threadBlank = createBlankStrategy({
      name: "Signal Draft",
      thread: "indicators",
    });
    expect(threadBlank.name).toBe("signal-draft");
    expect(threadBlank.uses).toEqual({ data: { thread: "indicators" } });
    expect(threadBlank.inputs).toBeUndefined();
    expect(threadBlank.rooms).toBeUndefined();
    expect(Strategy.safeParse(threadBlank).success).toBe(true);
  });

  test("12.8i: createBlankDraftStrategy produces a schema-valid empty-uses blank strategy", () => {
    const draft = createBlankDraftStrategy();
    expect(draft.name).toBe("new-strategy");
    expect(draft.tree.title).toBe("New strategy");
    expect(draft.uses).toEqual({});
    expect(draft.inputs).toBeUndefined();
    expect(draft.rooms).toBeUndefined();
    expect(Strategy.safeParse(draft).success).toBe(true);
  });

  test("describeNode summarizes all 9 agentix: 2 primitives cleanly", () => {
    const smc = parseStrategyDoc(solSmcSweep);
    const nodes = walkStrategyTree(smc.tree);
    for (const p of nodes) {
      expect(describeNode(p.node, false).length).toBeGreaterThan(0);
      expect(describeNode(p.node, true).length).toBeGreaterThan(0);
    }
  });

  test("extractReportBars and extractFillMarks parse studio.ts tuple ohlcv and replay.ts fills", async () => {
    const { extractReportBars, extractFillMarks } = await import("./live-chart");
    const report = {
      bars: 2,
      ohlcv: [
        [1700000000000, 150.0, 154.0, 149.0, 153.5, 420],
        [1700000300000, 153.5, 158.0, 152.5, 157.0, 510],
      ],
      fills: [
        {
          mission: 1,
          at: 1700000000000,
          side: "buy",
          price: "150.5",
          qty: { amount: "1000000000", asset: "paper:sol", decimals: 9 },
        },
        {
          mission: 1,
          at: 1700000300000,
          side: "sell",
          price: "157.0",
          qty: { amount: "1000000000", asset: "paper:sol", decimals: 9 },
          pnl: { amount: "6500000", asset: "paper:usdc", decimals: 6 },
        },
      ],
    };
    const bars = extractReportBars(report);
    expect(bars).toHaveLength(2);
    expect(bars[0]).toEqual({ time: 1700000000000, open: 150, high: 154, low: 149, close: 153.5, volume: 420 });
    const marks = extractFillMarks(report);
    expect(marks).toHaveLength(2);
    expect(marks[0]?.tooltip).toContain("BUY @ $150.50");
    expect(marks[1]?.tooltip).toContain("SELL @ $157.00");
    expect(marks[1]?.tooltip).toContain("+$6.50");
  });
});

function makeRelease(overrides: Partial<ThreadRelease> & { name: string }): ThreadRelease {
  return {
    hash: `hash-${overrides.name}`,
    version: "1.0.0",
    state: "installed",
    trusted_by: "user",
    scan: null,
    kind: "extension",
    hosts: [],
    permissions: [],
    account: null,
    capabilities: {},
    custody: null,
    ...overrides,
  };
}

describe("strategy-builder market-data thread resolution & multi-room feed extraction", () => {
  const paperNet = makeRelease({
    name: "paper-net",
    kind: "network",
    network: { id: "paper", custody: "thread" },
    capabilities: {
      simulated: true,
      market_data: { intervals: ["1m", "5m", "15m", "1h", "4h", "1d", "1w"] },
    },
  });
  const binanceTestnet = makeRelease({
    name: "binance-testnet",
    kind: "network",
    capabilities: {
      simulated: false,
      market_data: { intervals: ["1m", "5m", "15m", "1h", "4h", "1d"] },
    },
  });

  test("resolveMarketDataThread answers the thread a handle names, installed or not", () => {
    // An orb's network thread serves its bars itself; there is nothing to project onto.
    const direct = resolveMarketDataThread("binance-testnet", [paperNet, binanceTestnet]);
    expect(direct.thread).toBe("binance-testnet");
    expect(direct.intervals).toEqual(["1m", "5m", "15m", "1h", "4h", "1d"]);
    expect(direct.simulated).toBe(false);

    const paper = resolveMarketDataThread("paper-net", [paperNet, binanceTestnet]);
    expect(paper.thread).toBe("paper-net");
    expect(paper.intervals).toContain("5m");
    expect(paper.simulated).toBe(true);

    // A revoked or uninstalled release answers the name it was given, with no intervals.
    const unresolved = resolveMarketDataThread("paper-net", [makeRelease({ ...paperNet, state: "revoked" })]);
    expect(unresolved.thread).toBe("paper-net");
    expect(unresolved.intervals).toEqual([]);
  });

  test("parseStrategyChartFeeds handles multi-timeframe rooms, multi-orb/thread feeds, and zero-room fallback", () => {
    const threads = [paperNet, binanceTestnet];

    // Multi-timeframe strategy (`sol-mtf-reclaim.json` declares `bars` 15m + `bars_1h` 1h)
    const mtfFeeds = parseStrategyChartFeeds(parseStrategyDoc(solMtfReclaim), threads);
    expect(mtfFeeds).toHaveLength(2);
    expect(mtfFeeds[0]).toMatchObject({
      roomKey: "bars",
      useKey: "main",
      useKind: "orb",
      requestedThread: "binance-testnet",
      resolvedThread: "binance-testnet",
      interval: "15m",
      assets: ["binance:SOL", "binance:USDT"],
      pairLabel: "SOL/USDT",
      synthetic: false,
    });
    expect(mtfFeeds[1]).toMatchObject({
      roomKey: "bars_1h",
      interval: "1h",
      assets: ["binance:SOL", "binance:USDT"],
      synthetic: false,
    });

    // Paper pullback reads paper-net
    const pbFeeds = parseStrategyChartFeeds(parseStrategyDoc(solPullback), threads);
    expect(pbFeeds).toHaveLength(1);
    expect(pbFeeds[0]).toMatchObject({
      roomKey: "bars",
      requestedThread: "paper-net",
      resolvedThread: "paper-net",
      interval: "1m",
      assets: ["paper:sol", "paper:usdc"],
      pairLabel: "SOL/USDC",
      simulated: true,
    });

    // Multi-orb + standalone data-feed thread strategy
    const multiDoc: StrategyDoc = {
      agentix: 2,
      name: "multi-feed",
      uses: {
        main: { orb: "paper-net" },
        ref: { thread: "binance-testnet" },
      },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:sol", "paper:usdc"] },
        ref_pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["binance:BTC", "binance:USDT"] },
      },
      rooms: {
        exec_bars: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 50 },
        btc_ref: { from: "ref", room: "market.{assets}.bar.1h", assets: ["ref_pair"], last: 50 },
        quotes: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 5 },
      },
      tree: { id: "root", kind: "line", children: [] },
    };
    const multiFeeds = parseStrategyChartFeeds(multiDoc, threads);
    expect(multiFeeds).toHaveLength(2);
    expect(multiFeeds[0]).toMatchObject({
      roomKey: "exec_bars",
      useKind: "orb",
      resolvedThread: "paper-net",
      pairLabel: "SOL/USDC",
      interval: "5m",
    });
    expect(multiFeeds[1]).toMatchObject({
      roomKey: "btc_ref",
      useKind: "thread",
      resolvedThread: "binance-testnet",
      pairLabel: "BTC/USDT",
      interval: "1h",
    });

    // Strategy with no bar rooms falls back to a single synthesized primary feed
    const otFeeds = parseStrategyChartFeeds(parseStrategyDoc(oneTrade), threads);
    expect(otFeeds).toHaveLength(1);
    expect(otFeeds[0]?.synthetic).toBe(true);
    expect(otFeeds[0]?.roomKey).toBe("primary");
  });

  test("pickBacktestInterval honors selected chart timeframe when supported and falls back safely", () => {
    expect(pickBacktestInterval("15m", "5m", ["1m", "5m", "15m", "1h"])).toBe("15m");
    expect(pickBacktestInterval("4h", "5m", ["1m", "5m", "15m"])).toBe("5m");
    expect(pickBacktestInterval("1h", "5m", [])).toBe("1h");
    expect(pickBacktestInterval("4h", "1d", ["5m", "15m"])).toBe("5m");
  });

  test("parseMarketBarTuples sorts candles and extractSupportedIntervalsFromError reads 400 intervals", () => {
    const bars = parseMarketBarTuples([
      [1700000300000, 102, 106, 101, 105, 30],
      [1700000000000, 100, 103, 99, 102, 20],
    ]);
    expect(bars.map((b) => b.time)).toEqual([1700000000000, 1700000300000]);
    expect(bars[0]).toEqual({ time: 1700000000000, open: 100, high: 103, low: 99, close: 102, volume: 20 });

    const err = new ApiError(400, "paper-net serves no 2m bars", {
      error: "paper-net serves no 2m bars",
      intervals: ["1m", "5m", "15m"],
    });
    expect(extractSupportedIntervalsFromError(err)).toEqual(["1m", "5m", "15m"]);
    expect(extractSupportedIntervalsFromError(new Error("boom"))).toEqual([]);
  });

  test("Step 12.9: perp::isolated defaults, createBlankStrategy, buildTradePayload, and describeNode", () => {
    expect(defaultPairForNetwork("phoenix")).toEqual(["phoenix:SOL", "phoenix:USDC"]);
    expect(isPairCompatibleWithNetwork(["phoenix:SOL", "phoenix:USDC"], "phoenix")).toBe(true);
    expect(isPairCompatibleWithNetwork(["paper:sol", "paper:usdc"], "phoenix")).toBe(false);

    const phoenixOrb = { id: 42, network: "phoenix", name: "Phoenix Main" } as unknown as Orb;
    const phoenixThreads = [
      {
        name: "phoenix",
        state: "installed",
        kind: "network",
        capabilities: {
          trade: {
            "perp::isolated": { order_types: ["market", "limit"] },
          },
        },
      },
    ] as unknown as ThreadRelease[];

    const blankPerp = createBlankStrategy({
      name: "Phoenix Perp",
      orb: phoenixOrb,
      threads: phoenixThreads,
    });
    expect(blankPerp.inputs?.pair?.schema).toEqual({ type: "assets", mode: "perp::isolated" });
    expect(blankPerp.inputs?.pair?.default).toEqual(["phoenix:SOL", "phoenix:USDC"]);

    const perpPayload = buildTradePayload({
      mode: "perp::isolated",
      thread: "phoenix",
      assets: ["phoenix:SOL", "phoenix:USDC"],
    });
    expect(Object.keys(perpPayload)).toEqual(["perp::isolated"]);
    expect(perpPayload["perp::isolated"]).toEqual({
      assets: ["phoenix:SOL", "phoenix:USDC"],
      side: "long",
      type: "market",
      qty: { asset: "phoenix:SOL", decimals: 8, amount: "10000000" },
      leverage: 1,
    });

    expect(
      describeNode({
        id: "open_long",
        kind: "call",
        tool: "main.trade",
        input: {
          "perp::isolated": {
            assets: ["phoenix:SOL", "phoenix:USDC"],
            side: "long",
            type: "market",
            leverage: 5,
          },
        },
      }),
    ).toBe("Open Long · 5× isolated");

    expect(
      describeNode({
        id: "close_long",
        kind: "call",
        tool: "main.trade",
        input: {
          "perp::isolated": {
            assets: ["phoenix:SOL", "phoenix:USDC"],
            side: "short",
            type: "market",
            reduce_only: true,
          },
        },
      }),
    ).toBe("Close Short at market");
  });
});
