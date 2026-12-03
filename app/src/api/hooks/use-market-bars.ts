import { useQuery } from "@tanstack/react-query";

import api, { ApiError } from "@/api/client";
import type { VelaBar } from "@/components/strategy-builder/vela-chart";

export type MarketBarTuple = [number, number, number, number, number, number];

export interface MarketBarsResponse {
  thread: string;
  requested_thread: string;
  interval: string;
  assets: [string, string];
  simulated: boolean;
  intervals: string[];
  bars: MarketBarTuple[];
}

export interface MarketBarsParams {
  thread: string;
  assets: readonly string[];
  interval: string;
  from?: number;
  to?: number;
  orbId?: number;
}

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "30m": 30 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
  "1w": 7 * 24 * 60 * 60_000,
};

/** One bar's length in ms ("1m" → 60000); unknown or malformed intervals count as one minute. */
export function intervalToMs(interval: string): number {
  if (INTERVAL_MS[interval]) return INTERVAL_MS[interval]!;
  const m = interval.match(/^([1-9][0-9]*)([smhdw])$/);
  if (!m) return 60_000;
  const unit = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[m[2] as "s" | "m" | "h" | "d" | "w"];
  return Number(m[1]) * unit;
}

/** Compute a sensible historical lookback window (in ms) for ~250–300 candles of `interval`. */
export function defaultMarketBarWindowMs(interval: string): number {
  const step = INTERVAL_MS[interval];
  if (step) {
    // 1w: ~52 bars; 1d: ~180 bars; intraday: ~280 bars
    const count = interval === "1w" ? 52 : interval === "1d" ? 180 : 280;
    return step * count;
  }
  const m = interval.match(/^([1-9][0-9]*)([smhdw])$/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    const mult =
      unit === "s"
        ? 1_000
        : unit === "m"
          ? 60_000
          : unit === "h"
            ? 3_600_000
            : unit === "d"
              ? 86_400_000
              : 7 * 86_400_000;
    return n * mult * 240;
  }
  return 24 * 60 * 60_000;
}

/** Convert `[timeMs, open, high, low, close, volume]` tuples into sorted `VelaBar[]`. */
export function parseMarketBarTuples(raw: readonly MarketBarTuple[] | undefined): VelaBar[] {
  if (!Array.isArray(raw)) return [];
  const out: VelaBar[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 5) continue;
    const time = Number(item[0]);
    const open = Number(item[1]);
    const high = Number(item[2]);
    const low = Number(item[3]);
    const close = Number(item[4]);
    // null: the venue reports no trade sizes (room.bar), so the chart draws no volume rather than zero.
    const volume = item.length >= 6 && item[5] !== null ? Number(item[5]) : undefined;
    if (
      time > 0 &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close)
    ) {
      out.push({
        time,
        open,
        high,
        low,
        close,
        ...(volume !== undefined && Number.isFinite(volume) ? { volume } : {}),
      });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** Extract `intervals` from a `400 { error, intervals? }` `ApiError`, if present. */
export function extractSupportedIntervalsFromError(error: unknown): string[] {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") return [];
  const rec = error.body as { intervals?: unknown };
  if (!Array.isArray(rec.intervals)) return [];
  return rec.intervals.filter((v): v is string => typeof v === "string" && v.length > 0);
}

/** Fetch OHLCV bars from the host's Agentix market-data route (`GET /market/bars`). */
export async function marketBarsQueryFn(params: MarketBarsParams): Promise<MarketBarsResponse> {
  const now = Date.now();
  const to = params.to ?? now;
  const from = params.from ?? Math.max(0, to - defaultMarketBarWindowMs(params.interval));
  const { data } = await api.get<MarketBarsResponse>("/market/bars", {
    params: {
      thread: params.thread,
      assets: params.assets.slice(0, 2).join(","),
      interval: params.interval,
      from: Math.floor(from),
      to: Math.floor(to),
      ...(params.orbId !== undefined ? { orb_id: params.orbId } : {}),
    },
  });
  if (!data || typeof data !== "object" || !Array.isArray(data.bars)) {
    throw new Error("Market bars endpoint returned an invalid response (expected JSON bars)");
  }
  return data;
}

export function useMarketBars({
  thread,
  assets,
  interval,
  from,
  to,
  orbId,
  enabled = true,
  live = false,
}: {
  thread: string | undefined;
  assets: readonly string[];
  interval: string | undefined;
  from?: number;
  to?: number;
  orbId?: number;
  enabled?: boolean;
  live?: boolean;
}) {
  const pairKey = assets.slice(0, 2).join(",");
  return useQuery({
    queryKey: [
      "market-bars",
      thread ?? "",
      pairKey,
      interval ?? "",
      from ?? null,
      to ?? null,
      orbId ?? null,
    ],
    queryFn: () =>
      marketBarsQueryFn({
        thread: thread!,
        assets,
        interval: interval!,
        from,
        to,
        orbId,
      }),
    enabled: Boolean(enabled && thread && assets.length >= 2 && interval),
    staleTime: live ? 10_000 : 30_000,
    refetchInterval: live ? 15_000 : false,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
