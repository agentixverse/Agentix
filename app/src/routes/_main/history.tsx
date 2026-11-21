import { createFileRoute } from "@tanstack/react-router";

import { useMissions } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import type { MissionState } from "@/api/types";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/atoms/card";
import Link from "@/components/atoms/link";
import { missionStateLabel } from "@/utils/mission-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Activity, Filter } from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/_main/history")({
  component: HistoryPage,
});

/*
  9.2b (app/screens.9): every mission across sectors, filtered by state and
  date. The filter runs server-side (`GET /missions?state=&from=&to=`); each
  row opens its journal. The old aggregate feed (`GET /trades/aggregate`,
  trade-action statuses, expandable rows, per-trade P&L) is gone: those
  statuses belong to the retired trade model, and the mission's journal
  already shows its reasoning.
*/

const DAY = 86_400_000;
const DATE_OPTIONS: { value: string; days: number | undefined }[] = [
  { value: "7d", days: 7 },
  { value: "30d", days: 30 },
  { value: "90d", days: 90 },
  { value: "1y", days: 365 },
  { value: "all", days: undefined },
];

function HistoryPage() {
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<string>("all");
  const days = DATE_OPTIONS.find((o) => o.value === dateRange)?.days;
  const from = days === undefined ? undefined : Date.now() - days * DAY;
  const state = statusFilter === "all" ? undefined : (statusFilter as MissionState);
  const missionsState = useMissions({ state, from });

  return (
    <div className="flex flex-1 flex-col gap-6 p-4">
      <h1 className="text-2xl font-bold">Mission History</h1>

      <DataSurface state={missionsState}>
        {(missions) => (
          <>
            <div className="text-sm text-muted-foreground">
              {missions.length} missions
            </div>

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
                    <label className="text-sm font-medium">State</label>
                    <Select value={statusFilter} onValueChange={setStatusFilter}>
                      <SelectTrigger className="w-40">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All States</SelectItem>
                        <SelectItem value="exploring">Exploring</SelectItem>
                        <SelectItem value="live">Live</SelectItem>
                        <SelectItem value="closing">Closing</SelectItem>
                        <SelectItem value="closed">Closed</SelectItem>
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
                        {DATE_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.value === "7d" ? "Last 7 days" : o.value === "30d" ? "Last 30 days" : o.value === "90d" ? "Last 90 days" : o.value === "1y" ? "Last year" : "All time"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Missions</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {missions.length === 0 ? (
                    <div className="text-center py-8 text-muted-foreground">
                      <Activity className="h-12 w-12 mx-auto mb-4 opacity-50" />
                      <p>No missions found matching the selected filters</p>
                    </div>
                  ) : (
                    missions.map((mission) => (
                      <div
                        key={mission.id}
                        className="flex items-center justify-between p-4 border rounded-lg"
                      >
                        <div className="flex items-center gap-3">
                          <div>
                            <div className="font-medium">Mission #{mission.id}</div>
                            <div className="text-sm text-muted-foreground">
                              Sector #{mission.sector_id} ·{" "}
                              {new Date(mission.created_at).toLocaleDateString()} at{" "}
                              {new Date(mission.created_at).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          <Badge variant="outline">{missionStateLabel(mission.state)}</Badge>
                          <Button variant="outline" size="sm" asChild>
                            <Link href={`/actions/${mission.id}`}>View Journal</Link>
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </DataSurface>
    </div>
  );
}
