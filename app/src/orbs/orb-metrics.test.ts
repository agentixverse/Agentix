import { describe, expect, test } from "bun:test";
import {
  computeOrbMetrics,
  defaultExtensionsForNetwork,
  deploymentDisplayName,
  filterOrbDeployments,
  filterOrbMissions,
  isNetworkAllowedInSector,
  resolveOrbBadges,
  summarizeSectorOrbs,
  type OrbDeploymentLike,
  type OrbMissionLike,
} from "./orb-metrics";

describe("per-orb metrics and cross-orb isolation", () => {
  const orb1Missions: OrbMissionLike[] = Array.from({ length: 37 }, (_, i) => {
    const id = i + 1;
    const isLive = id === 37;
    const realized = isLive ? null : id % 3 === 0 ? -1.5 : 2.0;
    return {
      id,
      sector_id: 1,
      orb_id: 1,
      orb_ids: [1],
      mission_state: isLive ? "live" : "closed",
      realized,
      created_at: new Date(1_700_000_000_000 + id * 60_000).toISOString(),
    };
  });

  const deployments: OrbDeploymentLike[] = [
    {
      id: 4,
      orb_id: 1,
      state: "deployed",
      version_id: 4,
      template_id: 4,
      file: JSON.stringify({ name: "SOL Pullback" }),
      lanes: { venue: { orb_id: 1 } },
    },
    {
      id: 1,
      orb_id: 1,
      state: "stopped",
      version_id: 1,
      template_id: 1,
      file: JSON.stringify({ name: "Old Stopped Strategy" }),
      lanes: { venue: { orb_id: 1 } },
    },
  ];

  test("unconnected Orb #2 gets 0 active trades, 0 total trades, null PnL/WR, and 0 deployments when Orb #1 has 37 trades and Deployment #4", () => {
    const metrics = computeOrbMetrics(orb1Missions, 2);
    expect(metrics.orbMissions).toEqual([]);
    expect(metrics.activeTrades).toBe(0);
    expect(metrics.totalTrades).toBe(0);
    expect(metrics.gradedTrades).toBe(0);
    expect(metrics.totalPnl).toBeNull();
    expect(metrics.winRate).toBeNull();

    const orb2Deployments = filterOrbDeployments(deployments, 2);
    expect(orb2Deployments).toEqual([]);
  });

  test("Orb #1 gets newest-first trades, real P&L, real win rate, and only Orb #1 active deployments", () => {
    const metrics = computeOrbMetrics(orb1Missions, 1);
    expect(metrics.totalTrades).toBe(37);
    expect(metrics.activeTrades).toBe(1);
    expect(metrics.gradedTrades).toBe(36);
    // Newest-first ordering
    expect(metrics.orbMissions[0]?.id).toBe(37);
    expect(metrics.orbMissions[36]?.id).toBe(1);
    // 12 losses (-1.5 each = -18), 24 wins (+2.0 each = +48) => net +30, WR 66.666...%
    expect(metrics.totalPnl).toBeCloseTo(30, 6);
    expect(metrics.winRate).toBeCloseTo((24 / 36) * 100, 6);

    const orb1Deployments = filterOrbDeployments(deployments, 1);
    expect(orb1Deployments.map((d) => d.id)).toEqual([4]);
    expect(deploymentDisplayName(orb1Deployments[0]!)).toBe("SOL Pullback");
  });

  test("multi-lane deployment matches any lane orb_id without leaking to unrelated orbs", () => {
    const multiLane: OrbDeploymentLike[] = [
      {
        id: 9,
        orb_id: 1,
        state: "deployed",
        lanes: { legA: { orb_id: 1 }, legB: { orb_id: 2 } },
      },
    ];
    expect(filterOrbDeployments(multiLane, 1).map((d) => d.id)).toEqual([9]);
    expect(filterOrbDeployments(multiLane, 2).map((d) => d.id)).toEqual([9]);
    expect(filterOrbDeployments(multiLane, 3)).toEqual([]);
  });

  test("unattributed missions (no orb_id / orb_ids) never leak onto an orb", () => {
    const unattributed: OrbMissionLike[] = [
      { id: 100, sector_id: 1, orb_id: null, orb_ids: [], mission_state: "closed", realized: 10 },
    ];
    expect(filterOrbMissions(unattributed, 1)).toEqual([]);
    expect(filterOrbMissions(unattributed, 2)).toEqual([]);
  });
});

describe("resolveOrbBadges", () => {
  test("(paper, connected, sectorMode: 'paper') -> Paper Trading + Connected", () => {
    const meta = resolveOrbBadges(
      { network: "paper", state: "connected" },
      { sectorMode: "paper" },
    );
    expect(meta).toEqual({
      connection: "connected",
      connectionLabel: "Connected",
      mode: "paper",
      modeLabel: "Paper Trading",
    });
  });

  test("(binance-testnet, created, sectorMode: 'paper', simulated: true) -> Paper Trading + Not connected", () => {
    const meta = resolveOrbBadges(
      { network: "binance-testnet", state: "created" },
      {
        sectorMode: "paper",
        releases: [
          { hash: "h1", name: "binance-testnet", state: "installed", capabilities: { simulated: true } },
        ],
      },
    );
    expect(meta).toEqual({
      connection: "created",
      connectionLabel: "Not connected",
      mode: "paper",
      modeLabel: "Paper Trading",
    });
  });

  test("(binance-testnet, connected, sectorMode: 'live', simulated: true) -> Simulated + Connected", () => {
    const meta = resolveOrbBadges(
      { network: "binance-testnet", state: "connected" },
      {
        sectorMode: "live",
        releases: [
          { hash: "h1", name: "binance-testnet", state: "installed", capabilities: { simulated: true } },
        ],
      },
    );
    expect(meta).toEqual({
      connection: "connected",
      connectionLabel: "Connected",
      mode: "simulated",
      modeLabel: "Simulated",
    });
  });

  test("(solana, connected, sectorMode: 'live', simulated: false) -> Live + Connected", () => {
    const meta = resolveOrbBadges(
      { network: "solana", state: "connected" },
      {
        sectorMode: "live",
        releases: [
          { hash: "h2", name: "solana", state: "installed", capabilities: { simulated: false } },
        ],
      },
    );
    expect(meta).toEqual({
      connection: "connected",
      connectionLabel: "Connected",
      mode: "live",
      modeLabel: "Live",
    });
  });
});

describe("isNetworkAllowedInSector", () => {
  test("paper sector accepts simulated threads (paper-net, binance-testnet)", () => {
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true } }, "paper")).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true, fork: false } }, "paper")).toBe(true);
  });

  test("paper sector accepts real threads with fork: true", () => {
    expect(isNetworkAllowedInSector({ capabilities: { simulated: false, fork: true } }, "paper")).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { fork: true } }, "paper")).toBe(true);
  });

  test("paper sector rejects live-only real threads (simulated: false, fork: false or omitted)", () => {
    expect(isNetworkAllowedInSector({ capabilities: { simulated: false, fork: false } }, "paper")).toBe(false);
    expect(isNetworkAllowedInSector({ capabilities: {} }, "paper")).toBe(false);
    expect(isNetworkAllowedInSector({}, "paper")).toBe(false);
  });

  test("live sector accepts real threads (with or without fork) and rejects simulated threads", () => {
    expect(isNetworkAllowedInSector({ capabilities: { simulated: false, fork: false } }, "live")).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: false, fork: true } }, "live")).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: {} }, "live")).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true } }, "live")).toBe(false);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true, fork: true } }, "live")).toBe(false);
  });

  test("unknown or unset sectorMode allows all installed network threads", () => {
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true } }, undefined)).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: false, fork: false } }, null)).toBe(true);
    expect(isNetworkAllowedInSector({ capabilities: { simulated: true } }, "custom")).toBe(true);
  });
});

describe("defaultExtensionsForNetwork", () => {
  const installedWithPaperDex = [
    { name: "paper-net", kind: "network", state: "installed" },
    { name: "paper-dex", kind: "extension", state: "installed" },
    { name: "binance-testnet", kind: "network", state: "installed" },
  ];
  const withoutPaperDex = [
    { name: "paper-net", kind: "network", state: "installed" },
    { name: "paper-dex", kind: "extension", state: "scanned" },
  ];

  test("returns ['paper-dex'] for paper-net when paper-dex is installed", () => {
    expect(defaultExtensionsForNetwork("paper-net", installedWithPaperDex)).toEqual(["paper-dex"]);
  });

  test("returns [] for paper-net when paper-dex is missing or not installed", () => {
    expect(defaultExtensionsForNetwork("paper-net", withoutPaperDex)).toEqual([]);
    expect(defaultExtensionsForNetwork("paper-net", [])).toEqual([]);
  });

  test("returns [] for non-paper-net networks even when paper-dex is installed", () => {
    expect(defaultExtensionsForNetwork("binance-testnet", installedWithPaperDex)).toEqual([]);
  });
});

describe("summarizeSectorOrbs", () => {

  test("summarizeSectorOrbs aggregates active/archived orbs, deployments, open positions, and realized P&L", () => {
    const orbs = [
      { id: 1, state: "connected" },
      { id: 2, state: "created" },
      { id: 3, state: "archived" },
    ];
    const missions: OrbMissionLike[] = [
      { id: 1, orb_id: 1, orb_ids: [1], mission_state: "closed", realized: 12.5 },
      { id: 2, orb_id: 1, orb_ids: [1], mission_state: "closed", realized: -2.5 },
      { id: 3, orb_id: 1, orb_ids: [1], mission_state: "live", realized: null },
      // Archived orb's mission should not inflate active sector summary
      { id: 4, orb_id: 3, orb_ids: [3], mission_state: "closed", realized: 999 },
    ];
    const deployments: OrbDeploymentLike[] = [
      { id: 4, orb_id: 1, state: "paused", lanes: { venue: { orb_id: 1 } } },
      { id: 5, orb_id: 1, state: "deployed", lanes: { venue: { orb_id: 1 } } },
      { id: 6, orb_id: 1, state: "stopped", lanes: { venue: { orb_id: 1 } } },
    ];

    const summary = summarizeSectorOrbs(orbs, missions, deployments);
    expect(summary).toEqual({
      activeOrbsCount: 2,
      archivedOrbsCount: 1,
      connectedCount: 1,
      pendingCount: 1,
      activeDeploymentsCount: 2,
      deployedCount: 1,
      pausedCount: 1,
      totalOpenPositions: 1,
      totalClosedTrades: 2,
      totalRealizedPnl: 10,
    });
  });

  test("summarizeSectorOrbs returns null realized P&L when no closed trades exist", () => {
    const summary = summarizeSectorOrbs([{ id: 2, state: "created" }], [], []);
    expect(summary.totalRealizedPnl).toBeNull();
    expect(summary.totalClosedTrades).toBe(0);
    expect(summary.pendingCount).toBe(1);
  });
});
