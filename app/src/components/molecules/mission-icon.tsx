import { CircleMinus, Map, TrendingDown, TrendingUp } from "lucide-react";

import type { MissionState } from "@/api/types";
import { cn } from "@/utils";

/**
 * Three icons.
 *
 *     TrendingUp     won      — closed, realized > 0
 *     TrendingDown   lost     — closed, realized < 0
 *     Map            working  — anything else
 *
 * `Map` is the operator's chart glyph — the one the sidebar action rows have
 * always used. I deleted the import while consolidating and then guessed at
 * replacements (`LineChart`, `Activity`, `Clock`, a dashed circle, a dash),
 * none of which were his. Read the diff, not the memory.
 *
 * Decided by the SIGN OF REALIZED, never by `status`. R20 pointed these at
 * `status` while repairing a genuinely dead switch, and status is how the
 * agent's cycle ended, not how the money went: a losing round trip completes
 * normally and reads SUCCEEDED, so every loss drew a green up-arrow.
 *
 * An arrow is never faked. A closed mission with no grade yet — all of them
 * until per-mission `realized` lands — draws the chart, not a guess.
 */
export function MissionIcon({
  missionState,
  realized,
  className,
}: {
  missionState: MissionState | undefined;
  /** Realized P&L. `undefined` until A's relay; `null` = venue did not grade. */
  realized?: number | null;
  className?: string;
}) {
  const size = cn("h-4 w-4", className);

  if (missionState === "closed") {
    if (typeof realized === "number" && realized > 0) {
      return (
        <TrendingUp
          className={cn(size, "text-emerald-500")}
          aria-label="Won"
          data-mission-icon="up"
        />
      );
    }
    if (typeof realized === "number" && realized < 0) {
      return (
        <TrendingDown
          className={cn(size, "text-red-500")}
          aria-label="Lost"
          data-mission-icon="down"
        />
      );
    }
    return (
      <CircleMinus
        className={cn(size, "text-muted-foreground/60")}
        aria-label="Closed"
        data-mission-icon="closed"
      />
    );
  }

  return <Map className={size} aria-label="Working" data-mission-icon="working" />;
}
