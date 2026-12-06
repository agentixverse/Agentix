import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  fetchThreadAssets,
  threadAssetsKeys,
  type ThreadAssetItem,
} from "./use-thread-assets";
import { useTreasuryChains, type ChainEntry } from "./use-treasury";
import {
  isChainAssetId,
  normalizeAssetId,
  type AssetDisplayOptions,
} from "@/utils/asset-display";

/**
 * Resolves live human-readable metadata for canonical on-chain assets via the thread's own
 * `GET /threads/:id/assets?assets=...` endpoint + the host's `GET /treasury/chains` table.
 *
 * Agentix never hardcodes a token list: React Query caches exact lookups per `(thread, assets)`
 * for 5 minutes and serves them across Orb Holdings, Mission Inspector, Journal, and Studio.
 */
export function useAssetDisplayOptions(
  threads: string | readonly (string | null | undefined)[] | null | undefined,
  rawAssetIds: readonly (string | null | undefined)[],
): AssetDisplayOptions & {
  metaMap: Map<string, ThreadAssetItem>;
  chains: ChainEntry[];
  isLoading: boolean;
} {
  const chainsQuery = useTreasuryChains();
  const chains = chainsQuery.data ?? [];

  const threadList = useMemo(() => {
    const list = typeof threads === "string" ? [threads] : (threads ?? []);
    return [...new Set(list.filter((t): t is string => Boolean(t && t.trim())))].sort();
  }, [threads]);

  const lookupIds = useMemo(() => {
    const set = new Set<string>();
    for (const raw of rawAssetIds) {
      if (!raw) continue;
      if (raw.includes("/")) {
        for (const piece of raw.split("/")) {
          if (isChainAssetId(piece)) set.add(normalizeAssetId(piece));
        }
      } else if (isChainAssetId(raw)) {
        set.add(normalizeAssetId(raw));
      }
    }
    return [...set].sort().slice(0, 200);
  }, [rawAssetIds]);

  const queries = useQueries({
    queries: threadList.map((threadName) => ({
      queryKey: threadAssetsKeys.list(threadName, { assets: lookupIds, limit: Math.max(1, lookupIds.length) }),
      queryFn: () => fetchThreadAssets(threadName, { assets: lookupIds, limit: Math.max(1, lookupIds.length) }),
      enabled: lookupIds.length > 0,
      staleTime: 5 * 60_000,
      gcTime: 30 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });

  const metaMap = useMemo(() => {
    const map = new Map<string, ThreadAssetItem>();
    for (const q of queries) {
      for (const item of q.data?.items ?? []) {
        map.set(item.asset, item);
      }
    }
    return map;
  }, [queries]);

  const isLoading = chainsQuery.isLoading || queries.some((q) => q.isLoading);
  return { meta: metaMap, metaMap, chains, isLoading };
}
