import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";

import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { Trade, TradeDetail, JournalEntry, MissionState } from "../types";
import { formatPairDisplay } from "@/utils/asset-display";

/**
 * Trade reads.
 *
 * R22-A landed `POST /trades/:id/pause`, `POST /trades/:id/resume`, and
 * `POST /trades/:id/actions` for mission steering and live intervention.
 */

function parseMoneyWire(val: unknown): number | null {
  if (!val || typeof val !== "object") return null;
  const rec = val as { amount?: string; decimals?: number };
  if (typeof rec.amount !== "string") return null;
  const dec = typeof rec.decimals === "number" ? rec.decimals : 8;
  const num = Number(rec.amount) / 10 ** dec;
  return Number.isFinite(num) ? num : null;
}

function parseRealizedNumber(raw: Record<string, unknown>): { value: number | null; hasEntries: boolean } {
  if (typeof raw.realized === "number" && Number.isFinite(raw.realized)) {
    return { value: raw.realized, hasEntries: true };
  }
  const figures = raw.figures as { realized_usd?: unknown } | null | undefined;
  const figureUsd = parseMoneyWire(figures?.realized_usd);
  const topUsd = parseMoneyWire(raw.realized_usd);
  if (Array.isArray(raw.realized)) {
    if (raw.realized.length === 0) {
      return figureUsd != null ? { value: figureUsd, hasEntries: true } : { value: null, hasEntries: false };
    }
    if (raw.realized.length === 1) {
      const item = raw.realized[0] as { amount?: string; decimals?: number } | undefined;
      if (item && typeof item.amount === "string") {
        const dec = typeof item.decimals === "number" ? item.decimals : 0;
        const num = Number(item.amount) / 10 ** dec;
        return { value: Number.isFinite(num) ? num : (figureUsd ?? topUsd), hasEntries: true };
      }
    }
    const usdVal = figureUsd ?? topUsd;
    if (usdVal != null) {
      return { value: usdVal, hasEntries: true };
    }
    return { value: null, hasEntries: true };
  }
  if (figureUsd != null) return { value: figureUsd, hasEntries: true };
  if (topUsd != null) return { value: topUsd, hasEntries: true };
  return { value: null, hasEntries: false };
}

function missionStateToStatus(
  state: string | undefined,
  realizedHasEntries: boolean,
  realizedIsExplicitlyEmpty: boolean,
  closedBy: string | null,
  realizedValue?: number | null,
): string {
  switch (state) {
    case "exploring":
      return "ANALYZING";
    case "live":
    case "closing":
      return "EXECUTING";
    case "closed":
      if (closedBy === "kill") return "CANCELLED";
      if (realizedHasEntries) {
        if (typeof realizedValue === "number" && realizedValue < 0) return "CLOSED";
        return "SUCCEEDED";
      }
      if (realizedIsExplicitlyEmpty) return "NO ENTRY";
      if (closedBy === "venue_order" || closedBy === "block" || closedBy === "scout" || closedBy === "user") {
        if (typeof realizedValue === "number" && realizedValue < 0) return "CLOSED";
        return "SUCCEEDED";
      }
      return "NO ENTRY";
    default:
      return "ANALYZING";
  }
}

function toIsoDate(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return "";
}

function deriveTradingPair(raw: Record<string, unknown>): string | null {
  if (typeof raw.trading_pair === "string" && raw.trading_pair) {
    return formatPairDisplay(raw.trading_pair) || raw.trading_pair;
  }
  if (typeof raw.pair === "string" && raw.pair) {
    return formatPairDisplay(raw.pair) || raw.pair;
  }
  if (Array.isArray(raw.assets) && raw.assets.length >= 2) {
    return formatPairDisplay(raw.assets.slice(0, 2).map(String)) || null;
  }
  return null;
}

function normalizeTradeRow(raw: Record<string, unknown>): Trade {
  const missionState = (raw.mission_state ?? raw.state ?? "exploring") as MissionState;
  const parsedRealized = parseRealizedNumber(raw);
  const realizedIsExplicitlyEmpty = Array.isArray(raw.realized) && raw.realized.length === 0;
  const closedBy = typeof raw.closed_by === "string" ? raw.closed_by : typeof raw.by === "string" ? raw.by : null;
  const status =
    typeof raw.status === "string" && raw.status
      ? raw.status
      : missionStateToStatus(missionState, parsedRealized.hasEntries, realizedIsExplicitlyEmpty, closedBy, parsedRealized.value);
  const createdAt = toIsoDate(raw.created_at);
  const updatedAt = toIsoDate(raw.updated_at) || createdAt;
  const pair = deriveTradingPair(raw);
  const orbIds = Array.isArray(raw.orb_ids)
    ? raw.orb_ids.filter((id): id is number => typeof id === "number" && Number.isFinite(id))
    : Array.isArray(raw.orbs)
      ? raw.orbs.filter((id): id is number => typeof id === "number" && Number.isFinite(id))
      : typeof raw.orb_id === "number" && Number.isFinite(raw.orb_id) && raw.orb_id > 0
        ? [raw.orb_id]
        : [];
  const orbId =
    typeof raw.orb_id === "number" && Number.isFinite(raw.orb_id) && raw.orb_id > 0
      ? raw.orb_id
      : orbIds[0] ?? null;
  const strategyName = typeof raw.strategy_name === "string" && raw.strategy_name ? raw.strategy_name : null;
  const defaultSummary = pair
    ? `${strategyName ? `${strategyName} · ` : ""}${pair} (#${raw.id})`
    : strategyName
      ? `${strategyName} (#${raw.id})`
      : orbId != null
        ? `Mission #${raw.id} · Orb #${orbId}`
        : `Mission #${raw.id}`;

  return {
    ...(raw as unknown as Trade),
    id: Number(raw.id),
    sector_id: Number(raw.sector_id ?? 0),
    orb_id: orbId,
    orb_ids: orbIds,
    strategy_name: strategyName,
    status,
    mission_state: missionState,
    realized: parsedRealized.value,
    trading_pair: pair,
    assets: Array.isArray(raw.assets) ? raw.assets.map(String) : undefined,
    base_asset: typeof raw.base_asset === "string" ? raw.base_asset : null,
    quote_asset: typeof raw.quote_asset === "string" ? raw.quote_asset : null,
    summary: typeof raw.summary === "string" && raw.summary ? raw.summary : defaultSummary,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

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
      const response = await api.get<Record<string, unknown>[]>(`/sectors/${sectorId}/missions`);
      return (response.data ?? []).map(normalizeTradeRow);
    },
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load trades for this sector.");
};

/** One row of `GET /missions`: every mission across sectors (app/screens.9). */
export type MissionRow = { id: number; sector_id: number; orb_id: number; deployment_id?: number | null; state: MissionState; created_at: number };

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
      const rows = await missionsQueryFn();
      return rows.map((row) => normalizeTradeRow(row as unknown as Record<string, unknown>));
    },
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load your trades.");
};

function mergeJournal(
  fetched: JournalEntry[],
  cached: JournalEntry[] | undefined,
): JournalEntry[] {
  if (!cached?.length) return fetched;
  const byId = new Map<number, JournalEntry>();
  for (const e of fetched) byId.set(e.id, e);
  for (const e of cached) {
    if (!byId.has(e.id)) byId.set(e.id, e);
  }
  const seq = (e: JournalEntry) => (e as unknown as { seq?: number }).seq ?? 0;
  return Array.from(byId.values()).sort((a, b) => seq(a) - seq(b));
}

async function fetchTradeDetail(
  tradeId: number,
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<TradeDetail> {
  const [missionRes, journalRes] = await Promise.all([
    api.get<Record<string, unknown>>(`/missions/${tradeId}`),
    api
      .get<JournalEntry[]>(`/missions/${tradeId}/journal?limit=500`)
      .catch(() => ({ data: [] as JournalEntry[] })),
  ]);
  const prev = queryClient.getQueryData<TradeDetail>(["trades", tradeId]);
  const normalized = normalizeTradeRow(missionRes.data);
  const rawJournal = journalRes.data?.length
    ? journalRes.data
    : ((missionRes.data.journal as JournalEntry[] | undefined) ?? []);
  const journal = mergeJournal(rawJournal, prev?.journal);
  const firstJournalAt =
    (journal[0] as unknown as { at?: number; created_at?: string } | undefined)?.at ??
    journal[0]?.created_at;
  const createdAt = normalized.created_at || toIsoDate(firstJournalAt);
  return {
    ...(missionRes.data as unknown as TradeDetail),
    ...normalized,
    created_at: createdAt,
    orb_id:
      typeof missionRes.data.orb_id === "number"
        ? missionRes.data.orb_id
        : Array.isArray(missionRes.data.orbs) && typeof missionRes.data.orbs[0] === "number"
          ? missionRes.data.orbs[0]
          : null,
    deployment_id:
      typeof missionRes.data.deployment_id === "number"
        ? missionRes.data.deployment_id
        : null,
    journal,
  };
}

/** Prefetch mission + journal in parallel on hover/focus so clicks open without a loading flash. */
export function prefetchTradeDetail(
  queryClient: ReturnType<typeof useQueryClient>,
  tradeId: number,
): void {
  if (!tradeId || Number.isNaN(tradeId)) return;
  void queryClient.prefetchQuery({
    queryKey: ["trades", tradeId],
    queryFn: () => fetchTradeDetail(tradeId, queryClient),
    staleTime: 10_000,
  });
}

/** The action row plus its journal — fetched atomically in parallel. */
export const useTradeDetails = (
  tradeId: number | null,
  options?: { refetchInterval?: number | false }
): QueryState<TradeDetail> => {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["trades", tradeId],
    queryFn: () => fetchTradeDetail(tradeId!, queryClient),
    enabled: tradeId !== null && !Number.isNaN(tradeId),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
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
    onSuccess: (data, { tradeId }) => {
      const view = data as { state?: MissionState } | null | undefined;
      if (view?.state === "closed" || view?.state === "closing") {
        client.setQueryData<TradeDetail>(["trades", tradeId], (prev) =>
          prev
            ? {
                ...prev,
                mission_state: view.state!,
                status: view.state === "closed" ? "CLOSED" : prev.status,
              }
            : prev,
        );
      }
      void client.invalidateQueries({ queryKey: ["trades", tradeId] });
      void client.invalidateQueries({ queryKey: ["trades"] });
      void client.invalidateQueries({ queryKey: ["orb-balances"] });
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
      void client.invalidateQueries({ queryKey: ["orb-balances"] });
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
      void client.invalidateQueries({ queryKey: ["orb-balances"] });
    },
  });
}

/**
 * Subscribes to the live SSE stream for a trade action (`GET /api/trades/:id/stream`).
 * Ingests live reasoning, tool executions, and status updates directly into the query cache.
 * Tracks Last-Event-ID and gracefully recovers on connection interruptions.
 */
export function useTradeStream(
  sectorId: number | null,
  options?: { enabled?: boolean; tradeId?: number | null }
) {
  const client = useQueryClient();
  const tradeId = options?.tradeId ?? null;
  const enabled = options?.enabled !== false && sectorId !== null && !Number.isNaN(sectorId);

  React.useEffect(() => {
    if (!enabled || typeof window === "undefined" || !sectorId) return;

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

        // 9.1b P2: the stream is the sector room's (no per-trade path).
        const res = await fetch(`/sectors/${sectorId}/stream`, {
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
              const parsed = JSON.parse(eventData) as Record<string, unknown>;
              if (eventType === "status_change") {
                const update = parsed as Partial<Trade>;
                const targetKey = tradeId ?? sectorId;
                client.setQueryData<TradeDetail>(["trades", targetKey], (prev) => {
                  if (!prev) return prev;
                  return { ...prev, ...update };
                });
                void client.invalidateQueries({ queryKey: ["trades"] });
              } else if (parsed && typeof parsed.id === "number" && typeof parsed.type === "string") {
                const entry = parsed as unknown as JournalEntry;
                const entryMissionId = (entry as unknown as { mission_id?: number | null }).mission_id ?? null;
                if (tradeId !== null && entryMissionId !== tradeId) {
                  // Still invalidate active mission queries on sector-wide kills/lifts, without leaking sector rows into prev.journal.
                  if (entryMissionId === null && (entry.type === "kill" || entry.type === "kill.lifted")) {
                    void client.invalidateQueries({ queryKey: ["trades", tradeId] });
                    void client.invalidateQueries({ queryKey: ["trades"] });
                  }
                  continue;
                }
                const targetId = tradeId ?? entryMissionId;
                if (targetId !== null) {
                  client.setQueryData<TradeDetail>(["trades", targetId], (prev) => {
                    if (!prev) return prev;
                    const journal = prev.journal ?? [];
                    const nextJournal = journal.some((j) => j.id === entry.id)
                      ? journal
                      : [...journal, entry];
                    if (entry.type === "mission.closed") {
                      const content = (entry.content ?? {}) as { by?: string; realized?: unknown };
                      const closedBy = typeof content.by === "string" ? content.by : null;
                      const parsedRealized = parseRealizedNumber({ realized: content.realized });
                      const nextRealized = parsedRealized.value ?? prev.realized;
                      return {
                        ...prev,
                        journal: nextJournal,
                        mission_state: "closed",
                        status: missionStateToStatus(
                          "closed",
                          parsedRealized.hasEntries,
                          Array.isArray(content.realized) && content.realized.length === 0,
                          closedBy,
                          nextRealized,
                        ),
                        realized: nextRealized,
                      };
                    }
                    if (entry.type === "mission.live") {
                      return {
                        ...prev,
                        journal: nextJournal,
                        mission_state: "live",
                        status: "EXECUTING",
                      };
                    }
                    if (entry.type === "mission.closing") {
                      return {
                        ...prev,
                        journal: nextJournal,
                        mission_state: "closing",
                        status: "EXECUTING",
                      };
                    }
                    return { ...prev, journal: nextJournal };
                  });
                }
                if (
                  entry.type === "fill" ||
                  entry.type === "mission.closed" ||
                  entry.type === "mission.live" ||
                  entry.type === "mission.closing" ||
                  entry.type === "refused" ||
                  entry.type === "kill" ||
                  entry.type === "kill.lifted"
                ) {
                  if (targetId !== null) {
                    void client.invalidateQueries({ queryKey: ["trades", targetId] });
                  }
                  void client.invalidateQueries({ queryKey: ["trades"] });
                  if (entry.type === "fill" || entry.type === "mission.closed") {
                    void client.invalidateQueries({ queryKey: ["orb-balances"] });
                  }
                }
              }
            } catch {
              // Non-JSON or heartbeat events — ignore parse errors
            }
          }
        }
      } catch (_err) {
        if (!controller.signal.aborted && !isCancelled) {
          // Fallback to query invalidation on disconnect
          void client.invalidateQueries({ queryKey: ["trades", sectorId] });
        }
      }
    }

    void connectStream();

    return () => {
      isCancelled = true;
      controller.abort();
    };
  }, [sectorId, enabled, tradeId, client]);
}

