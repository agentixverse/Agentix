import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";

import { useSectors, useSectorStream } from "@/api/hooks/use-sectors";
import { useFigures } from "@/api/hooks/use-figures";
import { SixFigures } from "@/components/organisms/six-figures";
import type { Sector } from "@/types/sector";
import { ConfettiCelebration } from "@/components/molecules/confetti-celebration";
import { DashboardCanvas } from "@/components/organisms/dashboard-canvas";
import { useOnboardingStore } from "@/stores/onboarding-store";
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/dashboard")({
  component: Page,
});

/**
 * The dashboard is now bare-by-default and user-curated: an ordered list of
 * card rails the user builds themselves. The previous fixed composition
 * (4-up metric grid + chart + trades table + controls + activity feed) is
 * superseded — those surfaces return as registry entries, placeable on any
 * rail, rather than as a layout nobody chose.
 */
function Page() {
  const activeSectorId = useSectorStore((state) => state.activeSectorId);
  // Ambient: the sector NAME is decoration on this screen, so a failed
  // sectors read leaves the name absent rather than replacing the page.
  const sectorsState = useSectors();
  // The six figures (9.2e M3): the sector's persisted numbers, each with its
  // source and the configured inflation rate (decision 36).
  const figuresState = useFigures(activeSectorId);
  const sectors = sectorsState.status === "ready" ? sectorsState.data : undefined;
  const sector = sectors?.find((candidate: Sector) => candidate.id === activeSectorId);

  // Live SSE sector tape stream for real-time dashboard updates
  useSectorStream(activeSectorId);

  /*
    ── THE CELEBRATION, AT THE FIRST MOMENT THERE IS SOMETHING TO CELEBRATE ──
    It used to live on an onboarding slide one screen BEFORE the only call that
    creates anything, so it congratulated people on a tradespace that did not
    exist and might never (R26). Parked, and now returned here: the dashboard
    is where a real, created tradespace is first seen.

    Read-and-cleared in an effect rather than during render, because taking the
    flag is a WRITE. Reading it in the render body would fire the store update
    mid-render and, under StrictMode's double invoke, consume the flag before
    anything had a chance to draw.
  */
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
      {figuresState.status === "ready" ? (
        <div className="px-4 pb-6">
          <SixFigures figures={figuresState.data as Record<string, any>} />
        </div>
      ) : null}
      {figuresState.status === "error" ? (
        <p className="px-4 pb-6 text-xs" data-testid="figures-error">
          Could not load the six figures.{figuresState.detail ? ` ${figuresState.detail}` : ""}
          <button type="button" className="ml-2 rounded border px-2 py-0.5 text-[11px]" onClick={figuresState.retry}>
            Retry
          </button>
        </p>
      ) : null}
    </div>
  );
}
