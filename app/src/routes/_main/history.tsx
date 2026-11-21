import { createFileRoute } from "@tanstack/react-router";

import { useAggregateTrades } from "@/api/hooks/use-trades";
import { StrategyAttribution } from "@/components/molecules/strategy-attribution";
import { DataSurface } from "@/components/molecules/data-surface";
import type { Trade } from "@/api/types";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/atoms/card";
import Link from "@/components/atoms/link";
import { missionStateLabel } from "@/utils/mission-state";
import { MissionIcon } from "@/components/molecules/mission-icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Activity, ChevronDown, ChevronRight, Filter } from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/_main/history")({
  component: HistoryPage,
});

function HistoryPage() {
  const tradesState = useAggregateTrades();
  const [expandedTrade, setExpandedTrade] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<string>("30d");

  return (
    <div className="flex flex-1 flex-col gap-6 p-4">
      <h1 className="text-2xl font-bold">Trading History</h1>

      <DataSurface state={tradesState}>
        {(trades) => (
          <>
            <div className="text-sm text-muted-foreground">
              {trades.length} total trades
            </div>

            <TradeHistoryFilters
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              dateRange={dateRange}
              setDateRange={setDateRange}
            />

            <TradeHistoryTable
              trades={trades}
              expandedTrade={expandedTrade}
              setExpandedTrade={setExpandedTrade}
              statusFilter={statusFilter}
            />
          </>
        )}
      </DataSurface>
    </div>
  );
}

function TradeHistoryFilters({
  statusFilter,
  setStatusFilter,
  dateRange,
  setDateRange,
}: {
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  dateRange: string;
  setDateRange: (value: string) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Filter className="h-4 w-4" />
          Filters
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-4">
          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium">Status</label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/*
                  Completed / Proposed / Cancelled were offered and can never
                  match: `trade_actions.status` is
                  ANALYZING | REJECTED | EXECUTING | SUCCEEDED | FAILED.
                  The filter worked perfectly and returned nothing — and
                  "Completed" is the option someone reaching for finished
                  trades would pick first, so the most natural click produced
                  a confident empty list. ANALYZING and SUCCEEDED, the two
                  statuses a real trade actually passes through, were missing.
                */}
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="ANALYZING">Analyzing</SelectItem>
                <SelectItem value="EXECUTING">Executing</SelectItem>
                <SelectItem value="SUCCEEDED">Succeeded</SelectItem>
                <SelectItem value="FAILED">Failed</SelectItem>
                <SelectItem value="REJECTED">Rejected</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium">Date Range</label>
            <Select value={dateRange} onValueChange={setDateRange}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7d">Last 7 days</SelectItem>
                <SelectItem value="30d">Last 30 days</SelectItem>
                <SelectItem value="90d">Last 90 days</SelectItem>
                <SelectItem value="1y">Last year</SelectItem>
                <SelectItem value="all">All time</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
function TradeHistoryTable({
  trades,
  expandedTrade,
  setExpandedTrade,
  statusFilter,
}: {
  trades: Trade[];
  expandedTrade: number | null;
  setExpandedTrade: (id: number | null) => void;
  statusFilter: string;
}) {
  // Filter trades based on selected filters
  const filteredTrades = trades.filter((trade) => {
    // There is no type filter: `trade_actions` carries no buy/sell/swap
    // column, so the old `trade.tradeType === typeFilter` compared undefined
    // and matched nothing. Status is real and stays.
    return statusFilter === "all" || trade.status === statusFilter;
  });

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
    The icon answers "how did this go", which is `mission_state` plus the sign
    of what was realized — NOT `status`. R20 pointed it at status while fixing
    a dead switch, and status is how the cycle ended: a losing round trip reads
    SUCCEEDED, so every loss drew a green up-arrow. See `MissionIcon`.
  */

  const toggleExpanded = (tradeId: number) => {
    setExpandedTrade(expandedTrade === tradeId ? null : tradeId);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Trade History</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-2">
          {filteredTrades.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Activity className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>No trades found matching the selected filters</p>
            </div>
          ) : (
            filteredTrades.map((trade) => (
              <div key={trade.id} className="border rounded-lg">
                <div
                  className="flex items-center justify-between p-4 cursor-pointer hover:bg-muted/50 transition-colors"
                  onClick={() => toggleExpanded(trade.id)}
                >
                  <div className="flex items-center gap-3">
                    <MissionIcon missionState={trade.mission_state} realized={trade.realized} />
                    <div>
                      <div className="font-medium">
                        {trade.summary || `Trade #${trade.id}`}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {new Date(trade.created_at).toLocaleDateString()} at{" "}
                        {new Date(trade.created_at).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                      {/* Which strategy acted — unreachable until R15-A. */}
                      <StrategyAttribution trade={trade} />
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <Badge variant="outline" className={getStatusColor(trade.status)}>
                      {trade.status}
                    </Badge>
                    {expandedTrade === trade.id ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronRight className="h-4 w-4" />
                    )}
                  </div>
                </div>

                {expandedTrade === trade.id && <TradeDetailsExpanded trade={trade} />}
              </div>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The expanded row.
 *
 * Per-trade P&L / return / fee used to come from `useTradePerformanceDetails`,
 * which called `GET /trades/:id/details` — a route that does not exist. The
 * numbers it "showed" were always undefined. Removed rather than re-pointed:
 * per-trade P&L is a measure the host does not yet compute, and the row now
 * shows only what the wire carries.
 */
function TradeDetailsExpanded({ trade }: { trade: Trade }) {

  return (
    <div className="border-t bg-muted/20 p-4">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="space-y-2">
          <h4 className="font-medium text-sm">Trade Information</h4>
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Trade ID:</span>
              <span className="font-mono">#{trade.id}</span>
            </div>
            {/*
              A "Type:" row used to sit here rendering `trade.status` — the
              SAME field as the Status row directly below it, under a label
              that promised a buy/sell/swap distinction. That is the fifth home
              of the phantom trade-type, after the data-table column (R19) and
              the three enum sites (R20); the R20 sweep grepped the enum VALUES
              and this one had none, only a wrong label. `trade_actions` has no
              type column — the distinction lives inside `trade_context`, which
              none of these selects carry.
            */}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Status:</span>
              <span className="capitalize">{trade.status.toLowerCase()}</span>
            </div>
            {/*
              Was "Active: Yes/No", from `is_active`. A yes/no cannot say
              whether money is at risk — a mission hunting for an entry and a
              mission holding a filled position both answered "Yes", and this
              row sits inside a trade's detail where that is the difference
              that matters. `mission_state` has four answers and they are
              genuinely four different situations, so it names the one it is in.
            */}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Mission:</span>
              <span>{missionStateLabel(trade.mission_state)}</span>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <h4 className="font-medium text-sm">Timing</h4>
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Created:</span>
              <span>{new Date(trade.created_at).toLocaleDateString()}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Updated:</span>
              <span>{new Date(trade.updated_at).toLocaleDateString()}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Duration:</span>
              <span>
                {Math.round(
                  (new Date(trade.updated_at).getTime() -
                    new Date(trade.created_at).getTime()) /
                    (1000 * 60)
                )}{" "}
                min
              </span>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <h4 className="font-medium text-sm">Performance</h4>
          <p className="text-sm text-muted-foreground">
            Per-trade P&amp;L is not measured yet. Sector-level realized P&amp;L is
            on the dashboard.
          </p>
        </div>
      </div>

      {/*
        ── TWO DEFECTS IN FIFTEEN LINES, BOTH FOUND BY check:inert ──────────
        The gate flagged the button; opening the file to fix it exposed the
        paragraph underneath, which is much worse.

        1. "View Journal" had no handler. The journal IS the agent's reasoning
           for this trade and `/actions/:id` renders it — the destination
           existed the whole time. Now a link.

        2. The summary fell back to a hardcoded sentence:

             "AI detected favorable market conditions and executed trade
              according to user policy parameters."

           When `summary` is null, that INVENTED A RATIONALE AND ATTRIBUTED IT
           TO THE AGENT. Not a stale number or an empty state — a fabricated
           explanation of why the system moved money, printed under the words
           "AI Summary" in the place a user goes to ask exactly that. It even
           cited "user policy parameters", a concept retired several rounds
           ago, so it was fiction about a mechanism that no longer exists.

           `summary` being null is a real and ordinary state — the host writes
           it when a cycle produces one. "Not written" is what we now say.
      */}
      <div className="mt-4 pt-4 border-t">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">AI Summary:</span>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/actions/${trade.id}`}>View Journal</Link>
          </Button>
        </div>
        {trade.summary ? (
          <p className="text-sm text-muted-foreground mt-2">{trade.summary}</p>
        ) : (
          <p className="text-sm text-muted-foreground mt-2 italic">
            No summary written for this action — the journal has the full
            reasoning.
          </p>
        )}
      </div>
    </div>
  );
}
