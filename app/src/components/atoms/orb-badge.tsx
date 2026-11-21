import * as React from "react";
import { Badge } from "@/components/atoms/badge";
import { Circle } from "lucide-react";
import { cn } from "@/utils";

/**
 * The statuses an orb can actually be in.
 *
 * ── WHY THIS IS TWO AND NOT FOUR ──────────────────────────────────────────
 * It was `active | paused | paper | error`. Nothing has ever produced `paused`
 * or `error`:
 *
 *  - `paused` is an orphan of the Pause/Resume buttons deleted in R10 — they
 *    were gated on a state the wire does not have, and there is still no pause
 *    route on the orb router.
 *  - `error` has never had a producer at all.
 *
 * `Orb` carries no status field, so the two remaining values are DERIVED from
 * `chain` — a paper orb is genuinely a paper orb. Narrowed rather than left
 * broad: an unproducible variant is inventory, and a union that admits states
 * the system cannot reach invites a branch that can never run (this file had
 * two). Widening again is one line the day a real status exists.
 */
type OrbStatus = "active" | "paper";

interface OrbBadgeProps {
  status: OrbStatus;
  className?: string;
}

const statusConfig = {
  active: {
    label: "Active",
    variant: "default" as const,
    className: "bg-green-500 text-white border-green-600",
  },
  paper: {
    label: "Paper Trading",
    variant: "outline" as const,
    className: "bg-blue-50 text-blue-700 border-blue-300",
  },
};

function OrbBadge({ status, className }: OrbBadgeProps) {
  const config = statusConfig[status];

  return (
    <Badge variant={config.variant} className={cn(config.className, className)}>
      <Circle className="size-2 fill-current" />
      {config.label}
    </Badge>
  );
}

export { OrbBadge };
export type { OrbStatus };
