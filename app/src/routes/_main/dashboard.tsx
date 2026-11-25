import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";

import { useSectors, useSectorStream } from "@/api/hooks/use-sectors";
import type { Sector } from "@/types/sector";
import { ConfettiCelebration } from "@/components/molecules/confetti-celebration";
import { DashboardCanvas } from "@/components/organisms/dashboard-canvas";
import { useOnboardingStore } from "@/stores/onboarding-store";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/dashboard")({
  component: Page,
});

/**
 * The dashboard is 100% fluid and user-curated: an ordered list of card rails
 * the user can customize, reorder, add to, or clear. No static cards are bolted
 * outside the canvas.
 */
function Page() {
  const activeSectorId = useSectorStore((state) => state.activeSectorId);
  const sectorsState = useSectors();
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;
  const sector = sectors?.find((candidate: Sector) => candidate.id === activeSectorId);

  useSectorStream(activeSectorId);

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
