import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import type { SectorKill } from "@/api/hooks/use-orbs";
import { StrategyCard, type StrategyCardItem } from "@/components/molecules/strategy-card";
import type { Orb } from "@/types/orb";

interface StrategyListProps {
  items: StrategyCardItem[];
  allOrbs?: Orb[];
  kills?: SectorKill[];
  isLoading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  showCreateAction?: boolean;
  startIndex?: number;
}

function StrategyList({
  items,
  allOrbs,
  kills,
  isLoading,
  emptyTitle,
  emptyDescription,
  showCreateAction = true,
  startIndex = 0,
}: StrategyListProps) {
  if (isLoading) {
    return (
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-[212px] animate-pulse rounded-2xl bg-card/60 ring-1 ring-border/60"
          />
        ))}
      </div>
    );
  }

  if (!items || items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-card/40 px-6 py-16 text-center">
        <h3 className="font-outfit text-lg font-semibold tracking-tight text-foreground">
          {emptyTitle ?? "No strategies yet"}
        </h3>
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground text-pretty">
          {emptyDescription ??
            "Build your first strategy, test it in Studio, and deploy it to an orb with venue-resting protection."}
        </p>
        {showCreateAction ? (
          <Link
            to="/observatory/strategies/new"
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08),0_6px_16px_-6px_oklch(0.64_0.17_36/0.45)] transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:opacity-92 active:scale-[0.96]"
          >
            <Plus className="size-4" /> New Strategy
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="grid gap-4 md:grid-cols-2 lg:grid-cols-3"
      data-testid="strategy-list"
    >
      {items.map((item, idx) => (
        <StrategyCard
          key={
            item.kind === "deployment"
              ? `dep-${item.deployment.id}`
              : `tpl-${item.template.template_id}-${item.template.hash}`
          }
          item={item}
          index={startIndex + idx}
          allOrbs={allOrbs}
          kills={kills}
        />
      ))}
    </div>
  );
}

export { StrategyList };
