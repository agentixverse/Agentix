import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, Loader2, Plus, ShieldAlert } from "lucide-react";

import { getApiErrorDetail } from "@/api/client";
import { useInstallSectorThread, useSectorThreads, type SectorThreadRow } from "@/api/hooks/use-thread-registry";
import { useThreads } from "@/api/hooks/use-threads";
import { ErrorState } from "@/components/molecules/data-surface";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { useSectorStore } from "@/stores/sector-store";
import { displayName, groupByCategory, oneLine } from "@/threads/catalog";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/threads/")({
  component: ThreadsCatalog,
});

type Filter = "all" | "installed" | "available";

/**
 * The catalog (docs/reference/app/screens.mdx, "Threads"): every thread this tradespace knows, grouped by
 * category, each with its icon, name and one line, and installed in this sector with one press. A thread's
 * whole story is on its own page.
 */
function ThreadsCatalog() {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const rowsQuery = useSectorThreads(sectorId);
  const registry = useThreads();
  const [filter, setFilter] = React.useState<Filter>("all");
  const rows = rowsQuery.data ?? [];
  const waiting = registry.status === "ready" ? registry.data.filter((r) => r.state === "scanned") : [];
  const shown = rows.filter((r) => (filter === "all" ? true : filter === "installed" ? r.installed : !r.installed));
  const counts = { all: rows.length, installed: rows.filter((r) => r.installed).length, available: rows.filter((r) => !r.installed).length };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-8 py-10" data-testid="threads-page">
      <header className="flex flex-col gap-4">
        <div className="space-y-1">
          <h1 className="font-outfit text-3xl font-semibold tracking-tight text-balance">Threads</h1>
          <p className="max-w-2xl text-sm text-muted-foreground text-pretty">
            Networks to trade on and data to trade with. Install what this sector needs; a thread runs in its own sandbox and reaches
            only what it declares.
          </p>
        </div>
        <div className="flex items-center gap-1" role="tablist" aria-label="Show">
          {(["all", "installed", "available"] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                "h-8 cursor-pointer rounded-full px-3.5 text-[13px] font-medium capitalize transition-[background-color,color,scale] active:scale-[0.96]",
                filter === f ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {f} <span className="ml-0.5 text-muted-foreground tabular-nums">{counts[f]}</span>
            </button>
          ))}
        </div>
      </header>

      {waiting.length > 0 ? (
        <div className="flex flex-col gap-2" data-testid="threads-waiting">
          {waiting.map((r) => (
            <Link
              key={r.hash}
              to="/observatory/threads/$id"
              params={{ id: r.hash }}
              className="flex items-center gap-3 rounded-2xl bg-amber-500/10 px-4 py-3 text-sm ring-1 ring-inset ring-amber-500/30 transition-colors hover:bg-amber-500/15"
            >
              <ShieldAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{displayName(r)} {r.version}</span>{" "}
                <span className="text-muted-foreground">waits for your decision before it can run.</span>
              </span>
              <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300">Review</span>
            </Link>
          ))}
        </div>
      ) : null}

      {sectorId === null ? (
        <p className="text-sm text-muted-foreground">Choose a sector first.</p>
      ) : rowsQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading threads…</p>
      ) : rowsQuery.isError ? (
        <div data-testid="sector-threads-error">
          <ErrorState
            message="Could not load sector threads."
            detail={getApiErrorDetail(rowsQuery.error) ?? rowsQuery.error.message}
            onRetry={() => void rowsQuery.refetch()}
          />
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border/80 px-5 py-6 text-sm text-muted-foreground">
          {filter === "installed" ? "Nothing installed in this sector yet." : filter === "available" ? "Every thread is installed here." : "No threads yet. Threads come from the local threads/ folder."}
        </p>
      ) : (
        groupByCategory(shown).map((group) => (
          <section key={group.label} className="flex flex-col gap-2" data-testid="thread-category">
            <h2 className="font-outfit text-lg font-semibold tracking-tight">{group.label}</h2>
            <ul className="grid gap-x-10 gap-y-1 md:grid-cols-2" data-testid="thread-list">
              {group.rows.map((row) => (
                <CatalogRow key={row.name} row={row} sectorId={sectorId} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function CatalogRow({ row, sectorId }: { row: SectorThreadRow; sectorId: number }) {
  const install = useInstallSectorThread(sectorId);
  const name = displayName(row.release);
  return (
    <li className="group relative flex items-center gap-4 rounded-2xl py-3" data-testid="thread-row" data-thread-name={row.name}>
      <ThreadIcon name={row.name} label={name} icon={row.release.icon} size={44} />
      <div className="min-w-0 flex-1">
        <Link
          to="/observatory/threads/$id"
          params={{ id: row.release.hash }}
          className="block truncate text-[14px] font-medium after:absolute after:inset-0 hover:text-primary"
        >
          {name}
        </Link>
        <p className="truncate text-[13px] text-muted-foreground">{oneLine(row.release)}</p>
        {install.error ? (
          <p className="mt-1 text-xs text-destructive" role="alert">
            {getApiErrorDetail(install.error) ?? install.error.message}
          </p>
        ) : null}
      </div>
      {row.installed ? (
        <span className="relative z-10 grid size-9 shrink-0 place-items-center text-emerald-600 dark:text-emerald-400" title="Installed in this sector" aria-label="Installed in this sector">
          <Check className="size-4.5" />
        </span>
      ) : (
        <button
          type="button"
          onClick={() => install.mutate(row.name)}
          disabled={install.isPending}
          aria-label={`Install ${name} in this sector`}
          title="Install in this sector"
          className="relative z-10 grid size-9 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-[background-color,color,scale] hover:bg-accent hover:text-foreground active:scale-[0.96] disabled:opacity-50"
        >
          {install.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4.5" />}
        </button>
      )}
    </li>
  );
}
