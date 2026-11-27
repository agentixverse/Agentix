import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";

import { useAllIssues } from "@/api/hooks/use-issues";
import { useSectors } from "@/api/hooks/use-sectors";
import { useMissions } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import { missionsQuery, type MissionRow as SidebarMissionRow } from "@/components/organisms/missions-in-sidebar";
import type { MissionState } from "@/api/types";
import { Badge } from "@/components/atoms/badge";
import Link from "@/components/atoms/link";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { sign } from "@/journal/sign";
import { issueKindLabel, issueTitle } from "@/utils/issue-format";
import { missionStateLabel } from "@/utils/mission-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { Activity, AlertTriangle, ArrowUpDown, CheckCircle2, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

type HistoryTab = "missions" | "issues";
type MissionSort = "newest" | "oldest" | "sector_asc" | "sector_desc" | "state";
type IssueSort = "newest" | "oldest" | "sector_asc" | "sector_desc" | "kind" | "state";

const MISSION_STATE_RANK: Record<string, number> = {
  live: 0,
  closing: 1,
  exploring: 2,
  closed: 3,
};

export const Route = createFileRoute("/_main/history")({
  validateSearch: (search: Record<string, unknown>): { tab?: HistoryTab } => ({
    tab: search.tab === "issues" ? "issues" : search.tab === "missions" ? "missions" : undefined,
  }),
  component: HistoryPage,
});

const DAY = 86_400_000;
const DATE_OPTIONS: { value: string; days: number | undefined }[] = [
  { value: "7d", days: 7 },
  { value: "30d", days: 30 },
  { value: "90d", days: 90 },
  { value: "1y", days: 365 },
  { value: "all", days: undefined },
];

function missionOutcome(
  state: MissionState,
  detail: SidebarMissionRow | undefined,
): { label: string; className: string } {
  if (state === "closed") {
    if (detail) {
      const s = sign(detail);
      if (s === "up") {
        return {
          label: "Won",
          className:
            "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs",
        };
      }
      if (s === "down") {
        return {
          label: "Lost",
          className:
            "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400 text-xs",
        };
      }
      if (detail.by === "kill") {
        return {
          label: "Stopped",
          className:
            "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs",
        };
      }
      if (!detail.realized || detail.realized.length === 0) {
        return {
          label: "No entry",
          className: "text-muted-foreground text-xs",
        };
      }
    }
    return { label: "Closed", className: "text-muted-foreground text-xs" };
  }
  return { label: missionStateLabel(state), className: "text-xs" };
}

function HistoryPage() {
  const { tab: searchTab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const activeTab: HistoryTab = searchTab ?? "missions";

  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : [];
  const sectorNameById = useMemo(
    () => new Map(sectors.map((s) => [s.id, s.name])),
    [sectors],
  );
  const sectorLabel = (id: number) => sectorNameById.get(id) ?? `Sector #${id}`;

  // Reuse the sidebar's per-sector mission cache so closed missions show
  // realized outcome labels (Won / Lost / Stopped / No entry) instead of plain "Closed".
  const sectorMissionQueries = useQueries({
    queries: sectors.map((s) => missionsQuery(s.id)),
  });
  const missionDetailById = useMemo(() => {
    const map = new Map<number, SidebarMissionRow>();
    for (const q of sectorMissionQueries) {
      if (q.data) {
        for (const row of q.data) {
          map.set(row.id, row);
        }
      }
    }
    return map;
  }, [sectorMissionQueries]);

  // Shared sector filter
  const [sectorFilter, setSectorFilter] = useState<string>("all");

  // Missions tab state
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dateRange, setDateRange] = useState<string>("all");
  const [missionSort, setMissionSort] = useState<MissionSort>("newest");
  const days = DATE_OPTIONS.find((o) => o.value === dateRange)?.days;
  const from = days === undefined ? undefined : Date.now() - days * DAY;
  const state = statusFilter === "all" ? undefined : (statusFilter as MissionState);
  const missionsState = useMissions({ state, from });

  // Issues tab state
  const [issueStateFilter, setIssueStateFilter] = useState<"all" | "open" | "resolved">("all");
  const [issueKindFilter, setIssueKindFilter] = useState<string>("all");
  const [issueSort, setIssueSort] = useState<IssueSort>("newest");
  const issuesState = useAllIssues(issueStateFilter === "all" ? undefined : issueStateFilter);

  const handleTabChange = (next: string) => {
    const tab: HistoryTab = next === "issues" ? "issues" : "missions";
    void navigate({ search: { tab }, replace: true });
  };

  return (
    <div className="flex flex-1 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">History</h1>
      </div>

      <Tabs value={activeTab} onValueChange={handleTabChange} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="w-fit">
            <TabsTrigger value="missions">Missions</TabsTrigger>
            <TabsTrigger value="issues">Issues</TabsTrigger>
          </TabsList>

          <div className="flex min-h-8 flex-wrap items-center gap-2">
            {/* Shared Sector filter — always rendered with fixed width to prevent CLS */}
            <Select value={sectorFilter} onValueChange={setSectorFilter} disabled={sectors.length === 0}>
              <SelectTrigger className="h-8 w-36 shrink-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All sectors</SelectItem>
                {sectors.map((s) => (
                  <SelectItem key={s.id} value={String(s.id)}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {activeTab === "missions" ? (
              <>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="h-8 w-32 shrink-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All states</SelectItem>
                    <SelectItem value="exploring">Exploring</SelectItem>
                    <SelectItem value="live">Live</SelectItem>
                    <SelectItem value="closing">Closing</SelectItem>
                    <SelectItem value="closed">Closed</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={dateRange} onValueChange={setDateRange}>
                  <SelectTrigger className="h-8 w-36 shrink-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DATE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.value === "7d"
                          ? "Last 7 days"
                          : o.value === "30d"
                            ? "Last 30 days"
                            : o.value === "90d"
                              ? "Last 90 days"
                              : o.value === "1y"
                                ? "Last year"
                                : "All time"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={missionSort} onValueChange={(v) => setMissionSort(v as MissionSort)}>
                  <SelectTrigger className="h-8 w-40 shrink-0 text-xs">
                    <ArrowUpDown className="mr-1.5 size-3 shrink-0 text-muted-foreground" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest</SelectItem>
                    <SelectItem value="oldest">Oldest</SelectItem>
                    <SelectItem value="sector_asc">Sector (A–Z)</SelectItem>
                    <SelectItem value="sector_desc">Sector (Z–A)</SelectItem>
                    <SelectItem value="state">State</SelectItem>
                  </SelectContent>
                </Select>
              </>
            ) : (
              <>
                <Select
                  value={issueStateFilter}
                  onValueChange={(v) => setIssueStateFilter(v as "all" | "open" | "resolved")}
                >
                  <SelectTrigger className="h-8 w-32 shrink-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All states</SelectItem>
                    <SelectItem value="open">Open</SelectItem>
                    <SelectItem value="resolved">Resolved</SelectItem>
                  </SelectContent>
                </Select>

                <Select value={issueKindFilter} onValueChange={setIssueKindFilter}>
                  <SelectTrigger className="h-8 w-36 shrink-0 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All kinds</SelectItem>
                    {issuesState.status === "ready" &&
                      Array.from(new Set(issuesState.data.map((i) => i.kind)))
                        .sort()
                        .map((k) => (
                          <SelectItem key={k} value={k}>
                            {issueKindLabel(k)}
                          </SelectItem>
                        ))}
                  </SelectContent>
                </Select>

                <Select value={issueSort} onValueChange={(v) => setIssueSort(v as IssueSort)}>
                  <SelectTrigger className="h-8 w-40 shrink-0 text-xs">
                    <ArrowUpDown className="mr-1.5 size-3 shrink-0 text-muted-foreground" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest</SelectItem>
                    <SelectItem value="oldest">Oldest</SelectItem>
                    <SelectItem value="sector_asc">Sector (A–Z)</SelectItem>
                    <SelectItem value="sector_desc">Sector (Z–A)</SelectItem>
                    <SelectItem value="kind">Kind (A–Z)</SelectItem>
                    <SelectItem value="state">State (Open first)</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
          </div>
        </div>

        <TabsContent value="missions" className="mt-0 flex flex-col gap-3">
          <DataSurface state={missionsState}>
            {(rawMissions) => {
              const filtered =
                sectorFilter === "all"
                  ? rawMissions
                  : rawMissions.filter((m) => String(m.sector_id) === sectorFilter);
              const missions = [...filtered].sort((a, b) => {
                switch (missionSort) {
                  case "oldest":
                    return a.created_at - b.created_at || a.id - b.id;
                  case "sector_asc":
                    return (
                      sectorLabel(a.sector_id).localeCompare(sectorLabel(b.sector_id)) ||
                      b.created_at - a.created_at
                    );
                  case "sector_desc":
                    return (
                      sectorLabel(b.sector_id).localeCompare(sectorLabel(a.sector_id)) ||
                      b.created_at - a.created_at
                    );
                  case "state":
                    return (
                      (MISSION_STATE_RANK[a.state] ?? 9) - (MISSION_STATE_RANK[b.state] ?? 9) ||
                      b.created_at - a.created_at
                    );
                  case "newest":
                  default:
                    return b.created_at - a.created_at || b.id - a.id;
                }
              });

              return (
                <>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {missions.length} {missions.length === 1 ? "mission" : "missions"}
                  </div>

                  {missions.length === 0 ? (
                    <div className="rounded-xl border border-dashed py-12 text-center text-muted-foreground">
                      <Activity className="mx-auto mb-3 h-8 w-8 opacity-40" />
                      <p className="text-sm">No missions match the selected filters</p>
                    </div>
                  ) : (
                    <div className="divide-y overflow-hidden rounded-xl border bg-card">
                      {missions.map((mission) => {
                        const outcome = missionOutcome(mission.state, missionDetailById.get(mission.id));
                        return (
                          <Link
                            key={mission.id}
                            href={`/missions/${mission.id}`}
                            className="group flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-muted/40"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-medium tabular-nums">Mission #{mission.id}</div>
                              <div className="text-xs text-muted-foreground">
                                {sectorLabel(mission.sector_id)} ·{" "}
                                {new Date(mission.created_at).toLocaleDateString()} at{" "}
                                {new Date(mission.created_at).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <Badge variant="outline" className={outcome.className}>
                                {outcome.label}
                              </Badge>
                              <ChevronRight className="size-4 text-muted-foreground/40 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            }}
          </DataSurface>
        </TabsContent>

        <TabsContent value="issues" className="mt-0 flex flex-col gap-3">
          <DataSurface state={issuesState}>
            {(allIssues) => {
              const filtered = allIssues.filter((i) => {
                if (sectorFilter !== "all" && String(i.sector_id) !== sectorFilter) return false;
                if (issueKindFilter !== "all" && i.kind !== issueKindFilter) return false;
                return true;
              });
              const issues = [...filtered].sort((a, b) => {
                switch (issueSort) {
                  case "oldest":
                    return a.opened_at - b.opened_at || a.id - b.id;
                  case "sector_asc":
                    return (
                      sectorLabel(a.sector_id).localeCompare(sectorLabel(b.sector_id)) ||
                      b.opened_at - a.opened_at
                    );
                  case "sector_desc":
                    return (
                      sectorLabel(b.sector_id).localeCompare(sectorLabel(a.sector_id)) ||
                      b.opened_at - a.opened_at
                    );
                  case "kind":
                    return a.kind.localeCompare(b.kind) || b.opened_at - a.opened_at;
                  case "state":
                    return (
                      (a.state === "open" ? 0 : 1) - (b.state === "open" ? 0 : 1) ||
                      b.opened_at - a.opened_at
                    );
                  case "newest":
                  default:
                    return b.opened_at - a.opened_at || b.id - a.id;
                }
              });
              const now = Date.now();

              return (
                <>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {issues.length} {issues.length === 1 ? "issue" : "issues"}
                  </div>

                  {issues.length === 0 ? (
                    <div className="rounded-xl border border-dashed py-12 text-center text-muted-foreground">
                      <CheckCircle2 className="mx-auto mb-3 h-8 w-8 opacity-40" />
                      <p className="text-sm">No compliance issues match the selected filters</p>
                    </div>
                  ) : (
                    <div className="divide-y overflow-hidden rounded-xl border bg-card">
                      {issues.map((issue) => {
                        const hours = (now - issue.opened_at) / 3_600_000;
                        const overdue = issue.state === "open" && hours >= 1;
                        return (
                          <Link
                            key={issue.id}
                            href={`/issues/${issue.id}`}
                            className="group flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-muted/40"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium text-foreground">
                                {issueTitle(issue)}
                              </div>
                              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                                <span className="tabular-nums">#{issue.id}</span>
                                {" · "}
                                {sectorLabel(issue.sector_id)}
                                {issue.mission_id != null ? ` · Mission #${issue.mission_id}` : ""}
                                {" · "}
                                {new Date(issue.opened_at).toLocaleDateString()}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <Badge
                                variant={issue.state === "open" ? "outline" : "secondary"}
                                className={
                                  issue.state === "open"
                                    ? hours >= 24
                                      ? "gap-1.5 border-red-500/40 bg-red-500/10 text-red-500 text-xs tabular-nums"
                                      : overdue
                                        ? "gap-1.5 border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs tabular-nums"
                                        : "gap-1.5 text-xs tabular-nums"
                                    : "text-xs"
                                }
                              >
                                {issue.state === "open" && (
                                  <AlertTriangle className="size-3 shrink-0" />
                                )}
                                {issue.state === "open"
                                  ? hours >= 1
                                    ? `Open · ${Math.floor(hours)}h`
                                    : "Open"
                                  : "Resolved"}
                              </Badge>
                              <ChevronRight className="size-4 text-muted-foreground/40 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            }}
          </DataSurface>
        </TabsContent>
      </Tabs>
    </div>
  );
}
