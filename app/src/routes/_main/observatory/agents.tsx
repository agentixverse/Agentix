import { createFileRoute } from "@tanstack/react-router";
import { Bot } from "lucide-react";

import { EmptyState } from "@/components/molecules/empty-state";

export const Route = createFileRoute("/_main/observatory/agents")({
  component: AgentsPage,
});

/**
 * The agents list (9.1b P3). The old page's population was DERIVED from
 * deployment state and live missions; both are later steps. The host serves
 * no agents yet (8.2a) — the page says so.
 */
function AgentsPage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Agents</h1>
      </header>
      <EmptyState
        icon={Bot}
        title="Not connected yet: 8.2a"
        description="The host serves no agents yet (8.2a)."
      />
    </div>
  );
}
