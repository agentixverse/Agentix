import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Network, Plus, Search } from "lucide-react";
import { toast } from "sonner";

import { getApiErrorMessage } from "@/api/client";
import { useRequestOrbNetwork } from "@/api/hooks/use-orbs";
import {
  useThreadAssets,
  type ThreadAssetItem,
  type UnapprovedThreadNetwork,
} from "@/api/hooks/use-thread-assets";
import { useTreasuryChains } from "@/api/hooks/use-treasury";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/atoms/popover";
import { Skeleton } from "@/components/atoms/skeleton";
import {
  NetworkProposalDialog,
  type HostChainContext,
  type NetworkProposalData,
} from "@/components/organisms/network-proposal-card";
import { useSectorStore } from "@/stores/sector-store";
import { formatNetworkLabel, resolveAssetDisplay } from "@/utils/asset-display";
import { cn } from "@/utils";

function TokenAvatar({ symbol, logo }: { symbol: string; logo: string | null }) {
  const [failed, setFailed] = useState(false);
  const safeLogo = logo && logo.startsWith("https://") && !failed ? logo : null;
  if (safeLogo) {
    return (
      <img
        src={safeLogo}
        alt=""
        className="size-5 shrink-0 rounded-full object-cover"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px] font-semibold text-muted-foreground uppercase">
      {(symbol || "?").slice(0, 2)}
    </span>
  );
}

interface SingleAssetPickerProps {
  threadName: string | null | undefined;
  orbId?: number;
  value: string;
  onChange: (asset: string) => void;
  placeholder?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
}

export function AssetPicker({
  threadName,
  orbId,
  value,
  onChange,
  placeholder = "Select token",
  testId,
  disabled,
  className,
}: SingleAssetPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [extraItems, setExtraItems] = useState<ThreadAssetItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [customInput, setCustomInput] = useState("");
  const [proposalModal, setProposalModal] = useState<{
    issueId: number;
    proposal?: NetworkProposalData | null;
    hostChain?: HostChainContext | null;
  } | null>(null);
  const [requestingNet, setRequestingNet] = useState<string | null>(null);
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  const chainsQuery = useTreasuryChains();
  const chains = chainsQuery.data ?? [];
  const requestOrbNetwork = useRequestOrbNetwork(orbId);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(search.trim());
      setExtraItems([]);
      setCursor(undefined);
    }, 180);
    return () => clearTimeout(t);
  }, [search]);

  const listQuery = useThreadAssets(
    threadName,
    {
      orb_id: orbId,
      query: debouncedQuery || undefined,
      after: cursor,
      limit: 50,
    },
    { enabled: Boolean(threadName) && open },
  );

  // Lookup current value's metadata if not already in loaded list
  const lookupQuery = useThreadAssets(
    threadName,
    {
      orb_id: orbId,
      assets: value ? [value] : undefined,
      limit: 1,
    },
    { enabled: Boolean(threadName && value) },
  );

  const items = useMemo(() => {
    const page = listQuery.data?.items ?? [];
    if (extraItems.length === 0) return page;
    const seen = new Set(extraItems.map((i) => i.asset));
    return [...extraItems, ...page.filter((i) => !seen.has(i.asset))];
  }, [extraItems, listQuery.data?.items]);

  const selectedMeta = useMemo(() => {
    const found =
      items.find((i) => i.asset === value) ??
      lookupQuery.data?.items.find((i) => i.asset === value);
    return found ?? null;
  }, [items, lookupQuery.data?.items, value]);

  const triggerLabel = value
    ? resolveAssetDisplay(value, {
        meta: selectedMeta ? new Map([[selectedMeta.asset, selectedMeta]]) : null,
        chains,
      }).shortLabel
    : placeholder;
  const unapprovedNetworks: UnapprovedThreadNetwork[] = listQuery.data?.unapproved_networks ?? [];

  const handleRequestNetwork = async (net: UnapprovedThreadNetwork) => {
    if (net.pending_issue_id != null) {
      setProposalModal({ issueId: net.pending_issue_id });
      return;
    }
    setRequestingNet(net.network);
    try {
      const res = await requestOrbNetwork.mutateAsync(net.network);
      if (res.status === "approved") {
        void listQuery.refetch();
      } else if (res.issue_id != null) {
        setProposalModal({
          issueId: res.issue_id,
          proposal: res.proposal ?? null,
          hostChain: res.host_chain ?? null,
        });
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, `Could not request ${net.name}.`));
    } finally {
      setRequestingNet(null);
    }
  };

  const handleLoadMore = () => {
    const next = listQuery.data?.next;
    if (!next) return;
    setExtraItems(items);
    setCursor(next);
  };

  const applyCustom = () => {
    const trimmed = customInput.trim();
    if (!trimmed) return;
    onChange(trimmed);
    setCustomInput("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-testid={testId}
          className={cn(
            "flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-left text-xs shadow-xs transition-colors hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            {selectedMeta ? (
              <TokenAvatar symbol={selectedMeta.symbol} logo={selectedMeta.logo} />
            ) : null}
            <span className={cn("truncate", !value && "text-muted-foreground")}>
              {triggerLabel}
            </span>
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search symbol or address…"
              data-testid="asset-picker-search"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <div className="max-h-56 overflow-y-auto space-y-0.5">
            {listQuery.isLoading && items.length === 0 ? (
              <div className="space-y-1.5 p-1">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-2 px-1.5 py-1">
                    <Skeleton className="size-5 rounded-full" />
                    <div className="flex-1 space-y-1">
                      <Skeleton className="h-3 w-16" />
                      <Skeleton className="h-2.5 w-24" />
                    </div>
                  </div>
                ))}
              </div>
            ) : items.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                No matching tokens found.
              </p>
            ) : (
              items.map((item) => {
                const selected = item.asset === value;
                const netLabel = formatNetworkLabel(item.network, chains);
                return (
                  <button
                    key={item.asset}
                    type="button"
                    data-testid="asset-picker-item"
                    data-asset={item.asset}
                    onClick={() => {
                      onChange(item.asset);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",
                      selected && "bg-muted/80 font-medium",
                    )}
                  >
                    <TokenAvatar symbol={item.symbol} logo={item.logo} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">{item.symbol}</span>
                        {netLabel ? (
                          <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
                            {netLabel}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate text-[11px] text-muted-foreground">{item.name}</p>
                    </div>
                    {selected ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                  </button>
                );
              })
            )}

            {listQuery.data?.next ? (
              <div className="pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 w-full text-xs"
                  onClick={handleLoadMore}
                >
                  Load more
                </Button>
              </div>
            ) : null}
          </div>

          {orbId && unapprovedNetworks.length > 0 ? (
            <div className="border-t border-border/60 pt-2 space-y-1.5" data-testid="asset-picker-unapproved-networks">
              <p className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                <Network className="size-3 shrink-0" />
                <span>More networks on {threadName}:</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {unapprovedNetworks.map((net) => {
                  const netLabel = formatNetworkLabel(net.network, chains) ?? net.name;
                  const busy = requestingNet === net.network;
                  return (
                    <Button
                      key={net.network}
                      type="button"
                      size="sm"
                      variant={net.pending_issue_id != null ? "default" : "outline"}
                      className="h-6 px-2 text-[11px] cursor-pointer"
                      disabled={busy}
                      data-testid={`picker-enable-network-${net.network}`}
                      onClick={() => void handleRequestNetwork(net)}
                    >
                      <Plus className="mr-1 size-3" />
                      {busy
                        ? "Requesting…"
                        : net.pending_issue_id != null
                          ? `Review ${netLabel}`
                          : `Enable ${netLabel}`}
                    </Button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="border-t border-border/60 pt-2">
            <div className="flex items-center gap-1.5">
              <Input
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyCustom();
                  }
                }}
                placeholder="Custom asset ID…"
                className="h-7 font-mono text-[11px]"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                disabled={!customInput.trim()}
                onClick={applyCustom}
              >
                Set
              </Button>
            </div>
          </div>
        </div>
      </PopoverContent>
      {activeSectorId != null ? (
        <NetworkProposalDialog
          open={proposalModal !== null}
          onOpenChange={(o) => {
            if (!o) setProposalModal(null);
          }}
          sectorId={activeSectorId}
          issueId={proposalModal?.issueId ?? null}
          proposal={proposalModal?.proposal}
          hostChain={proposalModal?.hostChain}
          onApproved={() => {
            void listQuery.refetch();
          }}
        />
      ) : null}
    </Popover>
  );
}

export interface PairPickerProps {
  threadName: string | null | undefined;
  orbId?: number;
  value: [string, string];
  onChange: (next: [string, string]) => void;
  disabled?: boolean;
  className?: string;
}

export function PairPicker({
  threadName,
  orbId,
  value,
  onChange,
  disabled,
  className,
}: PairPickerProps) {
  const [base, quote] = value;
  return (
    <div className={cn("grid grid-cols-2 gap-2", className)} data-testid="pair-picker">
      <AssetPicker
        threadName={threadName}
        orbId={orbId}
        value={base}
        onChange={(nextBase) => onChange([nextBase, quote])}
        placeholder="Base asset"
        testId="asset-picker-base"
        disabled={disabled}
      />
      <AssetPicker
        threadName={threadName}
        orbId={orbId}
        value={quote}
        onChange={(nextQuote) => onChange([base, nextQuote])}
        placeholder="Quote asset"
        testId="asset-picker-quote"
        disabled={disabled}
      />
    </div>
  );
}
