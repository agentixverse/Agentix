/**
 * Thread release reads + decisions (9.2d). The install screen reads the one
 * release by hash out of `GET /threads` (build-plan 9.2d: "over GET /threads")
 * — there is no per-release read route, and the marketplace already
 * downloads the whole list. Trust/Decline/Revoke POST the hash:
 * `POST /threads/:id/trust`, `/decline`, `/revoke` (server.ts:522-530,
 * trust.mdx rules 3-4 and rule 1).
 *
 * This module is the hooks' only host seam, so tests assert them against
 * recorded responses with `fakeFetch` (issues.test.ts precedent): requests
 * are the paths verbatim, and decisions post `{}` (revoke declares one) or
 * nothing (trust/decline read none).
 */

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { ThreadRelease } from "./use-thread-registry";

/** The installed releases — what the host serves at `GET /threads`. */
export async function threadsQueryFn(): Promise<ThreadRelease[]> {
  const { data } = await api.get<ThreadRelease[]>("/threads");
  return data;
}

/** One release out of the list, by hash. */
export const findRelease = (all: ThreadRelease[], hash: string): ThreadRelease | undefined =>
  all.find((r) => r.hash === hash);

export function useThreads(): QueryState<ThreadRelease[]> {
  const query = useQuery({
    queryKey: ["thread-registry"],
    queryFn: threadsQueryFn,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  return toQueryState(query, "Could not load threads.");
}

export function useThread(hash: string | undefined): QueryState<ThreadRelease | null> {
  const query = useQuery({
    queryKey: ["thread-registry", hash],
    queryFn: async (): Promise<ThreadRelease | null> => {
      const all = await threadsQueryFn();
      return (hash ? findRelease(all, hash) : undefined) ?? null;
    },
    enabled: !!hash,
  });
  return toQueryState(query, "Could not load this thread.");
}

/** Trust: POST /threads/:id/trust. Declining is final (trust.mdx rule 3). */
export async function trustRequest(hash: string): Promise<ThreadRelease> {
  const { data } = await api.post<ThreadRelease>(`/threads/${hash}/trust`);
  return data;
}

/** Decline: POST /threads/:id/decline. Final (never asked twice). */
export async function declineRequest(hash: string): Promise<ThreadRelease> {
  const { data } = await api.post<ThreadRelease>(`/threads/${hash}/decline`);
  return data;
}

/** Revoke trust (kill-switch "revoking trust"): POST /threads/:id/revoke. */
export async function revokeRequest(hash: string): Promise<ThreadRelease> {
  const { data } = await api.post<ThreadRelease>(`/threads/${hash}/revoke`, {});
  return data;
}

export function useTrustThread() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: trustRequest,
    onSuccess: (_data, hash) => {
      void invalidateThread(client, hash);
    },
  });
}

export function useDeclineThread() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: declineRequest,
    onSuccess: (_data, hash) => {
      void invalidateThread(client, hash);
    },
  });
}

export function useRevokeThread() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: revokeRequest,
    onSuccess: (_data, hash) => {
      void invalidateThread(client, hash);
    },
  });
}

function invalidateThread(client: QueryClient, hash: string) {
  void client.invalidateQueries({ queryKey: ["thread-registry", hash] });
  void client.invalidateQueries({ queryKey: ["thread-registry"] });
}

/** What a release shows and never runs: its README, CHANGELOG and icon (`GET /threads/:id/docs`). */
export type ThreadDocs = { readme: string | null; changelog: string | null; icon: string | null };

export async function threadDocsRequest(hash: string): Promise<ThreadDocs> {
  const { data } = await api.get<ThreadDocs>(`/threads/${hash}/docs`);
  return data;
}

/** A release's docs. They never change under its hash, so they are read once. */
export function useThreadDocs(hash: string | undefined) {
  return useQuery({
    queryKey: ["thread-docs", hash],
    queryFn: () => threadDocsRequest(hash!),
    enabled: !!hash,
    staleTime: Infinity,
  });
}
