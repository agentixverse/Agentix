import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Network, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import api, { getApiErrorDetail } from "@/api/client";
import { issueDismissRequest, useIssue } from "@/api/hooks/use-issues";
import { orbNetworksKey } from "@/api/hooks/use-orbs";
import { treasuryKeys, wholeUnitsToBaseUnits } from "@/api/hooks/use-treasury";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent } from "@/components/atoms/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import { defaultGasReserveForNetwork } from "@/utils/asset-display";

export interface NetworkProposalData {
  orbId: number;
  orbName?: string;
  threadName?: string;
  addressId: string;
  network: string;
  chainName: string;
  rpcUrls: string[];
  nativeCurrency: { name: string; symbol: string; decimals: number };
  blockExplorerUrls?: string[];
}

export interface HostChainContext {
  configured: boolean;
  name?: string;
  nodes: string[];
  explorer?: string;
  guardConfigured: boolean;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseNetworkProposalData(raw: unknown): NetworkProposalData | null {
  let obj: unknown = raw;
  if (typeof obj === "string" && obj.trim().startsWith("{")) {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  if (!isObj(obj)) return null;
  if (
    typeof obj.addressId !== "string" ||
    typeof obj.network !== "string" ||
    typeof obj.chainName !== "string" ||
    !Array.isArray(obj.rpcUrls) ||
    !isObj(obj.nativeCurrency)
  ) {
    return null;
  }
  const nc = obj.nativeCurrency;
  if (typeof nc.symbol !== "string" || typeof nc.decimals !== "number") return null;
  return {
    orbId: Number(obj.orbId ?? 0),
    orbName: typeof obj.orbName === "string" ? obj.orbName : undefined,
    threadName: typeof obj.threadName === "string" ? obj.threadName : undefined,
    addressId: obj.addressId,
    network: obj.network,
    chainName: obj.chainName,
    rpcUrls: obj.rpcUrls.map(String),
    nativeCurrency: {
      name: String(nc.name ?? nc.symbol),
      symbol: nc.symbol,
      decimals: nc.decimals,
    },
    blockExplorerUrls: Array.isArray(obj.blockExplorerUrls)
      ? obj.blockExplorerUrls.map(String)
      : undefined,
  };
}

function safeExplorerUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export interface NetworkProposalCardProps {
  sectorId: number;
  issueId: number;
  proposal: NetworkProposalData;
  hostChain?: HostChainContext | null;
  onApproved?: () => void;
  onRejected?: () => void;
  /** Compact mode when embedded inside a Dialog (omits outer Card border). */
  embedded?: boolean;
}

/**
 * Shared MetaMask-style confirmation card for an EIP-3085 `wallet_addEthereumChain` proposal
 * (Decisions 66 & 78). Used in Issues, Orb page, Treasury pending banners, and PairPicker.
 */
export function NetworkProposalCard({
  sectorId,
  issueId,
  proposal,
  hostChain,
  onApproved,
  onRejected,
  embedded = false,
}: NetworkProposalCardProps) {
  const queryClient = useQueryClient();
  const [gasReserve, setGasReserve] = useState(() =>
    defaultGasReserveForNetwork(proposal.network, proposal.nativeCurrency.symbol),
  );
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGasReserve(defaultGasReserveForNetwork(proposal.network, proposal.nativeCurrency.symbol));
    setError(null);
  }, [proposal.network, proposal.nativeCurrency.symbol, issueId]);

  const usesHostNode = Boolean(hostChain?.configured && hostChain.nodes.length > 0);
  const activeNodes = usesHostNode ? hostChain!.nodes : proposal.rpcUrls;
  const explorerUrl = safeExplorerUrl(
    (usesHostNode ? hostChain?.explorer : undefined) ?? proposal.blockExplorerUrls?.[0],
  );
  const displayName = (usesHostNode && hostChain?.name) || proposal.chainName;

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["issues"] });
    void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
    void queryClient.invalidateQueries({ queryKey: treasuryKeys.sectorOrbs(sectorId) });
    void queryClient.invalidateQueries({ queryKey: treasuryKeys.chains });
    void queryClient.invalidateQueries({ queryKey: ["thread-assets"] });
    void queryClient.invalidateQueries({ queryKey: ["orbs"] });
    if (proposal.orbId > 0) {
      void queryClient.invalidateQueries({ queryKey: orbNetworksKey(proposal.orbId) });
      void queryClient.invalidateQueries({ queryKey: ["orb", proposal.orbId] });
    }
  };

  const handleApprove = async () => {
    setError(null);
    setBusy("approve");
    try {
      const baseUnits = wholeUnitsToBaseUnits(gasReserve, proposal.nativeCurrency.decimals);
      await api.post(
        `/sectors/${encodeURIComponent(String(sectorId))}/treasury/addresses/${encodeURIComponent(proposal.addressId)}/networks`,
        { network: proposal.network, gasReserve: baseUnits, issueId },
      );
      invalidateAll();
      toast.success(`${displayName} added to ${proposal.orbName ?? `orb #${proposal.orbId}`}.`);
      onApproved?.();
    } catch (err) {
      const detail = getApiErrorDetail(err) ?? (err instanceof Error ? err.message : "Could not add network.");
      setError(detail);
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async () => {
    setError(null);
    setBusy("reject");
    try {
      await issueDismissRequest(issueId);
      invalidateAll();
      toast.message(`Declined ${displayName} request.`);
      onRejected?.();
    } catch (err) {
      const detail = getApiErrorDetail(err) ?? (err instanceof Error ? err.message : "Could not decline request.");
      setError(detail);
    } finally {
      setBusy(null);
    }
  };

  const inner = (
    <div className="space-y-3 text-xs" data-testid="network-proposed-card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary">
            <Network className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="font-semibold text-sm text-foreground">
              {proposal.threadName ? `${proposal.threadName} requests ${displayName}` : `Add ${displayName}`}
            </p>
            <p className="text-muted-foreground">
              {proposal.orbName ? `Orb: ${proposal.orbName}` : `Orb #${proposal.orbId}`} ·{" "}
              <span className="font-mono">{proposal.network}</span>
            </p>
          </div>
        </div>
        {hostChain ? (
          hostChain.guardConfigured ? (
            <Badge variant="outline" className="shrink-0 gap-1 border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="size-3" />
              Guard verified
            </Badge>
          ) : (
            <Badge variant="outline" className="shrink-0 gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400">
              <ShieldAlert className="size-3" />
              No guard yet
            </Badge>
          )
        ) : null}
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-muted/35 p-2.5 text-[11.5px]">
        <dt className="text-muted-foreground">Network</dt>
        <dd className="font-medium text-foreground">
          {displayName} <span className="font-mono text-muted-foreground">({proposal.network})</span>
        </dd>
        <dt className="text-muted-foreground">Native coin</dt>
        <dd className="font-mono text-foreground">
          {proposal.nativeCurrency.symbol} ({proposal.nativeCurrency.decimals} decimals)
        </dd>
        <dt className="text-muted-foreground">{usesHostNode ? "Configured node" : "Proposed node"}</dt>
        <dd className="min-w-0 break-all font-mono text-foreground/90">
          {activeNodes.join(", ")}
          {usesHostNode ? (
            <span className="ml-1.5 font-sans text-[10.5px] text-muted-foreground">
              (your host node is kept)
            </span>
          ) : null}
        </dd>
        {explorerUrl ? (
          <>
            <dt className="text-muted-foreground">Explorer</dt>
            <dd className="min-w-0 truncate">
              <a
                href={explorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-primary hover:underline"
              >
                {explorerUrl}
                <ExternalLink className="size-3 shrink-0" />
              </a>
            </dd>
          </>
        ) : null}
      </dl>

      {hostChain && !hostChain.guardConfigured ? (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-300">
          No on-chain <span className="font-mono">AgentixCheck</span> guard is configured for this chain yet. Reads will work, and swaps will refuse until a guard contract is deployed.
        </p>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor={`gas-reserve-${issueId}`} className="text-[11px] text-muted-foreground">
          Gas reserve ({proposal.nativeCurrency.symbol}) — kept untouched for transaction fees
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={`gas-reserve-${issueId}`}
            value={gasReserve}
            onChange={(e) => {
              setGasReserve(e.target.value);
              setError(null);
            }}
            placeholder={`e.g. ${defaultGasReserveForNetwork(proposal.network, proposal.nativeCurrency.symbol)}`}
            inputMode="decimal"
            data-testid="network-proposal-gas-reserve"
            className="h-8 w-40 font-mono text-xs"
          />
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              data-testid="reject-network-proposal-button"
              onClick={() => void handleReject()}
            >
              {busy === "reject" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
              Reject
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || !gasReserve.trim()}
              data-testid="approve-network-proposal-button"
              onClick={() => void handleApprove()}
            >
              {busy === "approve" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
              Approve network
            </Button>
          </div>
        </div>
      </div>

      {error ? (
        <p className="text-xs text-destructive" role="alert" data-testid="network-proposal-error">
          {error}
        </p>
      ) : null}
    </div>
  );

  if (embedded) return inner;
  return (
    <Card className="border-primary/30 bg-primary/[0.04]">
      <CardContent className="py-3.5">{inner}</CardContent>
    </Card>
  );
}

/**
 * MetaMask-style modal wrapper for approving a `network_proposed` issue right where the user is
 * (Orb page, PairPicker, or Treasury). Can accept an already-loaded `proposal` or hydrate from `issueId`.
 */
export function NetworkProposalDialog({
  open,
  onOpenChange,
  sectorId,
  issueId,
  proposal: initialProposal,
  hostChain: initialHostChain,
  onApproved,
  onRejected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sectorId: number;
  issueId: number | null;
  proposal?: NetworkProposalData | null;
  hostChain?: HostChainContext | null;
  onApproved?: () => void;
  onRejected?: () => void;
}) {
  const issueState = useIssue(open && issueId != null && !initialProposal ? issueId : null);
  const loadedIssue = issueState.status === "ready" ? (issueState.data as unknown as { payload?: unknown; host_chain?: HostChainContext | null }) : null;
  const proposal = initialProposal ?? (loadedIssue ? parseNetworkProposalData(loadedIssue.payload) : null);
  const hostChain = initialHostChain ?? loadedIssue?.host_chain ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="network-proposal-dialog">
        <DialogHeader>
          <DialogTitle>Approve network request</DialogTitle>
          <DialogDescription>
            Review the network details requested by this orb&apos;s thread before enabling it on your wallet.
          </DialogDescription>
        </DialogHeader>
        {issueId == null ? null : !proposal ? (
          <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            Loading network request…
          </div>
        ) : (
          <NetworkProposalCard
            embedded
            sectorId={sectorId}
            issueId={issueId}
            proposal={proposal}
            hostChain={hostChain}
            onApproved={() => {
              onApproved?.();
              onOpenChange(false);
            }}
            onRejected={() => {
              onRejected?.();
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
