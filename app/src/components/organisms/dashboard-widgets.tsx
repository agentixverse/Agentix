import { Wallet } from "lucide-react";
import * as React from "react";

import { EmptyState } from "@/components/molecules/empty-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/atoms/card";
import type { WidgetProps } from "@/types/dashboard";

/**
 * The native widget residents (9.1b P3).
 *
 * The old widgets projected `/portfolio/*` analytics; those figures do not
 * exist on the new host yet (the map: "not built (8.1a, build-plan.md:553)").
 * Each widget now renders the empty state that names the step. The four old
 * money cards (Total Portfolio Value, Active Trades, Realized P&L, the
 * performance chart, the trades table) rewire in 8.1a; the `ThreadWidgetPlaceholder`
 * (thread custom-widgets) has no twin at all (9.2d "Thread custom-widgets" in
 * the old html.js IIFE).
 */

function NotConnectedWidget() {
  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle className="text-sm">Not connected yet: 8.1a</CardTitle>
      </CardHeader>
      <CardContent className="flex h-full flex-col items-center justify-center">
        <EmptyState
          icon={Wallet}
          title="Not connected yet: 8.1a"
          description="Money views are not built yet (8.1a); the old widgets' figures come from /portfolio*, which the new host does not serve."
        />
      </CardContent>
    </Card>
  );
}

export function PortfolioValueWidget(_: WidgetProps) {
  return <NotConnectedWidget />;
}

export function ActiveTradesWidget(_: WidgetProps) {
  return <NotConnectedWidget />;
}

export function TotalPnlWidget(_: WidgetProps) {
  return <NotConnectedWidget />;
}

export function PerformanceChartWidget(_: WidgetProps) {
  return <NotConnectedWidget />;
}

export function TradesTableWidget(_: WidgetProps) {
  return <NotConnectedWidget />;
}

export function ThreadWidgetPlaceholder(_: WidgetProps) {
  return <NotConnectedWidget />;
}
