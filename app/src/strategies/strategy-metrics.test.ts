import { describe, expect, test } from "bun:test";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { TemplateFile } from "@/api/hooks/use-templates";
import type { Orb } from "@/types/orb";
import {
  buildStrategyCatalog,
  buildUnifiedStrategyList,
  cloneStrategyDocForDuplicate,
  computeStrategyMetrics,
  deriveProtectionPosture,
  describeProtectionPosture,
  formatStrategyName,
  nextDuplicateName,
  summarizeStrategyDoc,
} from "./strategy-metrics";

const SAMPLE_V2_STRATEGY = {
  agentix: 2,
  name: "sol-smc-sweep",
  directions: "Buy 5m SOL/USDT sell-side liquidity sweeps with trailing venue stop.",
  explore: { every: "5m" },
  uses: {
    main: { orb: "binance-testnet" },
    indicators: { thread: "indicators" },
  },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["binance:SOL", "binance:USDT"],
    },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 100, wake: "each" },
    quotes: { from: "main", room: "market.{assets}.quote", assets: ["pair"], last: 5, wake: "each" },
  },
  tree: {
    id: "root",
    kind: "line",
    children: [
      { id: "w", kind: "wait", if: "bars.body[0].close > 0.0" },
      {
        id: "entry",
        kind: "call",
        tags: ["entry"],
        tool: "main.trade",
        input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1.0" } } },
        as: "entry",
      },
      {
        id: "stop",
        kind: "call",
        tags: ["stop"],
        tool: "main.trade",
        input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "entry.qty" }, trigger_price: { cel: "90.0" } } },
        as: "stop_ord",
      },
      {
        id: "trail",
        kind: "watch",
        on: "bars",
        children: [{ id: "amend", kind: "call", tool: "main.amend", input: { handle: { cel: "stop_ord.handle" }, trigger_price: { cel: "95.0" } } }],
      },
    ],
  },
};

describe("strategy-metrics", () => {
  test("formatStrategyName humanizes slugs and preserves acronyms", () => {
    expect(formatStrategyName("sol-smc-sweep")).toBe("SOL SMC Sweep");
    expect(formatStrategyName("sol-mtf-reclaim")).toBe("SOL MTF Reclaim");
    expect(formatStrategyName("sol-pullback")).toBe("SOL Pullback");
    expect(formatStrategyName("My Custom Desk Strategy")).toBe("My Custom Desk Strategy");
  });

  test("summarizeStrategyDoc extracts pair, interval, posture, and counts", () => {
    const s = summarizeStrategyDoc(SAMPLE_V2_STRATEGY);
    expect(s.displayName).toBe("SOL SMC Sweep");
    expect(s.venueThread).toBe("binance-testnet");
    expect(s.mode).toBe("spot");
    expect(s.pairLabel).toBe("SOL/USDT");
    expect(s.intervalLabel).toBe("5m");
    expect(s.exploreLabel).toBe("Every 5m");
    expect(s.protectionPosture).toBe("venue_and_harness");
    expect(s.protectionLabel).toBe("Exchange stop + Agentix exit");
    expect(s.nodeCount).toBe(6);
    expect(s.roomCount).toBe(2);
    expect(s.inputCount).toBe(1);
  });

  test("deriveProtectionPosture classifies venue-only, harness-only, and unprotected trees", () => {
    expect(
      deriveProtectionPosture({
        id: "r",
        kind: "line",
        children: [
          { id: "s", kind: "call", tags: ["stop"], tool: "main.trade", input: { spot: { type: "stop_loss" } } },
        ],
      }),
    ).toBe("venue");

    expect(
      deriveProtectionPosture({
        id: "r",
        kind: "line",
        children: [{ id: "c", kind: "call", tool: "main.close", input: { fraction: 1 } }],
      }),
    ).toBe("harness_only");

    expect(
      deriveProtectionPosture({
        id: "r",
        kind: "line",
        children: [{ id: "w", kind: "wait", if: "sys.now > 0" }],
      }),
    ).toBe("none");
  });

  test("computeStrategyMetrics attributes trades strictly by strategy_name and orbId", () => {
    const metrics = computeStrategyMetrics(
      [
        { id: 1, orb_id: 10, strategy_name: "sol-smc-sweep", mission_state: "closed", realized: 42.5 },
        { id: 2, orb_id: 10, strategy_name: "sol-smc-sweep", mission_state: "closed", realized: -10 },
        { id: 3, orb_id: 10, strategy_name: "sol-smc-sweep", mission_state: "live", realized: null },
        { id: 4, orb_id: 11, strategy_name: "sol-smc-sweep", mission_state: "closed", realized: 999 },
        { id: 5, orb_id: 10, strategy_name: "sol-pullback", mission_state: "closed", realized: 500 },
      ],
      { strategyName: "sol-smc-sweep", orbId: 10 },
    );
    expect(metrics.totalTrades).toBe(3);
    expect(metrics.activeTrades).toBe(1);
    expect(metrics.gradedTrades).toBe(2);
    expect(metrics.totalPnl).toBe(32.5);
    expect(metrics.winRate).toBe(50);
  });

  test("buildStrategyCatalog unifies running deployments with templates and isolates stopped history", () => {
    const templates: TemplateFile[] = [
      {
        template_id: 1,
        name: "sol-smc-sweep",
        hash: "h1",
        file: SAMPLE_V2_STRATEGY,
        sectors: [1],
        created_at: 1000,
        instruments: [],
      },
      {
        template_id: 2,
        name: "sol-pullback",
        hash: "h2",
        file: { ...SAMPLE_V2_STRATEGY, name: "sol-pullback" },
        sectors: [1],
        created_at: 1000,
        instruments: [],
      },
      {
        template_id: 3,
        name: "legacy-v1-pullback",
        hash: "h3",
        file: { agentix: 1, name: "legacy-v1-pullback", connections: {}, tree: {} },
        sectors: [1],
        created_at: 900,
        instruments: [],
      },
    ];
    const deployments: HostDeployment[] = [
      {
        id: 10,
        sector_id: 1,
        orb_id: 5,
        version_id: 1,
        template_id: 1,
        trade: {},
        interval: "5m",
        state: "deployed",
        last_bar: null,
        sources: {},
        fitted: null,
        file: JSON.stringify(SAMPLE_V2_STRATEGY),
        surface_hash: "s1",
        assets: ["binance:SOL", "binance:USDT"],
        values_hash: "v1",
      },
      {
        id: 2,
        sector_id: 1,
        orb_id: 5,
        version_id: 1,
        trade: {},
        interval: "1m",
        state: "stopped",
        last_bar: null,
        sources: {},
        fitted: null,
        file: null,
        surface_hash: null,
        assets: ["paper:sol", "paper:usdc"],
        values_hash: "v0",
      },
    ];
    const orbs: Orb[] = [
      {
        id: 5,
        sector_id: 1,
        command_id: "cmd-1",
        name: "Binance Testnet",
        network: "binance-testnet",
        state: "connected",
        context: null,
        address: null,
        last_error: null,
      },
    ];

    const catalog = buildStrategyCatalog(templates, deployments, orbs, []);
    expect(catalog.running).toHaveLength(1);
    expect(catalog.running[0]!.summary.displayName).toBe("SOL SMC Sweep");
    expect(catalog.running[0]!.orb?.name).toBe("Binance Testnet");
    expect(catalog.library).toHaveLength(1);
    expect(catalog.library[0]!.summary.displayName).toBe("SOL Pullback");
    expect(catalog.stopped).toHaveLength(1);
    expect(catalog.stopped[0]!.deployment.id).toBe(2);
  });

  test("computeStrategyMetrics computes lastTradeAt from closed_at / created_at", () => {
    const t1 = Date.UTC(2026, 11, 1, 10, 0, 0);
    const t2 = Date.UTC(2026, 11, 2, 12, 30, 0);
    const metrics = computeStrategyMetrics(
      [
        { id: 1, orb_id: 10, strategy_name: "sol-smc-sweep", mission_state: "closed", realized: 12, closed_at: t1 },
        { id: 2, orb_id: 10, strategy_name: "sol-smc-sweep", mission_state: "live", realized: null, created_at: new Date(t2).toISOString() },
      ],
      { strategyName: "sol-smc-sweep", orbId: 10 },
    );
    expect(metrics.lastTradeAt).toBe(t2);
  });

  test("describeProtectionPosture returns plain-English sentences without Harness jargon", () => {
    const venue = describeProtectionPosture("venue");
    const both = describeProtectionPosture("venue_and_harness");
    const agentixOnly = describeProtectionPosture("harness_only");
    const none = describeProtectionPosture("none");

    expect(venue).toContain("Stop-losses sit on the exchange");
    expect(both).toBe(venue);
    expect(agentixOnly).toContain("Exits only run while Agentix is online");
    expect(none).toContain("without a stop-loss or exit rule");
    for (const s of [venue, both, agentixOnly, none]) {
      expect(s.toLowerCase()).not.toContain("harness");
    }
  });

  test("buildUnifiedStrategyList sorts Halted/Approval -> Live/Paused -> Not deployed -> Stopped", () => {
    const templates: TemplateFile[] = [
      {
        template_id: 1,
        name: "draft-one",
        hash: "h1",
        file: { ...SAMPLE_V2_STRATEGY, name: "draft-one" },
        sectors: [1],
        created_at: 1000,
        instruments: [],
      },
      {
        template_id: 2,
        name: "live-one",
        hash: "h2",
        file: { ...SAMPLE_V2_STRATEGY, name: "live-one" },
        sectors: [1],
        created_at: 1000,
        instruments: [],
      },
      {
        template_id: 3,
        name: "approval-one",
        hash: "h3",
        file: { ...SAMPLE_V2_STRATEGY, name: "approval-one" },
        sectors: [1],
        created_at: 1000,
        instruments: [],
      },
    ];
    const baseDep = {
      sector_id: 1,
      orb_id: 5,
      version_id: 1,
      trade: {},
      interval: "5m",
      last_bar: null,
      sources: {},
      fitted: null,
      surface_hash: "s1",
      assets: ["binance:SOL", "binance:USDT"],
      values_hash: "v1",
    };
    const deployments: HostDeployment[] = [
      { ...baseDep, id: 1, state: "stopped", file: JSON.stringify({ ...SAMPLE_V2_STRATEGY, name: "stopped-one" }) },
      { ...baseDep, id: 2, template_id: 2, state: "deployed", file: JSON.stringify({ ...SAMPLE_V2_STRATEGY, name: "live-one" }) },
      { ...baseDep, id: 3, template_id: 3, state: "awaiting_approval", file: JSON.stringify({ ...SAMPLE_V2_STRATEGY, name: "approval-one" }) },
    ];
    const unified = buildUnifiedStrategyList(templates, deployments, [], [], []);
    expect(unified.map((u) => u.summary.rawName)).toEqual([
      "approval-one",
      "live-one",
      "draft-one",
      "stopped-one",
    ]);
  });

  test("nextDuplicateName and cloneStrategyDocForDuplicate create unique v2 copies", () => {
    expect(nextDuplicateName("sol-smc-sweep", ["sol-smc-sweep"])).toBe("sol-smc-sweep-copy");
    expect(nextDuplicateName("sol-smc-sweep", ["sol-smc-sweep", "sol-smc-sweep-copy"])).toBe("sol-smc-sweep-copy-2");
    const cloned = cloneStrategyDocForDuplicate(SAMPLE_V2_STRATEGY, "sol-smc-sweep-copy");
    expect(cloned.agentix).toBe(2);
    expect(cloned.name).toBe("sol-smc-sweep-copy");
  });
});
