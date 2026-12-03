import * as React from "react";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/atoms/select";
import { CheckCircle2, Info, KeyRound, Loader2, ShieldAlert, Wallet } from "lucide-react";
import type { CreateOrbDto, Orb } from "@/types/orb";
import {
  useInstallSectorThread,
  useSectorThreads,
  useThreadRegistry,
  type ThreadRelease,
} from "@/api/hooks/use-thread-registry";
import {
  useSectorEngineConnections,
  type EngineConnectionSummary,
  type Family,
} from "@/api/hooks/use-treasury";
import { getApiErrorDetail } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import { isNetworkAllowedInSector } from "@/orbs/orb-metrics";

const HSK_CHAINS = new Set(["eip155:177", "eip155:133"]);

export function threadSignChains(thread: ThreadRelease | undefined): string[] {
  if (!thread) return [];
  if (Array.isArray(thread.sign?.chains)) return thread.sign.chains;
  const capSign = thread.capabilities?.sign as { chains?: unknown } | undefined;
  if (Array.isArray(capSign?.chains)) {
    return capSign.chains.filter((c): c is string => typeof c === "string");
  }
  return [];
}

export function threadNeedsTreasuryWallet(
  thread: ThreadRelease | undefined,
  sectorMode: "paper" | "live" | undefined,
): boolean {
  if (!thread || sectorMode !== "live") return false;
  const custody = thread.network?.custody ?? thread.custody;
  return custody === "wallet";
}

export function requiredChainTypesOf(chains: readonly string[]): Family[] {
  const out = new Set<Family>();
  for (const c of chains) {
    const ns = c.split(":")[0];
    if (ns === "eip155" || ns === "solana") out.add(ns);
  }
  return [...out];
}

export function filterConnectionsForChainType(
  connections: readonly EngineConnectionSummary[],
  chainType: Family,
): EngineConnectionSummary[] {
  return connections.filter((c) => Boolean(c.chainTypes?.[chainType]?.accounts?.length));
}

export function filterConnectionsForChains(
  connections: readonly EngineConnectionSummary[],
  requiredChains: readonly string[],
): EngineConnectionSummary[] {
  const types = requiredChainTypesOf(requiredChains);
  if (types.length === 0) return [...connections];
  return connections.filter((c) => types.every((t) => Boolean(c.chainTypes?.[t]?.accounts?.length)));
}

export function defaultGasReserveForChains(chains: readonly string[]): string {
  return chains.some((c) => HSK_CHAINS.has(c)) ? "1" : "";
}

interface CreatedWalletConfirmation {
  orbName: string;
  address: string;
  gasReserve: string;
  treasuryWalletId: string;
}

interface OrbCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: CreateOrbDto) => void | Promise<void | { orb?: Orb }>;
  sectorId: number;
  sectorMode?: "paper" | "live";
  isCreating?: boolean;
}

function formatThreadOptionMeta(thread: ThreadRelease): string {
  const tags: string[] = [];
  const caps = thread.capabilities ?? {};
  if (thread.offline === true) {
    tags.push("Offline");
  }
  if (caps.simulated === true) {
    tags.push("Simulated");
  }
  if (caps.fork === true) {
    tags.push("Fork mode");
  }
  if (caps.credentials) {
    tags.push("API keys");
  }
  const tradeCaps = caps.trade as Record<string, unknown> | undefined;
  if (tradeCaps && typeof tradeCaps === "object") {
    for (const mode of Object.keys(tradeCaps)) {
      tags.push(mode.charAt(0).toUpperCase() + mode.slice(1));
    }
  }
  return tags.join(" · ");
}

function OrbCreateModal({
  open,
  onOpenChange,
  onSubmit,
  sectorId,
  sectorMode,
  isCreating,
}: OrbCreateModalProps) {
  const [name, setName] = useState("");
  const [networkThreadRegistryId, setNetworkThreadRegistryId] = useState<string>("");
  const [engineConnectionId, setEngineConnectionId] = useState<string>("");
  const [gasReserve, setGasReserve] = useState<string>("");
  const [walletError, setWalletError] = useState<string | null>(null);
  const [createdWallet, setCreatedWallet] = useState<CreatedWalletConfirmation | null>(null);
  const provisioningIdRef = useRef<string>(crypto.randomUUID());

  // Only installed network threads can create an orb (host-old orbs.ts:107-108).
  const registry = useThreadRegistry();
  const allThreads = registry.data ?? [];
  const sectorThreads = useSectorThreads(sectorId);
  const threadsError = sectorThreads.error ?? registry.error;
  const installThread = useInstallSectorThread(sectorId);
  const sectorConnected = sectorThreads.isSuccess;
  const sectorInstalled = new Set((sectorThreads.data ?? []).filter((r) => r.installed).map((r) => r.name));
  const installableNetworks = (sectorThreads.data ?? []).filter((r) => !r.installed && r.kind === "network");
  const networkThreads = allThreads.filter(
    (t) => t.kind === "network" && t.state === "installed" && sectorConnected && sectorInstalled.has(t.name),
  );
  const eligibleThreads = networkThreads.filter((t) => isNetworkAllowedInSector(t, sectorMode));
  const ineligibleThreads = networkThreads.filter((t) => !isNetworkAllowedInSector(t, sectorMode));
  const orderedThreads = [...eligibleThreads, ...ineligibleThreads];

  const selectedThread = eligibleThreads.find((t) => t.name === networkThreadRegistryId);
  const needsWallet = threadNeedsTreasuryWallet(selectedThread, sectorMode);
  const requiredChains = threadSignChains(selectedThread);
  const requiredTypes = requiredChainTypesOf(requiredChains);
  const engineConnectionsQuery = useSectorEngineConnections(sectorId);
  const matchingConnections = needsWallet
    ? filterConnectionsForChains(engineConnectionsQuery.data ?? [], requiredChains)
    : [];

  useEffect(() => {
    setWalletError(null);
    if (!needsWallet) {
      setEngineConnectionId("");
      setGasReserve("");
      return;
    }
    setGasReserve((prev) => (prev === "" ? defaultGasReserveForChains(requiredChains) : prev));
    if (engineConnectionId && !matchingConnections.some((w) => w.id === engineConnectionId)) {
      setEngineConnectionId("");
    }
  }, [needsWallet, networkThreadRegistryId]);

  const isForkSelection =
    sectorMode === "paper" &&
    Boolean(selectedThread) &&
    selectedThread?.capabilities?.simulated !== true &&
    selectedThread?.capabilities?.fork === true;
  const isExternalCredentialsVenue =
    !isForkSelection && !needsWallet && Boolean(selectedThread?.capabilities?.credentials);

  const disallowedReason =
    sectorMode === "paper"
      ? "Live-only · no fork mode"
      : sectorMode === "live"
        ? "Simulated · paper sector only"
        : null;

  const resetForm = () => {
    setName("");
    setNetworkThreadRegistryId("");
    setEngineConnectionId("");
    setGasReserve("");
    setWalletError(null);
    setCreatedWallet(null);
    provisioningIdRef.current = crypto.randomUUID();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async () => {
    setWalletError(null);
    const trimmedName = name.trim();
    const data: CreateOrbDto = {
      sectorId,
      sector_id: sectorId,
      name: trimmedName,
      network: networkThreadRegistryId,
      ...(needsWallet
        ? {
            wallet: {
              engine_connection_id: engineConnectionId,
              ...(gasReserve.trim() ? { gas_reserve: gasReserve.trim() } : {}),
              provisioning_id: provisioningIdRef.current,
            },
          }
        : {}),
    };

    try {
      const result = await onSubmit(data);
      const createdOrb = result && typeof result === "object" && "orb" in result ? result.orb : undefined;

      if (needsWallet && createdOrb?.address) {
        setCreatedWallet({
          orbName: createdOrb.name || trimmedName,
          address: createdOrb.address,
          gasReserve: gasReserve.trim() || defaultGasReserveForChains(requiredChains) || "0",
          treasuryWalletId: engineConnectionId,
        });
        provisioningIdRef.current = crypto.randomUUID();
        return;
      }

      // Reset form
      resetForm();
    } catch (err) {
      // P2: surface engine covers() refusal reason directly on the picker.
      setWalletError(err instanceof Error ? err.message : String(err));
    }
  };

  const isValid =
    !threadsError &&
    sectorConnected &&
    name.trim() !== "" &&
    Boolean(selectedThread) &&
    (!needsWallet || engineConnectionId !== "");

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[540px] rounded-2xl">
        <DialogHeader>
          <DialogTitle className="font-outfit">
            {createdWallet ? "Orb Wallet Provisioned" : "Create New Orb"}
          </DialogTitle>
          <DialogDescription>
            {createdWallet
              ? "Your orb has its own isolated on-chain address. Back up its key before funding."
              : "Each orb isolates its own venue connection, credentials, balances, and deployments."}
          </DialogDescription>
        </DialogHeader>

        {createdWallet ? (
          <div className="space-y-4 py-3" data-testid="orb-create-backup-panel">
            <div className="flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              <div className="space-y-1 min-w-0">
                <p className="font-medium text-foreground">{createdWallet.orbName}</p>
                <p className="font-mono text-xs break-all text-muted-foreground" data-testid="orb-created-address">
                  {createdWallet.address}
                </p>
              </div>
            </div>

            <div className="rounded-xl border bg-muted/30 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Gas reserve</span>
                <span className="font-medium text-foreground">{createdWallet.gasReserve} HSK</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Gas status</span>
                <span className="text-amber-600 dark:text-amber-400">Needs funding before first swap</span>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" />
              <p>Back up this orb&apos;s key now so you can always recover funds independently.</p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
              <Button asChild>
                <a
                  href="/treasury"
                  data-testid="orb-create-backup-link"
                >
                  <KeyRound className="mr-2 size-4" />
                  Back up orb key
                </a>
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            <div className="space-y-5 py-3">
              {/* Name Input */}
              <div className="space-y-2">
                <Label htmlFor="name">Orb Name</Label>
                <Input
                  id="name"
                  placeholder="e.g., Binance Testnet, Paper Desk, Solana Mainnet"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              {/* Network Thread Selection */}
              <div className="space-y-2">
                <Label htmlFor="network-thread">Network Infrastructure</Label>
                {threadsError ? (
                  <ErrorState
                    message="Could not load network threads."
                    detail={getApiErrorDetail(threadsError) ?? threadsError.message}
                    onRetry={() => {
                      if (registry.isError) void registry.refetch();
                      if (sectorThreads.isError) void sectorThreads.refetch();
                    }}
                  />
                ) : registry.isLoading || sectorThreads.isLoading ? (
                  <div className="flex items-center justify-center rounded-xl border p-3">
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    <span className="text-sm text-muted-foreground">
                      Loading available networks...
                    </span>
                  </div>
                ) : (
                  <>
                    <Select
                      value={selectedThread ? networkThreadRegistryId : ""}
                      onValueChange={(val) => {
                        setNetworkThreadRegistryId(val);
                        provisioningIdRef.current = crypto.randomUUID();
                      }}
                    >
                      <SelectTrigger id="network-thread">
                        <SelectValue placeholder="Select network infrastructure" />
                      </SelectTrigger>
                      <SelectContent>
                        {orderedThreads.map((thread) => {
                          const allowed = isNetworkAllowedInSector(thread, sectorMode);
                          const meta = formatThreadOptionMeta(thread);
                          const subtitle = !allowed && disallowedReason ? disallowedReason : meta;
                          return (
                            <SelectItem
                              key={thread.hash}
                              value={thread.name}
                              disabled={!allowed}
                            >
                              <div className="flex flex-col">
                                <span className="font-medium">{thread.name}</span>
                                {subtitle ? (
                                  <span className="text-xs text-muted-foreground">
                                    {subtitle}
                                  </span>
                                ) : null}
                              </div>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                    {sectorConnected && installableNetworks.length > 0 ? (
                      <ul className="space-y-1.5" data-testid="orb-create-installable">
                        {installableNetworks.map((row) => (
                          <li key={row.name} className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-muted-foreground">
                              <span className="font-medium text-foreground">{row.name}</span> · not installed in this sector
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={installThread.isPending}
                              onClick={() =>
                                installThread.mutate(row.name, { onSuccess: () => setNetworkThreadRegistryId(row.name) })
                              }
                            >
                              Install
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {installThread.error ? (
                      <p className="text-xs text-red-600">
                        {getApiErrorDetail(installThread.error) ?? installThread.error.message}
                      </p>
                    ) : null}
                    {sectorConnected && eligibleThreads.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {networkThreads.length === 0
                          ? "No installed network threads found."
                          : sectorMode === "paper"
                            ? "No simulated or fork-capable network threads are installed for this paper sector."
                            : "No live-capable network threads are installed for this live sector."}
                      </p>
                    ) : null}
                  </>
                )}
              </div>

              {/* 12.3k: Engine connection picker per chain type & gas reserve (only for live sector + custody === "wallet") */}
              {needsWallet ? (
                <div className="space-y-4 rounded-xl border bg-muted/20 p-4" data-testid="orb-create-treasury-picker">
                  <div className="space-y-2">
                    <Label htmlFor="engine-connection" className="flex items-center gap-1.5">
                      <Wallet className="size-3.5" />
                      Wallet Engine ({requiredTypes.join(", ") || "eip155"})
                    </Label>
                    {engineConnectionsQuery.isLoading ? (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" />
                        Loading engine connections...
                      </div>
                    ) : matchingConnections.length > 0 ? (
                      <Select
                        value={engineConnectionId}
                        onValueChange={(val) => {
                          setEngineConnectionId(val);
                          setWalletError(null);
                          provisioningIdRef.current = crypto.randomUUID();
                        }}
                      >
                        <SelectTrigger id="engine-connection">
                          <SelectValue placeholder="Select an engine connection" />
                        </SelectTrigger>
                        <SelectContent>
                          {matchingConnections.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              <div className="flex flex-col">
                                <span className="font-medium">{c.name}</span>
                                <span className="text-xs text-muted-foreground">
                                  {c.engine} · {Object.keys(c.chainTypes ?? {}).join(", ")}
                                </span>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300 space-y-1.5">
                        <p>
                          No engine connection in this sector holds{" "}
                          <span className="font-mono">{requiredTypes.join(", ") || "this chain type"}</span>.
                        </p>
                        <a
                          href="/treasury"
                          className="inline-flex items-center font-medium underline underline-offset-2"
                        >
                          Configure an engine connection in Treasury
                        </a>
                      </div>
                    )}
                    {walletError ? (
                      <div
                        data-testid="orb-create-wallet-error"
                        className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
                      >
                        {walletError}
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="gas-reserve">Gas Reserve (native coin)</Label>
                    <Input
                      id="gas-reserve"
                      data-testid="orb-create-gas-reserve"
                      type="text"
                      inputMode="decimal"
                      placeholder={requiredChains.some((c) => HSK_CHAINS.has(c)) ? "1" : "0.1"}
                      value={gasReserve}
                      onChange={(e) => setGasReserve(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Held back from trading so exits and kills always have gas.
                    </p>
                  </div>
                </div>
              ) : null}

              {selectedThread?.name === "paper-net" ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-700 dark:text-blue-300">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  <p>Local paper desk: made-up prices, and it starts with 10,000 paper USDC.</p>
                </div>
              ) : isExternalCredentialsVenue ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-700 dark:text-blue-300">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  <p>
                    External venue — balances come from the venue. You&apos;ll add your API credentials
                    on the orb page after creation.
                  </p>
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleOpenChange(false)}
                disabled={isCreating}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!isValid || isCreating}
                className="active:scale-[0.96] transition-transform duration-150"
              >
                {isCreating ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Creating...
                  </>
                ) : (
                  "Create Orb"
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export { OrbCreateModal };
