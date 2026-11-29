import { createFileRoute, Link } from "@tanstack/react-router";
import { Puzzle } from "lucide-react";

import { getApiErrorDetail } from "@/api/client";
import {
  useInstallSectorThread,
  useSectorThreads,
  useUninstallSectorThread,
  type SectorThreadRow,
} from "@/api/hooks/use-thread-registry";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { ErrorState } from "@/components/molecules/data-surface";
import { EmptyState } from "@/components/molecules/empty-state";
import { PAGE_CARD, PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import { useSectorStore } from "@/stores/sector-store";
import { describeInstall } from "@/threads/install";

export const Route = createFileRoute("/_main/observatory/threads/")({
  component: ThreadsPage,
});


/**
 * Threads, per sector (ui-cleanup-11-29 M4). One row per thread NAME in the
 * active sector, split into Installed and Available; Install / Uninstall act
 * on this sector only. Release history (every hash) lives on the thread's own
 * page, read from `GET /threads`.
 */
function ThreadsPage() {
  const sectorId = useSectorStore((s) => s.activeSectorId);
  const rowsQuery = useSectorThreads(sectorId);
  const rows = rowsQuery.data ?? [];
  const installed = rows.filter((r) => r.installed);
  const available = rows.filter((r) => !r.installed);

  return (
    <div className={PAGE_CONTAINER} data-testid="threads-page">
      <PageHeader
        title="Threads"
        subtitle="Threads extend a sector — networks to trade on, venues to trade at, and the tools your agent and strategies can call. Install what this sector needs."
      />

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
      ) : (
        <>
          <Section title="Installed" rows={installed} sectorId={sectorId} empty="Nothing installed in this sector yet." />
          <Section title="Available" rows={available} sectorId={sectorId} empty="Every thread is installed here." />
        </>
      )}
    </div>
  );
}

function Section({
  title,
  rows,
  sectorId,
  empty,
}: {
  title: string;
  rows: SectorThreadRow[];
  sectorId: number;
  empty: string;
}) {
  return (
    <section className="flex flex-col gap-3" data-testid={`threads-${title.toLowerCase()}`}>
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title} · {rows.length}
      </h2>
      {rows.length === 0 ? (
        <div className={PAGE_CARD}>
          <EmptyState icon={Puzzle} title={empty} description="Threads come from the local threads/ folder." />
        </div>
      ) : (
        <ul className="grid gap-3" data-testid="thread-list">
          {rows.map((row) => (
            <ThreadRow key={row.name} row={row} sectorId={sectorId} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ThreadRow({ row, sectorId }: { row: SectorThreadRow; sectorId: number }) {
  const install = useInstallSectorThread(sectorId);
  const uninstall = useUninstallSectorThread(sectorId);
  const view = describeInstall(row.release);
  const error = install.error ?? uninstall.error;
  const usedBy = [
    ...row.used_by.orbs.map((id) => `orb #${id}`),
    ...row.used_by.deployments.map((id) => `deployment #${id}`),
  ];

  return (
    <li className={PAGE_CARD} data-testid="thread-row" data-thread-name={row.name}>
      <div className="flex flex-wrap items-center gap-2">
        <Puzzle className="size-4 shrink-0 text-muted-foreground" />
        <Link
          to="/observatory/threads/$id"
          params={{ id: row.release.hash }}
          className="text-sm font-medium hover:text-primary"
        >
          {row.name}
        </Link>
        <Badge variant="outline" className="text-[10px]">
          {row.kind}
        </Badge>
        <Badge variant="outline" className="text-[10px]">
          v{row.release.version}
        </Badge>
        <div className="ml-auto">
          {row.installed ? (
            <Button
              size="sm"
              variant="outline"
              disabled={uninstall.isPending}
              onClick={() => uninstall.mutate(row.name)}
              data-testid="thread-uninstall"
            >
              {uninstall.isPending ? "Uninstalling…" : "Uninstall"}
            </Button>
          ) : (
            <Button size="sm" disabled={install.isPending} onClick={() => install.mutate(row.name)} data-testid="thread-install">
              {install.isPending ? "Installing…" : "Install"}
            </Button>
          )}
        </div>
      </div>
      {view.things.length > 0 ? (
        <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          {view.things.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {usedBy.length > 0 ? <p className="mt-2 text-xs text-muted-foreground">Used by {usedBy.join(", ")}</p> : null}
      {error ? (
        <p className="mt-2 text-xs text-red-600" data-testid="thread-row-error">
          {getApiErrorDetail(error) ?? error.message}
        </p>
      ) : null}
    </li>
  );
}
