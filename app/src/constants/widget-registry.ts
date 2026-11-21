/**
 * The widget registry.
 *
 * One table. Every card type the dashboard can place is registered here with
 * its name, category, size token and component. A persisted layout stores
 * only `widgetId` strings; rendering is a lookup against this table.
 *
 * Two consequences worth stating, because they are the reason the registry
 * exists rather than a switch statement in the canvas:
 *
 *  1. Adding a card type is a single entry here — no canvas edit, no rail
 *     edit, no store edit. The canvas never learns any widget's name.
 *  2. A layout persisted with a widget that no longer exists cannot crash the
 *     canvas: `getWidget` returns `undefined` and the canvas renders a
 *     "no longer available" tombstone. Unknown ids are a normal state, not an
 *     error, which is what makes the `thread` category safe to persist before
 *     thread UIs ship.
 */

import {
  DrawdownWidget,
  OpenRiskWidget,
  SectorPnlWidget,
  PerPairWidget,
  VsInflationFlagshipWidget,
  WinRateWidget,
} from "@/components/organisms/analytics-widgets";
import {
  ActiveTradesWidget,
  PerformanceChartWidget,
  PortfolioValueWidget,
  ThreadWidgetPlaceholder,
  TotalPnlWidget,
  TradesTableWidget,
} from "@/components/organisms/dashboard-widgets";
import { DeploymentCardsWidget } from "@/components/organisms/deployment-cards";
import type { WidgetCategory, WidgetDefinition } from "@/types/dashboard";

export const WIDGET_REGISTRY: readonly WidgetDefinition[] = [
  {
    id: "native.portfolio-value",
    name: "Total Portfolio Value",
    description: "Current value of the sector's portfolio, with period change.",
    category: "native",
    size: "sm",
    component: PortfolioValueWidget,
    requiresOrb: true,
  },
  {
    id: "native.active-trades",
    name: "Active Trades",
    description: "Open positions and win rate for the selected sector.",
    category: "native",
    size: "sm",
    component: ActiveTradesWidget,
    requiresOrb: true,
  },
  {
    id: "native.total-pnl",
    name: "Total P&L",
    description: "Overall profitability across the sector.",
    category: "native",
    size: "sm",
    component: TotalPnlWidget,
    requiresOrb: true,
  },
  {
    id: "native.performance-chart",
    description: "Portfolio value over 7 / 30 / 90 days.",
    name: "Performance Chart",
    category: "native",
    size: "lg",
    component: PerformanceChartWidget,
    requiresOrb: true,
  },
  {
    id: "native.trades-table",
    name: "Recent Trades",
    description: "The sector's trade log, sortable and filterable.",
    category: "native",
    size: "lg",
    component: TradesTableWidget,
    requiresOrb: true,
  },
  {
    id: "native.vs-inflation-flagship",
    name: "vs Inflation (flagship)",
    description:
      "The headline promise, with the working shown: portfolio return, the inflation figure, and the reference it assumes.",
    category: "native",
    size: "md",
    component: VsInflationFlagshipWidget,
    requiresOrb: true,
  },
  {
    id: "native.win-rate",
    name: "Win Rate",
    description:
      "Wins over decided trades — with the denominator, because a rate over three trades means nothing.",
    category: "native",
    size: "sm",
    component: WinRateWidget,
    requiresOrb: true,
  },
  {
    id: "native.drawdown",
    name: "Max Drawdown",
    description: "Peak-to-trough on the equity curve, over 7 and 30 days.",
    category: "native",
    size: "sm",
    component: DrawdownWidget,
    requiresOrb: true,
  },
  {
    id: "native.per-pair",
    name: "Per Pair",
    description: "Which pair is doing this to you: trades, open positions, realized P&L.",
    category: "native",
    size: "lg",
    component: PerPairWidget,
    requiresOrb: true,
  },
  {
    id: "native.deployments",
    name: "Deployed strategies",
    description:
      "What is actually trading in this sector: live status, whether the folder has drifted from the artifact, and the phase-1 caveat.",
    category: "native",
    size: "lg",
    component: DeploymentCardsWidget,
    // Deployment is a sector fact, not an orb one — a strategy trades without
    // the dashboard needing to know which orb routed it.
    requiresOrb: false,
  },
  {
    id: "native.sector-pnl",
    name: "Realized P&L (sector)",
    description:
      "Every window the host measures for this sector, computed from fills. Per-orb attribution is not derivable yet and says so.",
    category: "native",
    size: "md",
    component: SectorPnlWidget,
    requiresOrb: true,
  },
  {
    id: "native.open-risk",
    name: "Open Risk",
    description: "Total risk across open positions.",
    category: "native",
    size: "sm",
    component: OpenRiskWidget,
    requiresOrb: true,
  },
  {
    id: "thread.placeholder",
    name: "Thread Widget (reserved)",
    description:
      "Placeholder slot proving the thread category end-to-end. Installed threads will contribute real UIs here.",
    category: "thread",
    size: "md",
    component: ThreadWidgetPlaceholder,
  },
] as const;

/** The widget ids seeded by "Add starter cards". Order is the rail order. */
export const STARTER_WIDGET_IDS = [
  "native.portfolio-value",
  "native.vs-inflation-flagship",
  "native.active-trades",
  "native.total-pnl",
] as const;

const BY_ID = new Map(WIDGET_REGISTRY.map((w) => [w.id, w]));

/** `undefined` for unknown ids — see the tombstone note above. */
export function getWidget(id: string): WidgetDefinition | undefined {
  return BY_ID.get(id);
}

export function getWidgetsByCategory(
  category: WidgetCategory
): WidgetDefinition[] {
  return WIDGET_REGISTRY.filter((w) => w.category === category);
}

export const WIDGET_CATEGORY_LABEL: Record<WidgetCategory, string> = {
  native: "Built-in",
  thread: "From threads",
};
