import * as React from "react";
import { Badge } from "@/components/atoms/badge";
import type { SectorType } from "@/types/sector";

interface SectorBadgeProps {
  type: SectorType;
  className?: string;
}

const sectorConfig: Record<
  SectorType,
  { label: string; variant: "default" | "secondary" | "outline" | "destructive"; className: string }
> = {
  live: {
    label: "Live Trading",
    variant: "default",
    className: "bg-green-500 hover:bg-green-600 text-white border-green-600",
  },
  simulated: {
    label: "Simulated",
    variant: "secondary",
    className: "bg-blue-500 hover:bg-blue-600 text-white border-blue-600",
  },
};

function SectorBadge({ type, className }: SectorBadgeProps) {
  const config = sectorConfig[type];

  return (
    <Badge variant={config.variant} className={`${config.className} ${className || ""}`}>
      {config.label}
    </Badge>
  );
}

export { SectorBadge };
