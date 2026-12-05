import { Link, createFileRoute } from "@tanstack/react-router";
import { Bot, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import {
  useResolvedIssues,
  useSectorDayCloses,
  useSectorPolicy,
  useUpdateSectorPolicy,
} from "@/api/hooks/use-issues";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useSectorMissions } from "@/api/hooks/use-orbs";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import { Skeleton } from "@/components/atoms/skeleton";
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import { collapseIssueRuns } from "@/controls/issue-runs";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/observatory/agents")({
  component: AgentsPage,
});

const DEFAULT_MODEL_CALLS = 200;
const PAST_PAGE = 10;

/**
 * The agents list (9.1b P3). The old page's population was DERIVED from
 * deployment state and live missions; both are later steps. The host serves
 * no agents yet (8.2a) — the page says so.
 *
 * 9.2c puts the compliance-officer card here: one budget per ROLE — 200 calls
 * a day per sector, counted from the journal when it runs, editable through
 * PUT /sectors/:id/policy. The default comes from the host's own constant and
 * lives there; the display below is the policy's value, or 200 when unset.
 */
function AgentsPage() {
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const policyState = useSectorPolicy(activeSectorId);
  const policy = policyState.status === "ready" ? policyState.data : null;
  const saved = typeof policy?.model_calls_per_day === "number" ? policy.model_calls_per_day : DEFAULT_MODEL_CALLS;
  const [calls, setCalls] = useState(String(saved));
  const update = useUpdateSectorPolicy();
  const [error, setError] = useState<string | null>(null);
  const resolvedState = useResolvedIssues(activeSectorId);
  const closesState = useSectorDayCloses(activeSectorId);
  const deploymentsState = useDeployments(activeSectorId ?? undefined);
  const missionsState = useSectorMissions(activeSectorId ?? undefined);
  const [pastShown, setPastShown] = useState(PAST_PAGE);

  useEffect(() => {
    if (policyState.status === "ready") setCalls(String(saved));
  }, [policyState.status, saved]);

  if (activeSectorId === null) {
    return (
      <div className={PAGE_CONTAINER}>
        <p className="text-sm text-muted-foreground">Choose a sector first.</p>
      </div>
    );
  }

  return (
    <div className={PAGE_CONTAINER}>
      <PageHeader
        title="Agents"
        subtitle="The roles that work this sector — scout, manager and compliance officer — and their record."
      />
      <section data-testid="compliance-officer-card">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="size-4" />
          Compliance officer
        </h2>
        {policyState.status === "loading" ? (
          <Skeleton className="h-24" />
        ) : policyState.status === "error" ? (
          <Card>
            <CardContent className="p-4 text-sm text-red-600">
              {policyState.message} {policyState.detail ?? ""}
              <Button size="sm" variant="outline" className="ml-3" onClick={policyState.retry}>
                Retry
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className={PAGE_CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="max-w-prose text-sm text-muted-foreground">
                One model per role — the compliance officer reads the room without anyone watching.
              </p>
              <Badge variant="secondary">on duty</Badge>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <label className="text-sm" htmlFor="model-calls-per-day">
                Model calls per day (this role, this sector)
              </label>
              <Input
                id="model-calls-per-day"
                value={calls}
                onChange={(e) => setCalls(e.target.value)}
                inputMode="numeric"
                className="h-8 w-28 text-sm"
                data-testid="model-calls-per-day"
              />
              <Button
                size="sm"
                disabled={update.isPending || !/^\d+$/.test(calls.trim()) || Number(calls.trim()) === saved}
                data-testid="save-model-calls"
                onClick={() => {
                  setError(null);
                  update.mutate(
                    {
                      sectorId: activeSectorId ?? 0,
                      // setPolicy replaces the sector policy: merge onto what
                      // the host serves so other levers stay put.
                      policy: { ...(policy ?? {}), model_calls_per_day: Number(calls.trim()) },
                    },
                    { onError: (e) => setError(e instanceof Error ? e.message : "The save failed.") },
                  );
                }}
              >
                {update.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Each of the three roles — scout, manager, compliance officer — is counted
              on its own against this number, once a day. The spend is metered in calls
              per role, 200 a day each by default, the same default the host caps by
              itself.
            </p>
            {error && <p className="mt-2 text-xs text-red-600" data-testid="model-calls-error">{error}</p>}
          </div>
        )}
      </section>

      {/* Past issues and reviews, and the daily closes: the officer's
          record. A resolved issue stays here after leaving the pinned top. */}
      <section data-testid="past-issues">
        <h2 className="mb-3 text-sm font-semibold">Past issues and reviews</h2>
        {resolvedState.status === "loading" ? (
          <div className={`${PAGE_CARD} space-y-2.5`} data-testid="past-issues-skeleton">
            <Skeleton className="h-4 w-full max-w-md" />
            <Skeleton className="h-4 w-full max-w-sm" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : resolvedState.status === "error" ? (
          <p className="text-sm text-red-600">{resolvedState.message}</p>
        ) : resolvedState.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing resolved yet.</p>
        ) : (
          (() => {
            const runs = collapseIssueRuns(resolvedState.data);
            return (
              <div className={PAGE_CARD}>
                <ul className="divide-y divide-border/60">
                  {runs.slice(0, pastShown).map((run) => {
                    const head = run.issues[0]!;
                    const last = run.issues[run.issues.length - 1]!;
                    return (
                      <li key={run.key}>
                        <Link
                          to="/issues/$id"
                          params={{ id: String(head.id) }}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm transition-colors hover:text-primary"
                          data-testid="past-issue-row"
                        >
                          <Badge variant="outline" className="font-mono text-[11px]">
                            {run.kind}
                            {run.issues.length > 1 ? ` × ${run.issues.length}` : ""}
                          </Badge>
                          <span className="min-w-0 flex-1 truncate">
                            #{head.id}
                            {run.issues.length > 1 ? `–#${last.id}` : ""} {head.summary}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {head.orb_id !== null ? `orb #${head.orb_id} · ` : ""}
                            {new Date(head.closed_at ?? head.opened_at).toLocaleDateString()}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                {runs.length > pastShown ? (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => setPastShown((n) => n + PAST_PAGE)}>
                    Show more ({runs.length - pastShown})
                  </Button>
                ) : null}
              </div>
            );
          })()
        )}
      </section>

      <section data-testid="daily-closes">
        <h2 className="mb-3 text-sm font-semibold">Daily closes</h2>
        {closesState.status === "loading" ? (
          <div className="space-y-2" data-testid="daily-closes-skeleton">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-4 w-40" />
          </div>
        ) : closesState.status === "error" ? (
          <p className="text-sm text-red-600">{closesState.message}</p>
        ) : closesState.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No day closed yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {closesState.data.map((c) => (
              <li key={c.seq} className="text-sm">
                {new Date(c.at).toLocaleDateString()}
                <span className="ml-2 text-xs text-muted-foreground">close #{c.seq}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section data-testid="active-deployments-agents">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <Bot className="size-4" />
          Deployments & Mission Scouts
        </h2>
        <div className={`${PAGE_CARD} space-y-3 text-sm`}>
            {deploymentsState.status === "ready" ? (
              deploymentsState.data.length === 0 ? (
                <p className="text-muted-foreground">No deployments in this sector yet.</p>
              ) : (
                <ul className="space-y-1">
                  {deploymentsState.data.map((d) => (
                    <li key={d.id} className="flex items-center justify-between">
                      <span>Deployment #{d.id} · orb #{d.orb_id} ({d.interval})</span>
                      <Badge variant="outline">{d.state}</Badge>
                    </li>
                  ))}
                </ul>
              )
            ) : deploymentsState.status === "error" ? (
              <p className="text-red-600">
                {deploymentsState.message} {deploymentsState.detail ?? ""}
                <Button size="sm" variant="outline" className="ml-3" onClick={deploymentsState.retry}>
                  Retry
                </Button>
              </p>
            ) : (
              <div className="space-y-2" data-testid="deployments-skeleton">
                <Skeleton className="h-4 w-56" />
                <Skeleton className="h-4 w-48" />
              </div>
            )}
            {missionsState.status === "ready" && missionsState.data.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {missionsState.data.length} mission{missionsState.data.length === 1 ? "" : "s"} in this sector.
              </p>
            ) : null}
        </div>
      </section>
    </div>
  );
}
