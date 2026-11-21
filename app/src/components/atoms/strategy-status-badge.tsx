import * as React from "react";
import { Badge } from "@/components/atoms/badge";
import type { StrategyStatus } from "@/types/backtest";
import type { DeploymentStatus } from "@/types/strategy-compile";

export type AnyStrategyStatus = StrategyStatus | DeploymentStatus;

interface StrategyStatusBadgeProps {
  status: AnyStrategyStatus;
  className?: string;
}

const statusConfig: Record<
  AnyStrategyStatus,
  { label: string; className: string }
> = {
  draft: {
    label: "Draft",
    className: "bg-muted text-muted-foreground",
  },
  compiled: {
    label: "Compiled",
    className: "bg-blue-500/10 text-blue-600 border-blue-500/30",
  },
  deployed: {
    label: "Deployed",
    className: "bg-green-500/10 text-green-600 border-green-500/30",
  },
  winding_down: {
    label: "Winding down",
    className: "bg-amber-500/10 text-amber-600 border-amber-500/30",
  },
  archived: {
    label: "Archived",
    className: "bg-muted text-muted-foreground border-dashed",
  },
  idle: {
    label: "Idle",
    className: "bg-muted text-muted-foreground",
  },
  queued: {
    label: "Queued",
    className: "bg-amber-500/10 text-amber-600 border-amber-500/30",
  },
  running: {
    label: "Running",
    className: "bg-blue-500/10 text-blue-600 border-blue-500/30 animate-pulse",
  },
  completed: {
    label: "Completed",
    className: "bg-green-500/10 text-green-600 border-green-500/30",
  },
  failed: {
    label: "Failed",
    className: "bg-destructive/10 text-destructive border-destructive/30",
  },
};

function StrategyStatusBadge({ status, className }: StrategyStatusBadgeProps) {
  const config = statusConfig[status] ?? {
    label: String(status),
    className: "bg-muted text-muted-foreground",
  };

  return (
    <Badge variant="outline" className={`${config.className} ${className || ""}`}>
      {config.label}
    </Badge>
  );
}

export { StrategyStatusBadge };
