import { createFileRoute } from "@tanstack/react-router";
import { killLevelState } from "@/controls/kills";
import * as React from "react";
import { AlertTriangle, ArrowLeft, ArrowUpRight, Cable, GitCommitHorizontal, KeyRound, Network } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useParams } from "@/hooks/navigation";
import Link from "@/components/atoms/link";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { RightPane } from "@/components/molecules/right-pane";
import { PaneToggles } from "@/components/molecules/header";
import { Button } from "@/components/atoms/button";
import { useUpdateOrb } from "@/api/hooks/use-orbs";
import {
  useOrb,
  useOrbBalances,
  useOrbAccount,
  useOrbNetworks,
  useRequestOrbNetwork,
  usdNumber,
  useInstanceSecrets,
  instanceSecretsKey,
  useSectorKills,
  useSectorMissions,
  connectOrbRequest,
  putInstanceSecretRequest,
  type OrbStatement,
} from "@/api/hooks/use-orbs";
import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import {
  NetworkProposalDialog,
  type HostChainContext,
  type NetworkProposalData,
} from "@/components/organisms/network-proposal-card";
import {
  formatBaseUnits,
  resolveAssetDisplay,
} from "@/utils/asset-display";
import { ThreadPanel, ThreadSurface } from "@/components/molecules/thread-panel";
import { useOrbSurfacesStore } from "@/stores/orb-surfaces-store";
import type { Orb } from "@/types/orb";
import type { UseThreadsResult } from "@/api/hooks/use-thread-registry";
import { ArchiveOrbDialog } from "@/components/organisms/archive-orb-dialog";
import {
  OrbPerformanceCard,
  SectionLabel,
  formatSignedUsd,
} from "@/components/organisms/orb-performance-card";
import { AssetGlyph, assetMeta, isStableTicker } from "@/components/molecules/asset-glyph";
import { HoldingsCarousel } from "@/components/molecules/holdings-carousel";
import { useThreadRegistry } from "@/api/hooks/use-thread-registry";
import { declaredTrade, cantDoLines } from "@/orbs/gaps";
import { capabilityLines } from "@/threads/install";
import { getApiErrorMessage } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import { useRedirectOnForeignSector } from "@/hooks/use-sector-scope";
import { formatAssetName } from "@/utils/format-asset";
import { useTrades } from "@/api/hooks/use-trades";
import { useDeployments } from "@/api/hooks/use-deployments";
import {
  computeOrbMetrics,
  deploymentDisplayName,
  filterOrbDeployments,
} from "@/orbs/orb-metrics";
import { cn } from "@/utils";

export const Route = createFileRoute("/_main/observatory/orbs/$orbId")({
  component: OrbDetailPage,
});

type OrbTab = "account" | "threads" | "settings";

/** Smallest-unit integer string → the number in the asset's own decimals. */
function fmtScaled(amount: string, decimals: number): string {
  const negative = amount.startsWith("-");
  const digits = amount.replace(/^-/, "");
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals) || "0";
  const frac = decimals > 0 ? padded.slice(padded.length - decimals).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

function formatCompactUsd(value: number, signed = false): string {
  const sign = signed ? (value >= 0 ? "+" : "-") : value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 100_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatFullUsd(value: number, signed = false): string {
  const sign = signed ? (value >= 0 ? "+" : "-") : value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTokenAmount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 6;
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function totalStatementUsd(statement: OrbStatement | undefined): number | null {
  if (!statement || statement.balances.length === 0) return null;
  let sum = 0;
  let priced = false;
  for (const b of statement.balances) {
    if (b.usd && typeof b.usd.amount === "string") {
      const n = Number(b.usd.amount) / 10 ** (b.usd.decimals ?? 8);
      if (Number.isFinite(n)) {
        sum += n;
        priced = true;
      }
      continue;
    }
    const upper = b.asset.toUpperCase();
    if (
      upper === "FIAT:USD" ||
      upper.endsWith(":USD") ||
      upper.endsWith(":USDT") ||
      upper.endsWith(":USDC")
    ) {
      const n = Number(b.amount) / 10 ** (b.decimals ?? 0);
      if (Number.isFinite(n)) {
        sum += n;
        priced = true;
      }
    }
  }
  return priced ? sum : null;
}

function OrbDetailPage() {
  const params = useParams();
  const orbId = parseInt(params.orbId as string);

  const orbState = useOrb(orbId);
  const orb = orbState.status === "ready" ? orbState.data : null;
  const isLoading = orbState.status === "loading";

  const balances = useOrbBalances(orb && orb.state !== "created" ? orb.id : undefined);
  const venueTotals = useOrbAccount(orb && orb.state !== "created" ? orb.id : undefined);
  const orbNetworksQuery = useOrbNetworks(orb && orb.state !== "created" ? orb.id : undefined);
  const requestOrbNetwork = useRequestOrbNetwork(orb?.id);
  const kills = useSectorKills(orb ? orb.sector_id : undefined);
  const missions = useSectorMissions(orb ? orb.sector_id : undefined);
  const deployments = useDeployments(orb ? orb.sector_id : undefined);
  const registry = useThreadRegistry();
  const queryClient = useQueryClient();

  const balanceAssetIds = React.useMemo(() => {
    if (balances.status !== "ready") return [];
    return [
      ...balances.data.balances.map((b) => b.asset),
      ...(balances.data.positions ?? []).map((p) => p.qty.asset),
    ];
  }, [balances]);
  const assetDisplayOpts = useAssetDisplayOptions(orb?.network, balanceAssetIds);

  const [networkProposalModal, setNetworkProposalModal] = React.useState<{
    issueId: number;
    proposal?: NetworkProposalData | null;
    hostChain?: HostChainContext | null;
  } | null>(null);
  const [requestingNetwork, setRequestingNetwork] = React.useState<string | null>(null);

  const [activeTab, setActiveTab] = React.useState<OrbTab | null>(null);
  const {
    open: surfacesOpen,
    setOpen: setSurfacesOpen,
  } = useOrbSurfacesStore();
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  // What the right pane shows: nothing chosen yet (the picker), a thread's own UI, or the connect panel.
  const [surface, setSurface] = React.useState<{ kind: "thread"; hash: string; name: string } | { kind: "connect" } | null>(null);
  // Reset chosen surface when the pane closes so re-opening via the side-panel toggle starts on the picker.
  React.useEffect(() => {
    if (!surfacesOpen) setSurface(null);
  }, [surfacesOpen]);
  const orbInstanceId = orb?.instance_id ?? null;
  const orbSecrets = useInstanceSecrets(orbInstanceId);
  const [secretName, setSecretName] = React.useState("");
  const [secretValue, setSecretValue] = React.useState("");
  const [declaredSecrets, setDeclaredSecrets] = React.useState<Record<string, string>>({});
  const firstSecretInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setActiveTab(null);
    setSurfacesOpen(false);
  }, [orbId]);

  useRedirectOnForeignSector(orb?.sector_id, "/observatory/orbs");

  // An orb waiting for credentials opens its thread's panel, where the thread asks for them.
  const orbWaiting = orb?.state === "created";
  React.useEffect(() => {
    if (orbWaiting) setSurfacesOpen(true);
  }, [orbId, orbWaiting, setSurfacesOpen]);


  const tradesState = useTrades(orb ? orb.sector_id : null);
  const trades = tradesState.status === "ready" ? tradesState.data : [];

  if (orbState.status === "error") {
    return (
      <div className="mx-auto w-full max-w-6xl px-6 py-8">
        <ErrorState
          message={orbState.message}
          detail={orbState.detail}
          onRetry={orbState.retry}
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-7">
        {/* Hero skeleton */}
        <div className="overflow-hidden rounded-2xl bg-card ring-1 ring-inset ring-border">
          <div className="px-6 py-5">
            <div className="h-7 w-40 animate-pulse rounded-md bg-muted/70" />
            <div className="mt-2 h-3.5 w-24 animate-pulse rounded bg-muted/50" />
            <div className="mt-5 flex items-end justify-between gap-6">
              <div>
                <div className="h-3 w-14 animate-pulse rounded bg-muted/50" />
                <div className="mt-2 h-9 w-44 animate-pulse rounded-md bg-muted/70" />
              </div>
              <div className="h-8 w-32 animate-pulse rounded-md bg-muted/60" />
            </div>
          </div>
          <div className="flex items-center gap-6 border-t border-border/60 bg-muted/35 px-6 py-3 dark:bg-black/20">
            <div className="h-3.5 w-14 animate-pulse rounded bg-muted/70" />
            <div className="h-3.5 w-14 animate-pulse rounded bg-muted/50" />
            <div className="h-3.5 w-14 animate-pulse rounded bg-muted/50" />
          </div>
        </div>

        {/* Account content skeleton */}
        <div className="flex flex-col gap-9 px-6 pt-1 pb-10">
          <div className="flex flex-col gap-6">
            <div className="flex items-center justify-between gap-3">
              <div className="h-8 w-52 animate-pulse rounded-lg bg-muted/60" />
              <div className="h-8 w-56 animate-pulse rounded-lg bg-muted/60" />
            </div>

            <div className="grid gap-8 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-12">
              <div className="flex flex-col gap-7">
                <div>
                  <div className="h-10 w-36 animate-pulse rounded-md bg-muted/70" />
                  <div className="mt-2 h-3.5 w-28 animate-pulse rounded bg-muted/50" />
                </div>
                <div>
                  <div className="h-3 w-16 animate-pulse rounded bg-muted/60" />
                  <div className="mt-3 flex flex-col gap-2.5">
                    {[0, 1].map((i) => (
                      <div key={i} className="flex items-center gap-3 py-1">
                        <div className="size-8 shrink-0 animate-pulse rounded-full bg-muted/60" />
                        <div className="flex-1 space-y-1.5">
                          <div className="h-3.5 w-12 animate-pulse rounded bg-muted/70" />
                          <div className="h-3 w-16 animate-pulse rounded bg-muted/50" />
                        </div>
                        <div className="space-y-1.5 text-right">
                          <div className="ml-auto h-5 w-24 animate-pulse rounded bg-muted/70" />
                          <div className="ml-auto h-3 w-8 animate-pulse rounded bg-muted/50" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-2.5 h-3 w-14 animate-pulse rounded bg-muted/60" />
                <div className="h-[310px] w-full animate-pulse rounded-xl bg-muted/35" />
              </div>
            </div>
          </div>

          <div>
            <div className="h-3 w-24 animate-pulse rounded bg-muted/60" />
            <div className="mt-4 grid max-w-3xl grid-cols-2 gap-x-10 gap-y-5 sm:grid-cols-5">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="space-y-2">
                  <div className="h-3 w-16 animate-pulse rounded bg-muted/50" />
                  <div className="h-6 w-14 animate-pulse rounded bg-muted/70" />
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2.5 h-3 w-16 animate-pulse rounded bg-muted/60" />
            <div className="h-[132px] w-full animate-pulse rounded-xl bg-muted/35" />
          </div>
        </div>
      </div>
    );
  }

  if (!orb) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col items-start gap-4 px-6 py-12">
        <h1 className="font-outfit text-2xl font-semibold">Orb not found</h1>
        <Link href="/observatory/orbs">
          <Button variant="outline" size="sm">
            Back to Orbs
          </Button>
        </Link>
      </div>
    );
  }

  const isUnconnected = orb.state === "created";
  const resolvedTab: OrbTab = activeTab ?? (isUnconnected ? "settings" : "account");

  const orbMetrics = computeOrbMetrics(trades, orb.id);
  const orbDeployments =
    deployments.status === "ready"
      ? filterOrbDeployments(deployments.data, orb.id)
      : [];

  const networkThreadName =
    (orb.threads ?? []).find((t) => t.role === "network")?.name ?? orb.network;
  const netThread =
    (orb.threads ?? []).find((t) => t.role === "network") ??
    (orb.threads ?? []).find((t) => t.name === orb.network);
  const registryList = registry.data ?? [];
  const netRelease =
    (netThread?.release_hash ? registryList.find((r) => r.hash === netThread.release_hash) : undefined) ??
    registryList.find((r) => r.name === orb.network && r.state === "installed");

  // Collect declared credential fields across all attached threads (plus the network release).
  const declaredFields: Array<{ threadName: string; name: string; label: string; placeholder?: string }> = [];
  const seenCredKeys = new Set<string>();
  const addReleaseFields = (threadName: string, release: (typeof registryList)[number] | undefined) => {
    const fields =
      (release?.capabilities as { credentials?: { fields?: Array<{ name: string; label: string; placeholder?: string }> } } | undefined)
        ?.credentials?.fields ?? [];
    for (const f of fields) {
      const key = `${threadName}:${f.name}`;
      if (seenCredKeys.has(key)) continue;
      seenCredKeys.add(key);
      declaredFields.push({ threadName, ...f });
    }
  };
  for (const t of orb.threads ?? []) {
    if (t.state && t.state !== "attached") continue;
    const rel =
      (t.release_hash ? registryList.find((r) => r.hash === t.release_hash) : undefined) ??
      registryList.find((r) => r.name === t.name && r.state === "installed");
    addReleaseFields(t.name, rel);
  }
  addReleaseFields(orb.network, netRelease);

  const isThreadCustody = !orb.address && (netRelease?.custody === "thread" || declaredFields.length > 0);

  // The venue's own account value when it states one (statement rule 5); otherwise Agentix's valuation of the holdings.
  const venueEquity = usdNumber(venueTotals.data?.account.equity_usd);
  const balanceUsd = venueEquity ?? (balances.status === "ready" ? totalStatementUsd(balances.data) : null);
  const balanceText = balanceUsd !== null ? formatCompactUsd(balanceUsd, false) : "—";
  const balanceFull = balanceUsd !== null ? formatFullUsd(balanceUsd, false) : undefined;

  const holdingRowsRaw = (balances.status === "ready" ? balances.data.balances : []).map((b) => {
    const resolved = resolveAssetDisplay(b.asset, assetDisplayOpts);
    const ticker = resolved.symbol || formatAssetName(b.asset);
    const amount = Number(fmtScaled(b.amount, b.decimals));
    const isStable = resolved.isUsdLike || isStableTicker(ticker);
    const usd = b.usd
      ? Number(fmtScaled(b.usd.amount, b.usd.decimals))
      : isStable
        ? amount
        : null;
    const sublabel = resolved.networkLabel
      ? resolved.name && resolved.name !== ticker
        ? `${resolved.name} · ${resolved.networkLabel}`
        : resolved.networkLabel
      : assetMeta(ticker).name;
    return { asset: b.asset, ticker, sublabel, isStable, amount, usd, unpriced: b.unpriced };
  });
  const orbNetworks = orbNetworksQuery.data?.networks ?? [];
  const enabledNetworkNames = orbNetworks.filter((n) => n.enabled).map((n) => n.name);
  const handleRequestNetwork = async (network: string, pendingIssueId: number | null) => {
    if (pendingIssueId != null) {
      setNetworkProposalModal({ issueId: pendingIssueId });
      return;
    }
    setRequestingNetwork(network);
    try {
      const res = await requestOrbNetwork.mutateAsync(network);
      if (res.status === "approved") {
        toast.success(`${network} is already enabled on ${orb.name}.`);
      } else if (res.issue_id != null) {
        setNetworkProposalModal({
          issueId: res.issue_id,
          proposal: res.proposal ?? null,
          hostChain: res.host_chain ?? null,
        });
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, `Could not request ${network}.`));
    } finally {
      setRequestingNetwork(null);
    }
  };
  const holdingsTotal = holdingRowsRaw.some((h) => h.usd !== null)
    ? holdingRowsRaw.reduce((sum, h) => sum + (h.usd ?? 0), 0)
    : null;
  const holdingRows = holdingRowsRaw
    .map((h) => ({
      ...h,
      share: holdingsTotal && h.usd !== null ? (h.usd / holdingsTotal) * 100 : 0,
    }))
    .sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1));

  const sectorMissions = missions.status === "ready" ? missions.data : [];
  const orbKills =
    kills.status === "ready"
      ? kills.data.filter(
          (k) =>
            (k.scope.kind === "orb" && k.scope.id === orb.id) ||
            (k.scope.kind === "release" && orb.threads?.some((t) => t.release_hash === k.scope.hash)) ||
            (k.scope.kind === "mission" && sectorMissions.some((m) => m.id === k.scope.id && m.orb_id === orb.id)) ||
            (k.scope.kind === "sector" && k.scope.id === orb.sector_id) ||
            k.scope.kind === "tradespace",
        )
      : [];

  const storedSecrets = orbSecrets.data?.secrets ?? [];
  const hasConnectPanel = Boolean(netRelease?.hash && (netRelease.ui ?? netRelease.panels)?.includes("connect"));
  const showConnectionSection = Boolean(
    orb.address ||
      hasConnectPanel ||
      declaredFields.length > 0 ||
      storedSecrets.length > 0 ||
      (isUnconnected && orb.last_error),
  );
  const declaredCapabilityLines = (orb.threads ?? []).flatMap((a) => {
    const release = registryList.find((r) => r.hash === a.release_hash);
    return release ? capabilityLines(release.capabilities ?? {}).map((line) => `${a.name}: ${line}`) : [];
  });

  const tabs: Array<{ id: OrbTab; label: string }> = isUnconnected
    ? [
        { id: "settings", label: "Connect" },
        { id: "threads", label: "Threads" },
      ]
    : [
        { id: "account", label: "Account" },
        { id: "threads", label: "Threads" },
        { id: "settings", label: "Settings" },
      ];

  // What the orb card already knows, posted to each thread surface's panel:
  // name/state from the orb, the header's balance total (formatted as it
  // shows), the latest statement time, and the number of holdings rows.
  const threadPanelData: Record<string, unknown> = {
    name: orb.name,
    state: orb.state,
    balance_usd: balances.status === "ready" ? balanceText : undefined,
    as_of:
      balances.status === "ready" && balances.data.as_of != null
        ? new Date(balances.data.as_of).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          })
        : undefined,
    holdings_count: balances.status === "ready" ? holdingRows.length : undefined,
  };

  // The right panel opens empty, on a list of what it can show (like an editor's "open a surface"): the orb's
  // one thread, its network thread, by its own UI; and, while the orb waits for credentials, Connect.
  const networkAttachment = (orb.threads ?? []).find((t) => t.state === "attached" && t.role === "network");
  const surfaceChoices = (networkAttachment ? [networkAttachment] : []).map((t) => {
    const ui = registryList.find((r) => r.hash === t.release_hash)?.ui;
    return { hash: t.release_hash, name: t.name, ui, hasPanel: ui == null || ui.includes("orb") || ui.includes("card") };
  });
  const chosen = surface?.kind === "thread" ? surfaceChoices.find((c) => c.hash === surface.hash) : undefined;
  const threadPane = !networkAttachment ? null : surface === null ? (
    <SurfacePicker
      connect={isUnconnected && hasConnectPanel}
      choices={surfaceChoices}
      onPick={(c) => setSurface(c === "connect" ? { kind: "connect" } : { kind: "thread", hash: c.hash, name: c.name })}
    />
  ) : surface.kind === "connect" ? (
    <ThreadPanel
      fill
      hash={networkAttachment.release_hash}
      panel="connect"
      data={{ name: orb.name, state: orb.state }}
      onAsk={() => {
        setActiveTab("settings");
        window.setTimeout(() => firstSecretInputRef.current?.focus(), 0);
      }}
    />
  ) : (
    <ThreadSurface key={surface.hash} fill hash={surface.hash} data={threadPanelData} ui={chosen?.ui} />
  );

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-7">
      {/* Hero Card — identity + balance + action + tabs */}
      <header className="overflow-hidden rounded-2xl bg-card ring-1 ring-inset ring-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <div className="px-6 py-5">
          {/* Identity */}
          <div className="min-w-0">
            <h1 className="font-outfit text-2xl font-semibold tracking-tight text-foreground">
              {orb.name}
            </h1>
            <p className="mt-0.5 font-mono text-xs text-muted-foreground/80">
              {networkThreadName}
              {enabledNetworkNames.length > 0 ? ` · ${enabledNetworkNames.join(", ")}` : ""}
              {orb.address ? ` · ${orb.address.slice(0, 6)}…${orb.address.slice(-4)}` : ""}
              {orb.state === "archived" ? " · archived" : ""}
            </p>
          </div>

          {/* Primary Balance + Manage Account */}
          {!isUnconnected ? (
            <div className="mt-5 flex flex-wrap items-end justify-between gap-6">
              <div>
                <p className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground/80 uppercase">
                  Balance{venueEquity !== null ? ` · as ${networkThreadName} states it` : ""}
                </p>
                <div
                  title={balanceFull}
                  className="mt-1.5 font-outfit text-4xl leading-none font-medium tracking-[-0.03em] tabular-nums text-foreground"
                >
                  {balanceText}
                </div>
              </div>

              <Button
                size="sm"
                variant={surfacesOpen && surface?.kind === "thread" ? "secondary" : "outline"}
                aria-expanded={surfacesOpen && surface?.kind === "thread"}
                onClick={() => {
                  if (networkAttachment) {
                    setSurface({
                      kind: "thread",
                      hash: networkAttachment.release_hash,
                      name: networkAttachment.name,
                    });
                  }
                  setSurfacesOpen(true);
                }}
              >
                Manage Account
              </Button>
            </div>
          ) : null}
        </div>

        {/* Standing Kills Strip (inside hero only when active) */}
        {orbKills.length > 0 ? (
          <div className="border-t border-destructive/25 bg-destructive/10 px-6 py-3 text-xs text-destructive">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="size-4 shrink-0" />
              <span>
                {orbKills.length === 1
                  ? killLevelState(orbKills[0]?.level)
                  : `${orbKills.length} standing kills`}
              </span>
            </div>
            <ul className="mt-1 space-y-0.5 pl-6 text-destructive/90">
              {orbKills.map((k) => (
                <li key={k.id}>
                  <span className="font-mono">{k.scope.kind}</span> ({k.level}) — {k.why}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Attached Tab Bar — matches OrbCard's recessed footer surface */}
        <div className="flex items-center border-t border-border/60 bg-muted/35 px-6 dark:bg-black/20">
          <Tabs value={resolvedTab} onValueChange={(v) => setActiveTab(v as OrbTab)}>
            <TabsList variant="line" className="h-10 gap-6" aria-label="Orb sections">
              {tabs.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id} className="text-[13px]">
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {!isUnconnected && orbMetrics.totalTrades > 0 ? (
            <Link
              href={`/history?sector=${orb.sector_id}&orb=${orb.id}`}
              className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              History
              <ArrowUpRight className="size-3.5" />
            </Link>
          ) : null}
        </div>
      </header>

      {/* TAB 1: ACCOUNT */}
      {resolvedTab === "account" ? (
        <div className="px-6 pt-1 pb-10">
          <OrbPerformanceCard
            missions={orbMetrics.orbMissions}
            holdings={
              <section aria-label="Holdings">
                {balances.status === "loading" ? (
                  <>
                    <SectionLabel>Holdings</SectionLabel>
                    <div className="mt-3 flex flex-col gap-2.5">
                      {[0, 1].map((i) => (
                        <div key={i} className="flex items-center gap-3 py-1">
                          <div className="size-8 shrink-0 animate-pulse rounded-full bg-muted/60" />
                          <div className="flex-1 space-y-1.5">
                            <div className="h-3.5 w-12 animate-pulse rounded bg-muted/70" />
                            <div className="h-3 w-16 animate-pulse rounded bg-muted/50" />
                          </div>
                          <div className="space-y-1.5 text-right">
                            <div className="ml-auto h-5 w-24 animate-pulse rounded bg-muted/70" />
                            <div className="ml-auto h-3 w-8 animate-pulse rounded bg-muted/50" />
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                ) : balances.status === "error" ? (
                  <>
                    <SectionLabel>Holdings</SectionLabel>
                    <p className="mt-2.5 text-sm text-destructive">{balances.message}</p>
                  </>
                ) : holdingRows.length === 0 ? (
                  <>
                    <SectionLabel>Holdings</SectionLabel>
                    <p className="mt-2.5 text-sm text-muted-foreground">Empty</p>
                  </>
                ) : (
                  <HoldingsCarousel
                    items={holdingRows}
                    pageSize={4}
                    getKey={(h) => h.asset}
                    header={(controls) => (
                      <div className="flex items-center justify-between gap-2">
                        <SectionLabel>Holdings</SectionLabel>
                        {controls}
                      </div>
                    )}
                    renderRow={(h) => (
                      <li
                        title={h.asset}
                        className="flex min-w-0 items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-accent/40"
                      >
                        <AssetGlyph ticker={h.ticker} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-semibold text-foreground">{h.ticker}</p>
                          <p className="truncate text-[11px] text-muted-foreground/75">
                            {h.sublabel}
                          </p>
                        </div>
                        <div className="min-w-0 max-w-[52%] shrink-0 text-right">
                          <p className="truncate font-mono text-xl leading-tight font-bold tracking-tight text-foreground tabular-nums">
                            {h.usd !== null ? formatFullUsd(h.usd) : formatTokenAmount(h.amount)}
                          </p>
                          <p className="truncate font-mono text-[11px] text-muted-foreground/75 tabular-nums">
                            {h.usd !== null && !h.isStable
                              ? `${formatTokenAmount(h.amount)} ${h.ticker}`
                              : h.usd === null
                                ? h.unpriced
                                  ? "unpriced"
                                  : h.ticker
                                : `${h.share.toFixed(h.share < 10 ? 1 : 0)}%`}
                          </p>
                        </div>
                      </li>
                    )}
                  />
                )}

                {balances.status === "ready" && (balances.data.positions?.length ?? 0) > 0 ? (
                  <div className="mt-5">
                    <SectionLabel>Positions</SectionLabel>
                    <ul className="-mx-2 mt-2.5 flex flex-col gap-1.5">
                      {balances.data.positions!.map((p, i) => {
                        const resolved = resolveAssetDisplay(p.qty.asset, assetDisplayOpts);
                        const ticker = resolved.symbol || formatAssetName(p.qty.asset);
                        const isLong = p.side.toLowerCase() === "long";
                        const isShort = p.side.toLowerCase() === "short";
                        const entryNum = p.entry_price != null ? Number(p.entry_price) : null;
                        const liqNum = p.liquidation_price != null ? Number(p.liquidation_price) : null;
                        const marginNum = p.margin ? Number(fmtScaled(p.margin.amount, p.margin.decimals)) : null;
                        const upnlNum = p.unrealized_pnl
                          ? Number(fmtScaled(p.unrealized_pnl.amount, p.unrealized_pnl.decimals))
                          : null;
                        const fundingNum = p.unsettled_funding
                          ? Number(fmtScaled(p.unsettled_funding.amount, p.unsettled_funding.decimals))
                          : null;
                        const hasPerpMeta =
                          p.leverage != null ||
                          entryNum != null ||
                          liqNum != null ||
                          marginNum != null ||
                          upnlNum != null ||
                          fundingNum != null ||
                          Boolean(p.position_id);
                        return (
                          <li
                            key={p.position_id ?? i}
                            className="flex min-w-0 flex-col gap-1.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-accent/40"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <AssetGlyph ticker={ticker} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate text-[13px] font-semibold text-foreground">{ticker}</p>
                                  <span
                                    className={cn(
                                      "rounded px-1 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider shrink-0",
                                      isLong
                                        ? "bg-emerald-500/15 text-emerald-500"
                                        : isShort
                                          ? "bg-rose-500/15 text-rose-500"
                                          : "bg-muted text-muted-foreground",
                                    )}
                                  >
                                    {p.side.toUpperCase()}
                                  </span>
                                  {p.leverage != null && (
                                    <span className="font-mono text-[10px] font-medium tabular-nums text-muted-foreground shrink-0">
                                      {Number(p.leverage.toFixed(2))}×
                                    </span>
                                  )}
                                  {p.position_id && (
                                    <span className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[9px] text-muted-foreground shrink-0">
                                      #{p.position_id}
                                    </span>
                                  )}
                                </div>
                                <p className="truncate text-[11px] text-muted-foreground/75 font-mono tabular-nums">
                                  {entryNum != null && Number.isFinite(entryNum)
                                    ? `Entry ${formatFullUsd(entryNum)}`
                                    : resolved.networkLabel ?? p.side}
                                </p>
                              </div>
                              <div className="shrink-0 text-right">
                                <p className="font-mono text-xl leading-tight font-bold tracking-tight text-foreground tabular-nums">
                                  {formatTokenAmount(Number(fmtScaled(String(p.qty.amount), p.qty.decimals)))}
                                </p>
                                {upnlNum != null && Number.isFinite(upnlNum) && (
                                  <p
                                    className={cn(
                                      "font-mono text-[11px] font-medium tabular-nums",
                                      upnlNum > 0
                                        ? "text-emerald-500"
                                        : upnlNum < 0
                                          ? "text-rose-500"
                                          : "text-muted-foreground",
                                    )}
                                  >
                                    {formatFullUsd(upnlNum, true)}
                                  </p>
                                )}
                              </div>
                            </div>
                            {hasPerpMeta && (
                              <div className="grid grid-cols-3 gap-x-2 gap-y-1 border-t border-border/40 pt-1.5 pl-11 font-mono text-[10px] tabular-nums">
                                {marginNum != null && Number.isFinite(marginNum) && (
                                  <div>
                                    <span className="text-muted-foreground/75">Margin </span>
                                    <span className="text-foreground/90">{formatFullUsd(marginNum)}</span>
                                  </div>
                                )}
                                {liqNum != null && Number.isFinite(liqNum) && (
                                  <div>
                                    <span className="text-muted-foreground/75">Liq </span>
                                    <span className="font-medium text-amber-500">{formatFullUsd(liqNum)}</span>
                                  </div>
                                )}
                                {fundingNum != null && Number.isFinite(fundingNum) && (
                                  <div>
                                    <span className="text-muted-foreground/75">Fund </span>
                                    <span
                                      className={cn(
                                        fundingNum > 0
                                          ? "text-emerald-500"
                                          : fundingNum < 0
                                            ? "text-rose-500"
                                            : "text-muted-foreground",
                                      )}
                                    >
                                      {formatFullUsd(fundingNum, true)}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
                {orbNetworks.length > 0 ? (
                  <div className="mt-6" data-testid="orb-networks-section">
                    <SectionLabel>Networks</SectionLabel>
                    <ul className="-mx-2 mt-2.5 flex flex-col gap-1">
                      {orbNetworks.map((net) => {
                        const reserveText = net.gasReserve
                          ? formatBaseUnits(net.gasReserve, net.nativeDecimals, net.nativeSymbol)
                          : null;
                        const busyThis = requestingNetwork === net.network;
                        return (
                          <li
                            key={net.network}
                            data-testid={`orb-network-row-${net.network}`}
                            className="flex min-w-0 items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-accent/40"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  net.enabled
                                    ? "bg-emerald-500"
                                    : net.pendingIssueId != null
                                      ? "bg-amber-500"
                                      : "bg-muted-foreground/40",
                                )}
                              />
                              <div className="min-w-0">
                                <p className="truncate text-[13px] font-medium text-foreground">{net.name}</p>
                                <p className="truncate font-mono text-[10.5px] text-muted-foreground/75">
                                  {net.enabled
                                    ? reserveText
                                      ? `${reserveText} reserve`
                                      : "Enabled"
                                    : net.pendingIssueId != null
                                      ? "Pending your approval"
                                      : "Available on " + networkThreadName}
                                </p>
                              </div>
                            </div>
                            {net.enabled ? (
                              <span className="shrink-0 font-mono text-[10.5px] text-emerald-600 dark:text-emerald-400">
                                Active
                              </span>
                            ) : orb.state !== "archived" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={net.pendingIssueId != null ? "default" : "outline"}
                                className="h-7 shrink-0 text-xs cursor-pointer"
                                disabled={busyThis}
                                data-testid={`enable-network-${net.network}`}
                                onClick={() => void handleRequestNetwork(net.network, net.pendingIssueId)}
                              >
                                {busyThis
                                  ? "Requesting…"
                                  : net.pendingIssueId != null
                                    ? "Review"
                                    : "Enable"}
                              </Button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </section>
            }
            running={({ attribution }) => (
              <section aria-label="Strategy">
                <SectionLabel>Running</SectionLabel>

                {orbDeployments.length > 0 ? (
                  <ul className="-mx-2 mt-2.5 flex max-w-sm flex-col gap-0.5">
                    {orbDeployments.map((d) => {
                      const name = deploymentDisplayName(d);
                      const attr = attribution.find((a) => a.name === name);
                      const isLiveState = d.state === "deployed" || d.state === "running";
                      const stateText = isLiveState ? null : d.state.replace(/_/g, " ");
                      return (
                        <li key={d.id}>
                          <Link
                            href={`/observatory/strategies/${d.template_id ?? d.version_id}?deployment=${d.id}`}
                            className="group flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-accent/40"
                          >
                            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary ring-1 ring-primary/20 ring-inset">
                              <GitCommitHorizontal className="size-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13px] font-semibold text-foreground">{name}</p>
                              {stateText || attr ? (
                                <p className="truncate text-[11px] text-muted-foreground/75">
                                  {stateText ? <span className="capitalize">{stateText}</span> : null}
                                  {stateText && attr ? " · " : ""}
                                  {attr ? `${attr.trades} ${attr.trades === 1 ? "trade" : "trades"}` : ""}
                                </p>
                              ) : null}
                            </div>
                            {attr ? (
                              <span
                                className={cn(
                                  "shrink-0 font-mono text-[13px] font-semibold tabular-nums",
                                  attr.pnl > 0
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : attr.pnl < 0
                                      ? "text-red-600 dark:text-red-400"
                                      : "text-foreground",
                                )}
                              >
                                {formatSignedUsd(attr.pnl)}
                              </span>
                            ) : null}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="mt-2.5 text-sm text-muted-foreground">
                    None ·{" "}
                    <Link href="/observatory/strategies" className="text-foreground underline-offset-4 hover:underline">
                      Studio
                    </Link>
                  </p>
                )}
              </section>
            )}
          />
        </div>
      ) : null}

      {/* TAB 2: THREADS */}
      {resolvedTab === "threads" ? (
        <section className="px-6 pt-1 pb-10">
          <SectionLabel meta={String((orb.threads ?? []).length)}>Threads</SectionLabel>

          <ul className="-mx-2 mt-2.5 flex max-w-2xl flex-col gap-0.5">
            {(orb.threads ?? []).map((a) => {
              const release = registryList.find((r) => r.hash === a.release_hash);
              return (
                <li
                  key={a.id}
                  className="group flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-sidebar-accent/40"
                >
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent/60 text-sidebar-accent-foreground">
                    <Cable className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[13px] font-semibold text-foreground">
                      {a.name}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground/75">
                      {a.role}
                      {release ? ` · v${release.version}` : ""}
                      {release?.trusted_by ? ` · trusted by ${release.trusted_by}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="mt-7 max-w-2xl space-y-3">
            {declaredCapabilityLines.length > 0 ? (
              <details>
                <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">
                  Capabilities ({declaredCapabilityLines.length})
                </summary>
                <ul className="mt-2.5 space-y-1 font-mono text-xs text-muted-foreground">
                  {declaredCapabilityLines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            <PhaseGaps orb={orb} registry={registry} />
          </div>
        </section>
      ) : null}

      {/* TAB 3: SETTINGS / CONNECT */}
      {resolvedTab === "settings" ? (
        <div className="flex flex-col gap-10 px-6 pt-1 pb-10">
          {orb.state !== "archived" ? <OrbNameSection orbId={orb.id} name={orb.name} /> : null}
          {showConnectionSection ? (
            <section>
              <div className="max-w-md space-y-5">
                <div>
                  <SectionLabel>{isThreadCustody ? "Credentials" : "Wallet"}</SectionLabel>
                  {isUnconnected && orb.last_error ? (
                    <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">{orb.last_error}</p>
                  ) : null}
                </div>

                {!isThreadCustody && orb.address ? (
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">Address</p>
                    <p className="break-all font-mono text-sm text-foreground">{orb.address}</p>
                  </div>
                ) : null}

                {hasConnectPanel || declaredFields.length > 0 || storedSecrets.length > 0 ? (
                  <div className="space-y-4" data-testid="orb-secrets">

                    {storedSecrets.length > 0 ? (
                      <div className="space-y-1">
                        <p className="text-xs text-muted-foreground">
                          Stored credentials ({storedSecrets.length})
                        </p>
                        <ul className="space-y-0.5 font-mono text-xs text-foreground">
                          {storedSecrets.map((name) => (
                            <li key={name}>{name}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {declaredFields.length > 0 ? (
                      <div className="space-y-3.5" data-testid="host-secret-form">
                        {declaredFields.map((field, idx) => {
                          const fieldKey = `${field.threadName}:${field.name}`;
                          return (
                            <div key={fieldKey} className="space-y-1.5">
                              <label
                                className="text-xs font-medium text-foreground"
                                htmlFor={`secret-${fieldKey}`}
                              >
                                {field.label}
                              </label>
                              <input
                                ref={idx === 0 ? firstSecretInputRef : undefined}
                                id={`secret-${fieldKey}`}
                                type="password"
                                autoComplete="new-password"
                                placeholder={field.placeholder ? undefined : field.label}
                                value={declaredSecrets[fieldKey] ?? ""}
                                onChange={(e) =>
                                  setDeclaredSecrets((prev) => ({
                                    ...prev,
                                    [fieldKey]: e.target.value,
                                  }))
                                }
                                className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none"
                              />
                              {field.placeholder ? (
                                <p className="text-xs text-muted-foreground break-words whitespace-pre-wrap">
                                  {field.placeholder}
                                </p>
                              ) : null}
                            </div>
                          );
                        })}
                        <div className="flex items-center gap-3 pt-1">
                          <Button
                            size="sm"
                            disabled={
                              orbInstanceId === null ||
                              !declaredFields.some((f) =>
                                Boolean(declaredSecrets[`${f.threadName}:${f.name}`]?.trim()),
                              )
                            }
                            className="active:scale-[0.96] transition-transform duration-150"
                            onClick={() => {
                              if (orbInstanceId === null) return;
                              const entries = declaredFields
                                .map(
                                  (f) =>
                                    [
                                      f.name,
                                      declaredSecrets[`${f.threadName}:${f.name}`]?.trim() ?? "",
                                    ] as const,
                                )
                                .filter(([, v]) => v.length > 0);
                              void Promise.all(
                                entries.map(([name, val]) =>
                                  putInstanceSecretRequest(orbInstanceId, name, val),
                                ),
                              )
                                .then(() => connectOrbRequest(orb.id))
                                .then(() => {
                                  toast.success("Credentials saved and connect requested");
                                  setDeclaredSecrets({});
                                  void queryClient.invalidateQueries({
                                    queryKey: instanceSecretsKey(orbInstanceId),
                                  });
                                  void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] });
                                })
                                .catch((e) =>
                                  toast.error(getApiErrorMessage(e, "Could not save credentials.")),
                                );
                            }}
                          >
                            Save &amp; Connect
                          </Button>
                          {isUnconnected ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-xs text-muted-foreground hover:text-foreground"
                              onClick={() =>
                                void connectOrbRequest(orb.id)
                                  .then(() => {
                                    toast.success("Connect requested");
                                    void queryClient.invalidateQueries({ queryKey: ["orb", orb.id] });
                                  })
                                  .catch((e) =>
                                    toast.error(getApiErrorMessage(e, "Could not connect.")),
                                  )
                              }
                            >
                              Retry connection
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {declaredFields.length === 0 ? (
                  <details className="pt-1">
                    <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
                      Custom secret
                    </summary>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        ref={firstSecretInputRef}
                        autoComplete="off"
                        placeholder="key name"
                        value={secretName}
                        onChange={(e) => setSecretName(e.target.value)}
                        className="h-9 w-28 rounded-lg border border-input bg-background px-2.5 text-xs"
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder="value"
                        value={secretValue}
                        onChange={(e) => setSecretValue(e.target.value)}
                        className="h-9 w-32 rounded-lg border border-input bg-background px-2.5 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={orbInstanceId === null || !secretName.trim() || !secretValue}
                        onClick={() => {
                          if (orbInstanceId === null) return;
                          void putInstanceSecretRequest(
                            orbInstanceId,
                            secretName.trim(),
                            secretValue,
                          )
                            .then(() => {
                              toast.success(`Saved secret ${secretName.trim()}`);
                              setSecretName("");
                              setSecretValue("");
                              void queryClient.invalidateQueries({
                                queryKey: instanceSecretsKey(orbInstanceId),
                              });
                            })
                            .catch((e) =>
                              toast.error(getApiErrorMessage(e, "Could not save secret.")),
                            );
                        }}
                      >
                        Save
                      </Button>
                    </div>
                  </details>
                ) : null}
              </div>
            </section>
          ) : null}

          {orb.state !== "archived" ? (
            <section
              className={cn(
                "flex items-center justify-between gap-4",
                showConnectionSection && "border-t border-border/60 pt-7",
              )}
            >
              <div>
                <h2 className="text-sm font-semibold text-foreground">Archive orb</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Stops trading. History stays readable.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setArchiveOpen(true)}
              >
                Archive
              </Button>
            </section>
          ) : null}
        </div>
      ) : null}

        </div>
      </div>

      {/* Right panel: the network thread's own UI, top to bottom */}
      {surfacesOpen && threadPane ? (
        <RightPane
          label="Orb surfaces"
          testId="orb-thread-panel"
          toggles={<PaneToggles />}
          title={
            surface === null ? null : (
              <>
                <button
                  type="button"
                  onClick={() => setSurface(null)}
                  aria-label="Back to the list"
                  className="relative -ml-1.5 grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-[background-color,color,scale] after:absolute after:-inset-1.5 hover:bg-sidebar-accent/60 hover:text-foreground active:scale-[0.96]"
                >
                  <ArrowLeft className="size-3.5" />
                </button>
                <span className="truncate text-[13px] font-medium text-foreground">
                  {surface.kind === "connect" ? "Connect" : surface.name}
                </span>
              </>
            )
          }
        >
          {threadPane}
        </RightPane>
      ) : null}

      <NetworkProposalDialog
        open={networkProposalModal !== null}
        onOpenChange={(o) => {
          if (!o) setNetworkProposalModal(null);
        }}
        sectorId={orb.sector_id}
        issueId={networkProposalModal?.issueId ?? null}
        proposal={networkProposalModal?.proposal}
        hostChain={networkProposalModal?.hostChain}
      />

      <ArchiveOrbDialog
        orbId={orb.id}
        sectorId={orb.sector_id}
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
      />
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
  if (lines.length === 0) return null;
  return (
    <details>
      <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">
        Unsupported modes ({lines.length})
      </summary>
      <ul className="mt-2.5 space-y-1 pl-4 list-disc text-xs text-muted-foreground">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

/** Settings → Name. Strategies name an orb by its id, so a rename changes only what you read, never what trades. */
function OrbNameSection({ orbId, name }: { orbId: number; name: string }) {
  const [draft, setDraft] = React.useState(name);
  React.useEffect(() => setDraft(name), [name]);
  const update = useUpdateOrb(orbId);
  const next = draft.trim();
  const changed = next.length > 0 && next !== name;
  const save = () => {
    if (changed) update.mutate({ name: next });
  };
  return (
    <section className="max-w-md space-y-2" data-testid="orb-name-section">
      <SectionLabel>Name</SectionLabel>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setDraft(name);
          }}
          aria-label="Orb name"
          maxLength={60}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2.5 text-sm text-foreground outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          data-testid="orb-name-input"
        />
        <Button type="submit" size="sm" variant="outline" disabled={!changed || update.isPending}>
          {update.isPending ? "Saving…" : "Rename"}
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">
        Strategies point at this orb by its id (#{orbId}), so renaming it changes nothing they do.
      </p>
    </section>
  );
}

/** The orb pane's empty state: what it can show, one row each, with a number key for each (1–9). */
function SurfacePicker({
  connect,
  choices,
  onPick,
}: {
  connect: boolean;
  choices: { hash: string; name: string; hasPanel: boolean }[];
  onPick: (c: "connect" | { hash: string; name: string }) => void;
}) {
  const rows: { key: string; label: string; sub: string; icon: React.ElementType; enabled: boolean; pick: () => void }[] = [
    ...(connect ? [{ key: "connect", label: "Connect", sub: "credentials", icon: KeyRound, enabled: true, pick: () => onPick("connect") }] : []),
    ...choices.map((c) => ({
      key: c.hash,
      label: c.name,
      sub: c.hasPanel ? "network" : "no panel",
      icon: Network,
      enabled: c.hasPanel,
      pick: () => onPick({ hash: c.hash, name: c.name }),
    })),
  ];
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const i = Number(e.key) - 1;
      const row = Number.isInteger(i) && i >= 0 ? rows[i] : undefined;
      if (row?.enabled) {
        e.preventDefault();
        row.pick();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className="grid flex-1 place-items-center px-6" data-testid="orb-surface-picker">
      <div className="w-full max-w-[280px]">
        <p className="mb-3 text-center text-[13px] font-medium text-foreground">Open a surface</p>
        <ul className="space-y-0.5">
          {rows.map((r, i) => (
            <li key={r.key}>
              <button
                type="button"
                disabled={!r.enabled}
                onClick={r.pick}
                data-testid={`orb-surface-${r.label}`}
                className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-foreground transition-colors hover:bg-sidebar-accent/60 focus-visible:bg-sidebar-accent/60 focus-visible:outline-none disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent"
              >
                <r.icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{r.label}</span>
                <span className="truncate text-xs text-muted-foreground">{r.sub}</span>
                {i < 9 ? (
                  <kbd className="ml-auto grid size-5 shrink-0 place-items-center rounded border border-sidebar-border font-sans text-[10px] text-muted-foreground">
                    {i + 1}
                  </kbd>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
