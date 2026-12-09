import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import api, { getApiErrorMessage } from "../client";
import { toast } from "sonner";
import { toQueryState, type QueryState } from "@/api/query-state";
import type { Sector, CreateSectorDto, SectorType } from "../../types/sector";

/**
 * ── THE LAST UNCONVERTED READ, AND THE MOST LOAD-BEARING ONE (R30) ────────
 *
 * This returned a raw react-query result while every sibling returned
 * `QueryState`, and all four callers did:
 *
 *     const { data: sectors } = useSectors();
 *
 * On failure react-query gives `data: undefined`. On a genuinely empty
 * tradespace it gives `[]` — but the callers guard with `sectors?.` and
 * `sectors || []`, so both land in the same branch. The sector switcher's
 * empty state then renders:
 *
 *     "No Sectors — Create your first sector"
 *
 * …when the host is simply down. That is R6's founding bug, still live, in the
 * one read the whole app is scoped by: told they have nothing, invited to
 * rebuild it, while their sectors sit safely on a server that did not answer.
 *
 * The convention exists precisely so this cannot happen, and this was the read
 * it never reached — found by auditing the hooks as a FAMILY rather than one
 * at a time. Each looked fine alone; only side by side was one of them
 * obviously different.
 *
 * ── WHY `isFetching` RIDES ALONG ──────────────────────────────────────────
 * `QueryState` deliberately has no fetch-status: for most surfaces "a refetch
 * is in flight" is noise. The switcher is the exception — its R9 heal for a
 * DEAD stored selection turns on settledness, because "the id is missing from
 * the list" means different things mid-flight and at rest. Dropping it would
 * re-break the thing that fix exists for, so it is returned beside the union
 * rather than folded into it.
 */
/**
 * The list read itself, exported so tests drive it against recorded responses
 * (9.1b P2): what the hook returns is this function's result (a QueryState
 * wraps it, unchanged).
 */
export async function sectorsQueryFn(): Promise<Sector[]> {
  const { data } = await api.get<Sector[]>("/sectors");
  return data;
}

export const useSectors = (): QueryState<Sector[]> & { isFetching: boolean } => {
  const query = useQuery({
    queryKey: ["sectors"],
    queryFn: sectorsQueryFn,
  });

  return {
    ...toQueryState(query, "Could not load your sectors."),
    isFetching: query.isFetching,
  };
};

/*
 * `useSector`, `useUpdateSector` and `useDeleteSector` were here and had no
 * callers. Deleted rather than left as inventory, and one of them was actively
 * wrong: `useSector` did `api.get<Sector>` against an endpoint that answers
 * `{ sector: {...} }`, so every field read off it would have been `undefined`.
 * The same envelope mistake `useCreateSector` had below — it compiles, it
 * lints, and it is discovered by a user.
 *
 * `check:dead` cannot see this class: the FILE is reachable through
 * `useSectors`, so unreferenced exports inside it are invisible to a
 * file-level reachability walk. Noted as Q4 in the R9 report.
 */

/*
  `DISCARDED_POLICY_PROMPT` is deleted (#50).

  For three rounds this hook sent a self-describing constant into
  `policy_prompt` because the validator required ≥10 characters and the
  controller then threw the value away. A removed the field in `1a5df31`, so
  the stump's one job is done and it does what a good stump does: disappears
  without anything else changing.

  Verified on the wire before deleting, not taken from the report:
  `POST /api/sectors {name, type}` with no `policy_prompt` → **201**.
*/
/**
 * The create request itself (9.1b P2 test seam): the NEW host wants
 * `{ command_id, name, mode }` and answers the sector directly.
 */
export async function createSectorRequest(name: string, mode: "paper" | "live"): Promise<Sector> {
  const { data } = await api.post<Sector>("/sectors", {
    command_id: crypto.randomUUID(),
    name,
    mode,
  });
  return data;
}

export const useCreateSector = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: { name: string; type: SectorType }) =>
      createSectorRequest(input.name, input.type === "simulated" ? "paper" : "live"),
    onSuccess: (sector) => {
      void queryClient.invalidateQueries({ queryKey: ["sectors"] });
      toast.success(`${sector.name} created`);
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Could not create that sector."));
    },
  });
};

/**
 * Subscribes to the live SSE stream for a sector (`GET /sectors/:id/stream`).
 * Mounted once at the `_main` layout level: parses journal SSE frames, tracks
 * `Last-Event-ID` across reconnects, and invalidates only the TanStack Query
 * keys affected by each event type so the sidebar, dashboard, observatory, and
 * mission views stay live over a single SSE connection without polling.
 */
export function useSectorStream(
  sectorId: number | null | undefined,
  options?: { enabled?: boolean }
) {
  const queryClient = useQueryClient();
  const enabled = options?.enabled !== false && sectorId !== null && sectorId !== undefined;

  React.useEffect(() => {
    if (!enabled || typeof window === "undefined" || !sectorId) return;

    let controller = new AbortController();
    let isCancelled = false;
    let lastEventId: string | null = null;
    let backoffMs = 1000;
    let reconnectTimer: number | null = null;

    const pendingKeys = new Map<string, readonly unknown[]>();
    let flushTimer: number | null = null;
    const scheduleInvalidate = (queryKey: readonly unknown[]) => {
      pendingKeys.set(JSON.stringify(queryKey), queryKey);
      if (flushTimer !== null) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = null;
        const keys = [...pendingKeys.values()];
        pendingKeys.clear();
        for (const key of keys) {
          void queryClient.invalidateQueries({ queryKey: key });
        }
      }, 150);
    };

    const routeEvent = (type: string, missionId: number | null) => {
      // Mission lifecycle, fills, blocks, scout turns
      if (
        type.startsWith("mission.") ||
        type.startsWith("block.") ||
        type.startsWith("scout.") ||
        type === "fill" ||
        type === "fill.not_applied" ||
        type === "refused" ||
        type === "order.modified" ||
        type === "chat" ||
        type === "user.answered" ||
        type === "user.feedback"
      ) {
        scheduleInvalidate(["missions", sectorId]);
        scheduleInvalidate(["missions"]);
        scheduleInvalidate(["trades", "sector", sectorId]);
        scheduleInvalidate(["trades", "aggregate"]);
        if (missionId !== null) {
          scheduleInvalidate(["trades", missionId]);
        }
      }

      // Money / balances / valuation / day closes
      if (
        type === "fill" ||
        type.startsWith("reconcile.") ||
        type.startsWith("adjustment.")
      ) {
        scheduleInvalidate(["orbs"]);
        scheduleInvalidate(["sector-value", sectorId]);
        scheduleInvalidate(["sector-figures", sectorId]);
        scheduleInvalidate(["sector-day-closes", sectorId]);
      }

      // Issues & compliance reviews
      if (type.startsWith("issue.") || type === "expectation.missed" || type === "review.done") {
        scheduleInvalidate(["issues"]);
      }

      // Kills & freezes
      if (type === "kill" || type === "kill.lifted") {
        scheduleInvalidate(["kills"]);
        scheduleInvalidate(["sector-kills", sectorId]);
        scheduleInvalidate(["missions", sectorId]);
      }

      // Policy updates
      if (type === "policy.changed") {
        scheduleInvalidate(["sector-policy", sectorId]);
        scheduleInvalidate(["policy"]);
      }

      // Deployments & templates
      if (type.startsWith("deployment.") || type.startsWith("template.")) {
        scheduleInvalidate(["deployments"]);
        scheduleInvalidate(["templates"]);
      }
    };

    async function connectSectorStream() {
      while (!isCancelled) {
        controller = new AbortController();
        try {
          const { getToken } = await import("../token");
          const token = getToken();
          const headers: Record<string, string> = {
            Accept: "text/event-stream",
          };
          if (token) {
            headers.Authorization = `Bearer ${token}`;
          }
          if (lastEventId) {
            headers["Last-Event-ID"] = lastEventId;
          }

          const res = await fetch(`/sectors/${sectorId}/stream`, {
            headers,
            signal: controller.signal,
          });

          if (res.status === 404) {
            // The sector is gone (deleted, or a stale id from another session): stop, and let the list settle the choice.
            void queryClient.invalidateQueries({ queryKey: ["sectors"] });
            return;
          }
          if (!res.ok || !res.body) {
            throw new Error(`SSE HTTP ${res.status}`);
          }

          backoffMs = 1000;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!isCancelled) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split("\n\n");
            buffer = frames.pop() ?? "";

            for (const frame of frames) {
              if (!frame.trim() || frame.startsWith(":")) continue;
              let eventId: string | null = null;
              let dataText = "";
              for (const line of frame.split("\n")) {
                if (line.startsWith("id:")) {
                  eventId = line.slice(3).trim();
                } else if (line.startsWith("data:")) {
                  dataText += (dataText ? "\n" : "") + line.slice(5).trim();
                }
              }
              if (eventId) lastEventId = eventId;
              if (!dataText) continue;
              try {
                const parsed = JSON.parse(dataText) as { type?: string; mission_id?: number | null };
                if (typeof parsed.type === "string") {
                  routeEvent(parsed.type, typeof parsed.mission_id === "number" ? parsed.mission_id : null);
                  continue;
                }
              } catch {
                // Non-JSON frame: fall back to refreshing missions & trades
              }
              scheduleInvalidate(["missions", sectorId]);
              scheduleInvalidate(["trades", "sector", sectorId]);
            }
          }
        } catch {
          if (isCancelled || controller.signal.aborted) break;
        }

        if (isCancelled) break;
        await new Promise<void>((resolve) => {
          reconnectTimer = window.setTimeout(resolve, backoffMs);
        });
        reconnectTimer = null;
        backoffMs = Math.min(backoffMs * 2, 10_000);
      }
    }

    void connectSectorStream();

    return () => {
      isCancelled = true;
      controller.abort();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (flushTimer !== null) window.clearTimeout(flushTimer);
    };
  }, [sectorId, enabled, queryClient]);
}


