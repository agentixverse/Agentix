import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  Copy,
  KeyRound,
  Network,
  QrCode,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { encode as encodeQr } from "uqr";
import { getApiErrorDetail } from "@/api/client";
import { useSectorIssues } from "@/api/hooks/use-issues";
import {
  decryptBrowserSealedKey,
  generateBrowserExportKeyPair,
  transferEnded,
  useCheckProviderHealth,
  useCreateProviderConnection,
  useExportAddressKey,
  useOrbToOrbTransfer,
  useSectorProviderConnections,
  useSectorTreasuryOrbs,
  useTestProviderConnection,
  useTreasuryChains,
  useWalletProviders,
  useWithdrawFromOrb,
  type AddressNetworkEntry,
  type ChainEntry,
  type OrbAddressEntry,
  type OrbWalletEntry,
  type ProviderConnectionSummary,
  type ProviderDescriptorJson,
  type RetiredAddressEntry,
} from "@/api/hooks/use-treasury";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import { Skeleton } from "@/components/atoms/skeleton";
import { ErrorState } from "@/components/molecules/data-surface";
import { PAGE_CONTAINER, PageHeader } from "@/components/molecules/page-header";
import { NetworkProposalDialog } from "@/components/organisms/network-proposal-card";
import { useSectorStore } from "@/stores/sector-store";
import { formatBaseUnits, formatNetworkLabel } from "@/utils/asset-display";

export const Route = createFileRoute("/_main/observatory/treasury/")({
  component: SectorTreasuryPage,
});

function shortAddress(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 8)}…${addr.slice(-6)}`;
}

export function isLowOnGas(net: AddressNetworkEntry): boolean {
  if (!net.gasReserve || !net.nativeBalance) return false;
  try {
    return BigInt(net.nativeBalance) < BigInt(net.gasReserve);
  } catch {
    return false;
  }
}

export function isWalletProviderEnabled(providerId: string): boolean {
  return providerId === "local";
}

export function formatChainTypes(chainTypes: ProviderDescriptorJson["chainTypes"]): string {
  const entries = Object.entries(chainTypes ?? {});
  if (entries.length === 0) return "—";
  return entries
    .map(([ct, support]) => `${ct} (${(support?.accounts ?? []).join(", ")})`)
    .join(" · ");
}

/** Real ISO 18004 QR code rendered via `uqr` with a 4-module quiet zone. */
export function DepositQrCode({ payload }: { payload: string }) {
  const { data, size } = encodeQr(payload, { border: 4 });
  const cells: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < size; y++) {
    const row = data[y]!;
    for (let x = 0; x < size; x++) {
      if (row[x]) cells.push({ x, y });
    }
  }
  return (
    <svg
      role="img"
      aria-label={`QR code for ${payload}`}
      data-qr-payload={payload}
      viewBox={`0 0 ${size} ${size}`}
      className="size-36 rounded-lg border bg-white p-1.5 text-black"
    >
      <rect x={0} y={0} width={size} height={size} fill="#ffffff" />
      {cells.map((c) => (
        <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={1} height={1} fill="#000000" />
      ))}
    </svg>
  );
}

export function OrbsTabBody({
  isLoading,
  isError,
  error,
  onRetry,
  orbs,
  renderOrb,
}: {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  orbs: OrbWalletEntry[];
  renderOrb: (orb: OrbWalletEntry) => React.ReactNode;
}) {
  if (isLoading) {
    return (
      <div className="space-y-4" data-testid="treasury-orbs-skeleton">
        {Array.from({ length: 2 }).map((_, i) => (
          <Card key={i}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Skeleton className="size-4 rounded-sm" />
                  <Skeleton className="h-5 w-32" />
                </div>
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-lg border p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-5 w-14 rounded-full" />
                    <Skeleton className="h-4 w-36" />
                  </div>
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-7 w-24 rounded-md" />
                    <Skeleton className="h-7 w-20 rounded-md" />
                  </div>
                </div>
                <div className="space-y-2 border-t pt-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-4 w-28" />
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-7 w-18 rounded-md" />
                      <Skeleton className="h-7 w-20 rounded-md" />
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }
  if (isError) {
    return (
      <ErrorState
        message="Could not load sector orbs."
        detail={getApiErrorDetail(error) ?? (error instanceof Error ? error.message : String(error))}
        onRetry={onRetry}
      />
    );
  }
  if (orbs.length === 0) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          No wallet-backed orbs in this sector yet. Create an orb with a wallet thread to provision an address.
        </CardContent>
      </Card>
    );
  }
  return <>{orbs.map(renderOrb)}</>;
}

export function SectorTreasuryPage() {
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const orbsQuery = useSectorTreasuryOrbs(activeSectorId);
  const providersQuery = useSectorProviderConnections(activeSectorId);
  const catalogQuery = useWalletProviders();
  const chainsQuery = useTreasuryChains();
  const issuesState = useSectorIssues(activeSectorId ?? undefined);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [depositModal, setDepositModal] = useState<{ address: string; network: string; payload?: string } | null>(null);
  const [withdrawModal, setWithdrawModal] = useState<{ orb: OrbWalletEntry; network: string } | null>(null);
  const [o2oModal, setO2oModal] = useState<{ fromOrb: OrbWalletEntry; network: string } | null>(null);
  const [exportModal, setExportModal] = useState<{ addressId: string; address: string; mode: "browser-sealed" | "passphrase" | "none" } | null>(null);
  const [reviewProposalIssueId, setReviewProposalIssueId] = useState<number | null>(null);
  const [connectProvider, setConnectProvider] = useState<ProviderDescriptorJson | null>(null);

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  if (!activeSectorId) {
    return (
      <div className={PAGE_CONTAINER}>
        <p className="text-sm text-muted-foreground">
          Select a live sector to view its Treasury.
        </p>
      </div>
    );
  }

  const sectorId = activeSectorId;
  const connections = providersQuery.data ?? [];
  const connectionById = new Map(connections.map((c) => [c.id, c]));
  const chains = chainsQuery.data ?? [];
  const chainByCaip2 = new Map(chains.map((c) => [c.caip2, c]));
  const orbs = orbsQuery.data?.orbs ?? [];
  const retired = orbsQuery.data?.retiredAddresses ?? [];
  const openNetworkIssues = (issuesState.status === "ready" ? issuesState.data : []).filter(
    (i) => i.state === "open" && i.kind === "network_proposed",
  );

  return (
    <div className={PAGE_CONTAINER} data-testid="sector-treasury-page" data-sector-id={String(sectorId)}>
      <PageHeader
        title="Treasury"
        subtitle="Orb wallets, addresses, and wallet providers for this sector."
      />

      <Tabs defaultValue="orbs" className="flex w-full flex-col gap-4">
        <TabsList className="w-fit">
          <TabsTrigger value="orbs">
            Orbs
            {orbsQuery.isPending ? (
              <Skeleton className="h-3.5 w-4 rounded-sm" />
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{orbs.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="providers">
            Providers
            {providersQuery.isPending ? (
              <Skeleton className="h-3.5 w-4 rounded-sm" />
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{connections.length}</span>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="orbs" className="mt-0 space-y-4">
          <OrbsTabBody
            isLoading={orbsQuery.isLoading}
            isError={orbsQuery.isError}
            error={orbsQuery.error}
            onRetry={() => void orbsQuery.refetch()}
            orbs={orbs}
            renderOrb={(orb) => (
              <OrbWalletCard
                key={orb.orbId}
                orb={orb}
                connectionById={connectionById}
                chains={chains}
                chainByCaip2={chainByCaip2}
                pendingNetworkIssues={openNetworkIssues.filter((i) => i.orb_id === orb.orbId)}
                copiedKey={copiedKey}
                onCopy={handleCopy}
                onDeposit={(address, network, payload) => setDepositModal({ address, network, payload })}
                onWithdraw={(network) => setWithdrawModal({ orb, network })}
                onOrbToOrb={(network) => setO2oModal({ fromOrb: orb, network })}
                onExport={(addr) => {
                  const conn = connectionById.get(addr.providerConnectionId);
                  setExportModal({
                    addressId: addr.id,
                    address: addr.address,
                    mode: conn?.export ?? "passphrase",
                  });
                }}
                onReviewProposal={(issueId) => setReviewProposalIssueId(issueId)}
              />
            )}
          />

          {retired.length > 0 ? (
            <Card data-testid="retired-addresses-section">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Retired Addresses</CardTitle>
                <CardDescription>
                  Legacy root addresses from before 12.3k. Export-only so funds are never stranded.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {retired.map((r: RetiredAddressEntry) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{r.chainType}</Badge>
                      <span className="font-mono text-xs">{shortAddress(r.address)}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setExportModal({
                          addressId: r.id,
                          address: r.address,
                          mode: "passphrase",
                        })
                      }
                    >
                      <KeyRound className="mr-1.5 size-3.5" />
                      Export
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="providers" className="mt-0 space-y-4">
          <ProvidersSection
            sectorId={sectorId}
            connections={connections}
            catalog={catalogQuery.data ?? []}
            isLoading={providersQuery.isLoading || catalogQuery.isLoading}
            error={providersQuery.error ?? catalogQuery.error}
            onRetry={() => {
              void providersQuery.refetch();
              void catalogQuery.refetch();
            }}
            onConnect={(provider) => {
              if (!isWalletProviderEnabled(provider.id)) return;
              setConnectProvider(provider);
            }}
          />
        </TabsContent>
      </Tabs>

      {depositModal ? (
        <Dialog open onOpenChange={(o) => !o && setDepositModal(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Deposit Address</DialogTitle>
              <DialogDescription>
                Send funds on {formatNetworkLabel(depositModal.network, chains) ?? depositModal.network} to this orb address.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-3 py-2">
              {depositModal.payload ? <DepositQrCode payload={depositModal.payload} /> : null}
              <code className="rounded bg-muted px-2 py-1 text-xs break-all">{depositModal.address}</code>
              {depositModal.payload ? (
                <code className="text-[11px] text-muted-foreground break-all">{depositModal.payload}</code>
              ) : null}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => handleCopy("deposit", depositModal.address)}>
                {copiedKey === "deposit" ? <Check className="mr-1.5 size-4" /> : <Copy className="mr-1.5 size-4" />}
                Copy Address
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {withdrawModal ? (
        <WithdrawDialog
          sectorId={sectorId}
          orb={withdrawModal.orb}
          network={withdrawModal.network}
          onClose={() => setWithdrawModal(null)}
        />
      ) : null}

      {o2oModal ? (
        <OrbToOrbDialog
          sectorId={sectorId}
          fromOrb={o2oModal.fromOrb}
          orbs={orbs}
          network={o2oModal.network}
          onClose={() => setO2oModal(null)}
        />
      ) : null}

      {exportModal ? (
        <ExportKeyDialog
          sectorId={sectorId}
          addressId={exportModal.addressId}
          address={exportModal.address}
          mode={exportModal.mode}
          onClose={() => setExportModal(null)}
        />
      ) : null}

      {connectProvider && isWalletProviderEnabled(connectProvider.id) ? (
        <ConnectProviderDialog
          sectorId={sectorId}
          provider={connectProvider}
          onClose={() => setConnectProvider(null)}
        />
      ) : null}

      <NetworkProposalDialog
        open={reviewProposalIssueId !== null}
        onOpenChange={(o) => {
          if (!o) setReviewProposalIssueId(null);
        }}
        sectorId={sectorId}
        issueId={reviewProposalIssueId}
      />
    </div>
  );
}

function OrbWalletCard({
  orb,
  connectionById,
  chains,
  chainByCaip2,
  pendingNetworkIssues,
  copiedKey,
  onCopy,
  onDeposit,
  onWithdraw,
  onOrbToOrb,
  onExport,
  onReviewProposal,
}: {
  orb: OrbWalletEntry;
  connectionById: Map<string, ProviderConnectionSummary>;
  chains: ChainEntry[];
  chainByCaip2: Map<string, ChainEntry>;
  pendingNetworkIssues: Array<{ id: number; summary: string }>;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  onDeposit: (address: string, network: string, payload?: string) => void;
  onWithdraw: (network: string) => void;
  onOrbToOrb: (network: string) => void;
  onExport: (addr: OrbAddressEntry) => void;
  onReviewProposal: (issueId: number) => void;
}) {
  return (
    <Card data-testid={`orb-wallet-${orb.orbId}`} data-archived={orb.archived ? "true" : "false"}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wallet className="size-4 text-muted-foreground" />
            <CardTitle className="text-base">{orb.orbName}</CardTitle>
            {orb.archived ? <Badge variant="secondary">Archived (read-only)</Badge> : null}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {pendingNetworkIssues.length > 0 ? (
          <div className="space-y-1.5" data-testid={`orb-pending-networks-${orb.orbId}`}>
            {pendingNetworkIssues.map((issue) => (
              <div
                key={issue.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/[0.06] px-3 py-2 text-xs"
              >
                <span className="flex items-center gap-2 text-foreground">
                  <Network className="size-3.5 shrink-0 text-primary" />
                  <span>{issue.summary}</span>
                </span>
                <Button size="sm" variant="default" className="h-7 text-xs" onClick={() => onReviewProposal(issue.id)}>
                  Review request
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {orb.addresses.length === 0 ? (
          <p className="text-xs text-muted-foreground">No wallet addresses provisioned for this orb.</p>
        ) : (
          orb.addresses.map((addr) => {
            const conn = connectionById.get(addr.providerConnectionId);
            return (
              <div key={addr.id} className="rounded-lg border p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{addr.chainType === "eip155" ? "EVM" : addr.chainType}</Badge>
                    <span className="text-xs font-medium">{conn?.name ?? addr.providerConnectionId}</span>
                    <span className="font-mono text-xs text-muted-foreground">{shortAddress(addr.address)}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-6"
                      onClick={() => onCopy(addr.id, addr.address)}
                      aria-label="Copy address"
                    >
                      {copiedKey === addr.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    </Button>
                  </div>
                  {!orb.archived ? (
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => onExport(addr)}>
                        <KeyRound className="mr-1.5 size-3.5" />
                        Export
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-2">
                  {addr.networks.map((net) => {
                    const lowGas = isLowOnGas(net);
                    const payload = net.depositQrPayload;
                    const chainInfo = chainByCaip2.get(net.network);
                    const networkName = formatNetworkLabel(net.network, chains) ?? net.network;
                    const nativeDecimals =
                      chainInfo?.native_decimals ??
                      chainInfo?.decimals ??
                      (addr.chainType === "solana" ? 9 : 18);
                    const nativeSymbol = chainInfo?.native ?? (addr.chainType === "solana" ? "SOL" : "ETH");
                    const formattedReserve = net.gasReserve
                      ? formatBaseUnits(net.gasReserve, nativeDecimals, nativeSymbol)
                      : null;
                    return (
                      <div
                        key={net.network}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-foreground">{networkName}</span>
                            <span className="font-mono text-[11px] text-muted-foreground/75">{net.network}</span>
                            {formattedReserve ? (
                              <span className="text-muted-foreground">· {formattedReserve} reserve</span>
                            ) : null}
                            {lowGas ? (
                              <Badge variant="destructive" className="gap-1">
                                <AlertTriangle className="size-3" />
                                Low on gas
                              </Badge>
                            ) : null}
                          </div>
                          {net.balances && net.balances.length > 0 ? (
                            <div className="flex flex-wrap gap-2 text-muted-foreground">
                              {net.balances.map((b) => (
                                <span key={b.asset} className="font-mono">
                                  {b.symbol ?? b.asset}: {b.amount}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {!orb.archived ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onDeposit(addr.address, net.network, payload)}
                            >
                              <QrCode className="mr-1 size-3.5" />
                              Deposit
                            </Button>
                          ) : null}
                          <Button size="sm" variant="outline" onClick={() => onWithdraw(net.network)}>
                            <ArrowUpRight className="mr-1 size-3.5" />
                            Withdraw
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => onOrbToOrb(net.network)}>
                            <ArrowLeftRight className="mr-1 size-3.5" />
                            Orb-to-Orb
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

export function SupportedProvidersGrid({
  catalog,
  onConnect,
}: {
  catalog: ProviderDescriptorJson[];
  onConnect: (provider: ProviderDescriptorJson) => void;
}) {
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Supported Providers</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {catalog.map((p) => {
          const enabled = isWalletProviderEnabled(p.id);
          return (
            <Card
              key={p.id}
              data-testid={`wallet-provider-card-${p.id}`}
              aria-disabled={!enabled ? "true" : undefined}
              className={!enabled ? "opacity-50 cursor-not-allowed bg-muted/30" : undefined}
            >
              <CardContent className="flex items-center justify-between gap-3 py-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm">{p.name}</span>
                    <Badge variant="secondary">{p.custody}</Badge>
                    {!enabled ? (
                      <Badge variant="outline" className="text-muted-foreground">
                        Coming soon
                      </Badge>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {formatChainTypes(p.chainTypes)}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!enabled}
                  aria-disabled={!enabled ? "true" : undefined}
                  className={!enabled ? "cursor-not-allowed" : undefined}
                  onClick={() => {
                    if (!enabled) return;
                    onConnect(p);
                  }}
                >
                  Connect
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function ProvidersSection({
  sectorId,
  connections,
  catalog,
  isLoading,
  error,
  onRetry,
  onConnect,
}: {
  sectorId: number;
  connections: ProviderConnectionSummary[];
  catalog: ProviderDescriptorJson[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onConnect: (provider: ProviderDescriptorJson) => void;
}) {
  const healthMut = useCheckProviderHealth(sectorId);

  if (isLoading) {
    return (
      <div className="space-y-6" data-testid="treasury-providers-skeleton">
        <div className="space-y-3">
          <Skeleton className="h-3.5 w-32" />
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Card key={i}>
                <CardContent className="flex items-center justify-between gap-3 py-4">
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-4 w-28" />
                      <Skeleton className="h-5 w-16 rounded-full" />
                    </div>
                    <Skeleton className="h-3.5 w-44" />
                  </div>
                  <Skeleton className="h-8 w-20 rounded-md" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <ErrorState
        message="Could not load wallet providers."
        detail={getApiErrorDetail(error) ?? (error instanceof Error ? error.message : String(error))}
        onRetry={onRetry}
      />
    );
  }

  return (
    <div className="space-y-6">
      {connections.length > 0 ? (
        <div className="space-y-3">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Connected</h3>
          <div className="space-y-3">
            {connections.map((c) => (
              <Card key={c.id}>
                <CardContent className="flex items-center justify-between py-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Wallet className="size-4 text-muted-foreground" />
                      <span className="font-medium text-sm">{c.name}</span>
                      <Badge variant="outline">{c.provider}</Badge>
                      <Badge variant="secondary">{c.custody}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatChainTypes(c.chainTypes)} · {c.addressCount} address{c.addressCount === 1 ? "" : "es"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={c.health.ok ? "default" : "destructive"}>
                      {c.health.ok ? "Healthy" : "Unhealthy"}
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={healthMut.isPending}
                      onClick={() => healthMut.mutate(c.id)}
                    >
                      <RefreshCw className="mr-1.5 size-3.5" />
                      Check
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ) : null}

      <SupportedProvidersGrid catalog={catalog} onConnect={onConnect} />
    </div>
  );
}

function WithdrawDialog({
  sectorId,
  orb,
  network,
  onClose,
}: {
  sectorId: number;
  orb: OrbWalletEntry;
  network: string;
  onClose: () => void;
}) {
  const [toAddress, setToAddress] = useState("");
  const [asset, setAsset] = useState("native");
  const [amount, setAmount] = useState("");
  const [transferId, setTransferId] = useState(() => crypto.randomUUID());
  const [err, setErr] = useState<string | null>(null);
  const withdrawMut = useWithdrawFromOrb(sectorId);

  const submit = async () => {
    setErr(null);
    try {
      await withdrawMut.mutateAsync({
        orbId: orb.orbId,
        toAddress,
        asset,
        amount,
        amountUnits: "human",
        chain: network,
        transferId,
      });
      onClose();
    } catch (e) {
      if (transferEnded(e)) setTransferId(crypto.randomUUID());
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Withdraw from {orb.orbName}</DialogTitle>
          <DialogDescription>Network: {network}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Destination address</Label>
            <Input value={toAddress} onChange={(e) => setToAddress(e.target.value)} placeholder="0x... or base58 address" />
          </div>
          <div>
            <Label>Asset</Label>
            <Input value={asset} onChange={(e) => setAsset(e.target.value)} placeholder="native or token address / mint" />
          </div>
          <div>
            <Label>Amount</Label>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1.0" />
          </div>
          {err ? <p className="text-xs text-destructive">{err}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!toAddress || !amount || withdrawMut.isPending} onClick={submit}>
            Withdraw
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OrbToOrbDialog({
  sectorId,
  fromOrb,
  orbs,
  network,
  onClose,
}: {
  sectorId: number;
  fromOrb: OrbWalletEntry;
  orbs: OrbWalletEntry[];
  network: string;
  onClose: () => void;
}) {
  const peers = orbs.filter((o) => o.orbId !== fromOrb.orbId);
  const [toOrbId, setToOrbId] = useState(String(peers[0]?.orbId ?? ""));
  const [asset, setAsset] = useState("native");
  const [amount, setAmount] = useState("");
  const [transferId, setTransferId] = useState(() => crypto.randomUUID());
  const [err, setErr] = useState<string | null>(null);
  const o2oMut = useOrbToOrbTransfer(sectorId);

  const submit = async () => {
    setErr(null);
    try {
      await o2oMut.mutateAsync({
        fromOrbId: fromOrb.orbId,
        toOrbId: Number(toOrbId),
        asset,
        amount,
        amountUnits: "human",
        chain: network,
        transferId,
      });
      onClose();
    } catch (e) {
      if (transferEnded(e)) setTransferId(crypto.randomUUID());
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Orb-to-Orb from {fromOrb.orbName}</DialogTitle>
          <DialogDescription>Network: {network}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Destination Orb ID</Label>
            <Input value={toOrbId} onChange={(e) => setToOrbId(e.target.value)} placeholder="Orb ID" />
          </div>
          <div>
            <Label>Asset</Label>
            <Input value={asset} onChange={(e) => setAsset(e.target.value)} placeholder="native or token address / mint" />
          </div>
          <div>
            <Label>Amount</Label>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1.0" />
          </div>
          {err ? <p className="text-xs text-destructive">{err}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!toOrbId || !amount || o2oMut.isPending} onClick={submit}>
            Transfer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportKeyDialog({
  sectorId,
  addressId,
  address,
  mode,
  onClose,
}: {
  sectorId: number;
  addressId: string;
  address: string;
  mode: "browser-sealed" | "passphrase" | "none";
  onClose: () => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const exportMut = useExportAddressKey(sectorId);

  const runExport = async () => {
    setErr(null);
    try {
      if (mode === "browser-sealed") {
        const kp = await generateBrowserExportKeyPair();
        const res = await exportMut.mutateAsync({ addressId, browserPublicKeySpki: kp.publicKeySpkiBase64 });
        const plain = await decryptBrowserSealedKey(res.ciphertext, kp.privateKey);
        setResult(plain);
      } else {
        const res = await exportMut.mutateAsync({ addressId, passphrase });
        setResult(res.ciphertext);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export Key</DialogTitle>
          <DialogDescription className="font-mono text-xs">{address}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {mode === "passphrase" ? (
            <div>
              <Label>Passphrase</Label>
              <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
            </div>
          ) : null}
          {result ? <code className="block rounded bg-muted p-2 text-xs break-all">{result}</code> : null}
          {err ? <p className="text-xs text-destructive">{err}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={exportMut.isPending} onClick={runExport}>Export</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConnectProviderDialog({
  sectorId,
  provider,
  onClose,
}: {
  sectorId: number;
  provider: ProviderDescriptorJson;
  onClose: () => void;
}) {
  const [name, setName] = useState(provider.name);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const testMut = useTestProviderConnection(sectorId);
  const createMut = useCreateProviderConnection(sectorId);

  if (!isWalletProviderEnabled(provider.id)) return null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect {provider.name}</DialogTitle>
          <DialogDescription>Configure a {provider.name} connection for this sector.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Connection Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Primary ${provider.name}`} />
          </div>
          {provider.config.map((f) => (
            <div key={f.key}>
              <Label>{f.label}</Label>
              <Input
                type={f.kind === "secret" ? "password" : "text"}
                value={config[f.key] ?? ""}
                onChange={(e) => setConfig((prev) => ({ ...prev, [f.key]: e.target.value }))}
                placeholder={f.placeholder}
              />
            </div>
          ))}
          {testMsg ? <p className="text-xs text-muted-foreground">{testMsg}</p> : null}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={testMut.isPending}
            onClick={async () => {
              const r = await testMut.mutateAsync({ provider: provider.id, config });
              setTestMsg(`${r.ok ? "OK" : "Failed"}: ${r.detail}`);
            }}
          >
            Test
          </Button>
          <Button
            disabled={!name.trim() || createMut.isPending}
            onClick={async () => {
              await createMut.mutateAsync({ name: name.trim(), provider: provider.id, config });
              onClose();
            }}
          >
            Connect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
