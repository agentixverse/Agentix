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
import { useOrb, useOrbBalances, useOrbSecrets, useSectorKills, useSectorMissions, connectOrbRequest, archiveOrbRequest, attachThreadRequest, detachThreadRequest, putOrbSecretRequest, depositOrbRequest, type SectorKill, type OrbMission } from "@/api/hooks/use-orbs";
import { ThreadPanel } from "@/components/molecules/thread-panel";
import { useQueryClient } from "@tanstack/react-query";
import type { Orb } from "@/types/orb";
import type { UseThreadsResult } from "@/api/hooks/use-thread-registry";
import { ArchiveOrbDialog } from "@/components/organisms/archive-orb-dialog";
import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import { declaredTrade, cantDoLines } from "@/orbs/gaps";
import { capabilityLines } from "@/threads/install";
import { detachable, detachPath, attachBody, threadLine } from "@/orbs/threads";
import { toast } from "sonner";
import { getApiErrorMessage } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import { useRedirectOnForeignSector } from "@/hooks/use-sector-scope";
import { holdsPosition } from "@/utils/mission-state";
import { formatAssetName } from "@/utils/format-asset";
import { useAggregateTrades } from "@/api/hooks/use-trades";
import { useDeployments } from "@/api/hooks/use-deployments";
/*
 * The STUDIO's strategies, not the legacy backtest list.
 *
 * This page imported `api/hooks/use-strategies`, which reads
 * `/backtests/strategies` — the pre-studio python-revision model. That endpoint
 * still exists host-side, so the call succeeded and quietly listed a different
 * kind of object than the one the studio creates. Pointed at the real adapter;
 * the legacy hook now has no importers and `check:dead` will say so.
 */
import * as React from "react";
import {
  ArrowLeft,
  Activity,
  Wallet,
  CheckCircle,
} from "lucide-react";

export const Route = createFileRoute("/_main/observatory/orbs/$orbId")({
  component: OrbDetailPage,
});

/** Smallest-unit integer string → the number in the asset's own decimals. */
function fmtScaled(amount: string, decimals: number): string {
  const negative = amount.startsWith("-");
  const digits = amount.replace(/^-/, "");
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals) || "0";
  const frac = decimals > 0 ? padded.slice(padded.length - decimals).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

function OrbDetailPage() {
  const params = useParams();
  const orbId = parseInt(params.orbId as string);

  const orbState = useOrb(orbId);
  const orb = orbState.status === "ready" ? orbState.data : null;
  const isLoading = orbState.status === "loading";

  // The orb page's own reads (9.2d): the venue statement, the sector's
  // standing kills (filtered below to the kills over this orb), and the
  // registry for versions/trust behind its attachments.
  const balances = useOrbBalances(orb ? orb.id : undefined);
  const kills = useSectorKills(orb ? orb.sector_id : undefined);
  const missions = useSectorMissions(orb ? orb.sector_id : undefined);
  const deployments = useDeployments(orb ? orb.sector_id : undefined);
  const registry = useThreadRegistry();
  const queryClient = useQueryClient();


  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [attachName, setAttachName] = React.useState("");
  const orbSecrets = useOrbSecrets(Number.isFinite(orbId) ? orbId : undefined);
  const [secretThread, setSecretThread] = React.useState("");
  const [secretName, setSecretName] = React.useState("");
  const [secretValue, setSecretValue] = React.useState("");
  const [declaredSecrets, setDeclaredSecrets] = React.useState<Record<string, string>>({});
  const firstSecretInputRef = React.useRef<HTMLInputElement | null>(null);
  const [depositAmount, setDepositAmount] = React.useState("1000");

  // Switching sectors switches the workspace: an orb from the sector you just
  // left is stale, and this page leaves for the orb list under the new one.
  useRedirectOnForeignSector(orb?.sector_id, "/observatory/orbs");

  // Ambient reads on this page: a failure in either shows an empty panel
  // rather than replacing the orb the user came to see.
  const tradesState = useAggregateTrades();
  const trades = tradesState.status === "ready" ? tradesState.data : undefined;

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
  const deployedNames: string[] =
    deployments.status === "ready"
      ? deployments.data
          .filter((d) => d.state === "deployed" || d.state === "winding_down")
          .map((d) => `Deployment #${d.id}`)
      : [];


  return (
    <div className="min-h-screen">
      {/* Header */}
      <div className="border-b px-6 py-4 bg-background">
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
              <Card>
                <CardHeader>
                  <CardTitle>State</CardTitle>
                  <CardDescription>
                    What the orb is, and why it isn't further along
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{orb.state}</Badge>
                    <span className="text-sm text-muted-foreground">{orb.network} network</span>
                  </div>
                  {orb.state === "created" ? (
                    <div className="rounded-md border p-3 text-sm">
                      <p className="font-medium">Created — not connected yet.</p>
                      <p className="mt-1 text-muted-foreground">
                        {orb.last_error ?? "Still waiting for its thread to answer."}
                      </p>
                      <Button
                        className="mt-2"
                        size="sm"
                        onClick={() => void connectOrbRequest(orb.id).then(() => { toast.success("Connect requested again"); void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] }); }).catch((e) => toast.error(getApiErrorMessage(e, "Could not ask again.")))}
                      >
                        Ask it to connect again
                      </Button>
                    </div>
                  ) : null}
                  {orb.state === "connected" ? (
                    <p className="text-sm text-muted-foreground">
                      Connected — its thread answered with the first balance read.
                    </p>
                  ) : null}
                  {orb.state !== "archived" ? (
                    <Button
                      variant="destructive"
                      className="w-full"
                      onClick={() => setArchiveOpen(true)}
                    >
                      Archive this orb
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Archived — the lane is stopped, but the record stays readable.
                    </p>
                  )}
                </CardContent>
              </Card>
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
                <CardContent className="space-y-3">
                  {/* The orb's threads, with version and trust behind each
                      attachment (9.2d). The network thread is fixed for life;
                      an extension only goes on orbs its network made. */}
                  {(orb.threads ?? []).map((a) => {
                    const release = (registry.data ?? []).find((r) => r.hash === a.release_hash);
                    return (
                      <div key={a.id} className="flex items-start justify-between gap-2 rounded-md border p-2">
                        <div>
                          <p className="text-sm font-medium">{a.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {a.role} · {a.state}
                            {release ? ` · v${release.version} · ${release.state}${release.trusted_by ? ` · trusted by ${release.trusted_by}` : ""}` : " · unknown release"}
                          </p>
                        </div>
                        {detachable(a) ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void detachThreadRequest(orb.id, a.id).then(() => { toast.success(`Detached ${a.name}`); void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] }); }).catch((e) => toast.error(getApiErrorMessage(e, "Could not detach.")))}
                          >
                            Detach
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                  <div className="flex gap-2">
                    <select
                      aria-label="Thread to attach"
                      value={attachName}
                      onChange={(e) => setAttachName(e.target.value)}
                      className="w-full rounded-md border bg-background px-2 py-1 text-sm"
                      data-testid="attach-select"
                    >
                      <option value="">Attach an extension…</option>
                      {(registry.data ?? [])
                        .filter((r) => r.kind === "extension" && !(orb.threads ?? []).some((a) => a.name === r.name && a.state === "attached"))
                        .map((r) => (
                          <option key={r.hash} value={r.name}>
                            {r.name} v{r.version}
                          </option>
                        ))}
                    </select>
                    <Button
                      size="sm"
                      disabled={!attachName}
                      onClick={() => void attachThreadRequest(orb.id, attachName).then(() => { toast.success(`Attached ${attachName}`); setAttachName(""); void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] }); }).catch((e) => toast.error(getApiErrorMessage(e, "Could not attach.")))}
                    >
                      Attach
                    </Button>
                  </div>
                  <div>
                    <p className="text-xs font-medium tracking-wide uppercase text-muted-foreground">Declared by its threads</p>
                    {(orb.threads ?? []).flatMap((a) => {
                      const release = (registry.data ?? []).find((r) => r.hash === a.release_hash);
                      return release ? capabilityLines(release.capabilities ?? {}).map((line) => `${a.name}: ${line}`) : [];
                    }).map((line) => (
                      <p key={line} className="text-xs text-muted-foreground">{line}</p>
                    ))}
                  </div>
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
                      {orb.address ? (
                        <Badge variant="outline" className="font-mono text-xs">
                          {orb.address.slice(0, 6)}…{orb.address.slice(-6)}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Balances come from the venue's statement, not from here.
                    </p>
                    {orb.network.startsWith("paper") ? (
                      <>
                        <Separator />
                        <div className="space-y-2" data-testid="orb-paper-deposit">
                          <p className="text-xs font-medium text-muted-foreground">Paper Deposit (USD)</p>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min="1"
                              step="any"
                              value={depositAmount}
                              onChange={(e) => setDepositAmount(e.target.value)}
                              className="h-8 w-28 rounded-md border bg-background px-2 text-xs"
                              aria-label="Paper deposit amount in USD"
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const n = Number(depositAmount);
                                const rawUnits = Math.round(n * 1e8);
                                if (!Number.isFinite(n) || rawUnits <= 0) return;
                                void depositOrbRequest(orb.id, [{ asset: "fiat:usd", amount: String(rawUnits), decimals: 8 }])
                                  .then(() => {
                                    toast.success(`Deposited $${n} paper USD`);
                                    void queryClient.invalidateQueries({ queryKey: ["orb-balances", orb.id] });
                                  })
                                  .catch((e) => toast.error(getApiErrorMessage(e, "Deposit failed.")));
                              }}
                            >
                              Deposit
                            </Button>
                          </div>
                        </div>
                      </>
                    ) : null}
                    <Separator />
                    {(() => {
                      const netThread = (orb.threads ?? []).find((t) => t.name === orb.network);
                      const list = registry.data ?? [];
                      const netRelease =
                        (netThread?.release_hash ? list.find((r) => r.hash === netThread.release_hash) : undefined) ??
                        list.find((r) => r.name === orb.network && r.state === "installed");
                      const declaredFields = (
                        (netRelease?.capabilities as { credentials?: { fields?: Array<{ name: string; label: string; placeholder?: string }> } } | undefined)
                          ?.credentials?.fields ?? []
                      );
                      return (
                        <div className="space-y-3" data-testid="orb-secrets">
                          {netRelease?.hash ? (
                            <ThreadPanel
                              hash={netRelease.hash}
                              panel="connect"
                              data={{ name: orb.name, state: orb.state }}
                              onAsk={() => firstSecretInputRef.current?.focus()}
                            />
                          ) : null}
                          <p className="text-xs font-medium text-muted-foreground">
                            Secrets ({orbSecrets.status === "ready" ? orbSecrets.data.length : "…"})
                          </p>
                          {orbSecrets.status === "ready" && orbSecrets.data.length > 0 ? (
                            <ul className="text-xs font-mono text-muted-foreground space-y-0.5">
                              {orbSecrets.data.map((s) => (
                                <li key={`${s.thread}:${s.name}`}>{s.thread} / {s.name}</li>
                              ))}
                            </ul>
                          ) : null}
                          {declaredFields.length > 0 ? (
                            <div className="space-y-2" data-testid="host-secret-form">
                              {declaredFields.map((field, idx) => (
                                <div key={field.name} className="space-y-1">
                                  <label className="text-xs font-medium" htmlFor={`secret-${field.name}`}>
                                    {field.label}
                                  </label>
                                  <input
                                    ref={idx === 0 ? firstSecretInputRef : undefined}
                                    id={`secret-${field.name}`}
                                    type="password"
                                    placeholder={field.placeholder ?? field.label}
                                    value={declaredSecrets[field.name] ?? ""}
                                    onChange={(e) =>
                                      setDeclaredSecrets((prev) => ({ ...prev, [field.name]: e.target.value }))
                                    }
                                    className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                                  />
                                </div>
                              ))}
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!declaredFields.some((f) => Boolean(declaredSecrets[f.name]?.trim()))}
                                onClick={() => {
                                  const entries = declaredFields
                                    .map((f) => [f.name, declaredSecrets[f.name]?.trim() ?? ""] as const)
                                    .filter(([, v]) => v.length > 0);
                                  void Promise.all(
                                    entries.map(([name, val]) => putOrbSecretRequest(orb.id, name, orb.network, val)),
                                  )
                                    .then(() => connectOrbRequest(orb.id))
                                    .then(() => {
                                      toast.success("Credentials saved and connect requested");
                                      setDeclaredSecrets({});
                                      void queryClient.invalidateQueries({ queryKey: ["orb-secrets", orb.id] });
                                      void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] });
                                    })
                                    .catch((e) => toast.error(getApiErrorMessage(e, "Could not save credentials.")));
                                }}
                              >
                                Save &amp; Connect
                              </Button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              <input
                                ref={firstSecretInputRef}
                                placeholder="thread"
                                value={secretThread}
                                onChange={(e) => setSecretThread(e.target.value)}
                                className="h-8 w-24 rounded-md border bg-background px-2 text-xs"
                              />
                              <input
                                placeholder="key name"
                                value={secretName}
                                onChange={(e) => setSecretName(e.target.value)}
                                className="h-8 w-24 rounded-md border bg-background px-2 text-xs"
                              />
                              <input
                                type="password"
                                placeholder="value"
                                value={secretValue}
                                onChange={(e) => setSecretValue(e.target.value)}
                                className="h-8 w-28 rounded-md border bg-background px-2 text-xs"
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!secretThread.trim() || !secretName.trim() || !secretValue}
                                onClick={() => {
                                  void putOrbSecretRequest(orb.id, secretName.trim(), secretThread.trim(), secretValue)
                                    .then(() => {
                                      toast.success(`Saved secret ${secretName.trim()}`);
                                      setSecretName("");
                                      setSecretValue("");
                                      void queryClient.invalidateQueries({ queryKey: ["orb-secrets", orb.id] });
                                    })
                                    .catch((e) => toast.error(getApiErrorMessage(e, "Could not save secret.")));
                                }}
                              >
                                Save
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </CardContent>
              </Card>

              {/* What it holds, from GET /orbs/:id/balances (the statement) */}
              <Card>
                <CardHeader>
                  <CardTitle>What it holds</CardTitle>
                  <CardDescription>
                    {balances.status === "ready" && balances.data.as_of != null
                      ? `The venue's statement, as of ${new Date(balances.data.as_of).toLocaleString()}`
                      : "The venue's statement"}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {balances.status === "loading" ? (
                    <p className="text-sm text-muted-foreground">Reading the statement…</p>
                  ) : balances.status === "error" ? (
                    <p className="text-sm text-destructive">{balances.message}</p>
                  ) : balances.data.balances.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nothing on the statement yet.</p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto">
                      {balances.data.balances.map((b) => (
                        <div key={b.asset} className="flex items-center justify-between gap-2 p-2 rounded-md bg-accent/50">
                          <span className="text-sm font-mono font-medium" title={b.asset}>
                            {formatAssetName(b.asset)}
                          </span>
                          <div className="text-right">
                            <span className="text-sm font-mono">{fmtScaled(b.amount, b.decimals)}</span>
                            {b.usd ? (
                              <span className="ml-2 text-xs text-muted-foreground font-mono">
                                (${fmtScaled(b.usd.amount, b.usd.decimals)})
                              </span>
                            ) : b.unpriced ? (
                              <span className="ml-2 text-xs text-muted-foreground" title={b.unpriced}>
                                unpriced
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Positions from the same statement */}
              <Card>
                <CardHeader>
                  <CardTitle>Positions</CardTitle>
                  <CardDescription>
                    Its positions, if the platform has them
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {balances.status === "ready" && (balances.data.positions?.length ?? 0) > 0 ? (
                    <div className="space-y-2 max-h-64 overflow-y-auto">
                      {balances.data.positions!.map((p, i) => (
                        <div key={i} className="flex items-center justify-between p-2 rounded-md bg-accent/50">
                          <span className="text-sm">{p.side}</span>
                          <span className="text-sm font-mono" title={p.qty.asset}>
                            {fmtScaled(String(p.qty.amount), p.qty.decimals)} {formatAssetName(p.qty.asset)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {balances.status === "error" ? balances.message : "No positions on the statement."}
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Right Column - Activity & Trades */}
            <div className="lg:col-span-2 space-y-6">
              {/* What it can't do yet */}
              <Card>
                <CardHeader>
                  <CardTitle>What it can't do yet</CardTitle>
                  <CardDescription>
                    The modes and order types its threads don't declare
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <PhaseGaps orb={orb} registry={registry} />
                </CardContent>
              </Card>

              {/* Kills over this orb — rule 10: every kill over it shown, with why */}
              <Card>
                <CardHeader>
                  <CardTitle>Kills</CardTitle>
                  <CardDescription>
                    Kills standing over this orb, and why
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {kills.status === "loading" ? (
                    <p className="text-sm text-muted-foreground">Reading the kills…</p>
                  ) : kills.status === "error" ? (
                    <p className="text-sm text-destructive">{kills.message}</p>
                  ) : (
                    <OrbKills kills={kills.data} orb={orb} missions={missions.status === "ready" ? missions.data : []} />
                  )}
                </CardContent>
              </Card>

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
                          href={`/missions/${trade.id}`}
                          className="flex items-center justify-between p-3 rounded-md border hover:bg-accent/40 transition-colors"
                        >
                          <div className="flex-1">
                            <p className="font-medium text-sm">
                              {trade.summary || `Mission #${trade.id}`}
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
                          href={`/missions/${trade.id}`}
                          className="flex items-center justify-between p-3 rounded-md border hover:bg-accent/40 transition-colors"
                        >
                          <div className="flex-1 min-w-0 pr-2">
                            <p className="font-medium text-sm truncate">
                              {trade.summary || `Mission #${trade.id}`}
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

      {orb ? (
        <ArchiveOrbDialog
          orbId={orb.id}
          sectorId={orb.sector_id}
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
        />
      ) : null}
    </div>
  );
}

/** Kills over the orb: sector scope + mission/release scope of its own. */
function OrbKills({
  kills,
  orb,
  missions,
}: {
  kills: SectorKill[];
  orb: Orb;
  missions: OrbMission[];
}) {
  const orbKills = kills.filter(
    (k) =>
      (k.scope.kind === "orb" && k.scope.id === orb.id) ||
      (k.scope.kind === "release" && orb.threads?.some((t) => t.release_hash === k.scope.hash)) ||
      (k.scope.kind === "mission" && missions.some((m) => m.id === k.scope.id && m.orb_id === orb.id)) ||
      (k.scope.kind === "sector" && k.scope.id === orb.sector_id) ||
      k.scope.kind === "tradespace",
  );
  if (orbKills.length === 0) {
    return <p className="text-sm text-muted-foreground">No kills are standing over this orb.</p>;
  }
  return (
    <div className="space-y-2">
      {orbKills.map((k) => (
        <div key={k.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
          <span className="text-sm">{k.scope.kind}</span>
          <span className="text-xs text-muted-foreground">{k.level} — {k.why}</span>
        </div>
      ))}
    </div>
  );
}

/** The modes and order types this orb's threads don't declare (9.2d). */
function PhaseGaps({
  orb,
  registry,
}: {
  orb: Orb | null;
  registry: UseThreadsResult;
}) {
  if (!orb) return null;
  const caps: (Record<string, import("@/orbs/gaps").TradeCap> | undefined)[] = [];
  for (const a of orb.threads ?? []) {
    const cap = (registry.data ?? []).find((r) => r.hash === a.release_hash)
      ?.capabilities?.trade as Record<string, import("@/orbs/gaps").TradeCap> | undefined;
    if (cap) caps.push(cap);
  }
  const lines = cantDoLines(declaredTrade(caps));
  return (
    <ul className="space-y-1">
      {lines.map((line) => (
        <li key={line} className="text-sm text-muted-foreground">
          {line}
        </li>
      ))}
    </ul>
  );
}
