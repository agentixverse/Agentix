/**
 * Deployment cards (#23) — what is actually trading in this sector.
 *
 * The per-sector dashboard exists; this is the widget that puts the things that
 * MOVE MONEY on it. Everything else on the canvas describes outcomes. This
 * describes the machine producing them.
 *
 * ── THE THREE THINGS A CARD MUST NOT SOFTEN ───────────────────────────────
 *
 *  1. **Deployed and up-to-date are different.** A deployed strategy whose
 *     folder has been edited is still trading the PINNED artifact, not the
 *     words its author is currently looking at. `dirty` is that fact and it
 *     gets its own line, not a subtle colour. This is the distinction the
 *     approval bar un-collapsed in R8; a dashboard card that re-collapsed it
 *     would undo the fix in the more visible place.
 *
 *  2. **The phase-1 caveat travels with the card.** Same rule as the approval
 *     bar: visible without expanding anything. Someone reading a dashboard is
 *     even less likely to open an inspector than someone mid-deploy, and the
 *     belief this prevents — "my stop-loss is enforced" — is the expensive one.
 *
 *  3. **Activity here is SECTOR activity.** With one deployed strategy per
 *     sector this coincides with the strategy's own trades, so the temptation
 *     is to label it "this strategy's trades". That would be an inference
 *     presented as a fact, and it stops being true the day the one-per-sector
 *     rule relaxes (register item 24). The card says "sector activity".
 *
 *     UPDATED R13: `trade_actions` DOES now carry `strategy_folder_id` and
 *     `compilation_id` — A writes them on insert (R12-A). They are still not
 *     usable here, but for a different reason than before: **no read endpoint
 *     selects them.** Not the aggregate list, not the sector list, not the
 *     trade detail. Written and unreadable. Corrected rather than left saying
 *     "the wire carries no attribution", which stopped being true.
 *
 * Strategy-scoped P&L is not served at all, so the card says so with a reason
 * rather than borrowing the sector figure — same ruling as Open Risk and
 * per-orb attribution.
 */

import { AlertTriangle, CircleDot, Clock, Rocket } from "lucide-react";
import { holdsPosition } from "@/utils/mission-state";

import { useSectorDeployments } from "@/api/adapters/strategy-deployments";
import * as React from "react";

import { useTrades } from "@/api/hooks/use-trades";
import Link from "@/components/atoms/link";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Skeleton } from "@/components/atoms/skeleton";
import { DataSurface } from "@/components/molecules/data-surface";
import type { DeployedStrategy } from "@/api/adapters/strategy-deployments";
import type { Trade } from "@/api/types";
import type { WidgetProps } from "@/types/dashboard";
import { cn } from "@/utils";

export function DeploymentCardsWidget({ sectorId }: WidgetProps) {
  const state = useSectorDeployments(sectorId, { refetchInterval: 5000 });
  const tradesState = useTrades(sectorId ?? undefined, { refetchInterval: 5000 });

  if (sectorId === null) {
    return (
      <Shell>
        <CardDescription>Pick a sector to see what it is trading.</CardDescription>
      </Shell>
    );
  }

  return (
    <DataSurface state={state} loading={<Loading />} className="h-full">
      {({ rows, unreadable }) => (
        <Shell>
          {rows.length === 0 ? (
            <CardDescription data-testid="no-deployments">
              Nothing is deployed in this sector. A strategy trades once it is
              compiled, approved and deployed.
            </CardDescription>
          ) : (
            <div className="flex flex-col gap-3">
              {rows.map((row) => (
                <DeploymentCard
                  key={row.strategy.id}
                  row={row}
                  trades={
                    tradesState.status === "ready" ? tradesState.data : undefined
                  }
                />
              ))}
            </div>
          )}

          {/*
            A shorter list is indistinguishable from a quieter sector, so the
            number that could not be read is stated rather than swallowed.
          */}
          {unreadable > 0 && (
            <p className="text-xs text-amber-600" data-testid="deployments-unreadable">
              {unreadable} strateg{unreadable === 1 ? "y" : "ies"} could not be
              read — this list is incomplete.
            </p>
          )}
        </Shell>
      )}
    </DataSurface>
  );
}

/* ═══════════════════════════════ the card ═══════════════════════════════ */

function DeploymentCard({
  row,
  trades,
}: {
  row: DeployedStrategy;
  trades?: Trade[];
}) {
  const { strategy, deployment } = row;
  const isDeployed = deployment.status === "deployed";
  const isWindingDown = deployment.status === "winding_down";
  const dirty = deployment.dirty;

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
      data-strategy={strategy.id}
      data-deployed={isDeployed}
      data-dirty={dirty}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusPip
          isDeployed={isDeployed}
          isWindingDown={isWindingDown}
          dirty={dirty}
        />
        <Link
          href={`/observatory/strategies/${strategy.id}`}
          className="truncate text-sm font-medium hover:underline"
          data-testid="deployment-card-link"
        >
          {strategy.name}
        </Link>
        <span className="text-muted-foreground ml-auto flex items-center gap-1 text-xs">
          <Clock className="size-3" />
          every {strategy.cycle_minutes}m
        </span>
      </div>

      {/*
        Ruling C2, abbreviated, on a surface nobody has to expand. The long form
        lives in the approval inspector this card links to. `enforcement` is
        read from the wire rather than assumed, so the day it turns
        "mechanical" this line stops warning about something that has been
        fixed.
      */}
      <p className="text-xs text-amber-600" data-testid="deployment-caveat">
        {deployment.enforcement === "mechanical"
          ? "Thresholds and exits are mechanically enforced."
          : "The agent is instructed by this strategy, not constrained by it — thresholds and auto-exits are advisory."}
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

      {dirty && isDeployed && (
        <p className="text-muted-foreground text-xs" data-testid="deployment-drift">
          Edited since deploy — still trading compilation #
          {deployment.deployed_compilation_id}. Recompile, approve and deploy to
          publish the changes.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-muted-foreground">
          {open === undefined
            ? "sector activity unavailable"
            : `${open} open position${open === 1 ? "" : "s"} in this sector`}
        </span>
        {/*
          No strategy-scoped P&L exists on the wire — trades carry no strategy
          or compilation id. Borrowing the sector figure and labelling it with
          this strategy's name would be the most plausible-looking wrong number
          on the whole dashboard.
        */}
        <span className="text-muted-foreground" data-testid="no-strategy-pnl">
          P&amp;L per strategy not attributable yet — trades record no strategy.
        </span>
      </div>
    </div>
  );
}

function StatusPip({
  isDeployed,
  isWindingDown,
  dirty,
}: {
  isDeployed: boolean;
  isWindingDown: boolean;
  dirty: boolean;
}) {
  /*
    `winding_down` is checked FIRST and is not a shade of "Live". It is a
    fourth thing: the strategy is not hunting, and it is not stopped either —
    it is seeing existing positions out. Folding it into "Live" would say the
    agent is still looking for entries; folding it into "not deployed" would
    say nothing of the user's money is being watched. Both are false, in
    opposite directions.
  */
  const [label, tone] = isWindingDown
    ? ["Winding down", "warn"]
    : isDeployed
      ? dirty
        ? ["Live · edited", "warn"]
        : ["Live", "live"]
      : ["Ready — not deployed", "muted"];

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
