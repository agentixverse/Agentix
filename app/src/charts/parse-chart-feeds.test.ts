import { afterEach, describe, expect, it } from "bun:test";

import type { HostDeployment } from "@/api/hooks/use-deployments";
import { marketBarsQueryFn } from "@/api/hooks/use-market-bars";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import type { JournalEntry, TradeDetail } from "@/api/types";
import { parseStrategyDoc, type StrategyDoc } from "@/components/strategy-builder/types";
import type { Orb } from "@/types/orb";

import {
  formatAssetsLabel,
  parseMissionChartFeeds,
  parseStrategyChartFeeds,
  pickBacktestInterval,
  readMarketDataIntervals,
  resolveMarketDataThread,
} from "./parse-chart-feeds";

function makeRelease(
  overrides: Partial<ThreadRelease> & Pick<ThreadRelease, "hash" | "name" | "capabilities">,
): ThreadRelease {
  return {
    version: "1.0.0",
    state: "installed",
    trusted_by: null,
    scan: null,
    kind: "extension",
    hosts: [],
    permissions: [],
    account: null,
    custody: null,
    ...overrides,
  };
}

const PAPER_NET: ThreadRelease = makeRelease({
  hash: "sha256:paper-net",
  name: "paper-net",
  kind: "network",
  network: { id: "paper", custody: "thread" },
  capabilities: {
    simulated: true,
    market_data: { intervals: ["1m", "5m", "15m", "1h", "4h"] },
  },
});

const BINANCE_TESTNET: ThreadRelease = makeRelease({
  hash: "sha256:binance-testnet",
  name: "binance-testnet",
  capabilities: {
    simulated: false,
    market_data: { intervals: ["5m", "15m", "1h", "1d"] },
  },
});

const THREADS: ThreadRelease[] = [PAPER_NET, BINANCE_TESTNET];

const PAPER_ORB: Orb = {
  id: 7,
  sector_id: 1,
  command_id: "cmd-paper",
  name: "Paper SOL Orb",
  context: null,
  network: "paper",
  address: "0xpaper",
  last_error: null,
  state: "active",
  threads: [
    {
      id: 1,
      name: "paper-net",
      release_hash: "sha256:paper-net",
      role: "network",
      state: "attached",
    },
  ],
};

const BINANCE_ORB: Orb = {
  id: 12,
  sector_id: 1,
  command_id: "cmd-binance",
  name: "Binance Testnet Orb",
  context: null,
  network: "binance-testnet",
  address: "0xbin",
  last_error: null,
  state: "active",
  threads: [
    {
      id: 2,
      name: "binance-testnet",
      release_hash: "sha256:binance-testnet",
      role: "network",
      state: "attached",
    },
  ],
};

function makeSolPullbackDoc(): StrategyDoc {
  return parseStrategyDoc({
    agentix: 2,
    name: "sol-pullback",
    version: "1.0.0",
    uses: {
      main: { orb: "paper-net" },
    },
    inputs: {
      pair: { type: "assets", default: ["paper:sol", "paper:usdc"] },
    },
    rooms: {
      bars: {
        from: "main",
        room: "market.spot.bar.5m",
        assets: ["pair"],
        bars: 60,
      },
    },
    tree: { root: { when: "true", then: { action: "hold" } } },
  });
}

function makeSolMtfReclaimDoc(): StrategyDoc {
  return parseStrategyDoc({
    agentix: 2,
    name: "sol-mtf-reclaim",
    version: "1.0.0",
    uses: {
      main: { orb: "paper-net" },
    },
    inputs: {
      pair: { type: "assets", default: ["paper:sol", "paper:usdc"] },
    },
    rooms: {
      bars_5m: {
        from: "main",
        room: "market.spot.bar.5m",
        assets: ["pair"],
        bars: 100,
      },
      bars_1h: {
        from: "main",
        room: "market.spot.bar.1h",
        assets: [{ cel: "pair" }],
        bars: 60,
      },
    },
    tree: { root: { when: "true", then: { action: "hold" } } },
  });
}

function makeMultiVenueDoc(): StrategyDoc {
  return parseStrategyDoc({
    agentix: 2,
    name: "multi-venue-arb",
    version: "1.0.0",
    uses: {
      paper_exec: { orb: "paper-net" },
      ref_feed: { thread: "binance-testnet" },
    },
    inputs: {
      pair: { type: "assets", default: ["paper:sol", "paper:usdc"] },
    },
    rooms: {
      exec_5m: {
        from: "paper_exec",
        room: "market.spot.bar.5m",
        assets: ["pair"],
      },
      exec_5m_dup: {
        from: "paper_exec",
        room: "market.spot.bar.5m",
        assets: [{ cel: "pair" }],
      },
      ref_btc_1h: {
        from: "ref_feed",
        room: "market.spot.bar.1h",
        assets: ["binance:BTC", "binance:USDT"],
      },
    },
    tree: { root: { when: "true", then: { action: "hold" } } },
  });
}

function makeTrade(overrides: Partial<TradeDetail> = {}): TradeDetail {
  return {
    id: 42,
    sector_id: 1,
    orb_id: 7,
    deployment_id: null,
    trading_pair: "SOL/USDC",
    trade_context: null,
    journal: [],
    status: "ACTIVE",
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as TradeDetail;
}

function makeDeployment(overrides: Partial<HostDeployment> = {}): HostDeployment {
  return {
    id: 99,
    sector_id: 1,
    orb_id: 7,
    version_id: 1,
    trade: {},
    interval: "5m",
    state: "deployed",
    last_bar: null,
    sources: {},
    fitted: null,
    file: null,
    surface_hash: null,
    assets: ["paper:sol", "paper:usdc"],
    values_hash: "hash-1",
    ...overrides,
  };
}

describe("parse-chart-feeds helpers", () => {
  it("reads intervals, formats pairs, and picks backtest intervals", () => {
    expect(readMarketDataIntervals(PAPER_NET)).toEqual(["1m", "5m", "15m", "1h", "4h"]);
    expect(formatAssetsLabel(["paper:sol", "paper:usdc"])).toBe("SOL/USDC");
    expect(pickBacktestInterval("15m", "5m", ["5m", "15m", "1h"])).toBe("15m");
    expect(pickBacktestInterval("3m", "5m", ["5m", "15m", "1h"])).toBe("5m");
    expect(pickBacktestInterval("3m", "2m", ["5m", "15m"])).toBe("5m");
  });

  it("an orb handle's bars come from its network thread", () => {
    const resolved = resolveMarketDataThread("paper-net", THREADS, [PAPER_ORB]);
    expect(resolved.thread).toBe("paper-net");
    expect(resolved.simulated).toBe(true);
    expect(resolved.intervals).toEqual(["1m", "5m", "15m", "1h", "4h"]);
  });
});

describe("parseStrategyChartFeeds", () => {
  it("parses a single-room strategy (sol-pullback) with no sublabel", () => {
    const feeds = parseStrategyChartFeeds(makeSolPullbackDoc(), THREADS, [PAPER_ORB]);
    expect(feeds).toHaveLength(1);
    const [feed] = feeds;
    expect(feed!.roomKey).toBe("bars");
    expect(feed!.useKey).toBe("main");
    expect(feed!.useKind).toBe("orb");
    expect(feed!.requestedThread).toBe("paper-net");
    expect(feed!.resolvedThread).toBe("paper-net");
    expect(feed!.interval).toBe("5m");
    expect(feed!.assets).toEqual(["paper:sol", "paper:usdc"]);
    expect(feed!.pairLabel).toBe("SOL/USDC");
    expect(feed!.label).toBe("SOL/USDC · 5m");
    expect(feed!.sublabel).toBeUndefined();
    expect(feed!.simulated).toBe(true);
    expect(feed!.synthetic).toBe(false);
  });

  it("parses a multi-timeframe strategy (sol-mtf-reclaim) with 2 feeds and no sublabel", () => {
    const feeds = parseStrategyChartFeeds(makeSolMtfReclaimDoc(), THREADS, [PAPER_ORB]);
    expect(feeds).toHaveLength(2);
    expect(feeds.map((f) => f.interval)).toEqual(["5m", "1h"]);
    expect(feeds.map((f) => f.label)).toEqual(["SOL/USDC · 5m", "SOL/USDC · 1h"]);
    expect(feeds.every((f) => f.resolvedThread === "paper-net")).toBe(true);
    expect(feeds.every((f) => f.sublabel === undefined)).toBe(true);
  });

  it("parses multi-orb + non-orb thread strategy with sublabels, lane orbIds, overrides, and deduplication", () => {
    const feeds = parseStrategyChartFeeds(makeMultiVenueDoc(), THREADS, [PAPER_ORB, BINANCE_ORB], {
      lanes: {
        paper_exec: { orb_id: 7, source: "paper-net" },
      },
      overrideAssets: ["paper:eth", "paper:usdc"],
    });

    // `exec_5m_dup` resolves identically to `exec_5m` and must be deduplicated
    expect(feeds).toHaveLength(2);

    const [execFeed, refFeed] = feeds;
    expect(execFeed!.roomKey).toBe("exec_5m");
    expect(execFeed!.useKind).toBe("orb");
    expect(execFeed!.resolvedThread).toBe("paper-net");
    expect(execFeed!.orbId).toBe(7);
    expect(execFeed!.assets).toEqual(["paper:eth", "paper:usdc"]);
    expect(execFeed!.label).toBe("ETH/USDC · 5m");
    expect(execFeed!.sublabel).toBe("paper-net");

    expect(refFeed!.roomKey).toBe("ref_btc_1h");
    expect(refFeed!.useKind).toBe("thread");
    expect(refFeed!.resolvedThread).toBe("binance-testnet");
    expect(refFeed!.orbId).toBeUndefined();
    // Literal pair on room is preserved even when `overrideAssets` is supplied
    expect(refFeed!.assets).toEqual(["binance:BTC", "binance:USDT"]);
    expect(refFeed!.label).toBe("BTC/USDT · 1h");
    expect(refFeed!.sublabel).toBe("binance-testnet");
    expect(refFeed!.simulated).toBe(false);
  });

  it("returns empty array for null/undefined doc and synthesizes a primary feed when no bar rooms exist", () => {
    expect(parseStrategyChartFeeds(null, THREADS)).toEqual([]);
    const noRoomsDoc = parseStrategyDoc({
      agentix: 2,
      name: "one-trade",
      version: "1.0.0",
      uses: { main: { orb: "paper-net" } },
      rooms: {},
      tree: { root: { when: "true", then: { action: "hold" } } },
    });
    const feeds = parseStrategyChartFeeds(noRoomsDoc, THREADS, [PAPER_ORB], {
      fallbackOrbId: 7,
    });
    expect(feeds).toHaveLength(1);
    expect(feeds[0]!.synthetic).toBe(true);
    expect(feeds[0]!.resolvedThread).toBe("paper-net");
    expect(feeds[0]!.orbId).toBe(7);
  });
});

describe("parseMissionChartFeeds", () => {
  it("delegates to parseStrategyChartFeeds when deployment.file is a multi-room strategy", () => {
    const deployment = makeDeployment({
      file: JSON.stringify(makeSolMtfReclaimDoc()),
      lanes: { main: { orb_id: 7, source: "paper-net" } },
      assets: ["paper:eth", "paper:usdc"],
    });
    const trade = makeTrade({ deployment_id: deployment.id, orb_id: 7 });

    const feeds = parseMissionChartFeeds({
      trade,
      deployment,
      threads: THREADS,
      orbs: [PAPER_ORB],
    });

    expect(feeds).toHaveLength(2);
    expect(feeds.map((f) => f.label)).toEqual(["ETH/USDC · 5m", "ETH/USDC · 1h"]);
    expect(feeds.every((f) => f.orbId === 7)).toBe(true);
    expect(feeds.every((f) => f.resolvedThread === "paper-net")).toBe(true);
    expect(feeds.every((f) => f.synthetic === false)).toBe(true);
  });

  it("falls back to orb thread + distinct journal fill pairs when deployment.file is absent", () => {
    const journalEntries: JournalEntry[] = [
      {
        id: 1,
        sector_id: 1,
        trade_action_id: 42,
        type: "fill",
        content: {
          assets: ["paper:sol", "paper:usdc"],
          side: "buy",
          qty: "2",
          price: 150,
        } as unknown as JournalEntry["content"],
        confidence_score: null,
        is_internal: false,
        created_at: "2026-01-01T00:05:00.000Z",
      },
      {
        id: 2,
        sector_id: 1,
        trade_action_id: 42,
        type: "order.filled",
        content: {
          assets: ["paper:eth", "paper:usdc"],
          side: "buy",
          qty: "1",
          price: 3000,
        } as unknown as JournalEntry["content"],
        confidence_score: null,
        is_internal: false,
        created_at: "2026-01-01T00:10:00.000Z",
      },
      {
        id: 3,
        sector_id: 1,
        trade_action_id: 42,
        type: "fill",
        content: {
          assets: ["paper:sol", "paper:usdc"],
          side: "sell",
          qty: "2",
          price: 155,
        } as unknown as JournalEntry["content"],
        confidence_score: null,
        is_internal: false,
        created_at: "2026-01-01T00:15:00.000Z",
      },
    ];

    const feeds = parseMissionChartFeeds({
      trade: makeTrade({ orb_id: 7, trading_pair: "SOL/USDC" }),
      deployment: null,
      journalEntries,
      threads: THREADS,
      orbs: [PAPER_ORB],
    });

    expect(feeds).toHaveLength(2);
    expect(feeds.map((f) => f.pairLabel)).toEqual(["SOL/USDC", "ETH/USDC"]);
    expect(feeds.map((f) => f.label)).toEqual(["SOL/USDC · 5m", "ETH/USDC · 5m"]);
    expect(feeds.every((f) => f.resolvedThread === "paper-net")).toBe(true);
    expect(feeds.every((f) => f.orbId === 7)).toBe(true);
    expect(feeds.every((f) => f.synthetic === true)).toBe(true);
  });

  it("falls back to trade.trading_pair when neither deployment.file nor fills exist", () => {
    const feeds = parseMissionChartFeeds({
      trade: makeTrade({ orb_id: 7, trading_pair: "SOL/USDC", journal: [] }),
      deployment: null,
      threads: THREADS,
      orbs: [PAPER_ORB],
    });

    expect(feeds).toHaveLength(1);
    expect(feeds[0]!.assets).toEqual(["paper:sol", "paper:usdc"]);
    expect(feeds[0]!.resolvedThread).toBe("paper-net");
    expect(feeds[0]!.label).toBe("SOL/USDC · 5m");
  });

  it("never routes an exploring Uniswap mission with truncated trading_pair to binance-testnet", () => {
    const baseWeth = "erc20:eip155:8453:0x4200000000000000000000000000000000000006";
    const baseUsdc = "erc20:eip155:8453:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const uniswapRelease: ThreadRelease = {
      ...THREADS[0]!,
      hash: "h-uniswap",
      name: "uniswap",
      version: "1.0.0",
      state: "installed",
      kind: "network",
      capabilities: { market_data: { intervals: ["1m", "5m", "15m", "1h", "4h", "1d"] } },
      custody: "wallet",
    };
    const uniswapOrb: Orb = {
      ...PAPER_ORB,
      id: 2,
      name: "Uniswapverse",
      network: "uniswap",
      sector_id: 3,
      state: "connected",
      threads: [{ id: 3, name: "uniswap", release_hash: "h-uniswap", role: "network", state: "attached" }],
    };
    const exploringTrade = {
      ...makeTrade({
        orb_id: null as unknown as number,
        trading_pair: "0x4200…0006/0x8335…2913",
        journal: [],
      }),
      interval: "1m",
      resolved_assets: [baseWeth, baseUsdc],
    } as unknown as TradeDetail;

    // Before orbs/deployment load: must return [] instead of guessing binance-testnet
    const whileLoading = parseMissionChartFeeds({
      trade: exploringTrade,
      deployment: null,
      threads: [
        { ...THREADS[0]!, name: "binance-testnet", capabilities: { simulated: true, market_data: { intervals: ["1m", "5m"] } } },
        uniswapRelease,
      ],
      orbs: [],
    });
    expect(whileLoading).toEqual([]);

    // Once sector orbs load (even without deployment_id): resolves to uniswap with canonical assets and clean label
    const loaded = parseMissionChartFeeds({
      trade: exploringTrade,
      deployment: null,
      threads: [
        { ...THREADS[0]!, name: "binance-testnet", capabilities: { simulated: true, market_data: { intervals: ["1m", "5m"] } } },
        uniswapRelease,
      ],
      orbs: [uniswapOrb],
      assetOpts: {
        meta: {
          [baseWeth]: { asset: baseWeth, symbol: "WETH", name: "Wrapped Ether", decimals: 18, network: "eip155:8453" },
          [baseUsdc]: { asset: baseUsdc, symbol: "USDC", name: "USD Coin", decimals: 6, network: "eip155:8453" },
        },
      },
    });
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.resolvedThread).toBe("uniswap");
    expect(loaded[0]!.orbId).toBe(2);
    expect(loaded[0]!.assets).toEqual([baseWeth, baseUsdc]);
    expect(loaded[0]!.pairLabel).toBe("WETH/USDC");
    expect(loaded[0]!.label).toBe("WETH/USDC · 1m");
  });
});

describe("marketBarsQueryFn HTML guard", () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  });

  it("throws cleanly when /market/bars returns HTML instead of JSON bars", async () => {
    globalThis.sessionStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    };
    globalThis.fetch = (async () =>
      new Response("<!doctype html><html><body>SPA fallback</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;

    await expect(
      marketBarsQueryFn({
        thread: "paper-net",
        assets: ["paper:sol", "paper:usdc"],
        interval: "5m",
        from: 1_700_000_000_000,
        to: 1_700_003_600_000,
      }),
    ).rejects.toThrow("Market bars endpoint returned an invalid response (expected JSON bars)");
  });
});
