import { createFileRoute } from "@tanstack/react-router";
import { FileText } from "lucide-react";

import { EmptyState } from "@/components/molecules/empty-state";

export const Route = createFileRoute("/_main/observatory/strategies/$strategyId")({
  component: StrategyStudioPage,
});

/**
 * The studio route (9.1b P3). `GET /strategies/:id` has no twin (10.1c).
 */
function StrategyStudioPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Strategy</h1>
      </header>
      <EmptyState
        icon={FileText}
        title="Not connected yet: 10.1c"
        description="Strategies are built in 10.1c; nothing is served yet."
      />
    </div>
  );
}
