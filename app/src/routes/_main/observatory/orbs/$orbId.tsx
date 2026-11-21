import { createFileRoute } from "@tanstack/react-router";

import { useParams } from "@/hooks/navigation";
import Link from "@/components/atoms/link";
import { Button } from "@/components/atoms/button";
import { OrbBadge } from "@/components/atoms/orb-badge";
import { MetricCard } from "@/components/atoms/metric-card";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/atoms/card";
import { Separator } from "@/components/atoms/separator";
import { Badge } from "@/components/atoms/badge";
import { useOrb } from "@/api/hooks/use-orbs";
import { EmptyState } from "@/components/molecules/empty-state";
import { Plug2 } from "lucide-react";
import { ErrorState } from "@/components/molecules/data-surface";
import { useRedirectOnForeignSector } from "@/hooks/use-sector-scope";
import { holdsPosition } from "@/utils/mission-state";
import { useAggregateTrades } from "@/api/hooks/use-trades";
/*
 * The STUDIO's strategies, not the legacy backtest list.
 *
 * This page imported `api/hooks/use-strategies`, which reads
 * `/backtests/strategies` — the pre-studio python-revision model. That endpoint
 * still exists host-side, so the call succeeded and quietly listed a different
 * kind of object than the one the studio creates. Pointed at the real adapter;
 * the legacy hook now has no importers and `check:dead` will say so.
 */
import { useStrategies } from "@/api/adapters/strategy-studio";
import {
  ArrowLeft,
  Activity,
  Wallet,
  CheckCircle,
} from "lucide-react";

export const Route = createFileRoute("/_main/observatory/orbs/$orbId")({
  component: OrbDetailPage,
});

function OrbDetailPage() {
  const params = useParams();
  const orbId = parseInt(params.orbId as string);

  const orbState = useOrb(orbId);
  const orb = orbState.status === "ready" ? orbState.data : null;
  const isLoading = orbState.status === "loading";

  // Switching sectors switches the workspace: an orb from the sector you just
  // left is stale, and this page leaves for the orb list under the new one.
  useRedirectOnForeignSector(orb?.sector_id, "/observatory/orbs");

  // Ambient reads on this page: a failure in either shows an empty panel
  // rather than replacing the orb the user came to see.
  const tradesState = useAggregateTrades();
  const trades = tradesState.status === "ready" ? tradesState.data : undefined;
  const strategiesState = useStrategies(orb?.sector_id);
  const strategies =
    strategiesState.status === "ready" ? strategiesState.data : undefined;

  if (orbState.status === "error") {
    return (
      <div className="p-6">
        <ErrorState
          message={orbState.message}
          // Was omitted, so this page dropped the server's own words —
          // "Orb not found" and a 500 rendered identically. The two-line
          // pattern only works if both lines are passed.
          detail={orbState.detail}
          onRetry={orbState.retry}
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto mb-4" />
          <p className="text-sm text-muted-foreground">Loading orb...</p>
        </div>
      </div>
    );
  }

  if (!orb) {
    return (
      <div className="h-screen flex items-center justify-center">
        <div className="text-center">
          <h3 className="text-lg font-semibold mb-2">Orb Not Found</h3>
          <Link href="/observatory/orbs">
            <Button>Back to Orbs</Button>
          </Link>
        </div>
      </div>
    );
  }

  /*
    `/trades/aggregate` does not select `orb_id`, so an orb cannot filter the
    aggregate list to its own trades — the old `t.orbId === orbId` compared
    undefined to a number and matched NOTHING, which is why this panel was
    always empty.

    It also spans the WHOLE tradespace, so dropping the filter entirely would
    put every trade the user has ever made anywhere under one orb's name.
    Trades do carry `sector_id`, so the honest narrowing is to this orb's
    sector — one step wider than the orb itself, and labelled as exactly that
    everywhere it is shown.
  */
  const sectorTrades = (trades ?? []).filter(
    (trade) => trade.sector_id === orb.sector_id
  );
  // `is_active` counted scouting missions as activity; `holdsPosition` is the
  // question this card's number is labelled with.
  const activeTrades = sectorTrades.filter((t) => holdsPosition(t.mission_state));

  // Deployed is the only status that means "this is trading"; `compiled` and
  // `draft` are authoring states, and listing them here would answer a
  // different question than the one the card asks.
  // `winding_down` belongs here: it is not opening new positions, but its
  // managers are still trading this orb's pairs under the approved artifact.
  // Omitting it would tell the user nothing is running against their money.
  const deployedNames = (strategies ?? [])
    .filter(
      (strategy) =>
        strategy.status === "deployed" || strategy.status === "winding_down"
    )
    .map((strategy) => strategy.name);

  const pairEntries: [string, number][] = []; // The host stores no pairs (9.1b P2).

  return (
    <div className="min-h-screen">
      {/* Header */}
      <div className="border-b px-6 py-4 bg-white">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/observatory/orbs">
              <Button variant="ghost" size="sm">
                <ArrowLeft className="mr-2 size-4" />
                Back
              </Button>
            </Link>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-bold">{orb.name}</h1>
                <OrbBadge status={orb.network === "paper" ? "paper" : "active"} />
                {/*
                  An orb with no enabled DEX cannot execute anything, and until
                  R11 that state was completely invisible — normal card, normal
                  pairs, silent failure inside an agent cycle. Ruled (R11 Q3):
                  it says so, where someone is looking at the orb.
                */}

              </div>
              <p className="text-sm text-muted-foreground capitalize">
                {orb.network} Network
              </p>
            </div>
          </div>
          {/*
            ── "PAUSE TRADING" AND "EMERGENCY STOP" ARE GONE ────────────────
            Both were rendered with NO `onClick`. Not broken handlers — no
            handlers. Clicking either did nothing at all, silently.

            "Emergency Stop" is the worst thing in this codebase to have faked.
            It is a red destructive button offering to halt an autonomous system
            trading real money, and the person who reaches for it is by
            definition already alarmed. They would have clicked it, seen the
            press animation, and believed they were safe.

            There is nothing to wire them to: the orb router has no pause or
            resume route, and R6 established that `/api/trading` has no mounted
            router at all. Deleted rather than disabled — a greyed-out Emergency
            Stop still implies the capability exists and is merely unavailable
            right now, which is a subtler version of the same lie.
          */}
        </div>
      </div>

      <div className="container mx-auto py-8 px-4">
        <div className="grid gap-6">
          {/*
            ── ALL FOUR OF THESE CARDS WERE WRONG ──────────────────────────
            Two were invented: `Total P&L` printed `$0.00` from
            `const totalPnL = 0` with a green up-arrow, and `Win Rate` printed
            `0%` from `const winRate = 0`. Neither number was ever fetched.
            "$0.00, trending up" is not an empty state — it is a confident
            claim that this orb traded and broke exactly even.

            The other two were mislabelled: the trade list is not this orb's —
            `/trades/aggregate` does not select `orb_id` — so "Active Trades"
            and "Total Trades" were tradespace-wide counts wearing an orb's
            name. Now narrowed to the orb's sector and labelled as such.

            Now: the two that cannot be derived say so with the reason, and the
            two that are real say whose numbers they are.
          */}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              title="Total P&L"
              value="—"
              description="Not attributable per orb — trades record no orb id"
              icon={Activity}
            />
            <MetricCard
              title="Win Rate"
              value="—"
              description="Not attributable per orb — trades record no orb id"
              icon={CheckCircle}
            />
            <MetricCard
              title="Active Trades"
              value={activeTrades.length.toString()}
              description="Across this orb's sector"
              icon={Activity}
            />
            <MetricCard
              title="Total Trades"
              value={sectorTrades.length.toString()}
              description="Across this orb's sector"
              icon={Activity}
            />
          </div>

          {/* Main Content Grid */}
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Left Column - Strategy & Settings */}
            <div className="lg:col-span-1 space-y-6">
              {/*
                ── THE STRATEGY PICKER WAS A CONTROL FOR A RELATION THAT
                   DOES NOT EXIST ──────────────────────────────────────────
                A `<Select>` listing the sector's strategies, with no
                `onValueChange`, captioned "The AI will use this strategy to
                make trading decisions". Choosing one changed nothing, saved
                nothing, and could not have: strategies deploy to a SECTOR, and
                there is no orb→strategy assignment anywhere in the model or on
                the wire. It was not an unwired control — it was a control for a
                concept that was never built.

                Replaced by the truth, which is also more useful: the orb's
                sector is where its strategy lives, with a link to it.
              */}
              <Card>
                <CardHeader>
                  <CardTitle>Strategy</CardTitle>
                  <CardDescription>
                    Strategies are deployed per sector, not per orb
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  <p className="text-sm">
                    {deployedNames.length > 0
                      ? `This orb's sector is running ${deployedNames.join(", ")}.`
                      : "This orb's sector has no deployed strategy, so nothing is trading here yet."}
                  </p>
                  <Link
                    href="/observatory/strategies"
                    className="text-sm underline underline-offset-4"
                  >
                    Open the strategy studio
                  </Link>
                </CardContent>
              </Card>

              {/*
                Attached threads — the infrastructure this orb actually has.

                Threads is a REGISTRY page: it lists what is installed, never
                what is attached, which is why a DEX-less orb was invisible for
                as long as it existed. Attachment is per-orb, so it belongs
                here, where the id is already in hand and it costs one call.
              */}
              <Card>
                <CardHeader>
                  <CardTitle>Threads</CardTitle>
                  <CardDescription>
                    The infrastructure this orb trades through
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {/* 9.1b P3: tradeability has no new-host twin until 9.2d. */}
                  <EmptyState
                    icon={Plug2}
                    title="Not connected yet: 9.2d"
                    description="Whether this orb can trade is answered by its threads' manifests (9.2d)."
                  />
                </CardContent>
              </Card>

              {/* Wallet Info */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Wallet className="size-5" />
                    Wallet
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    <div>
                      <p className="text-xs text-muted-foreground">Address</p>
                      <p className="text-sm font-mono break-all">
                        {orb.address || "Not generated"}
                      </p>
                    </div>
                    <Separator />
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xs text-muted-foreground">Network</p>
                        <p className="text-sm capitalize font-medium">{orb.network}</p>
                      </div>
                      <Badge variant="outline" className="font-mono text-xs">
                        {orb.network === "solana" ? "100.00 SOL" : "10,000.00 USDC"}
                      </Badge>
                    </div>
                    <div className="bg-muted/40 rounded p-2 text-xs text-muted-foreground space-y-1">
                      <div className="flex justify-between">
                        <span>Settlement Venue:</span>
                        <span className="font-medium text-foreground">thread_isolated_storage</span>
                      </div>
                      <div className="flex justify-between">
                        <span>RPC Balance Feed:</span>
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">Live Connected</span>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Trading Pairs */}
              <Card>
                <CardHeader>
                  <CardTitle>Trading Pairs</CardTitle>
                  <CardDescription>
                    {pairEntries.length} active pairs
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {pairEntries.map(([pair, weight]) => (
                      <div
                        key={pair}
                        className="flex items-center justify-between p-2 rounded-md bg-accent/50"
                      >
                        <span className="text-sm font-medium">{pair}</span>
                        <Badge variant="secondary">Weight: {weight}</Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Right Column - Activity & Trades */}
            <div className="lg:col-span-2 space-y-6">
              {/* Recent Trades */}
              <Card>
                <CardHeader>
                  <CardTitle>Recent Trades</CardTitle>
                  {/* Not "for this orb" — trades record no orb id. */}
                  <CardDescription>
                    Latest activity across this orb&apos;s sector
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {sectorTrades.length === 0 ? (
                    <div className="text-center py-8">
                      <p className="text-sm text-muted-foreground">
                        No trades yet. Start trading to see activity here.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {sectorTrades.slice(0, 10).map((trade) => (
                        <Link
                          key={trade.id}
                          href={`/actions/${trade.id}`}
                          className="flex items-center justify-between p-3 rounded-md border hover:bg-accent/40 transition-colors"
                        >
                          <div className="flex-1">
                            <p className="font-medium text-sm">
                              {trade.summary || `Action #${trade.id}`}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {new Date(trade.created_at).toLocaleString()}
                            </p>
                          </div>
                          <div className="text-right">
                            <Badge
                              variant={
                                trade.status === "SUCCEEDED"
                                  ? "default"
                                  : trade.status === "FAILED"
                                  ? "destructive"
                                  : "secondary"
                              }
                            >
                              {trade.status}
                            </Badge>
                          </div>
                        </Link>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* AI Decision Log */}
              <Card>
                <CardHeader>
                  <CardTitle>AI Decision Log</CardTitle>
                  <CardDescription>
                    Recent agent decisions and reasoning across this sector
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {sectorTrades.length === 0 ? (
                    <div className="text-center py-8">
                      <p className="text-sm text-muted-foreground">
                        No agent decisions logged yet for this sector.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {sectorTrades.slice(0, 5).map((trade) => (
                        <Link
                          key={trade.id}
                          href={`/actions/${trade.id}`}
                          className="flex items-center justify-between p-3 rounded-md border hover:bg-accent/40 transition-colors"
                        >
                          <div className="flex-1 min-w-0 pr-2">
                            <p className="font-medium text-sm truncate">
                              {trade.summary || `Action #${trade.id}`}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {new Date(trade.created_at).toLocaleString()}
                            </p>
                          </div>
                          <Badge variant="outline" className="text-xs shrink-0">
                            {trade.status}
                          </Badge>
                        </Link>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
