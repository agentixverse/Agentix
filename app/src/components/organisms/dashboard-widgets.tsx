import * as React from "react";
import { Link } from "@tanstack/react-router";
import { Activity, BarChart3, Coins, Percent, ShieldAlert, TrendingDown, TrendingUp, Wallet } from "lucide-react";

import { useFigures } from "@/api/hooks/use-figures";
import { useOrbs, useSectorMissions } from "@/api/hooks/use-orbs";
import { Badge } from "@/components/atoms/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Skeleton } from "@/components/atoms/skeleton";
import { missionStateLabel } from "@/utils/mission-state";
import type { MissionState } from "@/api/types";
import type { WidgetProps } from "@/types/dashboard";

function formatUsd(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function parseMoneyUsd(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { amount?: unknown; decimals?: unknown };
  const n = Number(m.amount);
  if (!Number.isFinite(n)) return null;
  const d = typeof m.decimals === "number" ? m.decimals : 8;
  return n / 10 ** d;
}

function MetricShell({
  title,
  icon: Icon,
  loading,
  error,
  onRetry,
  children,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Card className="h-full flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <Icon className="h-4 w-4" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 flex flex-col justify-between gap-2">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-7 w-28" />
            <Skeleton className="h-4 w-44" />
          </div>
        ) : error ? (
          <div className="text-xs text-destructive space-y-1">
            <p>{error}</p>
            {onRetry ? (
              <button type="button" onClick={onRetry} className="underline underline-offset-4">
                Retry
              </button>
            ) : null}
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

export function PortfolioValueWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const orbs = useOrbs(sectorId ?? undefined);
  const orbList = orbs.status === "ready" ? orbs.data : [];
  const connectedCount = orbList.filter((o) => o.state === "connected").length;
  const deployed = figures.status === "ready" ? parseMoneyUsd((figures.data as Record<string, unknown>)?.deployed) : null;

  return (
    <MetricShell
      title="Portfolio Value"
      icon={Wallet}
      loading={figures.status === "loading" && orbs.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      <div>
        <p className="text-2xl font-semibold tabular-nums">
          {deployed !== null ? formatUsd(deployed) : "$0.00"}
        </p>
        <p className="text-xs text-muted-foreground mt-1">
          {connectedCount > 0
            ? `${connectedCount} connected ${connectedCount === 1 ? "orb" : "orbs"} in this sector`
            : "Connect an orb to track live balances."}
        </p>
      </div>
    </MetricShell>
  );
}

export function ActiveTradesWidget({ sectorId }: WidgetProps) {
  const missions = useSectorMissions(sectorId ?? undefined);
  const all = missions.status === "ready" ? missions.data : [];
  const active = all.filter((m) => m.state !== "closed");

  return (
    <MetricShell
      title="Active Missions"
      icon={Activity}
      loading={missions.status === "loading"}
      error={missions.status === "error" ? missions.message : null}
      onRetry={missions.status === "error" ? missions.retry : undefined}
    >
      <div>
        <p className="text-2xl font-semibold tabular-nums">{active.length}</p>
        {active.length === 0 ? (
          <p className="text-xs text-muted-foreground mt-1">
            No active missions right now — strategies will open one when conditions match.
          </p>
        ) : (
          <ul className="mt-2 space-y-1">
            {active.slice(0, 3).map((m) => (
              <li key={m.id} className="flex items-center justify-between text-xs">
                <Link
                  to="/missions/$missionId"
                  params={{ missionId: String(m.id) }}
                  className="font-medium hover:underline"
                >
                  Mission #{m.id}
                </Link>
                <Badge variant="outline" className="text-[10px]">
                  {missionStateLabel(m.state as MissionState)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </MetricShell>
  );
}

export function TradesTableWidget({ sectorId }: WidgetProps) {
  const missions = useSectorMissions(sectorId ?? undefined);
  const list = missions.status === "ready" ? missions.data.slice(0, 6) : [];

  return (
    <Card className="h-full flex flex-col">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">Recent Missions</CardTitle>
        <CardDescription className="text-xs">Latest mission activity in this sector</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {missions.status === "loading" ? (
          <div className="space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : missions.status === "error" ? (
          <p className="text-xs text-destructive">{missions.message}</p>
        ) : list.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4">
            No missions recorded yet — deploy a strategy to see live mission history here.
          </p>
        ) : (
          <div className="divide-y divide-border">
            {list.map((m) => (
              <div key={m.id} className="flex items-center justify-between py-2 text-sm">
                <Link
                  to="/missions/$missionId"
                  params={{ missionId: String(m.id) }}
                  className="font-medium hover:underline"
                >
                  Mission #{m.id}
                </Link>
                <Badge variant="outline" className="text-xs">
                  {missionStateLabel(m.state as MissionState)}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function VsInflationCardWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const f = figures.status === "ready" ? (figures.data as Record<string, any>)?.against_inflation : null;
  const w30 = f?.windows?.["30d"];
  const hasReturn = typeof w30?.portfolio_return === "number";

  return (
    <MetricShell
      title="vs. Inflation"
      icon={TrendingUp}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      {hasReturn ? (
        <div>
          <p className="text-2xl font-semibold tabular-nums">
            {(w30.portfolio_return * 100).toFixed(2)}%
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            30d portfolio return vs. {((w30.inflation ?? 0.0025) * 100).toFixed(2)}% inflation benchmark
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No return history yet — performance vs. inflation appears once trades settle.
        </p>
      )}
    </MetricShell>
  );
}

export function WinRateCardWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const wr = figures.status === "ready" ? (figures.data as Record<string, any>)?.win_rate : null;
  const wins = wr?.wins ?? 0;
  const losses = wr?.losses ?? 0;
  const breakeven = wr?.breakeven ?? 0;
  const decided = wins + losses + breakeven;

  return (
    <MetricShell
      title="Win Rate"
      icon={Percent}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      {decided > 0 ? (
        <div>
          <p className="text-2xl font-semibold tabular-nums">{((wins / decided) * 100).toFixed(1)}%</p>
          <p className="text-xs text-muted-foreground mt-1">
            {wins}W / {losses}L / {breakeven} flat across {decided} closed trades
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No closed trades yet — win rate appears after your first trade closes.
        </p>
      )}
    </MetricShell>
  );
}

export function DrawdownCardWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const dd = figures.status === "ready" ? (figures.data as Record<string, any>)?.deepest_loss : null;
  const pct = typeof dd?.percent === "number" ? dd.percent : null;

  return (
    <MetricShell
      title="Max Drawdown"
      icon={TrendingDown}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      {pct !== null ? (
        <div>
          <p className="text-2xl font-semibold tabular-nums">{(pct * 100).toFixed(2)}%</p>
          <p className="text-xs text-muted-foreground mt-1">Deepest peak-to-trough drop recorded</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No equity history yet — max drawdown appears once your portfolio has recorded valuations.
        </p>
      )}
    </MetricShell>
  );
}

export function PerPairCardWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const perCoin = figures.status === "ready" ? (figures.data as Record<string, any>)?.results_per_coin : null;
  const rows: Array<{ asset?: string; pnl?: number }> = Array.isArray(perCoin?.items) ? perCoin.items : [];

  return (
    <MetricShell
      title="Per Pair"
      icon={BarChart3}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      {rows.length > 0 ? (
        <ul className="space-y-1 text-xs">
          {rows.slice(0, 5).map((r, i) => (
            <li key={r.asset ?? i} className="flex items-center justify-between">
              <span className="font-mono">{r.asset ?? "—"}</span>
              <span className="tabular-nums">{typeof r.pnl === "number" ? formatUsd(r.pnl) : "—"}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          No settled pairs yet — per-pair breakdown appears after your first trade settles.
        </p>
      )}
    </MetricShell>
  );
}

export function OpenRiskCardWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const risk = figures.status === "ready" ? parseMoneyUsd((figures.data as Record<string, unknown>)?.at_risk) : null;

  return (
    <MetricShell
      title="Open Risk"
      icon={ShieldAlert}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      {risk !== null && risk > 0 ? (
        <div>
          <p className="text-2xl font-semibold tabular-nums">{formatUsd(risk)}</p>
          <p className="text-xs text-muted-foreground mt-1">Capital at risk to resting stop-loss levels</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No open stop-loss risk — at-risk capital appears when a position has a resting stop.
        </p>
      )}
    </MetricShell>
  );
}

export function DeployedCapitalWidget({ sectorId }: WidgetProps) {
  const figures = useFigures(sectorId);
  const deployed = figures.status === "ready" ? parseMoneyUsd((figures.data as Record<string, unknown>)?.deployed) : null;

  return (
    <MetricShell
      title="Deployed Capital"
      icon={Coins}
      loading={figures.status === "loading"}
      error={figures.status === "error" ? figures.message : null}
      onRetry={figures.status === "error" ? figures.retry : undefined}
    >
      <div>
        <p className="text-2xl font-semibold tabular-nums">
          {deployed !== null ? formatUsd(deployed) : "$0.00"}
        </p>
        <p className="text-xs text-muted-foreground mt-1">
          {deployed && deployed > 0
            ? "Currently allocated to open positions"
            : "No capital currently deployed in open positions."}
        </p>
      </div>
    </MetricShell>
  );
}
