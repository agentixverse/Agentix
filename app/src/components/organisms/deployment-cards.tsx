/**
 * Deployment cards (#23) — what is actually trading in this sector.
 *
 * The per-sector dashboard exists; this is the widget that puts the things that
 * MOVE MONEY on it. Everything else on the canvas describes outcomes. This
 * describes the machine producing them.
 *
 * ── THE STATE MACHINE, NOT A BADGE ─────────────────────────────────────
 * `deployed`, `paused`, `winding_down`, `awaiting_approval` and `stopped`
 * are five states, not one flag with noises. A paused deployment is not
 * "not deployed" (its managers are still grading open positions) and a
 * winding-down one is not "Live" (it opens nothing new). Each renders as
 * itself, and `stopped` — the deployment has ended — is not a card at all.
 *
 * ── ACTIVITY IS SECTOR ACTIVITY ──────────────────────────────────────────
 * Trades carry no deployment attribution, so per-strategy P&L is not served
 * anywhere. The card says so rather than borrowing the sector figure and
 * labelling it with a strategy's name.
 */

import { AlertTriangle, CircleDot, Clock, Rocket } from "lucide-react";
import { holdsPosition } from "@/utils/mission-state";

import { useDeployments, type HostDeployment } from "@/api/hooks/use-deployments";
import { useTemplates } from "@/api/hooks/use-templates";
import * as React from "react";

import { useTrades } from "@/api/hooks/use-trades";
import Link from "@/components/atoms/link";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Skeleton } from "@/components/atoms/skeleton";
import { DataSurface } from "@/components/molecules/data-surface";
import type { Trade } from "@/api/types";
import type { WidgetProps } from "@/types/dashboard";
import { cn } from "@/utils";

function fileNameOf(d: HostDeployment): string {
  if (d.file) {
    try {
      const parsed = JSON.parse(d.file) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name) return parsed.name;
    } catch {
      // fall through
    }
  }
  return `Deployment #${d.id}`;
}

export function DeploymentCardsWidget({ sectorId }: WidgetProps) {
  const state = useDeployments(sectorId ?? undefined);
  const tradesState = useTrades(sectorId ?? undefined, { refetchInterval: 5000 });
  const templatesState = useTemplates(sectorId ?? undefined);

  if (sectorId === null) {
    return (
      <Shell>
        <CardDescription>Pick a sector to see what it is trading.</CardDescription>
      </Shell>
    );
  }

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {(deployments) => {
        const live = deployments.filter((d) => d.state !== "stopped");
        const byName = new Map<string, string>();
        if (templatesState.status === "ready") {
          for (const entry of templatesState.data) byName.set(entry.name, entry.hash);
        }
        return (
          <Shell>
            {live.length === 0 ? (
              <CardDescription data-testid="no-deployments">
                Nothing is deployed in this sector. A strategy trades once it is
                deployed and approved.
              </CardDescription>
            ) : (
              <div className="flex flex-col gap-3">
                {live.map((d) => (
                  <DeploymentCard
                    key={d.id}
                    deployment={d}
                    strategyHash={byName.get(fileNameOf(d))}
                    trades={
                      tradesState.status === "ready" ? tradesState.data : undefined
                    }
                  />
                ))}
              </div>
            )}
          </Shell>
        );
      }}
    </DataSurface>
  );
}

/* ═══════════════════════════════ the card ═══════════════════════════════ */

function DeploymentCard({
  deployment: d,
  strategyHash,
  trades,
}: {
  deployment: HostDeployment;
  strategyHash?: string;
  trades?: Trade[];
}) {
  const isDeployed = d.state === "deployed";
  const isWindingDown = d.state === "winding_down";
  const name = fileNameOf(d);

  /*
    Was `trades.filter((t) => t.is_active)`, which counted searches as
    positions — see the note on `Trade.mission_state`. This number sits under
    the words "open position", so it has to mean one.
  */
  const open = trades?.filter((trade) => holdsPosition(trade.mission_state)).length;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border p-3"
      data-testid="deployment-card"
      data-deployment={d.id}
      data-deployed={isDeployed}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusPip state={d.state} />
        {strategyHash ? (
          <Link
            href={`/observatory/strategies/${strategyHash}`}
            className="truncate text-sm font-medium hover:underline"
            data-testid="deployment-card-link"
          >
            {name}
          </Link>
        ) : (
          <span className="truncate text-sm font-medium">{name}</span>
        )}
        <span className="text-muted-foreground ml-auto flex items-center gap-1 text-xs">
          <Clock className="size-3" />
          every {d.interval}
        </span>
      </div>

      {/*
        Phase 1: thresholds and auto-exits reach the agent as text. Nothing on
        the deployment wire says they are mechanically enforced, so the card
        says they are advisory — visible without expanding anything.
      */}
      <p className="text-xs text-amber-600" data-testid="deployment-caveat">
        The agent is instructed by this strategy, not constrained by it — thresholds and auto-exits are advisory.
      </p>

      {isWindingDown && (
        <p className="text-xs text-amber-600" data-testid="winding-down-note">
          {/*
            The count is the whole point of this sentence. "Winding down" alone
            leaves the user asking the one question the state is about — how
            much is still out there — and `open` already answers it from
            `mission_state`.
          */}
          No new entries —{" "}
          {open === undefined
            ? "managing the positions still open"
            : `managing ${open} open position${open === 1 ? "" : "s"}`}{" "}
          until they close.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-muted-foreground">
          {open === undefined
            ? "sector activity unavailable"
            : `${open} open position${open === 1 ? "" : "s"} in this sector`}
        </span>
        {/*
          No strategy-scoped P&L exists on the wire — trades carry no deployment
          id. Borrowing the sector figure and labelling it with this strategy's
          name would be the most plausible-looking wrong number on the whole
          dashboard.
        */}
        <span className="text-muted-foreground" data-testid="no-strategy-pnl">
          P&amp;L per strategy not attributable yet — trades record no deployment.
        </span>
      </div>
    </div>
  );
}

function StatusPip({ state }: { state: string }) {
  /*
    Every deployment state renders as itself. `winding_down` is checked
    FIRST and is not a shade of "Live": it is not hunting, and it is not
    stopped either — it is seeing existing positions out. A paused
    deployment is not hunting either, but it can resume, so it is not
    winding down; and neither is "not deployed", which would say nothing
    of the user's money is being watched. Awaiting approval is honest on
    its own: nothing trades until the approval is given.
  */
  const [label, tone] = ((): [string, "live" | "warn" | "muted"] => {
    switch (state) {
      case "deployed":
        return ["Live", "live"];
      case "winding_down":
        return ["Winding down", "warn"];
      case "paused":
        return ["Paused", "warn"];
      case "awaiting_approval":
        return ["Awaiting approval", "muted"];
      default:
        return ["Ready — not deployed", "muted"];
    }
  })();
  const isDeployed = state === "deployed";


  return (
    <span
      className={cn(
        "flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium",
        tone === "live" && "border-green-500/40 bg-green-500/10 text-green-600",
        tone === "warn" && "border-amber-500/40 bg-amber-500/10 text-amber-600",
        tone === "muted" && "text-muted-foreground border-dashed"
      )}
      data-testid="deployment-status"
      data-status={label}
    >
      {isDeployed ? <Rocket className="size-2.5" /> : <CircleDot className="size-2.5" />}
      {label}
    </span>
  );
}

/* ═════════════════════════════════ chrome ═══════════════════════════════ */

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <Card
      className="@container/card h-full gap-2 overflow-hidden py-4"
      data-testid="widget-deployments"
    >
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5">
          <AlertTriangle className="size-3.5" /> Deployed strategies
        </CardDescription>
        <CardTitle className="sr-only">Deployed strategies</CardTitle>
      </CardHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-6">
        {children}
      </div>
    </Card>
  );
}

function Loading() {
  return (
    <Card className="h-full py-4">
      <div className="flex flex-col gap-2 px-6">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-16 w-full" />
      </div>
    </Card>
  );
}
