import * as React from "react";
import { OrbCard } from "@/components/molecules/orb-card";
import { Button } from "@/components/atoms/button";
import { Plus } from "lucide-react";
import type { Orb } from "@/types/orb";

/*
  `onPause` / `onResume` removed. No caller ever passed them, and there is no
  pause or resume route on the orb router to pass — so the props existed to
  carry an action the system cannot perform. Same family as the seven phantom
  endpoints from R6: plumbing for a feature that was never on the other end.

  `onEdit` joined them in R22, for the same reason one round later: no caller,
  no orb-update route, no designed flow. Every remaining prop here is one the
  single call site actually passes.
*/
interface OrbListProps {
  orbs: Orb[];
  onCreateNew?: () => void;
  onDelete?: (orbId: number) => void;
  isLoading?: boolean;
}

function OrbList({ orbs, onCreateNew, onDelete, isLoading }: OrbListProps) {
  if (isLoading) {
    return (
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="h-64 bg-gray-100 animate-pulse rounded-lg" />
        ))}
      </div>
    );
  }

  if (!orbs || orbs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-12 border-2 border-dashed rounded-lg">
        <h3 className="text-lg font-semibold mb-2">No orbs yet</h3>
        <p className="text-muted-foreground mb-4 text-center max-w-sm">
          Create your first orb to start trading. Orbs are multi-chain asset
          collections with specific infrastructure and strategies.
        </p>
        {onCreateNew && (
          <Button onClick={onCreateNew}>
            <Plus className="mr-2 size-4" />
            Create Orb
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-2xl font-bold">Your Orbs</h2>
          <p className="text-muted-foreground">
            {orbs.length} {orbs.length === 1 ? "orb" : "orbs"}
          </p>
        </div>
        {onCreateNew && (
          <Button onClick={onCreateNew}>
            <Plus className="mr-2 size-4" />
            New Orb
          </Button>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {orbs.map((orb) => (
          <OrbCard
            key={orb.id}
            orb={orb}
            onDelete={onDelete ? () => onDelete(orb.id) : undefined}
          />
        ))}
      </div>
    </div>
  );
}

export { OrbList };
