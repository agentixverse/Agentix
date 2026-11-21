import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { FileText, Plus } from "lucide-react";

import { useTemplates } from "@/api/hooks/use-templates";
import { EmptyState } from "@/components/molecules/empty-state";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/observatory/strategies/")({
  component: StrategiesPage,
});

/**
 * The strategies list (9.2e M1): one entry per distinct strategy file across
 * deployments, the current sector's files first. Templates belong to the
 * tradespace (docs/concepts/strategies.mdx), so the toggle for all just
 * widens the same ordered list to every sector.
 */
function StrategiesPage() {
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const state = useTemplates(activeSectorId ?? undefined);
  const [all, setAll] = React.useState(false);

  const entries =
    state.status === "ready"
      ? state.data.filter((e) => all || (activeSectorId != null && e.sectors.includes(activeSectorId)))
      : [];

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6 flex items-center gap-3">
        <h1 className="text-xl font-semibold">Strategies</h1>
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="strategies-show-all" />
          Show all sectors
        </label>
        <Link
          to="/observatory/strategies/new"
          className="flex items-center gap-1 rounded border px-2 py-1 text-sm"
          data-testid="strategies-new"
        >
          <Plus className="size-4" /> New strategy
        </Link>
      </header>

      {state.status === "loading" ? (
        <p className="text-muted-foreground text-sm" data-testid="strategies-loading">
          Loading…
        </p>
      ) : state.status === "error" ? (
        <div className="flex flex-col gap-1" data-testid="strategies-error">
          <p className="text-sm font-medium">{state.message}</p>
          {state.detail ? <p className="text-muted-foreground text-xs">{state.detail}</p> : null}
          <button type="button" className="mt-2 w-fit rounded border px-2 py-1 text-xs" onClick={state.retry}>
            Retry
          </button>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No strategies yet"
          description="A deployed strategy shows up here with its file. Write one first?"
        />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="strategies-list">
          {entries.map((e) => (
            <li key={e.hash}>
              <Link
                to="/observatory/strategies/$strategyId"
                params={{ strategyId: e.hash }}
                className="block w-full rounded-lg border p-3 text-left transition-colors hover:bg-accent/20"
                data-testid="strategy-row"
                data-strategy-id={e.hash}
              >
                <span className="flex items-center gap-2">
                  <FileText className="size-4 shrink-0" />
                  <span className="text-sm font-medium">{e.name || "(unnamed file)"}</span>
                  <span className="ml-auto font-mono text-[11px] text-muted-foreground">#{e.hash.slice(0, 8)}</span>
                </span>
                <span className="text-muted-foreground mt-1 block text-xs">
                  {e.sectors.length === 1 ? `sector ${e.sectors[0]}` : `sectors ${e.sectors.join(", ")}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
