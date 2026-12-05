import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import { useState } from "react";
import { Plus } from "lucide-react";
import { OrbList } from "@/components/organisms/orb-list";
import { OrbCreateModal } from "@/components/organisms/orb-create-modal";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { useOrbs, useCreateOrb, useSectorKills } from "@/api/hooks/use-orbs";
import { useDeployments } from "@/api/hooks/use-deployments";
import { useTrades } from "@/api/hooks/use-trades";
import { DataSurface } from "@/components/molecules/data-surface";
import { useSectorStore } from "@/stores/sector-store";
import { useSectors } from "@/api/hooks/use-sectors";
import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import { summarizeSectorOrbs } from "@/orbs/orb-metrics";
import type { CreateOrbDto } from "@/types/orb";

export const Route = createFileRoute("/_main/observatory/orbs/")({
  component: OrbsPage,
});

function OrbsPage() {
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [viewFilter, setViewFilter] = useState<"active" | "archived">("active");
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;

  const activeSector = sectors?.find((s) => s.id === activeSectorId) ?? sectors?.[0];
  const sectorId = activeSectorId || activeSector?.id;

  const orbsState = useOrbs(sectorId);
  const deploymentsState = useDeployments(sectorId);
  const tradesState = useTrades(sectorId);
  const killsState = useSectorKills(sectorId);
  const registry = useThreadRegistry();
  const { mutate: createOrb, isPending: isCreating } = useCreateOrb();

  const deployments = deploymentsState.status === "ready" ? deploymentsState.data : [];
  const trades = tradesState.status === "ready" ? tradesState.data : [];
  const kills = killsState.status === "ready" ? killsState.data : [];

  const navigate = useNavigate();
  const handleCreateOrb = (data: CreateOrbDto) => {
    createOrb(data, {
      onSuccess: ({ orb }) => {
        setIsCreateModalOpen(false);
        // Creating an orb opens it: its thread's pane asks for whatever it needs to connect.
        void navigate({ to: "/observatory/orbs/$orbId", params: { orbId: String(orb.id) } });
      },
    });
  };

  if (!sectorId) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10" data-testid="orbs-page">
        <p className="text-sm text-muted-foreground">Choose a sector first.</p>
      </div>
    );
  }

  return (
    <div className={PAGE_CONTAINER} data-testid="orbs-page">
      <PageHeader
        title="Orbs"
        subtitle="Connected trading accounts and wallets that hold your funds."
        action={
        <button
          type="button"
          onClick={() => setIsCreateModalOpen(true)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-92 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        >
          <Plus className="size-4" /> New Orb
        </button>
        }
      />

      <DataSurface state={orbsState} loading={<OrbList orbs={[]} allOrbs={[]} isLoading />}>
        {(allOrbs) => {
          const summary = summarizeSectorOrbs(allOrbs, trades, deployments);
          const activeOrbs = allOrbs.filter((o) => o.state !== "archived");
          const archivedOrbs = allOrbs.filter((o) => o.state === "archived");
          const visibleOrbs =
            summary.archivedOrbsCount > 0 && viewFilter === "archived"
              ? archivedOrbs
              : activeOrbs;

          return (
            <section className="space-y-5">
              {/* Only render filter bar when archived orbs exist */}
              {summary.archivedOrbsCount > 0 ? (
                <Tabs
                  value={viewFilter}
                  onValueChange={(next) => setViewFilter(next as "active" | "archived")}
                >
                  <TabsList className="w-fit">
                    <TabsTrigger value="active">
                      Active
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {summary.activeOrbsCount}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger value="archived">
                      Archived
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {summary.archivedOrbsCount}
                      </span>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              ) : null}

              <OrbList
                orbs={visibleOrbs}
                allOrbs={allOrbs}
                sectorMode={activeSector?.mode}
                releases={registry.data}
                trades={trades}
                deployments={deployments}
                kills={kills}
                onCreateNew={viewFilter === "active" ? () => setIsCreateModalOpen(true) : undefined}
                isLoading={false}
                emptyLabel={viewFilter === "archived" ? "No archived orbs" : "No orbs yet"}
              />
            </section>
          );
        }}
      </DataSurface>

      <OrbCreateModal
        open={isCreateModalOpen}
        onOpenChange={setIsCreateModalOpen}
        onSubmit={handleCreateOrb}
        sectorId={sectorId}
        sectorMode={activeSector?.mode}
        isCreating={isCreating}
      />
    </div>
  );
}
