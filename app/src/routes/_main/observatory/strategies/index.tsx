import { useMemo } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useOrbs, useSectorKills } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { useTemplates } from "@/api/hooks/use-templates";
import { useTrades } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import { StrategyList } from "@/components/organisms/strategy-list";
import { buildUnifiedStrategyList } from "@/strategies/strategy-metrics";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/observatory/strategies/")({
  component: StrategiesListPage,
});

function StrategiesListPage() {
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

  const templateList = templatesState.status === "ready" ? templatesState.data : [];
  const strategyAssetIds = useMemo(() => {
    const out: string[] = [];
    for (const d of deployments) {
      if (Array.isArray(d.assets)) out.push(...d.assets.map(String));
    }
    for (const t of templateList) {
      try {
        const parsed = typeof t.file === "string" ? JSON.parse(t.file) : t.file;
        const inputs = (parsed as { inputs?: Record<string, { default?: unknown }> } | null)?.inputs;
        if (inputs) {
          for (const inp of Object.values(inputs)) {
            if (Array.isArray(inp?.default)) out.push(...inp.default.map(String));
          }
        }
      } catch {
        // ignore
      }
    }
    return out;
  }, [deployments, templateList]);
  const orbNetworks = useMemo(() => orbs.map((o) => o.network), [orbs]);
  const assetDisplayOpts = useAssetDisplayOptions(orbNetworks, strategyAssetIds);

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
            Automated strategies for this sector.
          </p>
        </div>
        <Link
          to="/observatory/strategies/new"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-92 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        >
          <Plus className="size-4" /> New Strategy
        </Link>
      </header>

      <DataSurface
        state={templatesState}
        loading={<StrategyList items={[]} allOrbs={[]} kills={[]} existingNames={[]} isLoading />}
      >
        {(templates) => {
          const items = buildUnifiedStrategyList(
            templates,
            deployments,
            orbs,
            trades,
            kills,
            assetDisplayOpts,
          );
          const existingNames = templates.map((t) => t.name);

          return (
            <section>
              <StrategyList
                items={items}
                allOrbs={orbs}
                kills={kills}
                existingNames={existingNames}
              />
            </section>
          );
        }}
      </DataSurface>
    </div>
  );
}
