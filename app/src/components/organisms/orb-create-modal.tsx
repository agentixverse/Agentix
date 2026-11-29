import * as React from "react";
import { useState } from "react";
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
import { Info, Loader2 } from "lucide-react";
import type { CreateOrbDto } from "@/types/orb";
import {
  useInstallSectorThread,
  useSectorThreads,
  useThreadRegistry,
  type ThreadRelease,
} from "@/api/hooks/use-thread-registry";
import { getApiErrorDetail } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import { defaultExtensionsForNetwork, isNetworkAllowedInSector } from "@/orbs/orb-metrics";

interface OrbCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: CreateOrbDto & { extensions?: string[] }) => void;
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
  const defaultExtensions = defaultExtensionsForNetwork(networkThreadRegistryId, allThreads);
  const isForkSelection =
    sectorMode === "paper" &&
    Boolean(selectedThread) &&
    selectedThread?.capabilities?.simulated !== true &&
    selectedThread?.capabilities?.fork === true;
  const isExternalCredentialsVenue =
    !isForkSelection && Boolean(selectedThread?.capabilities?.credentials);

  const disallowedReason =
    sectorMode === "paper"
      ? "Live-only · no fork mode"
      : sectorMode === "live"
        ? "Simulated · paper sector only"
        : null;

  const handleSubmit = () => {
    const data: CreateOrbDto & { extensions?: string[] } = {
      sectorId,
      sector_id: sectorId,
      name: name.trim(),
      network: networkThreadRegistryId,
      ...(defaultExtensions.length ? { extensions: defaultExtensions } : {}),
    };

    onSubmit(data);

    // Reset form
    setName("");
    setNetworkThreadRegistryId("");
  };

  const isValid = !threadsError && sectorConnected && name.trim() !== "" && Boolean(selectedThread);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[540px] rounded-2xl">
        <DialogHeader>
          <DialogTitle className="font-outfit">Create New Orb</DialogTitle>
          <DialogDescription>
            Each orb isolates its own venue connection, credentials, balances, and deployments.
          </DialogDescription>
        </DialogHeader>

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
                  onValueChange={setNetworkThreadRegistryId}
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

          {selectedThread?.name === "paper-net" && defaultExtensions.includes("paper-dex") ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-700 dark:text-blue-300">
              <Info className="mt-0.5 size-4 shrink-0" />
              <p>
                Local paper desk — automatically attaches{" "}
                <span className="font-mono">paper-dex</span> and starts with 10,000 paper USDC.
              </p>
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
            onClick={() => onOpenChange(false)}
            disabled={isCreating}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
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
      </DialogContent>
    </Dialog>
  );
}

export { OrbCreateModal };
