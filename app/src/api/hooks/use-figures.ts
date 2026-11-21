/**
 * The dashboard's six figures (9.2e M3): `GET /sectors/:id/figures`, each
 * displayed with its value, its source, and the configured inflation rate
 * (decision 36). Unlike portfolio analytics there is no stubbed path — the
 * host builds the figures over its books on read.
 */
import { useQuery } from "@tanstack/react-query";

import { toQueryState, type QueryState } from "@/api/query-state";
import api from "@/api/client";

export const FIGURE_KEYS = [
  "against_inflation",
  "win_rate",
  "deepest_loss",
  "results_per_coin",
  "at_risk",
  "deployed",
] as const;

export type Figures = Record<(typeof FIGURE_KEYS)[number], unknown>;

/** `GET /sectors/:id/figures`: the sector's six figures, newest first. */
export async function figuresQueryFn(sectorId: number): Promise<Figures> {
  const { data } = await api.get<Figures>(`/sectors/${sectorId}/figures`);
  return data;
}

/** The six figures for a sector; on a sector-less screen this stays idle. */
export function useFigures(sectorId: number | null): QueryState<Figures> {
  const query = useQuery({
    queryKey: ["figures", sectorId],
    queryFn: () => figuresQueryFn(sectorId!),
    enabled: sectorId != null,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
  });
  return toQueryState(query, "Could not load the six figures.");
}
