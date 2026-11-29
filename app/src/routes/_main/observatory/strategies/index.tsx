import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Plus } from "lucide-react";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useOrbs, useSectorKills } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { useTemplates } from "@/api/hooks/use-templates";
import { useTrades } from "@/api/hooks/use-trades";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { DataSurface } from "@/components/molecules/data-surface";
import { SectionLabel } from "@/components/organisms/orb-performance-card";
import { StrategyList } from "@/components/organisms/strategy-list";
import { buildStrategyCatalog } from "@/strategies/strategy-metrics";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/observatory/strategies/")({
  component: StrategiesListPage,
});

function StrategiesListPage() {
  const [viewFilter, setViewFilter] = useState<"active" | "stopped">("active");
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;

  const activeSector = sectors?.find((s) => s.id === activeSectorId) ?? sectors?.[0];
  const sectorId = activeSectorId || activeSector?.id;

  const templatesState = useTemplates(sectorId);
  const deploymentsState = useDeployments(sectorId);
  const orbsState = useOrbs(sectorId);
  const tradesState = useTrades(sectorId);
  const killsState = useSectorKills(sectorId);

  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];
  const orbs = orbsState.status === "ready" ? orbsState.data : [];
  const trades = tradesState.status === "ready" ? tradesState.data : [];
  const kills = killsState.status === "ready" ? killsState.data : [];

  if (!sectorId) {
    return (
      <div
        className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10"
        data-testid="strategies-list-page"
      >
        <p className="text-sm text-muted-foreground">Choose a sector first.</p>
      </div>
    );
  }

  return (
    <div
      className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-8"
      data-testid="strategies-list-page"
    >
      {/* Editorial Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-outfit text-3xl font-semibold tracking-tight text-balance">
            Strategies
          </h1>
          <p className="text-sm text-muted-foreground text-pretty">
            Automated trading strategies with venue-resting protection.
          </p>
        </div>
        <Link
          to="/observatory/strategies/new"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-92 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        >
          <Plus className="size-4" /> New Strategy
        </Link>
      </header>

      <DataSurface state={templatesState}>
        {(templates) => {
          const catalog = buildStrategyCatalog(templates, deployments, orbs, trades);
          const activeCount = catalog.running.length + catalog.library.length;
          const hasStopped = catalog.stopped.length > 0;
          const activeTab = hasStopped && viewFilter === "stopped" ? "stopped" : "active";

          return (
            <section className="space-y-6">
              {/* Only render filter bar when historical stopped deployments exist */}
              {hasStopped ? (
                <Tabs
                  value={activeTab}
                  onValueChange={(next) => setViewFilter(next as "active" | "stopped")}
                >
                  <TabsList className="w-fit">
                    <TabsTrigger value="active">
                      Active
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {activeCount}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger value="stopped">
                      Stopped
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {catalog.stopped.length}
                      </span>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              ) : null}

              {activeTab === "stopped" ? (
                <StrategyList
                  items={catalog.stopped}
                  allOrbs={orbs}
                  kills={kills}
                  showCreateAction={false}
                  emptyTitle="No stopped deployments"
                  emptyDescription="Stopped or archived strategy deployments will appear here."
                />
              ) : catalog.running.length > 0 && catalog.library.length > 0 ? (
                <div className="space-y-8">
                  <div className="space-y-3.5">
                    <SectionLabel meta={String(catalog.running.length)}>Running</SectionLabel>
                    <StrategyList
                      items={catalog.running}
                      allOrbs={orbs}
                      kills={kills}
                    />
                  </div>
                  <div className="space-y-3.5">
                    <SectionLabel meta={String(catalog.library.length)}>Library</SectionLabel>
                    <StrategyList
                      items={catalog.library}
                      allOrbs={orbs}
                      kills={kills}
                      startIndex={catalog.running.length}
                    />
                  </div>
                </div>
              ) : (
                <StrategyList
                  items={[...catalog.running, ...catalog.library]}
                  allOrbs={orbs}
                  kills={kills}
                />
              )}
            </section>
          );
        }}
      </DataSurface>
    </div>
  );
}
