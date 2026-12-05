import * as React from "react";
import { createFileRoute, Link, Outlet, useParams } from "@tanstack/react-router";
import { ChevronDown, Search } from "lucide-react";

import { useSectorThreads, type SectorThreadRow } from "@/api/hooks/use-thread-registry";
import { useThreads } from "@/api/hooks/use-threads";
import { Skeleton } from "@/components/atoms/skeleton";
import { ThreadIcon } from "@/components/threads/thread-icon";
import { useSectorStore } from "@/stores/sector-store";
import { displayName, latestWaitingReleases, matches, oneLine } from "@/threads/catalog";
import type { PublicRelease } from "@/threads/install";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/threads")({
  component: ThreadsLayout,
});

/**
 * The Threads screen's frame: a fixed rail of every thread on the left, the catalog or one thread's page on the
 * right (docs/reference/app/screens.mdx, "Threads"). The rail is the place you move between threads, the way
 * an editor's extensions list is: you never go back to the catalog to open the next one.
 */
function ThreadsLayout() {
  return (
    <div className="flex h-[calc(100svh-2.75rem)] min-h-0 w-full" data-testid="threads-layout">
      <ThreadsRail />
      <div className="min-w-0 flex-1 overflow-y-auto slick-scrollbar">
        <Outlet />
      </div>
    </div>
  );
}

type RailItem = { key: string; release: PublicRelease; waiting: boolean; to: string };

function ThreadsRail() {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const rowsQuery = useSectorThreads(sectorId);
  const rows = rowsQuery.data ?? [];
  const registry = useThreads();
  const all = registry.status === "ready" ? registry.data : [];
  const params = useParams({ strict: false }) as { id?: string };
  const selectedName = params.id ? all.find((r) => r.hash === params.id)?.name ?? null : null;
  const [query, setQuery] = React.useState("");
  // Section toggles: all open by default, so a section that arrives later (Needs you) opens too.
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const isOpen = (title: string) => !collapsed[title];

  // Releases that wait for you: one scanned row per thread (its latest version).
  const waiting: RailItem[] = latestWaitingReleases(all).map((r) => ({
    key: `w-${r.hash}`,
    release: r as PublicRelease,
    waiting: true,
    to: r.hash,
  }));
  // The page shows a waiting release: only its "Needs you" row is selected. Otherwise the row of its name is.
  const showingWaiting = waiting.some((w) => w.to === params.id);
  const isSelected = (i: RailItem) =>
    !!params.id && (i.waiting ? i.to === params.id : !showingWaiting && i.release.name === selectedName);
  const item = (row: SectorThreadRow): RailItem => ({
    key: row.name,
    release: row.release,
    waiting: false,
    to: row.release.hash,
  });
  const installed = rows.filter((r) => r.installed).map(item);
  const available = rows.filter((r) => !r.installed).map(item);

  const sections = [
    { title: "Needs you", items: waiting },
    { title: "Installed", items: installed },
    { title: "Available", items: available },
  ]
    .map((s) => ({
      ...s,
      items: s.items
        .filter((i) => matches(i.release, query))
        .sort((a, b) => displayName(a.release).localeCompare(displayName(b.release))),
    }))
    .filter((s) => s.items.length > 0);

  return (
    <aside
      aria-label="Threads"
      className="flex w-[300px] shrink-0 flex-col border-r border-border/60 bg-sidebar/50"
      data-testid="threads-rail"
    >
      <div className="flex flex-col gap-3 px-3 pt-4 pb-3">
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search threads"
            aria-label="Search threads"
            className="h-8 w-full rounded-lg bg-muted/60 pr-2.5 pl-8 text-[13px] ring-1 ring-transparent ring-inset outline-none transition-[box-shadow,background-color] placeholder:text-muted-foreground/70 focus:bg-background focus:ring-ring/60"
          />
        </label>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 slick-scrollbar">
        {sectorId === null ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">Choose a sector first.</p>
        ) : rowsQuery.isLoading ? (
          <div className="space-y-3 px-2 py-1" data-testid="threads-rail-skeleton">
            <Skeleton className="h-3 w-20" />
            <div className="flex flex-col gap-1.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex items-center gap-2.5 rounded-lg px-1 py-1.5">
                  <Skeleton className="size-9 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="h-3 w-36" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : sections.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">{query ? "No thread matches." : "No threads yet."}</p>
        ) : (
          sections.map((section) => {
            const open = isOpen(section.title);
            return (
              <section key={section.title} className="mt-3 first:mt-0">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setCollapsed((prev) => ({ ...prev, [section.title]: !prev[section.title] }))}
                  className="flex w-full items-center gap-1.5 px-3 pb-1.5 text-[11px] font-medium tracking-wider text-muted-foreground/80 uppercase"
                >
                  <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90")} />
                  {section.title}
                  <span className="ml-auto tabular-nums">{section.items.length}</span>
                </button>
                {open ? (
                  <ul className="flex flex-col gap-0.5">
                    {section.items.map((i) => (
                      <RailRow key={i.key} item={i} selected={isSelected(i)} />
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })
        )}
      </nav>
    </aside>
  );
}

function RailRow({ item, selected }: { item: RailItem; selected: boolean }) {
  const name = displayName(item.release);
  return (
    <li>
      <Link
        to="/observatory/threads/$id"
        params={{ id: item.to }}
        aria-current={selected ? "page" : undefined}
        data-testid="thread-rail-row"
        data-thread-name={item.release.name}
        className={cn(
          "group relative flex items-center gap-3 rounded-xl px-2.5 py-2 transition-[background-color,box-shadow] duration-150",
          selected
            ? "bg-background shadow-[0_1px_2px_rgba(0,0,0,0.06),0_0_0_1px_var(--border)] dark:bg-accent"
            : "hover:bg-accent/60",
        )}
      >
        <ThreadIcon name={item.release.name} label={name} icon={item.release.icon} size={36} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-foreground">{name}</span>
            {item.release.kind === "network" ? null : (
              <span className="shrink-0 rounded px-1 text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border">data</span>
            )}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{oneLine(item.release)}</span>
        </span>
      </Link>
    </li>
  );
}
