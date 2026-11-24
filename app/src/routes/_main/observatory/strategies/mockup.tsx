import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { BuilderMockup } from "@/components/builder-mockup/builder-mockup";
import type { BlockId, Mode, SourceId, Tab } from "@/components/builder-mockup/data";
import type { BuilderSearch } from "@/components/builder-mockup/state";

const MODES = ["build", "test", "live"];
const TABS = ["details", "reads", "affects", "activity", "chat"];

export const Route = createFileRoute("/_main/observatory/strategies/mockup")({
  // Every view has an address: ?mode=live&block=stop&tab=reads, so the agent can point you at it.
  validateSearch: (s: Record<string, unknown>): BuilderSearch => ({
    mode: MODES.includes(String(s.mode)) ? (s.mode as Mode) : undefined,
    block: typeof s.block === "string" ? (s.block as BlockId) : undefined,
    source: typeof s.source === "string" ? (s.source as SourceId) : undefined,
    mission: s.mission != null && !Number.isNaN(Number(s.mission)) ? Number(s.mission) : undefined,
    tab: TABS.includes(String(s.tab)) ? (s.tab as Tab) : undefined,
    dev: s.dev === true || s.dev === "true" ? true : undefined,
  }),
  component: MockupPage,
});

function MockupPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <BuilderMockup
      nav={{
        search,
        go: (next) => void navigate({ search: (prev: BuilderSearch) => ({ ...prev, ...next }), replace: true }),
      }}
    />
  );
}
