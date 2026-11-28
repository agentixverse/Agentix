import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CandlestickChart, Clock, X } from "lucide-react";

import api from "@/api/client";
import type { JournalEntry, TradeDetail } from "@/api/types";
import {
  VelaTradingChart,
  type VelaBar,
  type VelaPriceLevel,
  type VelaTimeLine,
} from "@/components/strategy-builder/vela-chart";
import { extractSpotFills, type ParsedSpotFill } from "@/modes/spot/ledger";
import { cn } from "@/utils";

const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

/** Map a trading pair (e.g. `SOL/USDC`, `SOLUSDC`, `ETH/USDC`) to a public Binance symbol fallback for Vela. */
function pairToBinanceSymbol(pair: string | null | undefined, trade: TradeDetail): string {
  const normalize = (raw: string): string | null => {
    const cleaned = raw.trim().toUpperCase();
    if (cleaned.includes("/")) {
      const [rawBase, rawQuote] = cleaned.split("/");
      const base = rawBase?.trim().replace(/^WBTC$/, "BTC");
      const quote = rawQuote?.trim().replace(/^USDC$/, "USDT");
      if (base && quote && /^[A-Z0-9]{2,10}$/.test(base) && /^[A-Z0-9]{2,10}$/.test(quote)) {
        return `${base}${quote}`;
      }
    }
    if (cleaned.endsWith("USDC") && cleaned.length > 4) {
      return `${cleaned.slice(0, -4).replace(/^WBTC$/, "BTC")}USDT`;
    }
    if (/^[A-Z0-9]{5,14}$/.test(cleaned)) {
      return cleaned;
    }
    return null;
  };

  if (pair) {
    const mapped = normalize(pair);
    if (mapped) return mapped;
  }
  if (trade.trading_pair) {
    const mapped = normalize(trade.trading_pair);
    if (mapped) return mapped;
  }
  const assets = (trade as TradeDetail & { assets?: string[] }).assets;
  if (Array.isArray(assets) && assets.length >= 2) {
    const base = assets[0]?.split(":").pop()?.toUpperCase().replace(/^WBTC$/, "BTC");
    const quote = assets[1]?.split(":").pop()?.toUpperCase().replace(/^USDC$/, "USDT");
    if (base && quote && /^[A-Z0-9]{2,10}$/.test(base) && /^[A-Z0-9]{2,10}$/.test(quote)) {
      return `${base}${quote}`;
    }
  }
  return "SOLUSDT";
}

function formatRangeTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

/** Extract any host/thread historical OHLCV bars present in the mission journal for the active pair. */
function extractHistoricalBars(
  journalEntries: JournalEntry[],
  selectedPair: string,
): VelaBar[] {
  const byTime = new Map<number, VelaBar>();
  for (const e of journalEntries) {
    const c = e.content as unknown as {
      pair?: string;
      symbol?: string;
      bars?: Array<{
        time?: number;
        t?: number;
        open?: number;
        o?: number;
        high?: number;
        h?: number;
        low?: number;
        l?: number;
        close?: number;
        c?: number;
        volume?: number;
        v?: number;
      }>;
      ohlcv?: Array<{
        time?: number;
        open?: number;
        high?: number;
        low?: number;
        close?: number;
        volume?: number;
      }>;
    };
    const rawBars = Array.isArray(c?.bars) ? c.bars : Array.isArray(c?.ohlcv) ? c.ohlcv : null;
    if (!rawBars || rawBars.length === 0) continue;
    const entryPair = (c?.pair ?? c?.symbol ?? "").replace("/", "").toUpperCase();
    if (entryPair && entryPair !== selectedPair.replace("/", "").toUpperCase()) continue;

    for (const b of rawBars) {
      const rec = b as Record<string, unknown>;
      const time = Number(rec.time ?? rec.t);
      const open = Number(rec.open ?? rec.o);
      const high = Number(rec.high ?? rec.h);
      const low = Number(rec.low ?? rec.l);
      const close = Number(rec.close ?? rec.c);
      const volume = rec.volume != null || rec.v != null ? Number(rec.volume ?? rec.v) : undefined;
      if (
        Number.isFinite(time) &&
        Number.isFinite(open) &&
        Number.isFinite(high) &&
        Number.isFinite(low) &&
        Number.isFinite(close)
      ) {
        byTime.set(time, {
          time,
          open,
          high,
          low,
          close,
          ...(volume != null && Number.isFinite(volume) ? { volume } : {}),
        });
      }
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

export function MissionChartDrawer({
  trade,
  journalEntries = [],
  isConcluded = false,
  stopLoss,
  takeProfit,
  onClose,
}: {
  trade: TradeDetail;
  journalEntries?: JournalEntry[];
  isConcluded?: boolean;
  stopLoss?: number | null;
  takeProfit?: number | null;
  onClose: () => void;
}) {
  const [timeframe, setTimeframe] = useState<Timeframe>("5m");

  const fills = useMemo<ParsedSpotFill[]>(
    () => extractSpotFills(journalEntries, trade.trading_pair ?? null),
    [journalEntries, trade.trading_pair],
  );

  // Distinct traded pairs in the mission (for multi-asset tab switcher)
  const tradedPairs = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of fills) {
      if (f.pair && f.pair !== "—" && !seen.has(f.pair)) {
        seen.add(f.pair);
        out.push(f.pair);
      }
    }
    if (out.length === 0 && trade.trading_pair) {
      out.push(trade.trading_pair);
    }
    if (out.length === 0) {
      out.push("SOL/USDC");
    }
    return out;
  }, [fills, trade.trading_pair]);

  const [selectedPairState, setSelectedPairState] = useState<string | null>(null);
  const selectedPair =
    selectedPairState && tradedPairs.includes(selectedPairState)
      ? selectedPairState
      : tradedPairs[0]!;

  const activeFills = useMemo(
    () => fills.filter((f) => f.pair === selectedPair),
    [fills, selectedPair],
  );

  const liveSymbol = useMemo(
    () => pairToBinanceSymbol(selectedPair, trade),
    [selectedPair, trade],
  );

  const historicalBars = useMemo(
    () => extractHistoricalBars(journalEntries, selectedPair),
    [journalEntries, selectedPair],
  );

  // Historical entry-time -> close-time range for concluded missions (must be computed before threadBarsQuery)
  const historicalRange = useMemo<{ startMs: number; endMs: number } | null>(() => {
    if (!isConcluded) return null;
    const timestamps: number[] = [];
    for (const f of activeFills) {
      if (f.at != null && Number.isFinite(f.at)) timestamps.push(f.at);
    }
    if (timestamps.length === 0) {
      for (const e of journalEntries) {
        const rawAt = (e as unknown as { at?: number }).at;
        const ts =
          typeof rawAt === "number" && Number.isFinite(rawAt)
            ? rawAt
            : e.created_at
              ? Date.parse(e.created_at)
              : NaN;
        if (Number.isFinite(ts)) timestamps.push(ts);
      }
    }
    if (timestamps.length === 0) return null;
    return {
      startMs: Math.min(...timestamps),
      endMs: Math.max(...timestamps),
    };
  }, [isConcluded, activeFills, journalEntries]);

  // Thread/venue-backed historical + live OHLCV bars (`GET /missions/:id/bars`) so paper-dex and custom venues
  // plot their own real bars instead of falling back to live Binance candles.
  const threadBarsQuery = useQuery({
    queryKey: [
      "mission-bars",
      trade.id,
      timeframe,
      isConcluded,
      historicalRange?.startMs ?? null,
      historicalRange?.endMs ?? null,
    ],
    queryFn: async () => {
      const now = Date.now();
      const rangeEnd = historicalRange ? historicalRange.endMs + 15 * 60_000 : now;
      const rangeStart = historicalRange ? historicalRange.startMs - 45 * 60_000 : now - 3 * 3600_000;
      const { data } = await api.get<{
        simulated?: boolean;
        items?: Array<{
          time?: number;
          body?: { open?: number; high?: number; low?: number; close?: number; volume?: number };
          open?: number;
          high?: number;
          low?: number;
          close?: number;
          volume?: number;
        }>;
      }>(`/missions/${trade.id}/bars`, {
        params: { interval: timeframe, from: Math.max(0, Math.floor(rangeStart)), to: Math.floor(rangeEnd) },
      });
      const bars: VelaBar[] = [];
      for (const item of data?.items ?? []) {
        const b = item.body ?? item;
        const time = Number(item.time ?? (b as { time?: number }).time);
        const open = Number(b.open);
        const high = Number(b.high);
        const low = Number(b.low);
        const close = Number(b.close);
        if (Number.isFinite(time) && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)) {
          bars.push({ time, open, high, low, close, ...(b.volume != null && Number.isFinite(Number(b.volume)) ? { volume: Number(b.volume) } : {}) });
        }
      }
      return {
        bars: bars.sort((a, b) => a.time - b.time),
        simulated: data?.simulated === true,
      };
    },
    staleTime: 10_000,
    refetchInterval: isConcluded ? false : 15_000,
    refetchOnWindowFocus: false,
  });

  const resolvedBars = useMemo<VelaBar[]>(() => {
    const tBars = threadBarsQuery.data?.bars ?? [];
    if (tBars.length >= 2) return tBars;
    return historicalBars;
  }, [threadBarsQuery.data, historicalBars]);

  const isSimulatedVenue =
    threadBarsQuery.data?.simulated === true ||
    selectedPair.toLowerCase().includes("paper:") ||
    String((trade as unknown as { orb_network?: string }).orb_network ?? "").includes("paper");

  const hasRestingVenueStop = useMemo(() => {
    const actions = (trade as unknown as { actions?: Array<{ state?: string; trade?: unknown }> }).actions ?? [];
    return actions.some((a) => a.state === "resting");
  }, [trade]);

  const levels = useMemo<VelaPriceLevel[]>(() => {
    const out: VelaPriceLevel[] = [];
    if (typeof stopLoss === "number" && Number.isFinite(stopLoss) && stopLoss > 0) {
      out.push({
        id: "mission-stop-loss",
        price: stopLoss,
        label: hasRestingVenueStop ? "Venue stop" : "Stop trigger",
        color: hasRestingVenueStop ? "#ef4444" : "#f59e0b",
        dashed: !hasRestingVenueStop,
      });
    }
    if (typeof takeProfit === "number" && Number.isFinite(takeProfit) && takeProfit > 0) {
      out.push({
        id: "mission-take-profit",
        price: takeProfit,
        label: "Target",
        color: "#22c55e",
        dashed: true,
      });
    }
    if (isConcluded && activeFills.length > 0) {
      const first = activeFills[0]!;
      out.push({
        id: `entry-price-${first.id}`,
        price: first.price,
        label: `Entry (${first.side})`,
        color: "#3b82f6",
        dashed: true,
      });
      if (activeFills.length > 1) {
        const last = activeFills[activeFills.length - 1]!;
        out.push({
          id: `exit-price-${last.id}`,
          price: last.price,
          label: last.orderType === "stop_loss" ? "Stop exit" : "Exit",
          color: last.orderType === "stop_loss" ? "#ef4444" : "#10b981",
          dashed: true,
        });
      }
    }
    return out;
  }, [stopLoss, takeProfit, isConcluded, activeFills]);

  const vlines = useMemo<VelaTimeLine[]>(() => {
    const out: VelaTimeLine[] = [];
    for (let i = 0; i < activeFills.length; i++) {
      const f = activeFills[i]!;
      if (f.at == null) continue;
      const isFirst = i === 0;
      const isStop = f.orderType === "stop_loss";
      out.push({
        id: `fill-time-${f.id}`,
        time: f.at,
        label: isFirst ? "Entry" : isStop ? "Stop" : f.side === "buy" ? "Add" : "Exit",
        color: isFirst ? "#3b82f6" : isStop ? "#ef4444" : "#10b981",
      });
    }
    return out;
  }, [activeFills]);

  return (
    <div
      className="flex flex-col border-t border-border/80 bg-card/60 shrink-0"
      data-testid="mission-chart-drawer"
    >
      {/* Compact drawer header */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3">
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto slick-scrollbar">
          <CandlestickChart className="size-3.5 text-muted-foreground shrink-0" />
          {tradedPairs.length > 1 ? (
            <div className="flex items-center gap-1" data-testid="chart-pair-switcher">
              {tradedPairs.map((pair) => (
                <button
                  key={pair}
                  type="button"
                  onClick={() => setSelectedPairState(pair)}
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors cursor-pointer",
                    selectedPair === pair
                      ? "bg-accent text-foreground font-medium"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  {pair}
                </button>
              ))}
            </div>
          ) : (
            <span className="font-mono text-xs font-medium text-foreground shrink-0">
              {selectedPair}
            </span>
          )}
          <span className="text-[11px] text-muted-foreground">·</span>
          <div className="flex items-center gap-0.5 shrink-0">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={cn(
                  "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer",
                  timeframe === tf
                    ? "bg-accent text-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {tf}
              </button>
            ))}
          </div>
          {historicalRange && (
            <span
              className="hidden sm:inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground shrink-0"
              data-testid="chart-historical-range"
            >
              <Clock className="size-3 shrink-0" />
              {formatRangeTimestamp(historicalRange.startMs)} →{" "}
              {formatRangeTimestamp(historicalRange.endMs)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          title="Close chart panel"
          aria-label="Close chart panel"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Vela canvas — prefers venue/thread historical+live bars; never flashes Binance candles while loading or on simulated venues */}
      <div className="w-full">
        {threadBarsQuery.isPending && resolvedBars.length < 2 ? (
          <div className="flex h-[240px] items-center justify-center font-mono text-[11px] text-muted-foreground">
            Loading venue bars…
          </div>
        ) : (
          <VelaTradingChart
            bars={resolvedBars.length >= 2 ? resolvedBars : undefined}
            liveSymbol={isSimulatedVenue ? undefined : liveSymbol}
            live={!isConcluded && !isSimulatedVenue && resolvedBars.length < 2}
            timeframe={timeframe}
            height={240}
            levels={levels}
            vlines={vlines}
            flush
            testId="mission-vela-chart"
          />
        )}
      </div>
    </div>
  );
}
