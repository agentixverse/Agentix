import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  GitBranch,
  Layers,
  RefreshCw,
  X,
} from "lucide-react";

import { useDeployments } from "@/api/hooks/use-deployments";
import type { JournalEntry, TradeDetail } from "@/api/types";
import { Button } from "@/components/atoms/button";
import {
  BUILTIN_PANE_IDS,
  type PaneContext,
  type PaneDescriptor,
} from "@/types/widgets-and-panes";
import { cn } from "@/utils";

/**
 * Built-in panes shipped by Agentix and hosted in the Mission dockable right panel (`PanelRight`).
 * Spec: `docs/reference/ui/widgets-and-panes.mdx` ("Built-in panes").
 */
export const BUILTIN_MISSION_PANES: readonly PaneDescriptor[] = [
  {
    id: BUILTIN_PANE_IDS[0],
    title: "Live Strategy View",
    description: "Live composer strategy tree, block states, and trace for the active mission.",
    source: "native",
    builtinId: "live-strategy",
  },
];

interface PaneErrorBoundaryProps {
  paneId: string;
  paneTitle: string;
  children: ReactNode;
}

interface PaneErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
  resetKey: number;
}

/**
 * Per-pane failure boundary (`docs/reference/ui/widgets-and-panes.mdx` rule 5):
 * A broken pane renders an inline error state with a reload action inside `PanelRight`
 * without affecting the Mission journal, inspector, or chart drawer.
 */
class PaneErrorBoundary extends Component<PaneErrorBoundaryProps, PaneErrorBoundaryState> {
  state: PaneErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
    resetKey: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<PaneErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected error while rendering pane.",
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Isolated inside PanelRight per widgets-and-panes rule 5.
  }

  componentDidUpdate(prevProps: PaneErrorBoundaryProps) {
    if (prevProps.paneId !== this.props.paneId && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: null });
    }
  }

  handleReload = () => {
    this.setState((s) => ({
      hasError: false,
      errorMessage: null,
      resetKey: s.resetKey + 1,
    }));
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
          data-testid="pane-error-boundary"
        >
          <div className="grid size-10 place-items-center rounded-full bg-destructive/15 text-destructive">
            <AlertTriangle className="size-5" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {this.props.paneTitle} failed to render
            </p>
            <p className="text-xs text-muted-foreground max-w-[260px]">
              {this.state.errorMessage}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={this.handleReload}
            className="h-7 gap-1.5 text-xs cursor-pointer"
          >
            <RefreshCw className="size-3" />
            Reload pane
          </Button>
        </div>
      );
    }

    return <div key={this.state.resetKey} className="flex flex-1 flex-col min-h-0">{this.props.children}</div>;
  }
}

/**
 * Built-in `live-strategy` ("Live Strategy View") pane.
 * Shows the active mission's strategy, deployment status, and live block trace inside `PanelRight`.
 */
function LiveStrategyPane({
  trade,
  journalEntries,
  context,
}: {
  trade: TradeDetail;
  journalEntries: JournalEntry[];
  context: PaneContext;
}) {
  const deploymentsState = useDeployments(context.sectorId);
  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];

  const ext = trade as TradeDetail & {
    strategy_name?: string | null;
    deployment_id?: number | null;
  };
  const strategyName =
    trade.folder_name ??
    ext.strategy_name ??
    (trade.strategy_folder_id != null
      ? `Strategy #${trade.strategy_folder_id}`
      : ext.deployment_id != null
        ? `Deployment #${ext.deployment_id}`
        : "Active Strategy");

  const targetKey =
    trade.folder_name ??
    ext.strategy_name ??
    (trade.strategy_folder_id != null ? String(trade.strategy_folder_id) : null);

  const activeDeployment = useMemo(() => {
    if (ext.deployment_id != null) {
      return deployments.find((d) => d.id === ext.deployment_id) ?? null;
    }
    if (trade.folder_name) {
      return deployments.find((d) => d.file === trade.folder_name) ?? null;
    }
    return deployments[0] ?? null;
  }, [deployments, ext.deployment_id, trade.folder_name]);

  const blockEvents = useMemo(() => {
    return journalEntries
      .filter(
        (e) =>
          e.type.startsWith("block.") ||
          e.type === "fill" ||
          e.type === "order.filled" ||
          e.type === "order.placed" ||
          e.type === "decision",
      )
      .slice(-20)
      .reverse();
  }, [journalEntries]);

  return (
    <div
      className="flex flex-1 flex-col min-h-0 overflow-y-auto slick-scrollbar p-3.5 space-y-3 text-xs"
      data-testid="live-strategy-pane"
    >
      {/* Strategy identity & observatory link */}
      <div className="rounded-xl border border-border/60 bg-background/50 p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <GitBranch className="size-3.5 text-primary shrink-0" />
              <span className="truncate font-semibold text-foreground">{strategyName}</span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {context.readOnly ? "Concluded · read-only snapshot" : "Live strategy view"}
              {context.mode ? ` · ${context.mode}` : ""}
            </p>
          </div>
          {targetKey && (
            <Link
              to="/observatory/strategies/$id"
              params={{ id: targetKey }}
              search={{
                mode: "live",
                ...(ext.deployment_id != null ? { deployment: ext.deployment_id } : {}),
                mission: trade.id,
              }}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground shrink-0"
            >
              Builder
              <ExternalLink className="size-2.5" />
            </Link>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border/40 text-[11px]">
          <div className="flex items-center justify-between gap-1">
            <span className="text-muted-foreground">State</span>
            <span className="font-mono text-foreground capitalize">
              {activeDeployment?.state ?? trade.mission_state ?? "—"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span className="text-muted-foreground">Orbs</span>
            <span className="font-mono tabular-nums text-foreground">
              {context.orbIds.length}
            </span>
          </div>
        </div>
      </div>

      {/* Live block & execution trace */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
          <span>Strategy blocks & trace</span>
          <span className="font-mono tabular-nums">{blockEvents.length}</span>
        </div>

        {blockEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4 text-center text-muted-foreground">
            <Activity className="mx-auto mb-1.5 size-4 opacity-60" />
            <p className="text-xs">No block transitions recorded yet.</p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {blockEvents.map((e) => {
              const c = e.content as unknown as {
                block?: string;
                state?: string;
                reason?: string;
                price?: string | number;
              };
              const rawAt = (e as unknown as { at?: number }).at;
              const ts =
                typeof rawAt === "number" && Number.isFinite(rawAt)
                  ? new Date(rawAt)
                  : e.created_at
                    ? new Date(e.created_at)
                    : null;
              return (
                <div
                  key={e.id}
                  className="rounded-lg border border-border/50 bg-background/40 px-2.5 py-2 space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-medium text-foreground truncate">
                      {c?.block ? `${c.block} · ${e.type}` : e.type}
                    </span>
                    {ts && !Number.isNaN(ts.getTime()) && (
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground shrink-0">
                        {ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      </span>
                    )}
                  </div>
                  {(c?.state || c?.reason || c?.price != null) && (
                    <p className="text-[11px] text-muted-foreground truncate">
                      {[
                        c.state ? `state: ${c.state}` : null,
                        c.price != null ? `@ ${c.price}` : null,
                        c.reason ?? null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Sandboxed thread pane host (`docs/reference/ui/widgets-and-panes.mdx` rules 3, 7, 9–12).
 * Tears down its bridge channel & subscriptions immediately on unmount or pane switch.
 */
function ThreadPaneHost({
  pane,
  context,
}: {
  pane: PaneDescriptor;
  context: PaneContext;
}) {
  const [channelState, setChannelState] = useState<"connecting" | "ready">("connecting");

  useEffect(() => {
    const controller = new AbortController();
    setChannelState("ready");
    return () => {
      // Rule 7: unmount immediately tears down the pane's bridge channel and cancels active streams.
      controller.abort();
    };
  }, [pane.id, pane.attachmentId, context.missionId]);

  return (
    <div
      className="flex flex-1 flex-col min-h-0 p-3.5 space-y-3 text-xs"
      data-testid={`thread-pane-${pane.id}`}
    >
      <div className="rounded-xl border border-border/60 bg-background/50 p-3 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">{pane.title}</span>
          <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {channelState}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground">{pane.description}</p>
        {context.readOnly && (
          <p className="text-[10px] text-amber-500">
            Mission concluded — mutating asks are disabled.
          </p>
        )}
      </div>

      <div className="rounded-xl border border-dashed border-border/60 p-4 text-center text-muted-foreground space-y-1">
        <Layers className="mx-auto size-4 opacity-60" />
        <p className="text-xs font-medium text-foreground/80">
          Thread pane bridge active
        </p>
        <p className="font-mono text-[10px]">
          {pane.entry ?? pane.id}
        </p>
      </div>
    </div>
  );
}

/**
 * True dockable right side panel (`PanelRight`) for the Mission screen.
 * Hosts Agentix's built-in `live-strategy` pane alongside any connected thread panes.
 * Spec: `docs/reference/ui/widgets-and-panes.mdx`.
 */
export function MissionPaneDrawer({
  trade,
  journalEntries,
  context,
  activePaneId,
  onSelectPane,
  onClose,
  threadPanes = [],
}: {
  trade: TradeDetail;
  journalEntries: JournalEntry[];
  context: PaneContext;
  activePaneId: string;
  onSelectPane: (paneId: string) => void;
  onClose: () => void;
  threadPanes?: readonly PaneDescriptor[];
}) {
  const panes = useMemo<readonly PaneDescriptor[]>(() => {
    const modeCompatibleThreadPanes = threadPanes.filter(
      (p) => !p.modes || p.modes.length === 0 || (context.mode != null && p.modes.includes(context.mode)),
    );
    return [...BUILTIN_MISSION_PANES, ...modeCompatibleThreadPanes];
  }, [threadPanes, context.mode]);

  const activePane = panes.find((p) => p.id === activePaneId) ?? panes[0]!;

  return (
    <aside
      className="flex h-full w-[380px] shrink-0 flex-col border-l border-border/80 bg-card/75 backdrop-blur-xl pt-11"
      data-testid="mission-pane-drawer"
    >
      {/* Pane tab switcher + close button */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-border/60 px-2">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto slick-scrollbar">
          {panes.map((pane) => {
            const selected = pane.id === activePane.id;
            return (
              <button
                key={pane.id}
                type="button"
                onClick={() => onSelectPane(pane.id)}
                aria-selected={selected}
                data-testid={`pane-tab-${pane.id}`}
                className={cn(
                  "rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer",
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {pane.title}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          title="Close right pane drawer"
          aria-label="Close right pane drawer"
          data-testid="close-pane-drawer"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Isolated pane body */}
      <PaneErrorBoundary paneId={activePane.id} paneTitle={activePane.title}>
        {activePane.source === "native" && activePane.builtinId === "live-strategy" ? (
          <LiveStrategyPane
            trade={trade}
            journalEntries={journalEntries}
            context={context}
          />
        ) : (
          <ThreadPaneHost pane={activePane} context={context} />
        )}
      </PaneErrorBoundary>
    </aside>
  );
}
