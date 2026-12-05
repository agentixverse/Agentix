import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";

import { useAllIssues } from "@/api/hooks/use-issues";
import { useOrb, useOrbs } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { useMissions } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import { PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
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

type HistorySearch = {
  tab?: HistoryTab;
  sector?: number;
  orb?: number;
  state?: string;
  range?: string;
  sort?: string;
};

function parsePositiveInt(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export const Route = createFileRoute("/_main/history")({
  validateSearch: (search: Record<string, unknown>): HistorySearch => {
    const tab: HistoryTab | undefined =
      search.tab === "issues" ? "issues" : search.tab === "missions" ? "missions" : undefined;
    const sector = parsePositiveInt(search.sector);
    const orb = parsePositiveInt(search.orb);
    const state = typeof search.state === "string" && search.state ? search.state : undefined;
    const range = typeof search.range === "string" && search.range ? search.range : undefined;
    const sort = typeof search.sort === "string" && search.sort ? search.sort : undefined;
    return { tab, sector, orb, state, range, sort };
  },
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
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const activeTab: HistoryTab = search.tab ?? "missions";

  const updateSearch = (patch: Partial<HistorySearch>) => {
    void navigate({
      search: (prev) => {
        const next: HistorySearch = { ...prev, ...patch };
        if (next.tab === "missions") delete next.tab;
        if (!next.sector) delete next.sector;
        if (!next.orb) delete next.orb;
        if (!next.state || next.state === "all") delete next.state;
        if (!next.range || next.range === "all") delete next.range;
        if (!next.sort || next.sort === "newest") delete next.sort;
        return next;
      },
      replace: true,
    });
  };

  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : [];
  const sectorNameById = useMemo(
    () => new Map(sectors.map((s) => [s.id, s.name])),
    [sectors],
  );
  const sectorLabel = (id: number) => sectorNameById.get(id) ?? `Sector #${id}`;

  // If navigated with ?orb=N without ?sector=, look up the orb so we can resolve its name & sector.
  const urlOrbState = useOrb(search.orb ?? 0);
  const resolvedSectorId =
    search.sector ?? (urlOrbState.status === "ready" ? urlOrbState.data.sector_id : undefined);
  const sectorOrbsState = useOrbs(resolvedSectorId);
  const sectorOrbs = sectorOrbsState.status === "ready" ? sectorOrbsState.data : [];
  const orbNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const o of sectorOrbs) map.set(o.id, o.name);
    if (urlOrbState.status === "ready") map.set(urlOrbState.data.id, urlOrbState.data.name);
    return map;
  }, [sectorOrbs, urlOrbState]);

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

  // URL-synced filters
  const sectorFilter = resolvedSectorId !== undefined ? String(resolvedSectorId) : "all";
  const orbFilter = search.orb !== undefined ? String(search.orb) : "all";

  // Missions tab state
  const statusFilter = activeTab === "missions" && search.state ? search.state : "all";
  const dateRange =
    search.range && DATE_OPTIONS.some((o) => o.value === search.range) ? search.range : "all";
  const missionSort: MissionSort =
    activeTab === "missions" &&
    (search.sort === "oldest" ||
      search.sort === "sector_asc" ||
      search.sort === "sector_desc" ||
      search.sort === "state")
      ? search.sort
      : "newest";
  const days = DATE_OPTIONS.find((o) => o.value === dateRange)?.days;
  const from = days === undefined ? undefined : Date.now() - days * DAY;
  const state = statusFilter === "all" ? undefined : (statusFilter as MissionState);
  const missionsState = useMissions({ state, from });

  // Issues tab state
  const issueStateFilter: "all" | "open" | "resolved" =
    activeTab === "issues" && (search.state === "open" || search.state === "resolved")
      ? search.state
      : "all";
  const [issueKindFilter, setIssueKindFilter] = useState<string>("all");
  const issueSort: IssueSort =
    activeTab === "issues" &&
    (search.sort === "oldest" ||
      search.sort === "sector_asc" ||
      search.sort === "sector_desc" ||
      search.sort === "kind" ||
      search.sort === "state")
      ? search.sort
      : "newest";
  const issuesState = useAllIssues(issueStateFilter === "all" ? undefined : issueStateFilter);

  const handleTabChange = (next: string) => {
    const tab: HistoryTab = next === "issues" ? "issues" : "missions";
    updateSearch({ tab, state: undefined, sort: undefined });
  };

  return (
    <div className={PAGE_CONTAINER}>
      <PageHeader
        title="History"
        subtitle="Past missions and issues across your sectors."
      />

      <Tabs value={activeTab} onValueChange={handleTabChange} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList className="w-fit">
            <TabsTrigger value="missions">Missions</TabsTrigger>
            <TabsTrigger value="issues">Issues</TabsTrigger>
          </TabsList>

          <div className="flex min-h-8 flex-wrap items-center gap-2">
            {/* Shared Sector filter — always rendered with fixed width to prevent CLS */}
            <Select
              value={sectorFilter}
              onValueChange={(v) =>
                updateSearch({
                  sector: v === "all" ? undefined : Number(v),
                  orb: undefined,
                })
              }
              disabled={sectors.length === 0}
            >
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

            {/* Orb filter — shown when a sector or orb is selected */}
            {resolvedSectorId !== undefined || search.orb !== undefined ? (
              <Select
                value={orbFilter}
                onValueChange={(v) =>
                  updateSearch({ orb: v === "all" ? undefined : Number(v) })
                }
              >
                <SelectTrigger className="h-8 w-36 shrink-0 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All orbs</SelectItem>
                  {sectorOrbs.map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.name}
                    </SelectItem>
                  ))}
                  {search.orb !== undefined && !sectorOrbs.some((o) => o.id === search.orb) ? (
                    <SelectItem value={String(search.orb)}>
                      {orbNameById.get(search.orb) ?? `Orb #${search.orb}`}
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            ) : null}

            {activeTab === "missions" ? (
              <>
                <Select
                  value={statusFilter}
                  onValueChange={(v) => updateSearch({ state: v === "all" ? undefined : v })}
                >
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

                <Select
                  value={dateRange}
                  onValueChange={(v) => updateSearch({ range: v === "all" ? undefined : v })}
                >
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

                <Select
                  value={missionSort}
                  onValueChange={(v) => updateSearch({ sort: v === "newest" ? undefined : v })}
                >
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
                  onValueChange={(v) => updateSearch({ state: v === "all" ? undefined : v })}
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

                <Select
                  value={issueSort}
                  onValueChange={(v) => updateSearch({ sort: v === "newest" ? undefined : v })}
                >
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
              const filtered = rawMissions.filter((m) => {
                if (sectorFilter !== "all" && String(m.sector_id) !== sectorFilter) return false;
                if (orbFilter !== "all" && String(m.orb_id) !== orbFilter) return false;
                return true;
              });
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
                if (orbFilter !== "all" && String(i.orb_id ?? "") !== orbFilter) return false;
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
