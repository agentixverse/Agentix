import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Ban, Check, ChevronDown, Plus, Search, ShieldAlert } from "lucide-react";

import { getApiErrorDetail } from "@/api/client";
import { useSectorThreads, type SectorThreadRow } from "@/api/hooks/use-thread-registry";
import { useThreads } from "@/api/hooks/use-threads";
import { Skeleton } from "@/components/atoms/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { ErrorState } from "@/components/molecules/data-surface";
import { PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import { InstallThreadDialog } from "@/components/threads/install-thread-dialog";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { useSectorStore } from "@/stores/sector-store";
import { displayName, groupByCategory, latestWaitingReleases, matches, oneLine } from "@/threads/catalog";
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
  const [query, setQuery] = React.useState("");
  // Category toggles: all open by default.
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const rows = rowsQuery.data ?? [];
  const waiting = registry.status === "ready" ? latestWaitingReleases(registry.data) : [];
  const shown = rows
    .filter((r) => (filter === "all" ? true : filter === "installed" ? r.installed : !r.installed))
    .filter((r) => matches(r.release, query));
  const counts = { all: rows.length, installed: rows.filter((r) => r.installed).length, available: rows.filter((r) => !r.installed).length };

  return (
    <div className={PAGE_CONTAINER} data-testid="threads-page">
      <PageHeader
        title="Threads"
        subtitle="Networks to trade on and data to trade with. Install what this sector needs; a thread runs in its own sandbox and reaches only what it declares."
      />

      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={filter} onValueChange={(v) => setFilter(v === "installed" || v === "available" ? v : "all")}>
          <TabsList className="w-fit">
            {(["all", "installed", "available"] as const).map((f) => (
              <TabsTrigger key={f} value={f} className="capitalize">
                {f}
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{counts[f]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <label className="relative block w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search threads"
            aria-label="Search threads"
            className="h-9 w-full rounded-lg bg-muted/60 pr-2.5 pl-8 text-[13px] ring-1 ring-transparent ring-inset outline-none transition-[box-shadow,background-color] placeholder:text-muted-foreground/70 focus:bg-background focus:ring-ring/60"
          />
        </label>
      </div>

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
        <div className="space-y-6" data-testid="threads-catalog-skeleton">
          {Array.from({ length: 2 }).map((_, catIdx) => (
            <section key={catIdx} className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Skeleton className="size-4 rounded-sm" />
                <Skeleton className="h-4 w-28" />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {Array.from({ length: 4 }).map((__, rowIdx) => (
                  <div
                    key={rowIdx}
                    className="flex items-center gap-3.5 rounded-2xl border border-border/60 bg-card/50 p-3.5"
                  >
                    <Skeleton className="size-11 shrink-0 rounded-xl" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <Skeleton className="h-4 w-28" />
                      <Skeleton className="h-3.5 w-44" />
                    </div>
                    <Skeleton className="size-7 shrink-0 rounded-full" />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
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
          {query ? "No thread matches." : filter === "installed" ? "Nothing installed in this sector yet." : filter === "available" ? "Every thread is installed here." : "No threads yet. Threads come from the local threads/ folder."}
        </p>
      ) : (
        groupByCategory(shown).map((group) => {
          const open = !collapsed[group.label];
          return (
            <section key={group.label} className="flex flex-col gap-2" data-testid="thread-category">
              <h2 className="flex w-full">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setCollapsed((prev) => ({ ...prev, [group.label]: !prev[group.label] }))}
                  className="flex w-full items-center gap-2 text-left"
                >
                  <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} />
                  <span className="font-outfit text-lg font-semibold tracking-tight">{group.label}</span>
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">{group.rows.length}</span>
                </button>
              </h2>
              {open ? (
                <ul className="grid gap-x-10 gap-y-1 md:grid-cols-2" data-testid="thread-list">
                  {group.rows.map((row) => (
                    <CatalogRow key={row.name} row={row} sectorId={sectorId} />
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })
      )}
    </div>
  );
}

function CatalogRow({ row, sectorId }: { row: SectorThreadRow; sectorId: number }) {
  const [open, setOpen] = React.useState(false);
  const name = displayName(row.release);
  const blocked = row.incompatible_reason !== null;
  return (
    <li className="group relative flex items-center gap-4 rounded-2xl py-3" data-testid="thread-row" data-thread-name={row.name} data-blocked={blocked ? "true" : "false"}>
      <ThreadIcon name={row.name} label={name} icon={row.release.icon} size={44} className={cn(blocked && "opacity-70")} />
      <div className="min-w-0 flex-1">
        <Link
          to="/observatory/threads/$id"
          params={{ id: row.release.hash }}
          className="block truncate text-[14px] font-medium after:absolute after:inset-0 hover:text-primary"
        >
          {name}
        </Link>
        <p className="truncate text-[13px] text-muted-foreground">{blocked ? row.incompatible_reason : oneLine(row.release)}</p>
      </div>
      {row.installed ? (
        <span className="relative z-10 grid size-9 shrink-0 place-items-center text-emerald-600 dark:text-emerald-400" title="Installed in this sector" aria-label="Installed in this sector">
          <Check className="size-4.5" />
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={blocked ? `Why ${name} can't be installed here` : `Install ${name} in this sector`}
          title={blocked ? (row.incompatible_reason ?? undefined) : "Install in this sector"}
          className={cn(
            "relative z-10 grid size-9 shrink-0 cursor-pointer place-items-center rounded-full transition-[background-color,color,scale] active:scale-[0.96]",
            blocked ? "text-muted-foreground/50 hover:bg-muted hover:text-muted-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {blocked ? <Ban className="size-4" /> : <Plus className="size-4.5" />}
        </button>
      )}
      <InstallThreadDialog open={open} onOpenChange={setOpen} release={row.release} sectorId={sectorId} />
    </li>
  );
}
