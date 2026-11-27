import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";

import { useSectors } from "@/api/hooks/use-sectors";
import { ConfettiCelebration } from "@/components/molecules/confetti-celebration";
import { DashboardCanvas } from "@/components/organisms/dashboard-canvas";
import { useOnboardingStore } from "@/stores/onboarding-store";
import { useSectorStore } from "@/stores/sector-store";
import type { Sector } from "@/types/sector";

export const Route = createFileRoute("/_main/dashboard")({
  component: Page,
});

function Page() {
  const activeSectorId = useSectorStore((state) => state.activeSectorId);
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;
  const sector = sectors?.find(
    (candidate: Sector) => candidate.id === activeSectorId
  );

  const takeCelebration = useOnboardingStore((state) => state.takeCelebration);
  const [celebrate, setCelebrate] = React.useState(false);

  React.useEffect(() => {
    if (takeCelebration()) setCelebrate(true);
  }, [takeCelebration]);

  return (
    <div className="@container/main flex flex-1 flex-col">
      {celebrate && <ConfettiCelebration />}
      <DashboardCanvas
        sectorId={activeSectorId}
        sectorName={sector?.name}
        sectorKind={sector?.mode === "live" ? "live" : "simulated"}
      />
    </div>
  );
}
