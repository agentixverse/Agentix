import { createFileRoute } from "@tanstack/react-router";

import Link from "@/components/atoms/link";
import { useAggregateTrades } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import { Badge } from "@/components/atoms/badge";
import { Card, CardContent } from "@/components/atoms/card";
import { Activity } from "lucide-react";
import { MissionIcon } from "@/components/molecules/mission-icon";

export const Route = createFileRoute("/_main/missions/")({
  component: MissionsPage,
});

function MissionsPage() {
  const tradesState = useAggregateTrades();

  /*
    ── THE FOURTH HOME OF THE PHANTOM ENUM ─────────────────────────────────
    Found by grepping the four dead names across `app/` rather than waiting to
    stumble on it. PROPOSED / APPROVED / COMPLETED / CANCELLED are not
    `trade_actions` statuses — the real set is
    ANALYZING | REJECTED | EXECUTING | SUCCEEDED | FAILED — so four of the six
    branches here were unreachable and the two states a trade actually spends
    its life in (ANALYZING, SUCCEEDED) fell through to the grey default.

    Previous homes: History's filter (R13), the Actions detail colour map
    (R13), the data-table tabs and column (R19). This closes the class.
  */
  const getStatusColor = (status: string) => {
    switch (status) {
      case "ANALYZING":
        return "bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400";
      case "EXECUTING":
        return "bg-orange-500/10 text-orange-600 border-orange-500/20 dark:text-orange-400";
      case "SUCCEEDED":
        return "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400";
      case "FAILED":
      case "REJECTED":
        return "bg-red-500/10 text-red-600 border-red-500/20 dark:text-red-400";
      default:
        return "bg-slate-500/10 text-slate-600 border-slate-500/20 dark:text-slate-400";
    }
  };

  /*
    The icon moved off `status` and onto `mission_state` — see `MissionIcon`.
    R20 pointed it at status to fix a dead switch, and in doing so made every
    LOSING trade draw a green up-arrow, because a losing round trip completes
    normally and reads SUCCEEDED.
  */

  return (
    <div className="flex flex-1 flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Missions</h1>
      <DataSurface state={tradesState}>
        {(trades) => (
          <>
            <div className="text-sm text-muted-foreground">
              {trades.length} total {trades.length === 1 ? "mission" : "missions"}
            </div>
      
      <div className="flex flex-col gap-3">
        {trades.map((trade) => {
          const createdDate = trade.created_at ? new Date(trade.created_at) : null;
          const hasValidDate = createdDate !== null && !Number.isNaN(createdDate.getTime());
          return (
            <Link key={trade.id} href={`/missions/${trade.id}`}>
              <Card className="cursor-pointer transition-all hover:shadow-md hover:border-primary/20">
                <CardContent className="p-4">
                  <div className="flex justify-between items-start gap-3">
                    <div className="flex items-start gap-3 flex-1">
                      <div className="mt-1">
                        <MissionIcon missionState={trade.mission_state} realized={trade.realized} />
                      </div>
                      <div className="space-y-1 flex-1">
                        <div className="font-semibold text-sm flex items-center gap-2">
                          <span>{trade.summary || `Mission #${trade.id}`}</span>
                          <Badge variant="secondary" className="text-[11px] font-normal capitalize">
                            {trade.mission_state}
                          </Badge>
                        </div>
                        {hasValidDate && (
                          <div className="text-xs text-muted-foreground">
                            {createdDate.toLocaleDateString()} at{" "}
                            {createdDate.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <Badge 
                      variant="outline" 
                      className={getStatusColor(trade.status)}
                    >
                      {trade.status}
                    </Badge>
                  </div>
                </CardContent>
              </Card>
            </Link>
          );
        })}
        
        {trades.length === 0 && (
          <Card>
            <CardContent className="p-6 text-center">
              <Activity className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <p className="text-muted-foreground">No trades found</p>
            </CardContent>
          </Card>
        )}
      </div>
          </>
        )}
      </DataSurface>
    </div>
  );
}
