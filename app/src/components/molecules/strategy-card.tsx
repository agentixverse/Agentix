import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Copy, MoreHorizontal, Pause, Play, Square } from "lucide-react";
import { toast } from "sonner";
import { getApiErrorMessage } from "@/api/client";
import {
  asUndeployQuestion,
  pauseDeploymentRequest,
  resumeDeploymentRequest,
  undeployDeploymentRequest,
} from "@/api/hooks/use-deployments";
import type { SectorKill } from "@/api/hooks/use-orbs";
import { createTemplateRequest } from "@/api/hooks/use-templates";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import { formatSignedUsd } from "@/components/organisms/orb-performance-card";
import { killLevelState } from "@/controls/kills";
import {
  cloneStrategyDocForDuplicate,
  nextDuplicateName,
  type StrategyDeploymentItem,
  type StrategyTemplateItem,
} from "@/strategies/strategy-metrics";
import type { Orb } from "@/types/orb";
import { cn } from "@/utils";
import { filterRelevantKills } from "@/utils/kill-scope";

export type StrategyCardItem = StrategyDeploymentItem | StrategyTemplateItem;

interface StrategyCardProps {
  item: StrategyCardItem;
  allOrbs?: Orb[];
  kills?: SectorKill[];
  existingNames?: string[];
  /** Optional override for tests to avoid needing a QueryClientProvider when not testing mutations. */
  onMutated?: () => void;
}

function normalizeMs(ts: number | null | undefined): number | null {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  return ts < 1e11 ? ts * 1000 : ts;
}

function formatRelative(ts: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return formatShortDate(ts);
}

function formatDuration(sinceTs: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - sinceTs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

function formatShortDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function pnlToneClass(value: number | null): string {
  if (value === null || value === 0) return "text-foreground";
  return value > 0
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-red-600 dark:text-red-400";
}

function activeStateHeading(state: string): string {
  switch (state) {
    case "deployed":
      return "Watching";
    case "paused":
      return "Paused";
    case "awaiting_approval":
      return "Needs approval";
    case "winding_down":
      return "Winding down";
    case "fitting":
      return "Fitting";
    default:
      return "Watching";
  }
}

function buildChinLeft(item: StrategyCardItem, isHalted: boolean): string {
  if (item.kind === "template") return "Not deployed";
  if (isHalted) return "Halted";
  const { state } = item.deployment;
  const open = item.metrics.activeTrades;
  switch (state) {
    case "awaiting_approval":
      return "Needs approval";
    case "deployed":
      return open > 0 ? `Live · ${open} open` : "Live · Flat";
    case "paused":
      return open > 0 ? `Paused · ${open} open` : "Paused";
    case "winding_down":
      return "Winding down";
    case "fitting":
      return "Fitting";
    case "stopped":
      return "Stopped";
    default:
      return state;
  }
}

function buildChinRight(item: StrategyCardItem, isHalted: boolean): string {
  if (item.kind === "template") {
    const ts = normalizeMs(item.template.updated_at ?? item.template.created_at);
    return ts ? `Edited ${formatRelative(ts)}` : "Draft";
  }

  const { state, upgrade } = item.deployment;
  const createdMs = normalizeMs(item.deployment.created_at);
  const lastTradeMs = normalizeMs(item.metrics.lastTradeAt);

  if (isHalted || state === "awaiting_approval") return "Review →";
  if (upgrade) return "Update ready";

  if (state === "deployed") {
    if (lastTradeMs) return `Last trade ${formatRelative(lastTradeMs)}`;
    return createdMs ? `Active ${formatDuration(createdMs)}` : "Watching";
  }
  if (state === "paused") {
    return createdMs ? `Active ${formatDuration(createdMs)}` : "Paused";
  }
  if (state === "stopped") {
    const endTs = lastTradeMs ?? createdMs;
    return endTs ? `Ended ${formatShortDate(endTs)}` : "Stopped";
  }
  return createdMs ? `Active ${formatDuration(createdMs)}` : activeStateHeading(state);
}

function templateDescription(item: StrategyTemplateItem): string | null {
  if (item.summary.directions) return item.summary.directions;
  const docRecord = item.summary.doc as unknown as { description?: unknown };
  if (typeof docRecord.description === "string" && docRecord.description.trim()) {
    return docRecord.description.trim();
  }
  return null;
}

export async function duplicateStrategyItem(
  item: StrategyCardItem,
  existingNames: readonly string[],
  createTemplate: typeof createTemplateRequest = createTemplateRequest,
): Promise<{ copyName: string; clonedDoc: Record<string, unknown> }> {
  const isDeployment = item.kind === "deployment";
  const rawSource = isDeployment
    ? item.deployment.file ?? item.template?.file ?? item.summary.doc
    : item.template.file;
  const baseName =
    item.summary.rawName ||
    (isDeployment ? item.template?.name : item.template.name) ||
    "strategy";
  const copyName = nextDuplicateName(baseName, existingNames);
  const clonedDoc = cloneStrategyDocForDuplicate(rawSource, copyName);
  await createTemplate({ name: copyName, file: clonedDoc });
  return { copyName, clonedDoc };
}

export interface StrategyCardViewProps {
  item: StrategyCardItem;
  allOrbs?: Orb[];
  kills?: SectorKill[];
  busy?: boolean;
  onDuplicate?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  /** Optional wrapper override for SSR/unit tests without a router context. */
  renderWrapper?: (props: { className: string; children: React.ReactNode }) => React.ReactElement;
  /** Optional menu override for SSR/unit tests without Radix portal context. */
  renderMenu?: () => React.ReactNode;
}

export function StrategyCardView({
  item,
  allOrbs = [],
  kills = [],
  busy = false,
  onDuplicate,
  onPause,
  onResume,
  onStop,
  renderWrapper,
  renderMenu,
}: StrategyCardViewProps) {
  const isDeployment = item.kind === "deployment";
  const { summary } = item;

  const relevantKills =
    isDeployment && item.deployment.state !== "stopped"
      ? filterRelevantKills(kills, {
          orbIds: item.deployment.orb_id ? [item.deployment.orb_id] : [],
          orbs: allOrbs,
          sectorId: item.deployment.sector_id,
        })
      : [];
  const isHalted = relevantKills.length > 0;

  const depState = isDeployment ? item.deployment.state : null;
  const canPause = depState === "deployed";
  const canResume = depState === "paused";
  const canStop =
    depState === "deployed" ||
    depState === "paused" ||
    depState === "awaiting_approval" ||
    depState === "fitting";

  const chinLeft = buildChinLeft(item, isHalted);
  const chinRight = buildChinRight(item, isHalted);
  const isActionRight = isHalted || depState === "awaiting_approval" || Boolean(isDeployment && item.deployment.upgrade);

  const cardClass = cn(
    "group flex min-h-[204px] cursor-pointer flex-col justify-between overflow-hidden rounded-2xl bg-card",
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
        {/* Identity on left, quiet actions menu on right */}
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 truncate font-outfit text-xl font-semibold tracking-tight text-foreground transition-colors duration-150 group-hover:text-primary">
            {summary.displayName}
          </h3>

          {renderMenu ? (
            renderMenu()
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Actions for ${summary.displayName}`}
                  disabled={busy}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  className="-mr-1 -mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                >
                  <MoreHorizontal className="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    onDuplicate?.();
                  }}
                >
                  <Copy className="size-3.5" />
                  Duplicate
                </DropdownMenuItem>
                {canPause || canResume || canStop ? <DropdownMenuSeparator /> : null}
                {canPause ? (
                  <DropdownMenuItem
                    onSelect={(e) => {
                      e.preventDefault();
                      onPause?.();
                    }}
                  >
                    <Pause className="size-3.5" />
                    Pause
                  </DropdownMenuItem>
                ) : null}
                {canResume ? (
                  <DropdownMenuItem
                    onSelect={(e) => {
                      e.preventDefault();
                      onResume?.();
                    }}
                  >
                    <Play className="size-3.5" />
                    Resume
                  </DropdownMenuItem>
                ) : null}
                {canStop ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={(e) => {
                      e.preventDefault();
                      onStop?.();
                    }}
                  >
                    <Square className="size-3.5" />
                    Stop
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Pure Typographic Focal Point */}
        {isHalted ? (
          <div className="flex items-start gap-2 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <p className="line-clamp-2 text-pretty leading-relaxed">
              {killLevelState(relevantKills[0]?.level)}
              {relevantKills[0]?.why || relevantKills[0]?.reason
                ? ` · ${relevantKills[0]?.why || relevantKills[0]?.reason}`
                : " by a guardrail"}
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
                  {item.metrics.totalTrades}{" "}
                  {item.metrics.totalTrades === 1 ? "trade" : "trades"}
                </p>
              </div>
            </div>
          ) : item.deployment.state === "stopped" ? (
            <div className="space-y-1">
              <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-muted-foreground">
                Stopped
              </p>
              <p className="text-xs text-muted-foreground">No trades taken</p>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-foreground">
                {activeStateHeading(item.deployment.state)}
              </p>
              <p className="text-xs text-muted-foreground">
                {item.metrics.activeTrades > 0
                  ? `${item.metrics.activeTrades} open`
                  : "No trades yet"}
              </p>
            </div>
          )
        ) : templateDescription(item) ? (
          <p className="line-clamp-2 text-sm leading-relaxed text-muted-foreground text-pretty">
            {templateDescription(item)}
          </p>
        ) : (
          <div className="space-y-1">
            <p className="font-outfit text-2xl font-light tracking-[-0.02em] text-muted-foreground">
              Not deployed
            </p>
            <p className="text-xs text-muted-foreground">
              Open to configure and deploy
            </p>
          </div>
        )}
      </div>

      {/* Recessed Bottom Chin — strictly bounded, zero dots */}
      <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-5 py-3 text-xs dark:bg-black/20">
        <span
          className={cn(
            "truncate font-medium",
            isHalted
              ? "text-destructive"
              : depState === "stopped" || item.kind === "template"
                ? "text-muted-foreground"
                : "text-foreground",
          )}
          data-testid="strategy-chin-left"
        >
          {chinLeft}
        </span>
        <span
          className={cn(
            "shrink-0 font-mono text-[11px] tabular-nums",
            isActionRight ? "font-medium text-primary" : "text-muted-foreground",
          )}
          data-testid="strategy-chin-right"
        >
          {chinRight}
        </span>
      </div>
    </>
  );

  if (renderWrapper) {
    return renderWrapper({ className: cardClass, children: inner });
  }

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

function StrategyCard({
  item,
  allOrbs = [],
  kills = [],
  existingNames = [],
  onMutated,
}: StrategyCardProps) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = React.useState(false);

  const isDeployment = item.kind === "deployment";
  const { summary } = item;

  const handleDuplicate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { copyName } = await duplicateStrategyItem(item, existingNames);
      await queryClient.invalidateQueries({ queryKey: ["templates"] });
      onMutated?.();
      toast.success(`Duplicated as "${copyName}"`);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not duplicate strategy."));
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async () => {
    if (!isDeployment || busy) return;
    setBusy(true);
    try {
      await pauseDeploymentRequest(item.deployment.id);
      await queryClient.invalidateQueries({ queryKey: ["deployments"] });
      onMutated?.();
      toast.success(`${summary.displayName} paused`);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not pause strategy."));
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    if (!isDeployment || busy) return;
    setBusy(true);
    try {
      await resumeDeploymentRequest(item.deployment.id);
      await queryClient.invalidateQueries({ queryKey: ["deployments"] });
      onMutated?.();
      toast.success(`${summary.displayName} resumed`);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not resume strategy."));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!isDeployment || busy) return;
    setBusy(true);
    try {
      await undeployDeploymentRequest(item.deployment.id);
      await queryClient.invalidateQueries({ queryKey: ["deployments"] });
      onMutated?.();
      toast.success(`${summary.displayName} stopped`);
    } catch (err) {
      const question = asUndeployQuestion(err);
      if (question) {
        toast.warning(question.message, {
          description: "Open the strategy to choose whether to close open positions.",
        });
      } else {
        toast.error(getApiErrorMessage(err, "Could not stop strategy."));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <StrategyCardView
      item={item}
      allOrbs={allOrbs}
      kills={kills}
      busy={busy}
      onDuplicate={() => void handleDuplicate()}
      onPause={() => void handlePause()}
      onResume={() => void handleResume()}
      onStop={() => void handleStop()}
    />
  );
}

export { StrategyCard };
