import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { client } from "@/api/client";

export interface ThreadAssetItem {
  asset: string;
  network: string | null;
  symbol: string;
  name: string;
  decimals: number;
  logo: string | null;
}

export interface UnapprovedThreadNetwork {
  network: string;
  name: string;
  pending_issue_id: number | null;
}

export interface ThreadAssetsResponse {
  items: ThreadAssetItem[];
  next: string | null;
  as_of: number;
  unapproved_networks?: UnapprovedThreadNetwork[];
}

export interface ThreadAssetsParams {
  network?: string;
  assets?: string[];
  query?: string;
  after?: string;
  limit?: number;
  orb_id?: number;
}

export const threadAssetsKeys = {
  all: ["thread-assets"] as const,
  list: (threadId: string, params: ThreadAssetsParams = {}) =>
    [
      "thread-assets",
      threadId,
      params.network ?? "",
      params.assets?.join(",") ?? "",
      params.query ?? "",
      params.after ?? "",
      params.limit ?? 50,
      params.orb_id ?? "",
    ] as const,
};

export function buildThreadAssetsUrl(threadId: string, params: ThreadAssetsParams = {}): string {
  const sp = new URLSearchParams();
  if (params.network) sp.set("network", params.network);
  if (params.assets && params.assets.length > 0) sp.set("assets", params.assets.join(","));
  if (params.query) sp.set("query", params.query);
  if (params.after) sp.set("after", params.after);
  if (params.limit !== undefined) sp.set("limit", String(params.limit));
  if (params.orb_id !== undefined) sp.set("orb_id", String(params.orb_id));
  const qs = sp.toString();
  return `/threads/${encodeURIComponent(threadId)}/assets${qs ? `?${qs}` : ""}`;
}

export async function fetchThreadAssets(
  threadId: string,
  params: ThreadAssetsParams = {},
): Promise<ThreadAssetsResponse> {
  const res = (await client.request(buildThreadAssetsUrl(threadId, params))) as Partial<ThreadAssetsResponse> | null;
  return {
    items: Array.isArray(res?.items) ? res.items : [],
    next: typeof res?.next === "string" ? res.next : null,
    as_of: typeof res?.as_of === "number" ? res.as_of : Date.now(),
    ...(Array.isArray(res?.unapproved_networks) ? { unapproved_networks: res.unapproved_networks } : {}),
  };
}

export function useThreadAssets(
  threadId: string | null | undefined,
  params: ThreadAssetsParams = {},
  opts: { enabled?: boolean } = {},
): UseQueryResult<ThreadAssetsResponse, Error> {
  return useQuery({
    queryKey: threadAssetsKeys.list(threadId ?? "", params),
    queryFn: () => fetchThreadAssets(threadId!, params),
    enabled: Boolean(threadId) && (opts.enabled ?? true),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}
