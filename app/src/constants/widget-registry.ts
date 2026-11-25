/**
 * The widget registry.
 *
 * One table. Every card type the dashboard can place is registered here with
 * its name, category, size token and component. Every registered widget is
 * live-wired to real host endpoints — zero placeholders or dead stubs.
 */

import {
  ActiveTradesWidget,
  DeployedCapitalWidget,
  DrawdownCardWidget,
  OpenRiskCardWidget,
  PerPairCardWidget,
  PortfolioValueWidget,
  TradesTableWidget,
  VsInflationCardWidget,
  WinRateCardWidget,
} from "@/components/organisms/dashboard-widgets";
import { DeploymentCardsWidget } from "@/components/organisms/deployment-cards";
import type { WidgetCategory, WidgetDefinition } from "@/types/dashboard";

export const WIDGET_REGISTRY: readonly WidgetDefinition[] = [
  {
    id: "native.deployments",
    name: "Deployed Strategies",
    description: "Active Composer strategy deployments in this sector.",
    category: "native",
    size: "lg",
    component: DeploymentCardsWidget,
    requiresOrb: false,
  },
  {
    id: "native.portfolio-value",
    name: "Portfolio Value",
    description: "Current sector value and connected orb count.",
    category: "native",
    size: "sm",
    component: PortfolioValueWidget,
    requiresOrb: false,
  },
  {
    id: "native.active-trades",
    name: "Active Missions",
    description: "Open and exploring missions for this sector.",
    category: "native",
    size: "sm",
    component: ActiveTradesWidget,
    requiresOrb: false,
  },
  {
    id: "native.trades-table",
    name: "Recent Missions",
    description: "Latest missions in this sector, clickable to their journal.",
    category: "native",
    size: "lg",
    component: TradesTableWidget,
    requiresOrb: false,
  },
  {
    id: "native.vs-inflation-flagship",
    name: "vs. Inflation",
    description: "Portfolio return compared against the inflation benchmark.",
    category: "native",
    size: "md",
    component: VsInflationCardWidget,
    requiresOrb: false,
  },
  {
    id: "native.win-rate",
    name: "Win Rate",
    description: "Wins over decided trades in this sector.",
    category: "native",
    size: "sm",
    component: WinRateCardWidget,
    requiresOrb: false,
  },
  {
    id: "native.drawdown",
    name: "Max Drawdown",
    description: "Deepest peak-to-trough drop recorded.",
    category: "native",
    size: "sm",
    component: DrawdownCardWidget,
    requiresOrb: false,
  },
  {
    id: "native.per-pair",
    name: "Per Pair",
    description: "Settled P&L breakdown by asset pair.",
    category: "native",
    size: "md",
    component: PerPairCardWidget,
    requiresOrb: false,
  },
  {
    id: "native.open-risk",
    name: "Open Risk",
    description: "Capital at risk to resting stop-loss orders.",
    category: "native",
    size: "sm",
    component: OpenRiskCardWidget,
    requiresOrb: false,
  },
  {
    id: "native.deployed-capital",
    name: "Deployed Capital",
    description: "Capital currently allocated to open positions.",
    category: "native",
    size: "sm",
    component: DeployedCapitalWidget,
    requiresOrb: false,
  },
] as const;

/** The widget ids seeded by "Add starter cards" and fresh default layouts. */
export const STARTER_WIDGET_IDS = [
  "native.deployments",
  "native.portfolio-value",
  "native.active-trades",
] as const;

const BY_ID = new Map(WIDGET_REGISTRY.map((w) => [w.id, w]));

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
