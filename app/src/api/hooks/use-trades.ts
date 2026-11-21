import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { Trade, TradeDetail, JournalEntry, MissionState } from "../types";

/**
 * Trade reads.
 *
 * R22-A landed `POST /trades/:id/pause`, `POST /trades/:id/resume`, and
 * `POST /trades/:id/actions` for mission steering and live intervention.
 */

/**
 * Takes `null` honestly.
 */
export const useTrades = (
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<Trade[]> => {
  const query = useQuery({
    queryKey: ["trades", "sector", sectorId],
    queryFn: async (): Promise<Trade[]> => {
      const response = await api.get<Trade[]>(`/sectors/${sectorId}/missions`);
      return response.data;
    },
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load trades for this sector.");
};

/** One row of `GET /missions`: every mission across sectors (app/screens.9). */
export type MissionRow = { id: number; sector_id: number; orb_id: number; state: MissionState; created_at: number };

/**
 * The history read itself, exported so tests drive it against recorded
 * responses (9.1b P2 seam, same as `sectorsQueryFn`).
 */
export async function missionsQueryFn(filter: { state?: MissionState; from?: number; to?: number; after?: number; limit?: number } = {}): Promise<MissionRow[]> {
  const params = new URLSearchParams();
  if (filter.state) params.set("state", filter.state);
  if (filter.from !== undefined) params.set("from", String(filter.from));
  if (filter.to !== undefined) params.set("to", String(filter.to));
  if (filter.after !== undefined) params.set("after", String(filter.after));
  if (filter.limit !== undefined) params.set("limit", String(filter.limit));
  const qs = params.toString();
  const { data } = await api.get<MissionRow[]>(qs ? `/missions?${qs}` : "/missions");
  return data;
}

export const useMissions = (
  filter: { state?: MissionState; from?: number; to?: number } = {}
): QueryState<MissionRow[]> => {
  const query = useQuery({
    queryKey: ["missions", filter.state ?? "all", filter.from ?? null, filter.to ?? null],
    queryFn: () => missionsQueryFn(filter),
  });
  return toQueryState(query, "Could not load missions.");
};

export const useAggregateTrades = (
  options?: { refetchInterval?: number | false }
): QueryState<Trade[]> => {
  const query = useQuery({
    queryKey: ["trades", "aggregate"],
    queryFn: async (): Promise<Trade[]> => {
      // 9.1b P2/P3: no aggregate route (the history route is 9.2b). The
      // query resolves empty; the screens show "Not connected yet: 9.2b".
      return [];
    },
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load your trades.");
};

/** The action row plus its journal — one request, as the host serves it. */
export const useTradeDetails = (
  tradeId: number | null,
  options?: { refetchInterval?: number | false }
): QueryState<TradeDetail> => {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["trades", tradeId],
    queryFn: async (): Promise<TradeDetail> => {
      const response = await api.get<TradeDetail>(`/missions/${tradeId}`);
      // The row carries no journal; the first read and the live stream own it in
      // the cache (9.2a), so keep what they put there across refetches instead
      // of resetting the conversation to nothing every 5s while live.
      const prev = queryClient.getQueryData<TradeDetail>(["trades", tradeId]);
      return { ...response.data, journal: prev?.journal ?? response.data.journal ?? [] };
    },
    enabled: tradeId !== null && !Number.isNaN(tradeId),
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load this trade.");
};

/* 9.1b P2 (manager ruling): `usePauseTrade`/`useResumeTrade` are cut. The old
 * pause flipped ONE trade action's status to PAUSED and journaled
 * (trade-action-service.ts:539 / updateTradeStatus: single-row WHERE id —
 * it never touched the deployment/strategy). Per-trade pause has no twin
 * yet (9.2b's mission-scope kill owns it). */
/** The close request itself (9.2b test seam, app/screens.7). */
export async function closeRequest(tradeId: number, part: number): Promise<unknown> {
  const { data } = await api.post(`/missions/${tradeId}/close`, { part });
  return data;
}

export function useCloseMission() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ tradeId, part }: { tradeId: number; part: number }) => closeRequest(tradeId, part),
    onSuccess: (_, { tradeId }) => {
      void client.invalidateQueries({ queryKey: ["trades", tradeId] });
      void client.invalidateQueries({ queryKey: ["trades"] });
    },
  });
}

/** The stop request itself (9.2b test seam, app/screens.7). */
export async function stopRequest(tradeId: number, triggerPrice: string): Promise<unknown> {
  const { data } = await api.post(`/missions/${tradeId}/stop`, { trigger_price: triggerPrice });
  return data;
}

/** The stop-new-entries request itself (9.2b test seam, app/screens.7). */
export async function killRequest(sectorId: number, missionId: number, why: string): Promise<unknown> {
  const { data } = await api.post(`/sectors/${sectorId}/kill`, { scope: { kind: "mission", id: missionId }, level: "reduce", why });
  return data;
}

export function useArmStop() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ tradeId, triggerPrice }: { tradeId: number; triggerPrice: string }) => stopRequest(tradeId, triggerPrice),
    onSuccess: (_, { tradeId }) => {
      void client.invalidateQueries({ queryKey: ["trades", tradeId] });
      void client.invalidateQueries({ queryKey: ["trades"] });
    },
  });
}

export function useKillMission() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ sectorId, missionId, why }: { sectorId: number; missionId: number; why: string }) => killRequest(sectorId, missionId, why),
    onSuccess: (_, { missionId }) => {
      void client.invalidateQueries({ queryKey: ["trades", missionId] });
      void client.invalidateQueries({ queryKey: ["trades"] });
    },
  });
}

export function usePostUserAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      tradeId,
      message,
      action_type = "directive",
    }: {
      tradeId: number;
      message: string;
      action_type?: string;
    }) => {
      // 9.1b P2: the chat route takes `{ text }` (the old `action_type` has
      // no twin); a steering directive is a chat.
      void action_type;
      const { data } = await api.post<JournalEntry>(
        `/missions/${tradeId}/chat`,
        { text: message }
      );
      return data;
    },
    onSuccess: (_, { tradeId }) => {
      void client.invalidateQueries({ queryKey: ["trades", tradeId] });
    },
  });
}

/** Manually triggers an immediate analysis and decision cycle for an active trade mission. */
export function useRunTradeCycle() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (tradeId: number) => {
      // 9.1b P2: run-cycle has no twin; "Look now" writes the fixed chat
      // (map decision 7, 9.2b).
      const { data } = await api.post<{ message: string; cycle_result?: unknown }>(
        `/missions/${tradeId}/chat`,
        { text: "Look now" }
      );
      return data;
    },
    onSuccess: (_, tradeId) => {
      void client.invalidateQueries({ queryKey: ["trades", tradeId] });
      void client.invalidateQueries({ queryKey: ["trades"] });
    },
  });
}

/**
 * Subscribes to the live SSE stream for a trade action (`GET /api/trades/:id/stream`).
 * Ingests live reasoning, tool executions, and status updates directly into the query cache.
 * Tracks Last-Event-ID and gracefully recovers on connection interruptions.
 */
export function useTradeStream(
  tradeId: number | null,
  options?: { enabled?: boolean }
) {
  const client = useQueryClient();
  const enabled = options?.enabled !== false && tradeId !== null && !Number.isNaN(tradeId);

  React.useEffect(() => {
    if (!enabled || typeof window === "undefined" || !tradeId) return;

    const controller = new AbortController();
    let lastEventId: number | null = null;
    let isCancelled = false;

    async function connectStream() {
      try {
        const { getToken } = await import("../token");
        const token = getToken();
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        if (lastEventId !== null) {
          headers["Last-Event-ID"] = String(lastEventId);
        }

        // 9.1b P2: the stream is the sector room's (no per-trade path);
        // the caller passes the sector id as the first argument.
        const res = await fetch(`/sectors/${tradeId}/stream`, {
          headers,
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!isCancelled) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split("\n\n");
          buffer = parts.pop() ?? "";

          for (const part of parts) {
            const lines = part.split("\n");
            let eventType = "message";
            let eventData = "";

            for (const line of lines) {
              if (line.startsWith("id:")) {
                const idNum = Number(line.slice(3).trim());
                if (!Number.isNaN(idNum)) {
                  lastEventId = idNum;
                }
              } else if (line.startsWith("event:")) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                eventData += line.slice(5).trim();
              }
            }

            if (!eventData) continue;

            try {
              const parsed = JSON.parse(eventData);

              if (eventType === "journal_entry") {
                const entry = parsed as JournalEntry;
                client.setQueryData<TradeDetail>(["trades", tradeId], (prev) => {
                  if (!prev) return prev;
                  const journal = prev.journal ?? [];
                  if (journal.some((j) => j.id === entry.id)) return prev;
                  return {
                    ...prev,
                    journal: [...journal, entry],
                  };
                });
              } else if (eventType === "status_change") {
                const update = parsed as Partial<Trade>;
                client.setQueryData<TradeDetail>(["trades", tradeId], (prev) => {
                  if (!prev) return prev;
                  return {
                    ...prev,
                    ...update,
                  };
                });
                void client.invalidateQueries({ queryKey: ["trades"] });
              }
            } catch {
              // Non-JSON or heartbeat events — ignore parse errors
            }
          }
        }
      } catch (_err) {
        if (!controller.signal.aborted && !isCancelled) {
          // Fallback to query invalidation on disconnect
          void client.invalidateQueries({ queryKey: ["trades", tradeId] });
        }
      }
    }

    void connectStream();

    return () => {
      isCancelled = true;
      controller.abort();
    };
  }, [tradeId, enabled, client]);
}

