import * as React from "react";
import { killLevelState } from "@/controls/kills";
import Link from "@/components/atoms/link";
import { AlertTriangle, GitCommitHorizontal } from "lucide-react";
import { useOrbBalances, type OrbStatement, type SectorKill } from "@/api/hooks/use-orbs";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { Trade } from "@/api/types";
import type { Orb } from "@/types/orb";
import {
  computeOrbMetrics,
  deploymentDisplayName,
  filterOrbDeployments,
  resolveOrbBadges,
  type OrbBadgeReleaseLike,
} from "@/orbs/orb-metrics";
import { filterRelevantKills } from "@/utils/kill-scope";
import { cn } from "@/utils";

interface OrbCardProps {
  orb: Orb;
  index?: number;
  allOrbs?: Orb[];
  sectorMode?: string | null;
  releases?: OrbBadgeReleaseLike[];
  trades?: Trade[];
  deployments?: HostDeployment[];
  kills?: SectorKill[];
}

function formatCompactUsd(value: number): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 100_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function totalStatementUsd(statement: OrbStatement | undefined): number | null {
  if (!statement || statement.balances.length === 0) return null;
  let sum = 0;
  let priced = false;
  for (const b of statement.balances) {
    if (b.usd && typeof b.usd.amount === "string") {
      const n = Number(b.usd.amount) / 10 ** (b.usd.decimals ?? 8);
      if (Number.isFinite(n)) {
        sum += n;
        priced = true;
      }
      continue;
    }
    const upper = b.asset.toUpperCase();
    if (
      upper === "FIAT:USD" ||
      upper.endsWith(":USD") ||
      upper.endsWith(":USDT") ||
      upper.endsWith(":USDC")
    ) {
      const n = Number(b.amount) / 10 ** (b.decimals ?? 0);
      if (Number.isFinite(n)) {
        sum += n;
        priced = true;
      }
    }
  }
  return priced ? sum : null;
}

function OrbCard({
  orb,
  index = 0,
  allOrbs,
  sectorMode,
  releases,
  trades = [],
  deployments = [],
  kills = [],
}: OrbCardProps) {
  const isUnconnected = orb.state === "created";
  const balancesState = useOrbBalances(isUnconnected ? undefined : orb.id);
  const balanceUsd =
    balancesState.status === "ready" ? totalStatementUsd(balancesState.data) : null;

  const badges = resolveOrbBadges(orb, { sectorMode, releases });
  const metrics = computeOrbMetrics(trades, orb.id);
  const orbDeployments = filterOrbDeployments(deployments, orb.id, true);
  const orbKills = filterRelevantKills(kills, {
    orbIds: [orb.id],
    orbs: allOrbs ?? [orb],
    sectorId: orb.sector_id,
  });

  const primaryDeployment = orbDeployments[0];
  const networkThreadName =
    (orb.threads ?? []).find((t) => t.role === "network")?.name ?? orb.network;
  const isHalted = orbKills.length > 0;
  const balanceText = balanceUsd !== null ? formatCompactUsd(balanceUsd) : null;
  const balanceFull =
    balanceUsd !== null
      ? `${balanceUsd < 0 ? "-" : ""}$${Math.abs(balanceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : undefined;

  return (
    <Link
      href={`/observatory/orbs/${orb.id}`}
      className={cn(
        "group flex min-h-[212px] cursor-pointer flex-col justify-between overflow-hidden rounded-2xl bg-card",
        "ring-1 ring-inset ring-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
        "transition-[box-shadow,ring-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "hover:ring-foreground/25 dark:hover:ring-white/25 hover:shadow-[0_10px_24px_-12px_rgba(0,0,0,0.18)]",
        "active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none",
        "motion-reduce:transform-none",
      )}
    >
      {/* Upper Content */}
      <div className="flex flex-1 flex-col justify-between gap-6 p-5">
        {/* Identity on left, index number on right */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate font-outfit text-xl font-semibold tracking-tight text-foreground transition-colors duration-150 group-hover:text-primary">
              {orb.name}
            </h3>
            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              {networkThreadName}
              {sectorMode !== "paper" && badges.mode === "simulated" ? " · simulated" : ""}
              {orb.address ? ` · ${orb.address.slice(0, 6)}…${orb.address.slice(-4)}` : ""}
            </p>
          </div>

          <span className="mt-1 shrink-0 font-mono text-xs tabular-nums text-muted-foreground/50">
            {String(index + 1).padStart(2, "0")}
          </span>
        </div>

        {/* Pure Typographic Focal Point */}
        {isHalted ? (
          <div className="flex items-start gap-2 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <p className="line-clamp-3 text-pretty leading-relaxed">
              {killLevelState(orbKills[0]?.level)}{orbKills[0]?.why || orbKills[0]?.reason ? ` · ${orbKills[0]?.why || orbKills[0]?.reason}` : " by a kill"}
            </p>
          </div>
        ) : orb.state === "created" ? (
          <div className="space-y-1.5">
            <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-foreground">
              Awaiting credentials
            </p>
            <p className="text-xs text-muted-foreground">
              Add credentials to connect.
            </p>
          </div>
        ) : balanceText !== null || metrics.totalTrades > 0 ? (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
            <div className="min-w-0">
              <div
                title={balanceFull}
                className="truncate font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums text-foreground"
              >
                {balanceText ?? "—"}
              </div>
              <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                Balance
              </p>
            </div>
            {metrics.totalTrades > 0 ? (
              <div className="shrink-0 text-right">
                <div className="font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums text-foreground">
                  {metrics.winRate !== null ? `${metrics.winRate.toFixed(0)}%` : "—"}
                </div>
                <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase tabular-nums">
                  Win · {metrics.totalTrades}T
                  {metrics.activeTrades > 0 ? ` · ${metrics.activeTrades} Open` : ""}
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-1">
            <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-foreground">
              No trades yet
            </p>
            <p className="text-xs text-muted-foreground">
              Deploy a strategy to start tracking performance.
            </p>
          </div>
        )}
      </div>

      {/* Recessed Footer — strategy icon + name only when bound */}
      {primaryDeployment ? (
        <div className="flex items-center gap-2 border-t border-border/60 bg-muted/35 px-5 py-3 text-xs dark:bg-black/20">
          <GitCommitHorizontal className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium text-foreground">
            {deploymentDisplayName(primaryDeployment)}
          </span>
          {orbDeployments.length > 1 ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              +{orbDeployments.length - 1}
            </span>
          ) : null}
        </div>
      ) : null}
    </Link>
  );
}

export { OrbCard };
