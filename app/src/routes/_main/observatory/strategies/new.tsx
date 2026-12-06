import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { LiveStrategyBuilder } from "@/components/strategy-builder/live-builder";
import {
  PANE_PAGES,
  type BuilderMode,
  type BuilderSearch,
  type BuilderTab,
  type PanePage,
} from "@/components/strategy-builder/types";

const MODES: BuilderMode[] = ["build", "test", "live"];
const TABS: BuilderTab[] = ["details", "reads", "affects", "activity", "chat"];

export const Route = createFileRoute("/_main/observatory/strategies/new")({
  validateSearch: (s: Record<string, unknown>): BuilderSearch => ({
    mode: MODES.includes(String(s.mode) as BuilderMode) ? (s.mode as BuilderMode) : undefined,
    block: typeof s.block === "string" ? s.block : undefined,
    source: typeof s.source === "string" ? s.source : undefined,
    mission: s.mission != null && !Number.isNaN(Number(s.mission)) ? Number(s.mission) : undefined,
    tab: TABS.includes(String(s.tab) as BuilderTab) ? (s.tab as BuilderTab) : undefined,
    page: PANE_PAGES.includes(String(s.page) as PanePage) ? (s.page as PanePage) : undefined,
    deployment: s.deployment != null && !Number.isNaN(Number(s.deployment)) ? Number(s.deployment) : undefined,
  }),
  component: NewStrategyPage,
});

function NewStrategyPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <LiveStrategyBuilder
      isNew
      nav={{
        search,
        go: (next) =>
          void navigate({
            search: (prev: BuilderSearch) => ({ ...prev, ...next }),
            replace: true,
          }),
      }}
    />
  );
}
