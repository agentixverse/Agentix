import { describe, expect, mock, test } from "bun:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { SectorKill } from "@/api/hooks/use-orbs";
import type { TemplateFile } from "@/api/hooks/use-templates";
import {
  summarizeStrategyDoc,
  type StrategyDeploymentItem,
  type StrategyTemplateItem,
} from "@/strategies/strategy-metrics";
import type { Orb } from "@/types/orb";

const actualLucide = await import("lucide-react");
mock.module("lucide-react", () => {
  const Icon = (props: Record<string, unknown>) => React.createElement("svg", props);
  return {
    ...actualLucide,
    AlertTriangle: Icon,
    Copy: Icon,
    MoreHorizontal: Icon,
    Pause: Icon,
    Play: Icon,
    Square: Icon,
  };
});

const { StrategyCardView, duplicateStrategyItem } = await import("./strategy-card");

const SAMPLE_DOC = {
  agentix: 2,
  name: "sol-smc-sweep",
  directions: "Buy 5m SOL/USDT sell-side liquidity sweeps with trailing stop.",
  explore: { every: "5m" },
  uses: { main: { orb: "binance-testnet" } },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["binance:SOL", "binance:USDT"],
    },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.5m", assets: ["pair"], last: 100, wake: "each" },
  },
  tree: {
    id: "root",
    kind: "line",
    children: [
      { id: "c", kind: "call", tool: "main.close", input: { fraction: 1 } },
    ],
  },
};

const SAMPLE_ORB: Orb = {
  id: 5,
  sector_id: 1,
  command_id: "cmd-1",
  name: "Binance Testnet",
  network: "binance-testnet",
  state: "connected",
  context: null,
  address: null,
  last_error: null,
};

function renderCard(
  item: StrategyDeploymentItem | StrategyTemplateItem,
  opts?: { kills?: SectorKill[]; allOrbs?: Orb[] },
): string {
  return renderToStaticMarkup(
    StrategyCardView({
      item,
      allOrbs: opts?.allOrbs ?? [SAMPLE_ORB],
      kills: opts?.kills ?? [],
      renderWrapper: ({ className, children }) =>
        React.createElement("a", { className, href: "#" }, children),
      renderMenu: () =>
        React.createElement("button", { type: "button", "aria-label": "Actions" }, "•••"),
    }),
  );
}

function makeDeploymentItem(
  overrides: Partial<HostDeployment> = {},
  metricsOverrides: Partial<StrategyDeploymentItem["metrics"]> = {},
): StrategyDeploymentItem {
  const deployment: HostDeployment = {
    id: 10,
    sector_id: 1,
    orb_id: 5,
    version_id: 3,
    template_id: 1,
    trade: {},
    interval: "5m",
    state: "deployed",
    last_bar: null,
    sources: {},
    fitted: null,
    file: JSON.stringify(SAMPLE_DOC),
    surface_hash: "s1",
    assets: ["binance:SOL", "binance:USDT"],
    values_hash: "v1",
    created_at: Date.now() - 2 * 60 * 60 * 1000,
    ...overrides,
  };
  return {
    kind: "deployment",
    deployment,
    template: null,
    orb: SAMPLE_ORB,
    summary: summarizeStrategyDoc(SAMPLE_DOC),
    metrics: {
      activeTrades: 0,
      totalTrades: 0,
      gradedTrades: 0,
      totalPnl: null,
      winRate: null,
      lastTradeAt: null,
      ...metricsOverrides,
    },
    targetId: "1",
  };
}

function makeTemplateItem(overrides: Partial<TemplateFile> = {}): StrategyTemplateItem {
  const template: TemplateFile = {
    template_id: 2,
    name: "sol-smc-sweep",
    hash: "h2",
    file: SAMPLE_DOC,
    sectors: [1],
    created_at: Date.now() - 3 * 60 * 60 * 1000,
    updated_at: Date.now() - 15 * 60 * 1000,
    instruments: [],
    ...overrides,
  };
  return {
    kind: "template",
    template,
    summary: summarizeStrategyDoc(SAMPLE_DOC),
    targetId: "2",
  };
}

describe("StrategyCard", () => {
  test("contains zero status dots, zero jargon, zero unbounded lists, and zero version strings", () => {
    const liveHtml = renderCard(makeDeploymentItem());
    const tplHtml = renderCard(makeTemplateItem());

    for (const html of [liveHtml, tplHtml]) {
      expect(html).not.toContain("rounded-full");
      expect(html).not.toContain("Harness Only");
      expect(html).not.toContain("Harness-managed");
      expect(html).not.toContain("binance-testnet");
      expect(html).not.toContain("Binance Testnet");
      expect(html).not.toContain(">spot<");
      expect(html).not.toContain(">Pair<");
      expect(html).not.toContain(">Interval<");
      expect(html).not.toMatch(/\bv[0-9]+\b/);
    }
  });

  test("renders accurate bottom chin for Live (open vs flat), Halted, Not deployed, Stopped, and Update ready", () => {
    const liveFlat = renderCard(makeDeploymentItem());
    expect(liveFlat).toContain("Live · Flat");
    expect(liveFlat).toContain("Active 2h");

    const liveOpen = renderCard(
      makeDeploymentItem({}, { activeTrades: 2, totalTrades: 5, totalPnl: 120, winRate: 80, lastTradeAt: Date.now() - 10 * 60 * 1000 }),
    );
    expect(liveOpen).toContain("Live · 2 open");
    expect(liveOpen).toContain("Last trade 10m ago");

    const upgradeReady = renderCard(
      makeDeploymentItem({ upgrade: { version: "2.0.0", hash: "abc" } }),
    );
    expect(upgradeReady).toContain("Update ready");
    expect(upgradeReady).not.toContain("v2.0.0");

    const halted = renderCard(makeDeploymentItem(), {
      kills: [
        {
          id: 99,
          scope: { kind: "tradespace" },
          level: "hard",
          why: "Daily drawdown limit hit",
          created_at: Date.now(),
        } as unknown as SectorKill,
      ],
    });
    expect(halted).toContain("Halted");
    expect(halted).toContain("Review →");

    const draft = renderCard(makeTemplateItem());
    expect(draft).toContain("Not deployed");
    expect(draft).toContain("Edited 15m ago");

    const stopped = renderCard(
      makeDeploymentItem({ state: "stopped", created_at: Date.UTC(2026, 10, 12) }),
    );
    expect(stopped).toContain("Stopped");
    expect(stopped).toContain("Ended Nov 12");
  });

  test("duplicateStrategyItem calls createTemplateRequest with cloned v2 doc and unique copy name", async () => {
    const calls: Array<{ name: string; file: unknown }> = [];
    const mockCreate = async (input: { name: string; file: unknown }) => {
      calls.push(input);
      return { id: 99, version_id: 1, hash: "newhash", state: "active" };
    };

    const res = await duplicateStrategyItem(
      makeTemplateItem(),
      ["sol-smc-sweep", "sol-smc-sweep-copy"],
      mockCreate,
    );

    expect(res.copyName).toBe("sol-smc-sweep-copy-2");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe("sol-smc-sweep-copy-2");
    expect((calls[0]!.file as { agentix?: number; name?: string }).agentix).toBe(2);
    expect((calls[0]!.file as { agentix?: number; name?: string }).name).toBe("sol-smc-sweep-copy-2");
  });
});
