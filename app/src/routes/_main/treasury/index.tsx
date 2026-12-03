import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  Copy,
  Folder,
  KeyRound,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Shield,
  Trash2,
  Wallet,
} from "lucide-react";
import { encode as encodeQr } from "uqr";
import {
  decryptBrowserSealedKey,
  generateBrowserExportKeyPair,
  transferEnded,
  useAddAddressNetwork,
  useAddAllowlistEntry,
  useCheckEngineHealth,
  useCreateEngineConnection,
  useExportAddressKey,
  useOrbToOrbTransfer,
  useRemoveAllowlistEntry,
  useSectorAllowlist,
  useSectorEngineConnections,
  useSectorTreasuryFolders,
  useTestEngineConnection,
  useTreasuryChains,
  useWalletEngines,
  useWithdrawFromOrb,
  wholeUnitsToBaseUnits,
  type AddressNetworkEntry,
  type ChainEntry,
  type EngineConnectionSummary,
  type EngineDescriptorJson,
  type OrbAddressEntry,
  type OrbFolderEntry,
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
import { useSectorStore } from "@/stores/sector-store";

export const Route = createFileRoute("/_main/treasury/")({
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

export function formatChainTypes(chainTypes: EngineDescriptorJson["chainTypes"]): string {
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

export function SectorTreasuryPage() {
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const foldersQuery = useSectorTreasuryFolders(activeSectorId);
  const enginesQuery = useSectorEngineConnections(activeSectorId);
  const catalogQuery = useWalletEngines();
  const allowlistQuery = useSectorAllowlist(activeSectorId);
  const chainsQuery = useTreasuryChains();

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [depositModal, setDepositModal] = useState<{ address: string; network: string; payload?: string } | null>(null);
  const [withdrawModal, setWithdrawModal] = useState<{ orb: OrbFolderEntry; network: string } | null>(null);
  const [o2oModal, setO2oModal] = useState<{ fromOrb: OrbFolderEntry; network: string } | null>(null);
  const [exportModal, setExportModal] = useState<{ addressId: string; address: string; mode: "browser-sealed" | "passphrase" | "none" } | null>(null);
  const [addNetworkModal, setAddNetworkModal] = useState<OrbAddressEntry | null>(null);
  const [addEngineOpen, setAddEngineOpen] = useState(false);

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  if (!activeSectorId) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Select a live sector to view its Treasury.
      </div>
    );
  }

  const sectorId = activeSectorId;
  const connections = enginesQuery.data ?? [];
  const connectionById = new Map(connections.map((c) => [c.id, c]));
  const folders = foldersQuery.data?.orbs ?? [];
  const retired = foldersQuery.data?.retiredAddresses ?? [];
  const allowlist = allowlistQuery.data ?? [];

  return (
    <div className="flex flex-col gap-6 p-6" data-testid="sector-treasury-page" data-sector-id={String(sectorId)}>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Treasury</h1>
          <p className="text-sm text-muted-foreground">
            Orb folders, addresses, networks, and installed engines for this sector.
          </p>
        </div>
        <Button size="sm" onClick={() => setAddEngineOpen(true)}>
          <Plus className="mr-1.5 size-4" />
          Add Engine
        </Button>
      </div>

      <Tabs defaultValue="folders" className="w-full">
        <TabsList>
          <TabsTrigger value="folders">Folders ({folders.length})</TabsTrigger>
          <TabsTrigger value="engines">Engines ({connections.length})</TabsTrigger>
          <TabsTrigger value="allowlist">Allowlist ({allowlist.length})</TabsTrigger>
          <TabsTrigger value="chains">Chains ({(chainsQuery.data ?? []).length})</TabsTrigger>
        </TabsList>

        <TabsContent value="folders" className="mt-4 space-y-4">
          {foldersQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading sector folders...
            </div>
          ) : folders.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                No orb folders in this sector yet. Create an orb with a wallet thread to provision an address.
              </CardContent>
            </Card>
          ) : (
            folders.map((orb) => (
              <OrbFolderCard
                key={orb.orbId}
                orb={orb}
                connectionById={connectionById}
                copiedKey={copiedKey}
                onCopy={handleCopy}
                onDeposit={(address, network, payload) => setDepositModal({ address, network, payload })}
                onWithdraw={(network) => setWithdrawModal({ orb, network })}
                onOrbToOrb={(network) => setO2oModal({ fromOrb: orb, network })}
                onExport={(addr) => {
                  const conn = connectionById.get(addr.engineConnectionId);
                  setExportModal({
                    addressId: addr.id,
                    address: addr.address,
                    mode: conn?.export ?? "passphrase",
                  });
                }}
                onAddNetwork={(addr) => setAddNetworkModal(addr)}
              />
            ))
          )}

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

        <TabsContent value="engines" className="mt-4 space-y-4">
          <EnginesSection
            sectorId={sectorId}
            connections={connections}
            catalog={catalogQuery.data ?? []}
            onAdd={() => setAddEngineOpen(true)}
          />
        </TabsContent>

        <TabsContent value="allowlist" className="mt-4 space-y-4">
          <AllowlistSection sectorId={sectorId} entries={allowlist} />
        </TabsContent>

        <TabsContent value="chains" className="mt-4 space-y-3">
          {(chainsQuery.data ?? []).map((c) => (
            <Card key={c.caip2}>
              <CardContent className="flex items-center justify-between py-3">
                <div>
                  <div className="font-medium text-sm">
                    {c.name} <span className="font-mono text-xs text-muted-foreground">({c.caip2})</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{c.nodes.join(", ")}</div>
                </div>
                <Badge variant={c.healthy ? "default" : "destructive"}>
                  {c.healthy ? "Healthy" : "Unhealthy"}
                </Badge>
              </CardContent>
            </Card>
          ))}
        </TabsContent>
      </Tabs>

      {depositModal ? (
        <Dialog open onOpenChange={(o) => !o && setDepositModal(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Deposit Address</DialogTitle>
              <DialogDescription>Send funds on {depositModal.network} to this orb address.</DialogDescription>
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
          allowlist={allowlist}
          onClose={() => setWithdrawModal(null)}
        />
      ) : null}

      {o2oModal ? (
        <OrbToOrbDialog
          sectorId={sectorId}
          fromOrb={o2oModal.fromOrb}
          orbs={folders}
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

      {addEngineOpen ? (
        <AddEngineDialog
          sectorId={sectorId}
          catalog={catalogQuery.data ?? []}
          onClose={() => setAddEngineOpen(false)}
        />
      ) : null}

      {addNetworkModal ? (
        <AddNetworkDialog
          sectorId={sectorId}
          address={addNetworkModal}
          chains={chainsQuery.data ?? []}
          onClose={() => setAddNetworkModal(null)}
        />
      ) : null}
    </div>
  );
}

function OrbFolderCard({
  orb,
  connectionById,
  copiedKey,
  onCopy,
  onDeposit,
  onWithdraw,
  onOrbToOrb,
  onExport,
  onAddNetwork,
}: {
  orb: OrbFolderEntry;
  connectionById: Map<string, EngineConnectionSummary>;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  onDeposit: (address: string, network: string, payload?: string) => void;
  onWithdraw: (network: string) => void;
  onOrbToOrb: (network: string) => void;
  onExport: (addr: OrbAddressEntry) => void;
  onAddNetwork: (addr: OrbAddressEntry) => void;
}) {
  return (
    <Card data-testid={`orb-folder-${orb.orbId}`} data-archived={orb.archived ? "true" : "false"}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Folder className="size-4 text-muted-foreground" />
            <CardTitle className="text-base">{orb.orbName}</CardTitle>
            {orb.archived ? <Badge variant="secondary">Archived (read-only)</Badge> : null}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {orb.addresses.length === 0 ? (
          <p className="text-xs text-muted-foreground">No wallet addresses provisioned for this orb.</p>
        ) : (
          orb.addresses.map((addr) => {
            const conn = connectionById.get(addr.engineConnectionId);
            return (
              <div key={addr.id} className="rounded-lg border p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{addr.chainType}</Badge>
                    <span className="text-xs font-medium">{conn?.name ?? addr.engineConnectionId}</span>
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
                      <Button size="sm" variant="outline" onClick={() => onAddNetwork(addr)}>
                        <Plus className="mr-1 size-3.5" />
                        Add network
                      </Button>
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
                    return (
                      <div
                        key={net.network}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium">{net.network}</span>
                            {net.gasReserve ? (
                              <span className="text-muted-foreground">reserve: {net.gasReserve}</span>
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

function EnginesSection({
  sectorId,
  connections,
  catalog,
  onAdd,
}: {
  sectorId: number;
  connections: EngineConnectionSummary[];
  catalog: EngineDescriptorJson[];
  onAdd: () => void;
}) {
  const healthMut = useCheckEngineHealth(sectorId);

  return (
    <div className="space-y-4">
      {connections.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground space-y-3">
            <p>No engine connections installed in this sector.</p>
            <Button size="sm" onClick={onAdd}>
              <Plus className="mr-1.5 size-4" />
              Add Engine
            </Button>
          </CardContent>
        </Card>
      ) : (
        connections.map((c) => (
          <Card key={c.id}>
            <CardContent className="flex items-center justify-between py-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Wallet className="size-4 text-muted-foreground" />
                  <span className="font-medium text-sm">{c.name}</span>
                  <Badge variant="outline">{c.engine}</Badge>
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
        ))
      )}

      {catalog.length > 0 ? (
        <div className="space-y-2 pt-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Available Engines</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {catalog.map((e) => (
              <Card key={e.id}>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm">{e.name}</CardTitle>
                  <CardDescription className="text-xs">{formatChainTypes(e.chainTypes)}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AllowlistSection({
  sectorId,
  entries,
}: {
  sectorId: number;
  entries: Array<{ chain: string; address: string; label: string; mature: boolean; maturesAt: number }>;
}) {
  const [chain, setChain] = useState("eip155:177");
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const addMut = useAddAllowlistEntry(sectorId);
  const rmMut = useRemoveAllowlistEntry(sectorId);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Shield className="size-4" />
            Withdrawal Allowlist (24h waiting period)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <Input value={chain} onChange={(e) => setChain(e.target.value)} placeholder="eip155:177 or solana:5eykt4..." />
            <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="0x... or base58 address" />
            <div className="flex gap-2">
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label" />
              <Button
                size="sm"
                disabled={!address.trim() || !chain.trim() || addMut.isPending}
                onClick={async () => {
                  setErr(null);
                  try {
                    await addMut.mutateAsync({ chain: chain.trim(), address: address.trim(), label: label.trim() || "External" });
                    setAddress("");
                    setLabel("");
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                Add
              </Button>
            </div>
          </div>
          {err && <p className="text-xs text-destructive">{err}</p>}

          {entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">No allowlisted withdrawal addresses in this sector.</p>
          ) : (
            <div className="space-y-2">
              {entries.map((entry) => (
                <div
                  key={`${entry.chain}:${entry.address}`}
                  className="flex items-center justify-between rounded-md border px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{entry.chain}</Badge>
                    <span className="font-medium">{entry.label}</span>
                    <span className="font-mono text-muted-foreground">{shortAddress(entry.address)}</span>
                    <Badge variant={entry.mature ? "default" : "secondary"}>
                      {entry.mature ? "Mature" : "24h wait"}
                    </Badge>
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    onClick={() => rmMut.mutate({ chain: entry.chain, address: entry.address })}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function WithdrawDialog({
  sectorId,
  orb,
  network,
  allowlist,
  onClose,
}: {
  sectorId: number;
  orb: OrbFolderEntry;
  network: string;
  allowlist: Array<{ chain: string; address: string; label: string; mature: boolean }>;
  onClose: () => void;
}) {
  const mature = allowlist.filter((e) => e.chain === network && e.mature);
  const [toAddress, setToAddress] = useState(mature[0]?.address ?? "");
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
            <Label>Destination (allowlisted & mature)</Label>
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
  fromOrb: OrbFolderEntry;
  orbs: OrbFolderEntry[];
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

function AddEngineDialog({
  sectorId,
  catalog,
  onClose,
}: {
  sectorId: number;
  catalog: EngineDescriptorJson[];
  onClose: () => void;
}) {
  const [engineId, setEngineId] = useState(catalog[0]?.id ?? "local");
  const [name, setName] = useState("");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const testMut = useTestEngineConnection(sectorId);
  const createMut = useCreateEngineConnection(sectorId);
  const selected = catalog.find((e) => e.id === engineId);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Engine Connection</DialogTitle>
          <DialogDescription>Install a wallet engine for this sector.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Engine</Label>
            <select
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              value={engineId}
              onChange={(e) => {
                setEngineId(e.target.value);
                setConfig({});
              }}
            >
              {catalog.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} — {formatChainTypes(e.chainTypes)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label>Connection Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Primary Local" />
          </div>
          {(selected?.config ?? []).map((f) => (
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
              const r = await testMut.mutateAsync({ engine: engineId, config });
              setTestMsg(`${r.ok ? "OK" : "Failed"}: ${r.detail}`);
            }}
          >
            Test
          </Button>
          <Button
            disabled={!name.trim() || createMut.isPending}
            onClick={async () => {
              await createMut.mutateAsync({ name: name.trim(), engine: engineId, config });
              onClose();
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddNetworkDialog({
  sectorId,
  address,
  chains,
  onClose,
}: {
  sectorId: number;
  address: OrbAddressEntry;
  chains: ChainEntry[];
  onClose: () => void;
}) {
  const existing = new Set(address.networks.map((n) => n.network));
  const available = chains.filter(
    (c) => c.caip2.startsWith(`${address.chainType}:`) && !existing.has(c.caip2),
  );
  const [network, setNetwork] = useState(available[0]?.caip2 ?? "");
  const [gasReserveWhole, setGasReserveWhole] = useState("1");
  const [err, setErr] = useState<string | null>(null);
  const addNetMut = useAddAddressNetwork(sectorId);

  const selectedChain = available.find((c) => c.caip2 === network);
  const decimals = selectedChain?.native_decimals ?? selectedChain?.decimals;

  const submit = async () => {
    setErr(null);
    if (decimals === undefined) {
      setErr("decimals unknown");
      return;
    }
    try {
      const gasReserve = wholeUnitsToBaseUnits(gasReserveWhole, decimals);
      await addNetMut.mutateAsync({
        addressId: address.id,
        network,
        gasReserve,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Network</DialogTitle>
          <DialogDescription className="font-mono text-xs">{address.address}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {available.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              All configured {address.chainType} networks are already enabled on this address.
            </p>
          ) : (
            <>
              <div>
                <Label>Network</Label>
                <select
                  className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                  value={network}
                  onChange={(e) => setNetwork(e.target.value)}
                >
                  {available.map((c) => (
                    <option key={c.caip2} value={c.caip2}>
                      {c.name} ({c.caip2})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label>Gas Reserve ({selectedChain?.native ?? "native"})</Label>
                <Input
                  value={gasReserveWhole}
                  onChange={(e) => setGasReserveWhole(e.target.value)}
                  placeholder="1"
                  disabled={decimals === undefined}
                />
                {decimals === undefined && (
                  <p className="mt-1 text-xs text-muted-foreground">decimals unknown</p>
                )}
              </div>
            </>
          )}
          {err ? (
            <p data-testid="add-network-error" className="text-xs text-destructive">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!network || decimals === undefined || !gasReserveWhole.trim() || addNetMut.isPending}
            onClick={submit}
          >
            Add Network
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
