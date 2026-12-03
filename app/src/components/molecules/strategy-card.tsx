import { Link } from "@tanstack/react-router";
import { killLevelState } from "@/controls/kills";
import { AlertTriangle, Radio, UploadCloud } from "lucide-react";
import type { SectorKill } from "@/api/hooks/use-orbs";
import { formatSignedUsd } from "@/components/organisms/orb-performance-card";
import type {
  ProtectionPosture,
  StrategyDeploymentItem,
  StrategyTemplateItem,
} from "@/strategies/strategy-metrics";
import type { Orb } from "@/types/orb";
import { cn } from "@/utils";
import { filterRelevantKills } from "@/utils/kill-scope";

export type StrategyCardItem = StrategyDeploymentItem | StrategyTemplateItem;

interface StrategyCardProps {
  item: StrategyCardItem;
  index?: number;
  allOrbs?: Orb[];
  kills?: SectorKill[];
}

function postureDotClass(posture: ProtectionPosture): string {
  switch (posture) {
    case "venue_and_harness":
    case "venue":
      return "bg-emerald-500";
    case "harness_only":
      return "bg-amber-500";
    case "none":
      return "bg-muted-foreground/50";
  }
}

function deploymentStateMeta(state: string): { label: string; dotClass: string } {
  switch (state) {
    case "deployed":
      return { label: "Live", dotClass: "bg-emerald-500" };
    case "paused":
      return { label: "Paused", dotClass: "bg-amber-500" };
    case "awaiting_approval":
      return { label: "Approval", dotClass: "bg-amber-500" };
    case "winding_down":
      return { label: "Winding down", dotClass: "bg-amber-500" };
    case "fitting":
      return { label: "Fitting", dotClass: "bg-sky-500" };
    case "stopped":
      return { label: "Stopped", dotClass: "bg-muted-foreground/50" };
    default:
      return { label: state, dotClass: "bg-muted-foreground/50" };
  }
}

function pnlToneClass(value: number | null): string {
  if (value === null || value === 0) return "text-foreground";
  return value > 0
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-red-600 dark:text-red-400";
}

function buildMetaLine(item: StrategyCardItem): string {
  const { summary } = item;
  const parts: string[] = [];
  if (item.kind === "deployment") {
    if (summary.venueThread) parts.push(summary.venueThread);
    else if (item.orb?.network) parts.push(item.orb.network);
    if (summary.mode) parts.push(summary.mode);
    if (summary.intervalLabel) parts.push(summary.intervalLabel);
    if (parts.length === 0) parts.push(`v${item.deployment.version_id}`);
    return parts.join(" · ");
  }
  if (summary.mode) parts.push(summary.mode);
  if (summary.exploreLabel) parts.push(summary.exploreLabel.toLowerCase());
  return parts.join(" · ");
}

function StrategyCard({
  item,
  index = 0,
  allOrbs = [],
  kills = [],
}: StrategyCardProps) {
  const isDeployment = item.kind === "deployment";
  const { summary } = item;
  const metaLine = buildMetaLine(item);

  const relevantKills =
    isDeployment && item.deployment.state !== "stopped"
      ? filterRelevantKills(kills, {
          orbIds: item.deployment.orb_id ? [item.deployment.orb_id] : [],
          orbs: allOrbs,
          sectorId: item.deployment.sector_id,
        })
      : [];
  const isHalted = relevantKills.length > 0;

  const cardClass = cn(
    "group flex min-h-[212px] cursor-pointer flex-col justify-between overflow-hidden rounded-2xl bg-card",
    "ring-1 ring-inset ring-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
    "transition-[box-shadow,ring-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
    "hover:ring-foreground/25 dark:hover:ring-white/25 hover:shadow-[0_10px_24px_-12px_rgba(0,0,0,0.18)]",
    "active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none",
    "motion-reduce:transform-none",
  );

  const inner = (
    <>
      {/* Upper Content */}
      <div className="flex flex-1 flex-col justify-between gap-6 p-5">
        {/* Identity on left, editorial index on right */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate font-outfit text-xl font-semibold tracking-tight text-foreground transition-colors duration-150 group-hover:text-primary">
              {summary.displayName}
            </h3>
            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
              {metaLine || "spot"}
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
              {killLevelState(relevantKills[0]?.level)}
              {relevantKills[0]?.why || relevantKills[0]?.reason
                ? ` · ${relevantKills[0]?.why || relevantKills[0]?.reason}`
                : " by a kill"}
            </p>
          </div>
        ) : isDeployment ? (
          item.metrics.totalTrades > 0 || item.metrics.totalPnl !== null ? (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
              <div className="min-w-0">
                <div
                  className={cn(
                    "truncate font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums",
                    pnlToneClass(item.metrics.totalPnl),
                  )}
                >
                  {item.metrics.totalPnl !== null
                    ? formatSignedUsd(item.metrics.totalPnl)
                    : "—"}
                </div>
                <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                  Realized P&amp;L
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums text-foreground">
                  {item.metrics.winRate !== null
                    ? `${item.metrics.winRate.toFixed(0)}%`
                    : "—"}
                </div>
                <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase tabular-nums">
                  Win · {item.metrics.totalTrades}T
                  {item.metrics.activeTrades > 0
                    ? ` · ${item.metrics.activeTrades} Open`
                    : ""}
                </p>
              </div>
            </div>
          ) : item.deployment.state === "stopped" ? (
            <div className="space-y-1">
              <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-muted-foreground">
                Stopped
              </p>
              <p className="text-xs text-muted-foreground">
                {summary.pairLabel ? `${summary.pairLabel} · ` : ""}
                Version v{item.deployment.version_id}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-foreground">
                {item.deployment.state === "paused"
                  ? "Paused"
                  : item.deployment.state === "awaiting_approval"
                    ? "Awaiting approval"
                    : "Awaiting entry"}
              </p>
              <p className="text-xs text-muted-foreground">
                {summary.pairLabel ? `${summary.pairLabel} · ` : ""}
                {summary.exploreLabel ?? `Watching ${item.deployment.interval} bars`}
              </p>
            </div>
          )
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4">
            <div className="min-w-0">
              <div className="truncate font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums text-foreground">
                {summary.pairLabel ?? "—"}
              </div>
              <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                Pair
              </p>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-outfit text-2xl font-normal tracking-[-0.02em] tabular-nums text-foreground">
                {summary.intervalLabel ?? "—"}
              </div>
              <p className="mt-1 font-mono text-[10px] tracking-[0.12em] text-muted-foreground uppercase">
                Interval
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Recessed Footer */}
      {isDeployment ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-5 py-3 text-xs dark:bg-black/20">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                deploymentStateMeta(item.deployment.state).dotClass,
              )}
            />
            <span className="truncate font-medium text-foreground">
              {item.orb?.name ?? `Orb #${item.deployment.orb_id}`}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              · {deploymentStateMeta(item.deployment.state).label}
            </span>
          </div>
          {item.deployment.upgrade ? (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium text-primary">
              <UploadCloud className="size-3.5" /> v{item.deployment.upgrade.version}
            </span>
          ) : (
            <Radio className="size-3.5 shrink-0 text-muted-foreground/60" />
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-5 py-3 text-xs dark:bg-black/20">
          <span className="inline-flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                postureDotClass(summary.protectionPosture),
              )}
            />
            <span className="truncate font-medium text-foreground">
              {summary.protectionLabel}
            </span>
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {summary.venueThread ?? "unassigned"}
          </span>
        </div>
      )}
    </>
  );

  if (isDeployment) {
    return (
      <Link
        to="/observatory/strategies/$id"
        params={{ id: item.targetId }}
        search={{ mode: "live", deployment: item.deployment.id }}
        className={cardClass}
      >
        {inner}
      </Link>
    );
  }

  return (
    <Link
      to="/observatory/strategies/$id"
      params={{ id: item.targetId }}
      className={cardClass}
    >
      {inner}
    </Link>
  );
}

export { StrategyCard };
