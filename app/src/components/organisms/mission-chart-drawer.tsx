import { useMemo } from "react";
import { Clock, X } from "lucide-react";

import { useDeployment } from "@/api/hooks/use-deployments";
import { useOrbs } from "@/api/hooks/use-orbs";
import { useThreads } from "@/api/hooks/use-threads";
import type { JournalEntry, TradeDetail } from "@/api/types";
import { parseMissionChartFeeds } from "@/charts/parse-chart-feeds";
import { VelaChartGroup } from "@/components/charts/vela-chart-group";
import type { VelaPriceLevel, VelaTimeLine } from "@/components/strategy-builder/vela-chart";
import { extractSpotFills } from "@/modes/spot/ledger";

function formatRangeTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString(
    [],
    {
      hour: "2-digit",
      minute: "2-digit",
    },
  )}`;
}

/**
 * Thin mission adapter over `<VelaChartGroup />`.
 * Resolves the mission's strategy bar rooms via `parseMissionChartFeeds` so `/mission`
 * renders the exact same sculpted folder-tab multi-chart component as `/strategy`.
 */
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
  const deploymentQuery = useDeployment(trade.deployment_id);
  const threadsState = useThreads();
  const orbsState = useOrbs(trade.sector_id);

  const threads = threadsState.status === "ready" ? threadsState.data : [];
  const orbs = orbsState.status === "ready" ? orbsState.data : [];

  const feeds = useMemo(
    () =>
      parseMissionChartFeeds({
        trade,
        deployment: deploymentQuery.data ?? null,
        journalEntries,
        threads,
        orbs,
      }),
    [trade, deploymentQuery.data, journalEntries, threads, orbs],
  );

  const fills = useMemo(
    () => extractSpotFills(journalEntries, trade.trading_pair ?? null),
    [journalEntries, trade.trading_pair],
  );

  const historicalRange = useMemo<{ startMs: number; endMs: number } | null>(() => {
    if (!isConcluded) return null;
    const timestamps: number[] = [];
    for (const f of fills) {
      if (f.at != null && Number.isFinite(f.at)) timestamps.push(f.at);
    }
    if (timestamps.length === 0) {
      for (const e of journalEntries) {
        const ts = e.created_at ? Date.parse(e.created_at) : NaN;
        if (Number.isFinite(ts)) timestamps.push(ts);
      }
    }
    if (timestamps.length === 0) return null;
    return {
      startMs: Math.min(...timestamps),
      endMs: Math.max(...timestamps),
    };
  }, [isConcluded, fills, journalEntries]);

  const hasRestingVenueStop = useMemo(
    () => (trade.actions ?? []).some((a) => a.state === "resting"),
    [trade.actions],
  );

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
    if (isConcluded && fills.length > 0) {
      const first = fills[0]!;
      out.push({
        id: `entry-price-${first.id}`,
        price: first.price,
        label: `Entry (${first.side})`,
        color: "#3b82f6",
        dashed: true,
      });
      if (fills.length > 1) {
        const last = fills[fills.length - 1]!;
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
  }, [stopLoss, takeProfit, hasRestingVenueStop, isConcluded, fills]);

  const vlines = useMemo<VelaTimeLine[]>(() => {
    const out: VelaTimeLine[] = [];
    for (let i = 0; i < fills.length; i++) {
      const f = fills[i]!;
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
  }, [fills]);

  const rightActions = (
    <>
      {historicalRange ? (
        <span
          className="hidden sm:inline-flex items-center gap-1 rounded-md bg-background/85 px-2 py-1 font-mono text-[10px] text-muted-foreground backdrop-blur-md ring-1 ring-inset ring-border/60"
          data-testid="chart-historical-range"
        >
          <Clock className="size-3 shrink-0" />
          {formatRangeTimestamp(historicalRange.startMs)} →{" "}
          {formatRangeTimestamp(historicalRange.endMs)}
        </span>
      ) : null}
      <button
        type="button"
        onClick={onClose}
        title="Close chart panel"
        aria-label="Close chart panel"
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md bg-background/85 text-muted-foreground backdrop-blur-md ring-1 ring-inset ring-border/60 transition-colors hover:bg-accent hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </>
  );

  return (
    <div
      className="flex shrink-0 flex-col border-t border-border/80 bg-card/60"
      data-testid="mission-chart-drawer"
    >
      <VelaChartGroup
        feeds={feeds}
        height={260}
        live={!isConcluded}
        running={
          !isConcluded && feeds[0]
            ? { roomKey: feeds[0].roomKey, interval: feeds[0].interval }
            : null
        }
        from={historicalRange ? Math.max(0, historicalRange.startMs - 45 * 60_000) : undefined}
        to={historicalRange ? historicalRange.endMs + 15 * 60_000 : undefined}
        fallbackOrbId={trade.orb_id ?? undefined}
        levels={levels}
        vlines={vlines}
        rightActions={rightActions}
        testId="mission-chart-group"
        chartTestId="mission-vela-chart"
      />
    </div>
  );
}
