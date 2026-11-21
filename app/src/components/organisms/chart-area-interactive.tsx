import * as React from "react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/atoms/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/atoms/toggle-group";
import { useFormat } from "@/hooks/use-format";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePortfolioHistory } from "@/api/hooks/use-portfolio";
import { usePortfolioAnalytics } from "@/api/adapters/portfolio-analytics";
import { ErrorState } from "@/components/molecules/data-surface";
import { EmptyState } from "@/components/molecules/empty-state";
import { Wallet } from "lucide-react";

const chartConfig = {
  portfolio: {
    label: "Portfolio",
    color: "var(--chart-1)",
  },
  inflation: {
    label: "Inflation Baseline",
    color: "var(--chart-2)",
  },
} satisfies ChartConfig;

export function ChartAreaInteractive({ sectorId }: { sectorId: number | null }) {
  // The axis and tooltip hardcoded "$" and a /1000 "k" suffix, so a EUR
  // preference still drew dollars and dust rounded to $0 on the tooltip.
  const fmt = useFormat();
  const isMobile = useMediaQuery("(max-width: 767px)");
  const [timeRange, setTimeRange] = React.useState<30 | 90 | 7>(30);

  React.useEffect(() => {
    if (isMobile) {
      setTimeRange(7);
    } else {
      setTimeRange(30);
    }
  }, [isMobile]);

  const historyState = usePortfolioHistory(sectorId, timeRange);
  const portfolioHistory =
    historyState.status === "ready" ? historyState.data : undefined;

  /*
    ── THE INFLATION LINE WAS INVENTING ITS OWN RATE ────────────────────────
    This read `const inflationRate = 0.068; // 6.8% annual inflation` — a
    number hardcoded in a component, drawn as a baseline against the user's
    portfolio, with no source shown.

    The analytics service publishes a real, labelled reference and the
    vs-Inflation card renders it with its provenance on the card's face
    ("constant 3.0%/yr — no live index wired"), precisely because "beat
    inflation" is the product's headline promise. So the dashboard was showing
    TWO DIFFERENT inflation figures side by side — 3.0% in the card, 6.8% in
    the chart underneath it — and only one of them could say where it came
    from.

    Now sourced from the same place the card is. If the reference is not
    available, the line is NOT DRAWN: a comparison baseline with no defensible
    rate is worse than no baseline, because the user cannot see that the
    benchmark is a guess.
  */
  const analytics = usePortfolioAnalytics(sectorId);
  const inflationRate =
    analytics.status === "ready" &&
    analytics.data.vsInflationWindows.d30.available
      ? analytics.data.vsInflationWindows.d30.value.reference.annual_pct / 100
      : null;

  const chartData = React.useMemo(() => {
    if (!portfolioHistory) return [];

    const baseValue = portfolioHistory[0]?.total_value ?? 0;
    const dailyInflationRate =
      inflationRate === null ? null : Math.pow(1 + inflationRate, 1 / 365) - 1;

    return portfolioHistory.map((snapshot, index) => ({
      date: snapshot.snapshot_date,
      portfolio: snapshot.total_value,
      inflation:
        dailyInflationRate === null
          ? null
          : baseValue * Math.pow(1 + dailyInflationRate, index),
    }));
  }, [portfolioHistory, inflationRate]);

  // 9.1b P3: history is empty until 8.1a serves /portfolio*.
  if (!portfolioHistory?.length) {
    return (
      <Card className=" @container/card">
        <CardHeader>
          <CardTitle>Portfolio Value</CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyState
            icon={Wallet}
            title="Not connected yet: 8.1a"
            description="Portfolio history is not built yet (8.1a)."
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className=" @container/card">
      <CardHeader>
        <CardTitle>Portfolio Value</CardTitle>
        {/*
          The baseline names its own assumption, the same way the vs-Inflation
          card does. A comparison line is a CLAIM about what "keeping up" means;
          drawing it unlabelled asks the user to trust a number they cannot see.
        */}
        <CardDescription>
          <span className="hidden @[540px]/card:block">
            Portfolio value over time
            {inflationRate !== null && (
              <> · baseline: constant {(inflationRate * 100).toFixed(1)}%/yr</>
            )}
          </span>
          <span className=" @[540px]/card:hidden">Value over time</span>
        </CardDescription>
        <CardAction>
          <ToggleGroup
            type="single"
            value={String(timeRange)}
            onValueChange={(value) =>
              setTimeRange((Number(value) as 90 | 30 | 7) || 30)
            }
            variant="outline"
            className="hidden *:data-[slot=toggle-group-item]:!px-4 @[767px]/card:flex"
          >
            <ToggleGroupItem value="90">Last 3 months</ToggleGroupItem>
            <ToggleGroupItem value="30">Last 30 days</ToggleGroupItem>
            <ToggleGroupItem value="7">Last 7 days</ToggleGroupItem>
          </ToggleGroup>
          <Select
            value={timeRange.toString()}
            onValueChange={(value) =>
              setTimeRange((Number(value) as 90 | 30 | 7) || 30)
            }
          >
            <SelectTrigger
              className="flex w-40 **:data-[slot=select-value]:block **:data-[slot=select-value]:truncate @[767px]/card:hidden"
              size="sm"
              aria-label="Select a value"
            >
              <SelectValue placeholder="Last 3 months" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="90" className="rounded-lg">
                Last 3 months
              </SelectItem>
              <SelectItem value="30" className="rounded-lg">
                Last 30 days
              </SelectItem>
              <SelectItem value="7" className="rounded-lg">
                Last 7 days
              </SelectItem>
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
        {/*
          A failed history read used to fall through to `chartData = []` and
          draw an empty chart — indistinguishable from a flat period. Said out
          loud instead, with a way back.
        */}
        {historyState.status === "error" && (
          <ErrorState
            message={historyState.message}
            detail={historyState.detail}
            onRetry={historyState.retry}
          />
        )}
        {historyState.status === "ready" && chartData.length === 0 && (
          <p className="text-muted-foreground py-8 text-center text-sm">
            No snapshots yet for this window — the chart fills in as the sector
            records portfolio value.
          </p>
        )}
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-[250px] w-full"
        >
          <AreaChart data={chartData}>
            <defs>
              <linearGradient id="fillPortfolio" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-portfolio)"
                  stopOpacity={0.8}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-portfolio)"
                  stopOpacity={0.1}
                />
              </linearGradient>
              <linearGradient id="fillInflation" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-inflation)"
                  stopOpacity={0.3}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-inflation)"
                  stopOpacity={0.05}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={32}
              tickFormatter={(value) => {
                const date = new Date(value);
                return date.toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                });
              }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tickFormatter={(value) => fmt.currencyCompact(Number(value))}
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  labelFormatter={(value) =>
                    new Date(String(value)).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })
                  }
                  formatter={(value, name) => [
                    fmt.currency(Number(value)),
                    name === 'portfolio' ? 'Portfolio Value' : 'Inflation Baseline'
                  ]}
                  indicator="dot"
                />
              }
            />
            <Area
              dataKey="inflation"
              type="natural"
              fill="url(#fillInflation)"
              stroke="var(--color-inflation)"
              strokeWidth={1}
              strokeDasharray="5 5"
            />
            <Area
              dataKey="portfolio"
              type="natural"
              fill="url(#fillPortfolio)"
              stroke="var(--color-portfolio)"
              strokeWidth={2}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
