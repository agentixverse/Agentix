import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle, Layers, Plus, Rocket, Sparkles, UploadCloud } from "lucide-react";

import { useDeployments } from "@/api/hooks/use-deployments";
import { useOrbs } from "@/api/hooks/use-orbs";
import { useSectors } from "@/api/hooks/use-sectors";
import { useTemplates } from "@/api/hooks/use-templates";
import { parseStrategyDoc, primaryTradeConnection, walkStrategyTree } from "@/components/strategy-builder/types";
import { useSectorStore } from "@/stores/sector-store";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/strategies/")({
  component: StrategiesListPage,
});

function StrategiesListPage() {
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : [];
  const sectorId = activeSectorId ?? sectors[0]?.id;

  const templatesState = useTemplates(sectorId);
  const deploymentsState = useDeployments(sectorId);
  const orbsState = useOrbs(sectorId);

  const templates = templatesState.status === "ready" ? templatesState.data : [];
  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];
  const orbs = orbsState.status === "ready" ? orbsState.data : [];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6" data-testid="strategies-list-page">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Observatory</div>
          <h1 className="font-outfit text-2xl font-semibold tracking-tight">Strategies</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Build, test in Studio, and deploy spot strategies with guaranteed resting venue stops.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/observatory/strategies/new"
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
          >
            <Plus className="size-4" /> New Strategy
          </Link>
        </div>
      </div>

      {templatesState.status === "error" ? (
        <div className="flex items-center gap-2 rounded-2xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
          <AlertTriangle className="size-4 shrink-0" />
          {templatesState.message}
        </div>
      ) : null}

      {/* Active Deployments */}
      {deployments.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Deployments ({deployments.length})</h2>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {deployments.map((d) => {
              const orb = orbs.find((o) => o.id === d.orb_id);
              const depName = d.file ? parseStrategyDoc(d.file)?.name : undefined;
              const targetTemplate =
                templates.find((t) => (d.upgrade?.hash && t.hash === d.upgrade.hash) || (depName && t.name === depName)) ??
                templates[0];
              return (
                <Link
                  key={d.id}
                  to="/observatory/strategies/$id"
                  params={{ id: String(targetTemplate?.template_id ?? d.version_id) }}
                  search={{ mode: "live", deployment: d.id }}
                  className="group flex flex-col justify-between rounded-2xl border bg-card p-4 transition-[border-color,box-shadow] duration-150 hover:border-primary/50 hover:shadow-md"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-outfit text-base font-semibold">
                      <Rocket className="size-4 text-primary" /> Deployment #{d.id}
                    </span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                        d.state === "deployed"
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : d.state === "paused"
                            ? "bg-amber-500/12 text-amber-600 dark:text-amber-300"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {d.state}
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-muted-foreground">
                    Orb: <b className="text-foreground">{orb?.name ?? `#${d.orb_id}`}</b> · Interval <b className="text-foreground">{d.interval}</b> · Version{" "}
                    <b className="text-foreground">v{d.version_id}</b>
                  </div>
                  {d.upgrade ? (
                    <div className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary">
                      <UploadCloud className="size-3.5" /> Upgrade available: v{d.upgrade.version}
                    </div>
                  ) : null}
                </Link>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Strategy Templates */}
      <section className="space-y-3">
        <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Strategy Templates ({templates.length})</h2>
        {templatesState.status === "loading" ? (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-2xl border bg-muted/40" />
            ))}
          </div>
        ) : templates.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed bg-card/50 p-10 text-center">
            <Sparkles className="size-6 text-primary" />
            <div className="mt-2 font-outfit text-base font-semibold">No strategy templates yet</div>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              Create your first spot strategy in the visual builder, verify it against the composer WASM surface, test it in Studio, and deploy it to an orb.
            </p>
            <Link
              to="/observatory/strategies/new"
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              <Plus className="size-3.5" /> Create starter strategy
            </Link>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => {
              const parsed = parseStrategyDoc(t.file, t.name);
              const trade = primaryTradeConnection(parsed);
              const nodeCount = walkStrategyTree(parsed.tree).length;
              return (
                <Link
                  key={`${t.template_id}-${t.hash}`}
                  to="/observatory/strategies/$id"
                  params={{ id: String(t.template_id) }}
                  className="group flex flex-col justify-between rounded-2xl border bg-card p-4 transition-[border-color,box-shadow] duration-150 hover:border-primary/50 hover:shadow-md"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-outfit text-base font-semibold">{t.name}</span>
                      <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground">#{t.template_id}</span>
                    </div>
                    {parsed.directions ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{parsed.directions}</p> : null}
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t pt-2.5 text-[11.5px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="size-3.5" /> {nodeCount} nodes
                    </span>
                    <span className="font-mono text-[11px]">{trade ? `${trade.thread} · ${trade.mode}` : "no venue"}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
