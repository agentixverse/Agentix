/**
 * Strategy studio — the data seam, now wired to the host.
 *
 * R2 shipped this against a local mock. R3 swaps the bodies for real calls
 * against Agent A's API. The seam did its job: this file changed, the
 * components' data contract did not.
 *
 * Two properties of A's API shape the design here:
 *
 *  1. **Every write returns the whole tree.** So there is no local
 *     reconciliation and no optimistic patching of nested arrays — a mutation
 *     writes the returned tree straight into the query cache. The class of bug
 *     where a partial response drifts from local state does not exist.
 *
 *  2. **Validity is computed server-side** and travels inside the tree. The
 *     local `computeValidity` from R2 is gone rather than kept as a fallback:
 *     two implementations of a rule is how they disagree, and mine already had
 *     (it accepted a probe as an entry trigger; the host does not — ruled
 *     against me, R2 Q1).
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import * as React from "react";

import api, { getApiErrorMessage } from "@/api/client";
import { toQueryState, type QueryState } from "@/api/query-state";
import type {
  BlockContent,
  BlockType,
  PublishedBlockType,
  StrategyFolder,
  StrategyPlacement,
  StrategyTree,
  StrategyValidity,
} from "@/types/strategy-studio";

const treeKey = (strategyId: number | null | undefined) =>
  ["strategy", strategyId] as const;

/** Every write answers with the tree; put it straight in the cache. */
function writeTree(client: QueryClient, tree: StrategyTree) {
  client.setQueryData(treeKey(tree.id), tree);
  void client.invalidateQueries({ queryKey: ["strategies"] });
}

/* ───────────────────────────── registry ─────────────────────────────── */

/**
 * The palette, from the host.
 *
 * `constants/block-palette.ts` is demoted to display metadata only — labels,
 * one-line descriptions, ordering — and is consulted through
 * `paletteDisplay()`, which defaults gracefully for types it has never seen.
 * The registry decides what EXISTS; the client only decides how to describe
 * what it recognizes.
 */
export function useBlockRegistry() {
  return useQuery({
    queryKey: ["strategy-blocks", "registry"],
    queryFn: async (): Promise<PublishedBlockType[]> => {
      const { data } = await api.get<{ block_types: PublishedBlockType[] }>(
        "/strategy-blocks/registry"
      );
      return data.block_types;
    },
    staleTime: 10 * 60 * 1000,
  });
}

/* ──────────────────────────────── reads ─────────────────────────────── */

export function useStrategies(
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<StrategyFolder[]> {
  const query = useQuery({
    queryKey: ["strategies", sectorId],
    queryFn: async (): Promise<StrategyFolder[]> => {
      const { data } = await api.get<{ strategies: StrategyFolder[] }>(
        "/strategies",
        { params: sectorId ? { sectorId } : undefined }
      );
      return data.strategies;
    },
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load strategies.");
}

export function useStrategyTree(strategyId: number | null | undefined) {
  const query = useQuery({
    queryKey: treeKey(strategyId),
    queryFn: async (): Promise<StrategyTree> => {
      const { data } = await api.get<{ strategy: StrategyTree }>(
        `/strategies/${strategyId}`
      );
      return data.strategy;
    },
    enabled: strategyId !== null && strategyId !== undefined,
  });

  return {
    tree: query.data ?? null,
    /** Travels with the tree — no second request, no second implementation. */
    validity: query.data?.validity ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
  };
}

/**
 * The standalone validity endpoint. The tree already carries validity, so this
 * exists for the case where the footer must refresh without refetching the
 * whole document. Not used by the studio today; kept because A ships it and
 * the alternative is B re-deriving the rule, which is what went wrong in R2.
 */
export function useStrategyValidity(strategyId: number | null | undefined) {
  return useQuery({
    queryKey: ["strategy", strategyId, "validity"],
    queryFn: async (): Promise<StrategyValidity> => {
      const { data } = await api.get<{ validity: StrategyValidity }>(
        `/strategies/${strategyId}/validity`
      );
      return data.validity;
    },
    enabled: strategyId !== null && strategyId !== undefined,
  });
}

/* ─────────────────────────────── writes ─────────────────────────────── */

/**
 * Creates a strategy AND its first file.
 *
 * `POST /api/strategies` returns a folder with `files: []` — correct for the
 * API (a folder is a folder), wrong as a landing state for the studio. §1 says
 * a strategy is files and a file is prose plus blocks, so a new strategy that
 * opens on "no files yet" hands the user an empty room and asks them to build
 * the floor. Two documented calls composed here, not a contract invention:
 * the second is the same `POST …/files` the "Add file" button uses.
 *
 * If the follow-up call fails the strategy still exists and the user can add a
 * file by hand — so this is composition, not a transaction that can half-fail
 * into something broken.
 */
export function useCreateStrategy() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      sector_id: number;
      name: string;
      description?: string;
    }): Promise<StrategyTree> => {
      const { data } = await api.post<{ strategy: StrategyTree }>(
        "/strategies",
        input
      );
      const created = data.strategy;

      if (created.files.length > 0) return created;

      const { data: withFile } = await api.post<{ strategy: StrategyTree }>(
        `/strategies/${created.id}/files`,
        { name: "Strategy" }
      );
      return withFile.strategy;
    },
    onSuccess: (tree) => writeTree(client, tree),
  });
}

export function useDeleteStrategy() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (strategyId: number) => {
      await api.delete(`/strategies/${strategyId}`);
      return strategyId;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["strategies"] });
    },
  });
}

/**
 * ── THE CADENCE, WRITABLE ─────────────────────────────────────────────────
 *
 * `PATCH /api/strategies/:id { cycle_minutes }` has existed end to end since
 * R13 — route, controller (`allowedBody` lists it), and a service that
 * validates integer ≥ the host's floor and refuses with a 400 carrying
 * `minimum`. Nothing in the app called it, so the Agents tab spent its whole
 * life displaying a cadence it could not change and, for a while, one it had
 * invented.
 *
 * The refusal is surfaced rather than swallowed: the host owns the rule, and
 * its sentence names the number. Deliberately NOT mirrored client-side — the
 * floor is 5, which is exactly the figure this page used to print as a
 * fabricated cadence, and re-hardcoding it here would put the same number in
 * two places again with only one of them enforced.
 */
export function useSetCadence() {
  const client = useQueryClient();
  const [refusal, setRefusal] = React.useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (input: { strategyId: number; cycleMinutes: number }) => {
      const { data } = await api.patch<{ strategy: StrategyTree }>(
        `/strategies/${input.strategyId}`,
        { cycle_minutes: input.cycleMinutes }
      );
      return data.strategy;
    },
    onMutate: () => setRefusal(null),
    onError: (error) =>
      setRefusal(
        getApiErrorMessage(error, "The host would not accept that cadence.")
      ),
    onSuccess: (tree) => {
      writeTree(client, tree);
    },
  });

  return {
    setCadence: (strategyId: number, cycleMinutes: number) =>
      mutation.mutate({ strategyId, cycleMinutes }),
    isSaving: mutation.isPending,
    refusal,
    dismissRefusal: () => setRefusal(null),
  };
}

/**
 * ── THE PLACEMENT LEVER (R21b wire) ──────────────────────────────────────
 *
 * `PATCH /api/strategies/:id { placement: "wake" | "fire" }`.
 * Controls whether armed entries think first (wake) or fire directly (fire).
 */
export function useSetPlacement() {
  const client = useQueryClient();
  const [refusal, setRefusal] = React.useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (input: {
      strategyId: number;
      placement: StrategyPlacement;
    }) => {
      const { data } = await api.patch<{ strategy: StrategyTree }>(
        `/strategies/${input.strategyId}`,
        { placement: input.placement }
      );
      return data.strategy;
    },
    onMutate: () => setRefusal(null),
    onError: (error) =>
      setRefusal(
        getApiErrorMessage(error, "The host would not accept that placement.")
      ),
    onSuccess: (tree) => {
      writeTree(client, tree);
    },
  });

  return {
    setPlacement: (strategyId: number, placement: StrategyPlacement) =>
      mutation.mutate({ strategyId, placement }),
    isSaving: mutation.isPending,
    refusal,
    dismissRefusal: () => setRefusal(null),
  };
}

/* ───────────────────── studio draft flush manager ───────────────────── */

type DraftFlushFn = () => Promise<void> | void;
const pendingDraftFlushes = new Map<number, Set<DraftFlushFn>>();

/**
 * Registers an active draft buffer's flush callback for a strategy.
 * Returns an unregister cleanup function.
 */
export function registerDraftFlush(
  strategyId: number,
  flush: DraftFlushFn
): () => void {
  let set = pendingDraftFlushes.get(strategyId);
  if (!set) {
    set = new Set();
    pendingDraftFlushes.set(strategyId, set);
  }
  set.add(flush);
  return () => {
    set?.delete(flush);
    if (set && set.size === 0) {
      pendingDraftFlushes.delete(strategyId);
    }
  };
}

/**
 * Synchronously flushes and awaits all pending draft saves before structural mutations.
 * Guarantees incoming server trees do not overwrite in-flight user text.
 */
export async function flushPendingDrafts(
  strategyId: number | null | undefined
): Promise<void> {
  if (strategyId == null) return;
  const set = pendingDraftFlushes.get(strategyId);
  if (!set || set.size === 0) return;
  const flushes = Array.from(set);
  await Promise.all(flushes.map((fn) => Promise.resolve(fn())));
}

/**
 * Every mutation for one strategy.
 *
 * Same surface as R2's `useStrategyMutations` — with pre-mutation draft flushes
 * on all structural changes so user prose is never wiped on block/file additions.
 */
export function useStrategyMutations(strategyId: number | null | undefined) {
  const client = useQueryClient();

  const runDirect = async (
    request: Promise<{ data: { strategy: StrategyTree } }>
  ) => {
    const { data } = await request;
    writeTree(client, data.strategy);
    return data.strategy;
  };

  const runStructural = async (
    requestFn: () => Promise<{ data: { strategy: StrategyTree } }>
  ) => {
    if (strategyId != null) {
      await flushPendingDrafts(strategyId);
    }
    const { data } = await requestFn();
    writeTree(client, data.strategy);
    return data.strategy;
  };

  const renameStrategy = (name: string) =>
    runStructural(() => api.patch(`/strategies/${strategyId}`, { name }));

  const addFile = (name: string) =>
    runStructural(() => api.post(`/strategies/${strategyId}/files`, { name }));

  const renameFile = (fileId: number, name: string) =>
    runStructural(() =>
      api.patch(`/strategies/${strategyId}/files/${fileId}`, { name })
    );

  const moveFile = (fileId: number, position: number) =>
    runStructural(() =>
      api.patch(`/strategies/${strategyId}/files/${fileId}`, { position })
    );

  const removeFile = (fileId: number) =>
    runStructural(() =>
      api.delete(`/strategies/${strategyId}/files/${fileId}`)
    );

  const addBlock = (fileId: number, type: BlockType, content: BlockContent) =>
    runStructural(() =>
      api.post(`/strategies/${strategyId}/files/${fileId}/blocks`, {
        type,
        content,
      })
    );

  const updateBlock = (blockId: number, content: BlockContent) =>
    runDirect(
      api.patch(`/strategies/${strategyId}/blocks/${blockId}`, { content })
    );

  const moveBlock = (blockId: number, position: number) =>
    runStructural(() =>
      api.patch(`/strategies/${strategyId}/blocks/${blockId}`, { position })
    );

  /**
   * Pins a probe version to a block, or clears the pin with `null`.
   */
  const pinProbeVersion = (blockId: number, probeVersionId: number | null) =>
    runStructural(() =>
      api.patch(`/strategies/${strategyId}/blocks/${blockId}`, {
        probe_version_id: probeVersionId,
      })
    );

  const removeBlock = (blockId: number) =>
    runStructural(() =>
      api.delete(`/strategies/${strategyId}/blocks/${blockId}`)
    );

  return {
    renameStrategy,
    addFile,
    renameFile,
    moveFile,
    removeFile,
    addBlock,
    updateBlock,
    moveBlock,
    removeBlock,
    pinProbeVersion,
    flushDrafts: () => flushPendingDrafts(strategyId),
  };
}

/* ────────────────────────── agent-assist seam ───────────────────────── */

/**
 * §1.5 v-now: the agent works INSIDE blocks — writes probe code from the
 * description, suggests values, flags gaps. Still a host capability with no
 * endpoint, so still an announced stub rather than a hidden one.
 */
export type AssistTarget = "probe_code" | "threshold_js";

export function useAgentAssist() {
  return {
    available: false,
    reason: "Agent authoring is not wired yet — write the block yourself for now.",
    request: (_target: AssistTarget) => {
      /* Inert until the host exposes the authoring tool. */
    },
  };
}
