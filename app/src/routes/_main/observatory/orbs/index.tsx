import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { OrbList } from "@/components/organisms/orb-list";
import { OrbCreateModal } from "@/components/organisms/orb-create-modal";
import { useOrbs, useCreateOrb, useDeleteOrb } from "@/api/hooks/use-orbs";
import { DataSurface } from "@/components/molecules/data-surface";
import { useSectorStore } from "@/stores/sector-store";
import { useSectors } from "@/api/hooks/use-sectors";
import type { CreateOrbDto } from "@/types/orb";

export const Route = createFileRoute("/_main/observatory/orbs/")({
  component: OrbsPage,
});

function OrbsPage() {
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const { activeSectorId } = useSectorStore();
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;

  // Use first sector if no active sector is set
  const activeSector = sectors?.find((s) => s.id === activeSectorId) ?? sectors?.[0];
  const sectorId = activeSectorId || activeSector?.id;

  const orbsState = useOrbs(sectorId);
  const { mutate: createOrb, isPending: isCreating } = useCreateOrb();
  const { mutate: deleteOrb } = useDeleteOrb();

  const handleCreateOrb = (
    data: CreateOrbDto & { starting?: Array<{ asset: string; amount: string; decimals: number }> },
  ) => {
    createOrb(data, {
      onSuccess: () => {
        setIsCreateModalOpen(false);
      },
    });
  };

  const handleDeleteOrb = (orbId: number) => {
    if (confirm("Are you sure you want to delete this orb?")) {
      deleteOrb(orbId);
    }
  };

  if (!sectorId) {
    return (
      <div className="container mx-auto py-8 px-4">
        <div className="flex flex-col items-center justify-center p-12 border-2 border-dashed rounded-lg">
          <h3 className="text-lg font-semibold mb-2">No Sector Selected</h3>
          <p className="text-muted-foreground mb-4 text-center max-w-sm">
            Please create a sector first before creating orbs.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto py-8 px-4">
      <DataSurface state={orbsState}>
        {(orbs) => (
          <OrbList
            orbs={orbs}
            onCreateNew={() => setIsCreateModalOpen(true)}
            onDelete={handleDeleteOrb}
            isLoading={false}
          />
        )}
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
