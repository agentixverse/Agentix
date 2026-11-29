import * as React from "react";
import { Plus } from "lucide-react";
import { OrbCard } from "@/components/molecules/orb-card";
import type { Orb } from "@/types/orb";
import type { SectorKill } from "@/api/hooks/use-orbs";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { Trade } from "@/api/types";
import type { OrbBadgeReleaseLike } from "@/orbs/orb-metrics";

interface OrbListProps {
  orbs: Orb[];
  allOrbs?: Orb[];
  sectorMode?: string | null;
  releases?: OrbBadgeReleaseLike[];
  trades?: Trade[];
  deployments?: HostDeployment[];
  kills?: SectorKill[];
  onCreateNew?: () => void;
  isLoading?: boolean;
  emptyLabel?: string;
}

function OrbList({
  orbs,
  allOrbs,
  sectorMode,
  releases,
  trades,
  deployments,
  kills,
  onCreateNew,
  isLoading,
  emptyLabel,
}: OrbListProps) {
  if (isLoading) {
    return (
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-64 animate-pulse rounded-2xl bg-card/60 ring-1 ring-border/60"
          />
        ))}
      </div>
    );
  }

  if (!orbs || orbs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-card/40 px-6 py-16 text-center">
        <h3 className="font-outfit text-lg font-semibold tracking-tight text-foreground">
          {emptyLabel ?? "No orbs in this sector"}
        </h3>
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground text-pretty">
          Create your first orb to connect a trading venue or paper desk.
        </p>
        {onCreateNew ? (
          <button
            type="button"
            onClick={onCreateNew}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-90 active:scale-[0.96]"
          >
            <Plus className="size-4" /> New Orb
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" data-testid="orb-list">
      {orbs.map((orb, index) => (
        <OrbCard
          key={orb.id}
          orb={orb}
          index={index}
          allOrbs={allOrbs ?? orbs}
          sectorMode={sectorMode}
          releases={releases}
          trades={trades}
          deployments={deployments}
          kills={kills}
        />
      ))}
    </div>
  );
}

export { OrbList };
