import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api, { getApiErrorMessage } from "../client";
import { mapState, toQueryState, type QueryState } from "@/api/query-state";
import { toast } from "sonner";
import type { Orb, CreateOrbDto, OrbThread } from "../../types/orb";

/** Orb reads. The host serves parsed JSON columns; nothing is reshaped here. */
/** The orb list read itself (the hook's test seam, 9.1b P2). */
export async function orbsListRequest(sectorId: number): Promise<Orb[]> {
  const { data } = await api.get<Orb[]>(`/sectors/${sectorId}/orbs`);
  return data;
}

export const useOrbs = (sectorId?: number): QueryState<Orb[]> => {
  const query = useQuery({
    queryKey: ["orbs", sectorId],
    queryFn: () => sectorId === undefined ? Promise.reject(new Error("sectorId is required")) : orbsListRequest(sectorId),
    enabled: sectorId !== undefined,
  });
  return toQueryState(query, "Could not load orbs for this sector.");
};

export const useOrb = (id: number): QueryState<Orb> => {
  const query = useQuery({
    queryKey: ["orb", id],
    queryFn: async () => {
      const { data } = await api.get<Orb>(`/orbs/${id}`);
      return data;
    },
    enabled: !!id,
  });
  return toQueryState(query, "Could not load this orb.");
};

/**
 * Creates an orb AND attaches the DEX thread that lets it trade.
 *
 * ── THE BUG THIS FIXES ────────────────────────────────────────────────────
 * `POST /api/orbs` attaches the NETWORK thread only. Nothing in the app ever
 * called `POST /api/threads`, so every orb ever created through the UI had
 * exactly one thread — `network_infra` — and no DEX.
 *
 * Verified end to end on the running host: made an orb through the real modal,
 * then read `GET /api/threads/2` — one row, `thread_type: "network_infra"`.
 * And `execute-trade` begins by resolving the orb's DEX:
 *
 *     if (!dexThread) return { success: false, status: "failed",
 *       message: `Orb ${orbId} has no enabled DEX thread; nothing can execute
 *                 this trade.` }
 *
 * So the UI's primary creation path produced an orb that **can never trade**,
 * reported success, drew a normal orb card with its pairs, and said nothing.
 * The failure surfaces later, inside an agent cycle, as a tool result no user
 * reads. Emergency Stop class: a thing that looks done and is inert.
 *
 * Sharpest detail — the modal was ALREADY talking to the DEX. It lists assets
 * under "Offered by Paper DEX" because `useChainAssets` finds the DEX serving
 * the chain and reads its cached assets. It knew the counterparty, used it to
 * populate the form, and then dropped it on the floor.
 *
 * ── WHY THE ATTACH LIVES HERE ─────────────────────────────────────────────
 * Composition of two documented calls, in the mutation rather than the modal,
 * for the same reason `useCreateStrategy` composes folder+file: a caller that
 * has to remember the second call is a caller that will eventually forget it,
 * and forgetting is silent. `provider` takes the registry HASH (`registry.id`),
 * NOT `provider_id` — the latter is accepted by the validator and dies deeper
 * as an opaque 500.
 *
 * If the attach fails the orb still exists and the error is surfaced rather
 * than swallowed, because a half-built orb the user knows about is recoverable
 * and one they do not know about is the bug above wearing a different hat.
 */
export const useCreateOrb = () => {
  const queryClient = useQueryClient();

  return useMutation({
    // 9.1b P2: the host answers the orb directly; the old second call
    // (POST /threads, the dex attach) has no new route — cut, listed in the
    // P2 report. The mutation returns `{ orb }`.
    mutationFn: async (createData: CreateOrbDto & { dex_registry_id?: string | null }) => {
      const { dex_registry_id: _dex, ...orbPayload } = createData;
      void _dex;
      const { data } = await api.post<Orb>(`/orbs`, orbPayload);
      return { orb: data };
    },
    onSuccess: ({ orb }) => {
      queryClient.invalidateQueries({ queryKey: ["orbs"] });
      queryClient.invalidateQueries({ queryKey: ["orbs", orb.sector_id] });
      // 9.1b P4 (manager ruling): the DEX attach belongs to 9.2d. It used
      // to fire here as a second `POST /threads`; now the UI says the
      // attach is not connected yet, at the moment it would have triggered.
      toast.success("Orb created", {
        description: "DEX attach: Not connected yet: 9.2d",
      });
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Failed to create orb"));
    },
  });
};

/**
 * Can this orb actually trade?
 *
 * ── WHY THIS IS A HOOK AND NOT A FIELD ON THE ORB ─────────────────────────
 * Tradeability is not stored anywhere. It is the answer to "does this orb have
 * an ENABLED thread whose registry row is `thread_type: dex`" — the exact query
 * `execute-trade` runs before it will do anything:
 *
 *     if (!dexThread) return { ...failed,
 *       message: `Orb ${orbId} has no enabled DEX thread; nothing can execute
 *                 this trade.` }
 *
 * R11 found orbs in that state, created by our own UI, looking completely
 * normal. The creation path is fixed, but "looks fine and cannot trade" must
 * be impossible to reproduce rather than merely unlikely — so the card asks.
 *
 * `enabled` is part of the question, not a detail: a toggled-off DEX fails the
 * same query as a missing one, and an orb whose DEX someone disabled is
 * exactly as inert as one that never had it.
 */
export const useUpdateOrb = (id: number) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (updateData: Partial<Orb>) => {
      const { data } = await api.patch<Orb>(`/orbs/${id}`, updateData);
      return data;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["orbs"] });
      queryClient.invalidateQueries({ queryKey: ["orbs", data.sector_id] });
      queryClient.invalidateQueries({ queryKey: ["orb", id] });
      toast.success("Orb updated successfully");
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Failed to update orb"));
    },
  });
};

export const useDeleteOrb = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: number) => {
      await api.post(`/orbs/${id}/archive`, {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orbs"] });
      toast.success("Orb deleted successfully");
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Failed to delete orb"));
    },
  });
};
