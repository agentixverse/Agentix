/**
 * Raw portfolio snapshots.
 *
 * The derived-metrics hooks that used to live here are gone: they mapped
 * camelCase fields the host never sent, and every figure they produced was
 * `undefined`. Derived analytics come from `api/adapters/portfolio-analytics`
 * and the host's analytics service — one source, measured, with reasons.
 */
import { useQuery } from "@tanstack/react-query";
import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { PortfolioSnapshot } from "../types";

// ==================== SECTOR-SCOPED HOOKS ====================

export const usePortfolioSnapshots = (sectorId: number) => {
  return useQuery({
    queryKey: ["portfolio", "snapshots", sectorId],
    // 9.1b P2: `/portfolio/*` is not built (8.1a). Resolves empty; the
    // widgets show "Not connected yet: 8.1a" (P3).
    queryFn: async (): Promise<PortfolioSnapshot[]> => [],
    staleTime: 5 * 60 * 1000, // 5 minutes
    retry: 2,
    enabled: !!sectorId,
  });
};

/**
 * Portfolio snapshots for the chart — through `QueryState`.
 *
 * ── WHY THIS CONVERSION MATTERS MORE THAN MOST ────────────────────────────
 * It returned a raw query, and the chart did `if (!portfolioHistory) return []`
 * — so a failed fetch drew an EMPTY CHART. Axes, gridlines, a time-range
 * selector, and no line.
 *
 * That is the `-$0.00` of charts. An empty chart does not read as "we could not
 * load this"; it reads as "nothing happened" — a flat, uneventful period. On a
 * surface whose entire job is showing whether the portfolio moved, a failure
 * and a quiet week were pixel-identical.
 *
 * `sectorId` is `number | null` now too. The chart passed `sectorId ?? 0`,
 * which is a sector id that cannot exist standing in for "no sector" — the
 * `enabled` guard made it harmless and the lie remained.
 */
export const usePortfolioHistory = (
  sectorId: number | null,
  days: number = 30
): QueryState<PortfolioSnapshot[]> => {
  const query = useQuery({
    queryKey: ["portfolio", "history", sectorId, days],
    queryFn: async (): Promise<PortfolioSnapshot[]> => [],
    // 9.1b P2: `/portfolio/*` is not built (8.1a). Resolves empty.
    staleTime: 10 * 60 * 1000, // 10 minutes
    retry: 2,
    enabled: sectorId !== null && days > 0,
  });
  return toQueryState(query, "Could not load this sector's portfolio history.");
};

export const useAggregatePortfolioSnapshots = () => {
  return useQuery({
    queryKey: ["portfolio", "aggregate", "snapshots"],
    queryFn: async (): Promise<PortfolioSnapshot[]> => [], // 9.1b P2: 8.1a's figures.
    staleTime: 5 * 60 * 1000,
  });
};
