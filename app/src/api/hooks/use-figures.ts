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

/** Money as the host puts it on the wire (kernel MoneyWire). */
export interface MoneyWire {
  amount: string;
  asset: string;
  decimals: number;
}

/** The host's money view (`host-old/src/trading/figures.ts` `createMoneyViews`). */
export interface FigureView {
  usd: MoneyWire;
  as_of: number;
  source: string;
  coverage: { priced: string[]; unpriced: { asset: string; why: string }[] };
  closed?: boolean;
}

/** One figure: the host's own money view plus when/what it covers. */
export interface SectorFigure {
  view: FigureView;
  as_of: number;
  window_days: number;
  why?: string;
}

export interface InflationWindow extends SectorFigure {
  annual_pct: number;
  source: string;
  proration: string;
  inflation_pct: number;
  realized_usd: MoneyWire;
}

/** `GET /sectors/:id/figures`, exactly as the host builds it over its books. */
export interface Figures {
  against_inflation: {
    windows: InflationWindow[];
    annual_pct: number;
    source: string;
    proration: string;
    as_of: number;
    window_days: number;
  };
  win_rate: SectorFigure & { wins: number; losses: number; breakeven: number; decided: number; rate: number | null };
  deepest_loss: { windows: SectorFigure[]; why?: string; as_of: number; window_days: number };
  results_per_coin: { coins: Record<string, number>; as_of: number; window_days: number; why?: string };
  at_risk: SectorFigure;
  deployed: SectorFigure;
}

/** MoneyWire → USD dollars, the host's decimals doing the scaling. */
function parseMoneyUsd(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { amount?: unknown; decimals?: unknown };
  const n = Number(m.amount);
  if (!Number.isFinite(n)) return null;
  const d = typeof m.decimals === "number" ? m.decimals : 8;
  return n / 10 ** d;
}

/** The host's own total for a money figure: `figures[key].view.usd`, never a client sum. */
export function figureUsd(figures: Figures | null | undefined, key: "deployed" | "at_risk"): number | null {
  return parseMoneyUsd(figures?.[key]?.view?.usd ?? null);
}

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
