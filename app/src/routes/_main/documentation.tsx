import { createFileRoute } from "@tanstack/react-router";

import { Card, CardContent } from "@/components/atoms/card";
import { Separator } from "@/components/atoms/separator";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Brain,
  CheckCircle,
  ChevronRight,
  Globe,
  Info,
  Lock,
  Shield,
  Target,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";

export const Route = createFileRoute("/_main/documentation")({
  component: DocumentationPage,
});

function DocumentationPage() {
  return (
    <div className="flex flex-1 flex-col gap-12 p-4 md:p-8 max-w-5xl mx-auto">
      {/* Header */}
      <div className="text-center space-y-6 py-8">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-muted rounded-full">
          <BookOpen className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-medium text-muted-foreground">Complete Guide</span>
        </div>
        <h1 className="text-5xl font-bold text-foreground">Welcome to Agentix</h1>
        <p className="text-xl text-muted-foreground max-w-2xl mx-auto leading-relaxed">
          AI-powered autonomous crypto trading across multiple sectors. Paper trading
          today; you write the strategy, the agent runs it on a schedule.
        </p>
      </div>

      {/* What is Agentix Section */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">What is Agentix?</h2>
        </div>

        <p className="text-lg text-muted-foreground leading-relaxed">
          Agentix is an autonomous crypto trading platform that uses AI agents to trade
          on your behalf. You write a strategy in plain language; the agent reads it on
          every cycle and decides what to do. It runs unattended — which is exactly why
          the rest of this page is specific about what it does and does not enforce.
        </p>
      </section>

      <Separator />

      {/* Core Concepts Section */}
      <section className="space-y-8">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">Understanding the Basics</h2>
        </div>

        <p className="text-lg text-muted-foreground leading-relaxed">
          Agentix organizes your trading into a simple hierarchy. Think of it as your
          trading universe:
        </p>

        <div className="bg-slate-50 dark:bg-slate-900/50 p-6 rounded-lg border">
          <div className="font-mono text-sm space-y-2">
            <div className="flex items-center gap-2">
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-semibold">Tradespace</span>
              <span className="text-muted-foreground">- Your entire trading ecosystem</span>
            </div>
            <div className="flex items-center gap-2 ml-6">
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-semibold">Sectors</span>
              <span className="text-muted-foreground">
                - Different trading environments
              </span>
            </div>
            <div className="flex items-center gap-2 ml-12">
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-semibold">Orbs</span>
              <span className="text-muted-foreground">
                - Asset collections per blockchain
              </span>
            </div>
            <div className="flex items-center gap-2 ml-[72px]">
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-semibold">Pairs</span>
              <span className="text-muted-foreground">
                - Tradeable markets (e.g., ETH/USDC)
              </span>
            </div>
            <div className="flex items-center gap-2 ml-24">
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
              <span className="font-semibold">Assets</span>
              <span className="text-muted-foreground">
                - Individual tokens (ETH, USDC, etc.)
              </span>
            </div>
          </div>
        </div>

        <div className="grid md:grid-cols-2 gap-6">
          <Card className="border-2 hover:shadow-lg transition-shadow">
            <CardContent className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <Globe className="h-6 w-6 text-muted-foreground" />
                <h3 className="text-xl font-semibold">Sectors</h3>
              </div>
              <p className="text-muted-foreground mb-4">
                Isolated trading environments with their own rules and goals. Think of them
                as different trading strategies or risk levels.
              </p>
              {/*
                A green tick reads as "available". Only paper sectors can be
                created: the API enum is `live | simulated` (no experimental at
                all), and live is blocked in the UI because custody is not
                wired. Ticking all three advertised two kinds that cannot be
                made — the same list the create-sector modal shows honestly.
              */}
              <div className="space-y-2 text-sm">
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>Paper Trading</strong> - Test strategies risk-free.{" "}
                    <span className="text-muted-foreground">Available now.</span>
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <Info className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                  <span className="text-muted-foreground">
                    <strong>Live Trading</strong> - real money. Not available yet: needs
                    a custody provider.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-2 hover:shadow-lg transition-shadow">
            <CardContent className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <Wallet className="h-6 w-6 text-muted-foreground" />
                <h3 className="text-xl font-semibold">Orbs</h3>
              </div>
              <p className="text-muted-foreground mb-4">
                Asset collections on specific blockchains. Each orb has its own wallet,
                infrastructure settings, and trading pairs.
              </p>
              {/*
                Ethereum / Solana / Polygon were ticked as if installable. The
                chains on offer are whatever network threads exist in the
                registry, which today is Paper Network alone. These are the
                SHAPE of an orb, not a menu — said as such.
              */}
              <div className="space-y-2 text-sm">
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>Paper Network</strong> - simulated chain, real mechanics.{" "}
                    <span className="text-muted-foreground">Installed.</span>
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <Info className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                  <span className="text-muted-foreground">
                    Other chains arrive by installing network threads — none are
                    installed yet. See the Threads page for what you have.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-2 hover:shadow-lg transition-shadow">
            <CardContent className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <Target className="h-6 w-6 text-muted-foreground" />
                <h3 className="text-xl font-semibold">Threads</h3>
              </div>
              <p className="text-muted-foreground mb-4">
                Connectors that link your orbs to trading venues like DEXs, bridges, and
                exchanges. They enable the actual trades.
              </p>
              <div className="space-y-2 text-sm">
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>Network Threads</strong> - Live trading or paper trading
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>DEX Threads</strong> - Uniswap, SushiSwap, Jupiter
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>Bridge Threads</strong> - Cross-chain value transfer
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-2 hover:shadow-lg transition-shadow">
            <CardContent className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <Brain className="h-6 w-6 text-muted-foreground" />
                <h3 className="text-xl font-semibold">Strategies</h3>
              </div>
              <p className="text-muted-foreground mb-4">
                Trading rules and algorithms that AI agents follow. You create or select
                strategies that match your risk tolerance.
              </p>
              <div className="space-y-2 text-sm">
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>SMA Crossover</strong> - Trend-following strategy
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>RSI</strong> - Overbought/oversold detection
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <CheckCircle className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                  <span>
                    <strong>Custom</strong> - Build your own strategies
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      {/* How It Works Section */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">How AI Trading Works</h2>
        </div>

        <p className="text-lg text-muted-foreground leading-relaxed">
          Agentix uses AI agents that continuously analyze markets, identify opportunities,
          and execute trades according to your strategies and risk rules. Here's the
          workflow:
        </p>

        {/*
          Relocated from the Agents tab (R36, operator-ruled). It was rendered
          there as a permanently-disabled Switch beside a badge — doctrine
          wearing a control. A toggle that can never move is the fake-affordance
          class in its purest form: it is not even pretending to work, it is
          just occupying the space where a lever would be. Rules about how the
          product behaves belong in the documentation; the Agents tab shows the
          crew and the levers.
        */}
        <p className="text-muted-foreground leading-relaxed">
          <span className="text-foreground font-medium">
            A live deployment always has the agent present.
          </span>{" "}
          There is no agentless mode. A strategy that should let everything
          through says so in its own words, and the agent follows it —
          deterministic runs are a testing configuration, chosen per test, not
          a way to deploy.
        </p>

        <div className="grid gap-4">
          <div className="flex items-start gap-4 p-6 border-2 rounded-lg hover:border-primary transition-colors">
            <div className="bg-foreground text-background rounded-full w-8 h-8 flex items-center justify-center text-base font-bold flex-shrink-0">
              1
            </div>
            <div className="flex-1">
              <h4 className="font-semibold text-lg mb-2">Market Analysis</h4>
              <p className="text-muted-foreground">
                AI agents continuously monitor price movements, technical indicators, and
                market conditions across all your configured pairs.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-4 p-6 border-2 rounded-lg hover:border-primary transition-colors">
            <div className="bg-foreground text-background rounded-full w-8 h-8 flex items-center justify-center text-base font-bold flex-shrink-0">
              2
            </div>
            <div className="flex-1">
              <h4 className="font-semibold text-lg mb-2">Opportunity Detection</h4>
              <p className="text-muted-foreground">
                When market conditions match your strategy criteria, the AI identifies
                potential trading opportunities and evaluates risk vs. reward.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-4 p-6 border-2 rounded-lg hover:border-primary transition-colors">
            <div className="bg-foreground text-background rounded-full w-8 h-8 flex items-center justify-center text-base font-bold flex-shrink-0">
              3
            </div>
            <div className="flex-1">
              {/*
                ── WAS: "every trade is checked against your policies: position
                   limits, stop losses, sector constraints, and capital
                   preservation rules." ──────────────────────────────────────
                Not true, and it was the most dangerous sentence in the product.
                Policies were replaced by strategies and no longer gate the
                trade path at all. In phase 1 there is NO mechanical
                enforcement (ruling C2): thresholds and auto-exit blocks reach
                the agent as structured context, and nothing stops a trade that
                ignores them. A reader would reasonably size a position
                believing a safety net existed.
              */}
              <h4 className="font-semibold text-lg mb-2">Risk Evaluation</h4>
              <p className="text-muted-foreground">
                Your strategy&apos;s thresholds and exit rules are given to the agent as
                part of its instructions, and it is expected to respect them. They are
                not yet enforced mechanically — nothing blocks a trade that ignores
                them. Treat limits as guidance you have given a capable assistant, not
                as a circuit breaker.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-4 p-6 border-2 rounded-lg hover:border-primary transition-colors">
            <div className="bg-foreground text-background rounded-full w-8 h-8 flex items-center justify-center text-base font-bold flex-shrink-0">
              4
            </div>
            <div className="flex-1">
              <h4 className="font-semibold text-lg mb-2">Trade Execution</h4>
              <p className="text-muted-foreground">
                If all checks pass, the AI executes the trade through the appropriate thread
                (DEX, bridge, etc.) with optimal routing and slippage protection.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-4 p-6 border-2 rounded-lg hover:border-primary transition-colors">
            <div className="bg-foreground text-background rounded-full w-8 h-8 flex items-center justify-center text-base font-bold flex-shrink-0">
              5
            </div>
            <div className="flex-1">
              {/*
                ── THE SECOND COPY OF THE 20-SECOND CLAIM ───────────────────
                R13 fixed the "Real-Time Risk Monitoring" card further down and
                MISSED this one — same falsehood, different section, and the
                heading "Continuous Monitoring" made it worse than the original.
                Caught by the first permanent Documentation re-read, which is
                the argument for the rotation ruling in one line: a page whose
                only check is memory needs re-reading, not fixing once.

                There is no continuous monitor. `position-monitor.ts` has zero
                callers; the cycler wakes each deployed strategy on its own
                cadence and nothing runs between cycles.
              */}
              <h4 className="font-semibold text-lg mb-2">Between cycles</h4>
              <p className="text-muted-foreground">
                Nothing watches your positions between cycles. Exits are considered
                when the agent next wakes — every 15 minutes by default — so a
                position can move a long way inside one interval.
              </p>
            </div>
          </div>
        </div>
      </section>

      <Separator />

      {/* Getting Started Section */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">Getting Started</h2>
        </div>

        <p className="text-lg text-muted-foreground leading-relaxed">
          Start trading with AI in just a few steps. We recommend beginning with paper
          trading to familiarize yourself with the platform before using real funds.
        </p>

        <div className="grid md:grid-cols-2 gap-6">
          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                1
              </div>
              <h3 className="text-lg font-semibold">Create Your Account</h3>
            </div>
            {/*
              "no personal information beyond verification" implied a
              verification step. There isn't one: `POST /auth/register` takes an
              email and a password, hashes it, and returns a token in the same
              response — no confirmation email, nothing to verify. Saying
              "beyond verification" both overstated what is collected and
              invented a step users would wait for.
            */}
            <p className="text-muted-foreground">
              Sign up with an email and a password. That is all that is stored —
              no KYC, no identity documents, and no confirmation step to wait
              for.
            </p>
          </div>

          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                2
              </div>
              <h3 className="text-lg font-semibold">Choose Your Sector</h3>
            </div>
            <p className="text-muted-foreground">
              Start with a paper trading sector to test strategies without risk, or go live
              with a conservative sector.
            </p>
          </div>

          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                3
              </div>
              <h3 className="text-lg font-semibold">Create an Orb</h3>
            </div>
            {/*
              Was "on Ethereum or Solana". The chains you can pick are whatever
              network threads are installed — today that is Paper Network only.
              Naming chains the registry cannot offer sends people looking for a
              dropdown entry that is not there.
            */}
            <p className="text-muted-foreground">
              Pick a network from the threads you have installed (paper trading today)
              and choose the assets to trade. A wallet is generated for the orb
              automatically.
            </p>
          </div>

          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                4
              </div>
              <h3 className="text-lg font-semibold">Select Assets & Pairs</h3>
            </div>
            <p className="text-muted-foreground">
              Choose which tokens you want to trade and create trading pairs (e.g.,
              ETH/USDC, SOL/USDT).
            </p>
          </div>

          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                5
              </div>
              <h3 className="text-lg font-semibold">Configure Strategy</h3>
            </div>
            {/*
              Strategies belong to the SECTOR, not the orb, and they are written
              as prose plus blocks in the studio — not "risk parameters" set on
              a form. Then compiled, approved and deployed; the approval step is
              the point where you see what the compiler chose for you.
            */}
            <p className="text-muted-foreground">
              Write a strategy for the sector in the studio, then compile, approve and
              deploy it. Approval is where you see every choice the compiler made on
              your behalf.
            </p>
          </div>

          <div className="space-y-4 p-6 border-2 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-foreground text-background flex items-center justify-center font-bold">
                6
              </div>
              <h3 className="text-lg font-semibold">Fund & Launch</h3>
            </div>
            {/*
              "Deposit funds ... for live trading" describes a path that does
              not exist: live sectors cannot be created (no custody provider),
              so there is nowhere to deposit to and nothing to deposit for.
            */}
            <p className="text-muted-foreground">
              Deploying the strategy is what starts trading — the agent picks it up on
              its next cycle. Everything is paper today; funding a live sector is not
              available yet.
            </p>
          </div>
        </div>
      </section>

      <Separator />

      {/* Risk & Security Section */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">Risk Management & Security</h2>
        </div>

        <Card className="border-muted bg-muted/50">
          <CardContent className="p-6">
            <div className="flex items-start gap-3">
              <Lock className="h-6 w-6 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <h4 className="font-semibold mb-3 text-lg">Capital Protection First</h4>
                <p className="text-muted-foreground leading-relaxed">
                  Every trade is evaluated for risk before profit potential. Agentix is
                  designed to protect your capital first, seek opportunities second. We'd
                  rather miss a trade than risk significant losses.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="grid md:grid-cols-2 gap-6">
          <Card>
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Shield className="h-5 w-5 text-muted-foreground" />
                {/*
                  ── WAS: "AI agents strictly follow these policies." ─────────
                  Wrong twice. Policies do not exist — strategies replaced them
                  — and "strictly follow" is the exact inverse of the phase-1
                  ruling: the agent is INSTRUCTED by a strategy, not CONSTRAINED
                  by it. Same sentence the compile approval banner exists to
                  make unmissable, contradicted here in the place people go to
                  learn how the product works.
                */}
                <h4 className="font-semibold">Strategy-Based Instructions</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                You write the rules — position sizing, exits, thresholds — as a strategy,
                and the agent is instructed by it on every cycle. It is not yet
                constrained by it: enforcement is not built, so the strategy guides
                behaviour rather than bounding it.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Lock className="h-5 w-5 text-muted-foreground" />
                {/*
                  ── WAS: "managed by Privy. No private keys stored on our
                     servers. You maintain full custody." ────────────────────
                  Privy is not wired. Wallets come from `local-wallet.ts` —
                  dev keys generated and held locally; `privy_wallet_id` is a
                  vestigial column name, not an integration. Claiming a custody
                  model the product does not have is the worst possible thing
                  to be wrong about, because it is precisely what someone would
                  check before funding an account.
                */}
                <h4 className="font-semibold">Isolated Wallets</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Each orb gets its own wallet, so sectors and orbs never share funds.
                Today those are locally generated development wallets for paper
                trading — a real custody provider is not wired yet, which is why live
                sectors cannot be created.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <AlertTriangle className="h-5 w-5 text-muted-foreground" />
                {/*
                  ── WAS: "Every 20 seconds, all positions are checked for stop
                     loss triggers, drawdown limits, and unusual market
                     conditions." ────────────────────────────────────────────
                  There is no such watcher. `position-monitor.ts` exists and has
                  no callers — dead code. The only scheduled work is the trade
                  cycler, which wakes per strategy on its authored
                  `cycle_minutes` (15 by default). "Every 20 seconds" described
                  a system that has never run.
                */}
                <h4 className="font-semibold">How often the agent looks</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Each deployed strategy runs on its own cadence — every 15 minutes by
                default. Between cycles nothing is watching: there is no continuous
                stop-loss monitor yet, so a position can move a long way inside one
                interval.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <TrendingUp className="h-5 w-5 text-muted-foreground" />
                <h4 className="font-semibold">Adaptive Strategies</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                AI adjusts strategy parameters based on market conditions: tighter stops in
                volatility, larger positions in stable trends.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      {/* Key Features Section */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <h2 className="text-3xl font-bold">Platform Features</h2>
        </div>

        <div className="grid md:grid-cols-3 gap-6">
          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Globe className="h-6 w-6 text-muted-foreground" />
                {/*
                  FOURTH copy of the chains claim, found by grepping "Solana"
                  rather than by re-reading the page — the two earlier fixes
                  (the ticked orb list, the getting-started step) left this one
                  standing three sections away. Exactly what the claim-grep
                  method exists to catch.

                  No chain is supported by naming it here: chains arrive by
                  installing network threads, and the registry holds one.
                */}
                <h4 className="font-semibold">Multi-Chain by design</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Chains come from the network threads you install — Paper Network is
                the one installed today. Nothing here is limited to a fixed list; the
                list is whatever the registry holds.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Brain className="h-6 w-6 text-muted-foreground" />
                <h4 className="font-semibold">AI Decision Logs</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Complete transparency: see why AI made each trade with detailed reasoning
                and analysis.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <BarChart3 className="h-6 w-6 text-muted-foreground" />
                <h4 className="font-semibold">Performance Analytics</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Track Sharpe ratio, drawdown, win rate, and compare against inflation
                targets.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Target className="h-6 w-6 text-muted-foreground" />
                <h4 className="font-semibold">Strategy Builder</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                Create custom strategies or use proven templates. Backtest before deploying.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Wallet className="h-6 w-6 text-muted-foreground" />
                {/*
                  THIRD copy of the custody overclaim. R13 fixed "managed by
                  Privy"; the R15 re-read found the duplicate "20 seconds"; this
                  re-read finds "Secure wallets". The page repeats its claims
                  across sections, so a point-fix on the instance you happened to
                  read leaves the others standing — which is the argument for
                  grepping the CLAIM, not editing the paragraph.

                  "Secure" is doing work it cannot support: these are locally
                  generated development keys, which is fine for paper trading and
                  is not a custody guarantee.
                */}
                <h4 className="font-semibold">Automatic Wallets</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                A wallet is generated for each orb automatically — no manual setup.
                They are local development wallets for paper trading today.
              </p>
            </CardContent>
          </Card>

          <Card className="border-2">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-4">
                <Zap className="h-6 w-6 text-muted-foreground" />
                {/*
                  "Real-Time Execution" survived R13 because the BODY was
                  corrected and the heading was not. A heading is a claim too,
                  and this one promises immediacy the cycle cadence does not
                  offer.
                */}
                <h4 className="font-semibold">Execution</h4>
              </div>
              <p className="text-sm text-muted-foreground">
                {/* "Sub-second trade notifications" — there is no notification
                    system at all; the only notification module in the repo is a
                    stub with zero callers. Execution routing is real. */}
                Trades execute through the DEX thread attached to the orb. There are no
                notifications yet — the dashboard and History are where you see what
                happened.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Footer CTA */}
      <div className="text-center py-12 border-t mt-12">
        <h3 className="text-2xl font-bold mb-4">Ready to Start Trading?</h3>
        <p className="text-muted-foreground mb-6 max-w-2xl mx-auto">
          Begin with paper trading to familiarize yourself with the platform, then scale up
          to live trading when you're ready.
        </p>
        <Card className="border-muted bg-muted/50 max-w-2xl mx-auto">
          <CardContent className="p-6">
            <div className="flex items-start gap-3">
              <Info className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div className="text-left">
                <h4 className="font-medium mb-2">Important Disclaimer</h4>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Crypto trading carries significant risk. Only invest what you can afford
                  to lose. Past performance does not guarantee future results. Agentix aims
                  to be agentic Tradespace through risk-managed strategies, but losses are
                  possible.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
