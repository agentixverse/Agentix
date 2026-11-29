import { describe, expect, test } from "bun:test";
import {
  buildCalendarHeatmap,
  computeScopedPerformance,
  extractGradedTrades,
  mapPnlToBucket,
  scopeGradedTrades,
  toLocalDateKey,
} from "@/orbs/orb-analytics";
import type { OrbMissionLike } from "@/orbs/orb-metrics";

function makeMission(overrides: Partial<OrbMissionLike> & { id: number }): OrbMissionLike {
  return {
    mission_state: "closed",
    realized: 0,
    created_at: new Date(2026, 10, 20, 12, 0, 0).getTime(),
    trading_pair: "BTC/USD",
    strategy_name: "Momentum",
    ...overrides,
  };
}

describe("orb-analytics", () => {
  test("extractGradedTrades filters to closed finite realized trades and sorts chronologically", () => {
    const t1 = new Date(2026, 10, 20, 10, 0, 0).getTime();
    const t2 = new Date(2026, 10, 21, 14, 0, 0).getTime();
    const missions: OrbMissionLike[] = [
      makeMission({ id: 2, realized: 50, created_at: t2 }),
      makeMission({ id: 3, mission_state: "live", realized: 100, created_at: t2 }),
      makeMission({ id: 4, realized: null, created_at: t2 }),
      makeMission({ id: 1, realized: -20, created_at: Math.floor(t1 / 1000) }), // unix seconds
    ];

    const graded = extractGradedTrades(missions);
    expect(graded.map((g) => g.id)).toEqual([1, 2]);
    expect(graded[0]?.realized).toBe(-20);
    expect(graded[1]?.realized).toBe(50);
  });

  test("mapPnlToBucket produces diverging -3..+3 buckets symmetrically", () => {
    expect(mapPnlToBucket(0, 100)).toBe(0);
    expect(mapPnlToBucket(20, 100)).toBe(1);
    expect(mapPnlToBucket(50, 100)).toBe(2);
    expect(mapPnlToBucket(95, 100)).toBe(3);
    expect(mapPnlToBucket(-25, 100)).toBe(-1);
    expect(mapPnlToBucket(-60, 100)).toBe(-2);
    expect(mapPnlToBucket(-100, 100)).toBe(-3);
  });

  test("buildCalendarHeatmap builds weekCount*7 cells with month ticks and daily aggregation", () => {
    const now = new Date(2026, 10, 28, 12, 0, 0).getTime(); // Nov 28, 2026
    const nov25 = new Date(2026, 10, 25, 9, 30, 0).getTime();
    const nov25Late = new Date(2026, 10, 25, 15, 0, 0).getTime();
    const nov27 = new Date(2026, 10, 27, 11, 0, 0).getTime();

    const graded = extractGradedTrades([
      makeMission({ id: 1, realized: 120, created_at: nov25 }),
      makeMission({ id: 2, realized: -20, created_at: nov25Late }),
      makeMission({ id: 3, realized: -80, created_at: nov27 }),
    ]);

    const heatmap = buildCalendarHeatmap(graded, { weeks: 12, now });
    expect(heatmap.weekCount).toBe(12);
    expect(heatmap.cells.length).toBe(12 * 7);
    expect(heatmap.activeDaysCount).toBe(2);
    expect(heatmap.totalCalendarTrades).toBe(3);
    expect(heatmap.monthTicks.length).toBeGreaterThanOrEqual(2);

    const day25 = heatmap.cells.find((c) => c.dateKey === toLocalDateKey(nov25));
    expect(day25?.pnl).toBe(100);
    expect(day25?.trades).toBe(2);
    expect(day25?.wins).toBe(1);
    expect(day25?.losses).toBe(1);
    expect(day25?.bucket).toBe(3);

    const day27 = heatmap.cells.find((c) => c.dateKey === toLocalDateKey(nov27));
    expect(day27?.pnl).toBe(-80);
    expect(day27?.bucket).toBe(-3);
  });

  test("scopeGradedTrades filters by selectedDate or rolling timeframe", () => {
    const now = new Date(2026, 10, 28, 12, 0, 0).getTime();
    const dOld = new Date(2026, 8, 1, 10, 0, 0).getTime(); // >60d ago
    const dRecent = new Date(2026, 10, 26, 10, 0, 0).getTime(); // 2d ago
    const dToday = new Date(2026, 10, 28, 8, 0, 0).getTime(); // 4h ago

    const graded = extractGradedTrades([
      makeMission({ id: 1, realized: 10, created_at: dOld }),
      makeMission({ id: 2, realized: 20, created_at: dRecent }),
      makeMission({ id: 3, realized: 30, created_at: dToday }),
    ]);

    expect(scopeGradedTrades(graded, "24h", null, now).map((t) => t.id)).toEqual([3]);
    expect(scopeGradedTrades(graded, "7d", null, now).map((t) => t.id)).toEqual([2, 3]);
    expect(scopeGradedTrades(graded, "all", null, now).map((t) => t.id)).toEqual([1, 2, 3]);
    expect(scopeGradedTrades(graded, "all", toLocalDateKey(dRecent), now).map((t) => t.id)).toEqual([2]);
  });

  test("computeScopedPerformance calculates profit factor, max drawdown, daily vs intraday series, and attribution", () => {
    const d1 = new Date(2026, 10, 20, 10, 0, 0).getTime();
    const d2 = new Date(2026, 10, 21, 10, 0, 0).getTime();
    const d3 = new Date(2026, 10, 22, 10, 0, 0).getTime();

    const graded = extractGradedTrades([
      makeMission({ id: 1, realized: 200, created_at: d1, strategy_name: "Breakout" }),
      makeMission({ id: 2, realized: -100, created_at: d2, strategy_name: "MeanRev" }),
      makeMission({ id: 3, realized: 150, created_at: d3, strategy_name: "Breakout" }),
    ]);

    const perf = computeScopedPerformance(graded);
    expect(perf.granularity).toBe("daily");
    expect(perf.netPnl).toBe(250);
    expect(perf.wins).toBe(2);
    expect(perf.losses).toBe(1);
    expect(perf.winRate).toBeCloseTo(66.67, 1);
    expect(perf.profitFactor).toBeCloseTo(3.5, 4); // 350 / 100
    expect(perf.maxDrawdown).toBe(-100);
    expect(perf.series.map((p) => p.equity)).toEqual([200, 100, 250]);
    expect(perf.series.map((p) => p.drawdown)).toEqual([0, -100, 0]);
    expect(perf.attribution[0]?.name).toBe("Breakout");
    expect(perf.attribution[0]?.pnl).toBe(350);

    // Intraday drill-down when pinned to a single day
    const pinned = computeScopedPerformance([graded[0]!], { selectedDate: graded[0]!.dateKey });
    expect(pinned.granularity).toBe("intraday");
    expect(pinned.series.length).toBe(1);
  });
});
