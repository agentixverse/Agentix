import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api, { getApiErrorMessage } from "../client";
import { mapState, toQueryState, type QueryState } from "@/api/query-state";
import { toast } from "sonner";
import type { Orb, CreateOrbDto, OrbThread } from "../../types/orb";
import { treasuryKeys } from "./use-treasury";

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
/** Build the strict `POST /orbs` body (host-old `CreateOrb` is `z.strictObject`). */
export function buildCreateOrbBody(
  createData: CreateOrbDto & {
    command_id?: string;
    sectorId?: number;
    starting?: Array<{ asset: string; amount: string; decimals: number }>;
    costs?: Record<string, unknown>;
  },
) {
  return {
    command_id: createData.command_id ?? `orb:${crypto.randomUUID()}`,
    sector_id: createData.sector_id ?? createData.sectorId,
    name: createData.name,
    network: createData.network,
    ...(createData.context !== undefined ? { context: createData.context } : {}),
    ...(createData.starting !== undefined ? { starting: createData.starting } : {}),
    ...(createData.costs !== undefined ? { costs: createData.costs } : {}),
    ...(createData.wallet !== undefined ? { wallet: createData.wallet } : {}),
  };
}

export const useCreateOrb = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (
      createData: CreateOrbDto & {
        command_id?: string;
        sectorId?: number;
      },
    ) => {
      const { data } = await api.post<Orb>(`/orbs`, buildCreateOrbBody(createData));
      return { orb: data };
    },
    onSuccess: ({ orb }) => {
      queryClient.invalidateQueries({ queryKey: ["orbs"] });
      queryClient.invalidateQueries({ queryKey: ["orbs", orb.sector_id] });
      queryClient.invalidateQueries({ queryKey: treasuryKeys.sectorOrbs(orb.sector_id) });
      toast.success("Orb created");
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
      queryClient.invalidateQueries({ queryKey: ["treasury-orbs"] });
      toast.success("Orb deleted successfully");
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Failed to delete orb"));
    },
  });
};

/**
 * The orb page's seams (9.2d), each wired to a host route that already
 * exists — no route here is new. Unit convention shared with 9.2c: pure
 * query fns are the test seam, then a hook over them.
 */

/** Wire shape returned by `GET /orbs/:id/balances` (`host-old/src/trading/figures.ts:184-208`). */
export type HostOrbBalanceItem = {
  asset: string;
  amount: { amount: string; asset: string; decimals: number };
  usd?: { amount: string; asset: string; decimals: number };
  as_of?: number;
  unpriced?: string;
};

/** Normalized statement consumed by the orb detail page. */
export type OrbStatementPosition = {
  assets: unknown;
  side: string;
  qty: { amount: string; asset: string; decimals: number };
  position_id?: string;
  entry_price?: string;
  margin?: { amount: string; asset: string; decimals: number };
  leverage?: number;
  liquidation_price?: string;
  unrealized_pnl?: { amount: string; asset: string; decimals: number };
  unsettled_funding?: { amount: string; asset: string; decimals: number };
};

export type OrbStatement = {
  as_of: number | null;
  balances: {
    amount: string;
    asset: string;
    decimals: number;
    usd?: { amount: string; asset: string; decimals: number };
    unpriced?: string;
  }[];
  positions?: OrbStatementPosition[];
};

export function normalizeOrbBalances(raw: HostOrbBalanceItem[] | OrbStatement | null | undefined): OrbStatement {
  if (Array.isArray(raw)) {
    let latestAsOf: number | null = null;
    const balances = raw.map((item) => {
      if (typeof item.as_of === "number" && (latestAsOf === null || item.as_of > latestAsOf)) {
        latestAsOf = item.as_of;
      }
      return {
        asset: item.asset,
        amount: String(item.amount?.amount ?? "0"),
        decimals: item.amount?.decimals ?? 0,
        ...(item.usd ? { usd: item.usd } : {}),
        ...(item.unpriced ? { unpriced: item.unpriced } : {}),
      };
    });
    return { as_of: latestAsOf, balances };
  }
  if (raw && typeof raw === "object") {
    return {
      as_of: typeof raw.as_of === "number" ? raw.as_of : null,
      balances: Array.isArray(raw.balances) ? raw.balances : [],
      ...(Array.isArray(raw.positions) ? { positions: raw.positions } : {}),
    };
  }
  return { as_of: null, balances: [] };
}

export async function orbBalancesQueryFn(orbId: number): Promise<OrbStatement> {
  const { data } = await api.get<HostOrbBalanceItem[] | OrbStatement>(`/orbs/${orbId}/balances`);
  return normalizeOrbBalances(data);
}

export const useOrbBalances = (orbId: number | undefined): QueryState<OrbStatement> => {
  const query = useQuery({
    queryKey: ["orb-balances", orbId],
    queryFn: () => (orbId === undefined ? Promise.reject(new Error("orbId is required")) : orbBalancesQueryFn(orbId)),
    enabled: orbId !== undefined,
  });
  return toQueryState(query, "Could not load what this orb holds.");
};

type UsdMoney = { amount: string; asset: string; decimals: number };
/** The account's own totals as the venue last stated them (`GET /orbs/:id/account`, statement rule 5), or null. */
export type VenueTotals = {
  account: { equity_usd?: UsdMoney; cash_usd?: UsdMoney; margin_used_usd?: UsdMoney; margin_free_usd?: UsdMoney; buying_power_usd?: UsdMoney };
  as_of: number;
} | null;

export const useOrbAccount = (orbId: number | undefined) =>
  useQuery({
    queryKey: ["orb-account", orbId],
    queryFn: async () => (await api.get<VenueTotals>(`/orbs/${orbId}/account`)).data,
    enabled: orbId !== undefined,
    refetchInterval: 15_000,
  });

/** A venue-stated USD money as a number of dollars. */
export const usdNumber = (m: UsdMoney | undefined): number | null => (m ? Number(m.amount) / 10 ** m.decimals : null);

/** The mission states that count as holding (archive rule, machines.ts:79). */
export const MISSION_HOLDING = ["live", "closing"] as const;

export type OrbMission = { id: number; sector_id: number; orb_id: number; state: string };

async function missionsQueryFnForStates(states: readonly string[]): Promise<OrbMission[]> {
  const out: OrbMission[] = [];
  for (const state of states) {
    const { data } = await api.get<OrbMission[]>(`/missions?state=${state}`);
    out.push(...data);
  }
  return out;
}

/** The missions this orb still holds open (state live|closing) — what blocks the archive. */
export async function orbOpenMissionsQueryFn(orbId: number): Promise<OrbMission[]> {
  const all = await missionsQueryFnForStates(MISSION_HOLDING);
  return all.filter((m) => m.orb_id === orbId);
}

export const useOrbOpenMissions = (orbId: number | undefined): QueryState<OrbMission[]> => {
  const query = useQuery({
    queryKey: ["orb-open-missions", orbId],
    queryFn: () => (orbId === undefined ? Promise.reject(new Error("orbId is required")) : orbOpenMissionsQueryFn(orbId)),
    enabled: orbId !== undefined,
  });
  return toQueryState(query, "Could not load the missions this orb holds open.");
};

/** One standing kill over a sector (GET /sectors/:id/kills). */
export type SectorKill = {
  id: string;
  reason: string;
  scope: { kind: string; id?: number; hash?: string };
  level: string;
  why: string;
  by?: string;
  lifter?: string;
};

/** Every standing kill of the sector; the orb page filters to its own. */
export async function sectorKillsQueryFn(sectorId: number): Promise<SectorKill[]> {
  const { data } = await api.get<SectorKill[]>(`/sectors/${sectorId}/kills`);
  return data;
}

export const useSectorKills = (sectorId: number | undefined, refetchInterval?: number | false): QueryState<SectorKill[]> => {
  const query = useQuery({
    queryKey: ["sector-kills", sectorId],
    queryFn: () => (sectorId === undefined ? Promise.reject(new Error("sectorId is required")) : sectorKillsQueryFn(sectorId)),
    enabled: sectorId !== undefined,
    refetchInterval: refetchInterval ?? false,
  });
  return toQueryState(query, "Could not load the sector's kills.");
};

/** Ask the host to connect a `created` orb again (safe to repeat, server.ts:498). */
export function connectOrbRequest(orbId: number): Promise<void> {
  return api.post(`/orbs/${orbId}/connect`).then(() => undefined);
}

/** Archive: POST /orbs/:id/archive. The host refuses while holding missions (409). */
export function archiveOrbRequest(orbId: number): Promise<void> {
  return api.post(`/orbs/${orbId}/archive`).then(() => undefined);
}

/** Liquidate them first (9.2d): one flatten on the orb, per open mission. */
export function flattenOrbRequest(sectorId: number, orbId: number): Promise<unknown> {
  return api.post(`/sectors/${sectorId}/kill`, {
    scope: { kind: "orb", id: orbId },
    level: "flatten",
    why: "archive this orb",
  }).then(({ data }) => data);
}

/** The sector's missions (GET /sectors/:id/missions) — for the kill filter. */
export async function sectorMissionsQueryFn(sectorId: number): Promise<OrbMission[]> {
  const { data } = await api.get<OrbMission[]>(`/sectors/${sectorId}/missions`);
  return data;
}

export const useSectorMissions = (sectorId: number | undefined): QueryState<OrbMission[]> => {
  const query = useQuery({
    queryKey: ["sector-missions", sectorId],
    queryFn: () => (sectorId === undefined ? Promise.reject(new Error("sectorId is required")) : sectorMissionsQueryFn(sectorId)),
    enabled: sectorId !== undefined,
  });
  return toQueryState(query, "Could not load the sector's missions.");
};

/** Wire shape returned by `GET /instances/:id/secrets`. */
export interface InstanceSecretsResponse {
  instance_id: number;
  thread: string;
  secrets: string[];
}

export function instanceSecretsKey(instanceId: number | null | undefined) {
  return ["instance-secrets", instanceId] as const;
}

export function instanceSecretsUrl(instanceId: number): string {
  return `/instances/${instanceId}/secrets`;
}

export function instanceSecretUrl(instanceId: number, name: string): string {
  return `/instances/${instanceId}/secrets/${encodeURIComponent(name)}`;
}

export async function instanceSecretsQueryFn(instanceId: number): Promise<InstanceSecretsResponse> {
  const { data } = await api.get<InstanceSecretsResponse>(instanceSecretsUrl(instanceId));
  return {
    instance_id: data?.instance_id ?? instanceId,
    thread: data?.thread ?? "",
    secrets: Array.isArray(data?.secrets) ? data.secrets.filter((s): s is string => typeof s === "string" && s.length > 0) : [],
  };
}

/** List stored secret names for a thread instance (values are never returned). */
export function useInstanceSecrets(
  instanceId: number | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: instanceSecretsKey(instanceId),
    queryFn: () => instanceSecretsQueryFn(instanceId!),
    enabled: enabled && instanceId !== null && instanceId !== undefined,
  });
}

/** Store or update one secret for a thread instance (`PUT /instances/:id/secrets/:name`). */
export function putInstanceSecretRequest(
  instanceId: number,
  name: string,
  value: string,
): Promise<{ instance_id: number; thread: string; name: string }> {
  return api
    .put<{ instance_id: number; thread: string; name: string }>(
      instanceSecretUrl(instanceId, name),
      { value },
    )
    .then(({ data }) => data);
}

/** Delete one secret for a thread instance (`DELETE /instances/:id/secrets/:name`). */
export function deleteInstanceSecretRequest(
  instanceId: number,
  name: string,
): Promise<{ instance_id: number; thread: string; name: string; deleted: true }> {
  return api
    .delete<{ instance_id: number; thread: string; name: string; deleted: true }>(
      instanceSecretUrl(instanceId, name),
    )
    .then(({ data }) => data);
}

/** One supported/enabled network entry for an orb (`GET /orbs/:id/networks`). */
export interface OrbNetworkStatus {
  network: string;
  name: string;
  nativeSymbol: string;
  nativeDecimals: number;
  defaultGasReserve: string;
  enabled: boolean;
  gasReserve: string | null;
  addedBy: "agentix" | "owner" | "thread" | null;
  pendingIssueId: number | null;
  guardConfigured: boolean;
}

export interface OrbNetworksResponse {
  orb_id: number;
  thread: string;
  networks: OrbNetworkStatus[];
}

export interface RequestOrbNetworkResponse {
  status: "approved" | "proposed";
  network: string;
  issue_id?: number | null;
  proposal?: {
    orbId: number;
    orbName?: string;
    threadName?: string;
    addressId: string;
    network: string;
    chainName: string;
    rpcUrls: string[];
    nativeCurrency: { name: string; symbol: string; decimals: number };
    blockExplorerUrls?: string[];
  } | null;
  host_chain?: {
    configured: boolean;
    name?: string;
    nodes: string[];
    explorer?: string;
    guardConfigured: boolean;
  } | null;
}

export function orbNetworksKey(orbId: number | undefined) {
  return ["orb-networks", orbId] as const;
}

export function useOrbNetworks(orbId: number | undefined) {
  return useQuery({
    queryKey: orbNetworksKey(orbId),
    queryFn: async (): Promise<OrbNetworksResponse> => {
      const { data } = await api.get<OrbNetworksResponse>(`/orbs/${orbId}/networks`);
      return data;
    },
    enabled: orbId !== undefined && Number.isFinite(orbId),
    staleTime: 15_000,
  });
}

/** Ask the orb's network thread to add a network via EIP-3085 (`POST /orbs/:id/networks/request`). */
export function useRequestOrbNetwork(orbId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (network: string): Promise<RequestOrbNetworkResponse> => {
      const { data } = await api.post<RequestOrbNetworkResponse>(`/orbs/${orbId}/networks/request`, {
        network,
      });
      return data;
    },
    onSuccess: () => {
      if (orbId !== undefined) {
        void qc.invalidateQueries({ queryKey: orbNetworksKey(orbId) });
      }
      void qc.invalidateQueries({ queryKey: ["issues"] });
      void qc.invalidateQueries({ queryKey: ["treasury"] });
      void qc.invalidateQueries({ queryKey: ["thread-assets"] });
    },
  });
}


/** Mutation hook to store or update a secret for a thread instance. */
export function usePutInstanceSecret() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { instanceId: number; name: string; value: string }) =>
      putInstanceSecretRequest(input.instanceId, input.name, input.value),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: instanceSecretsKey(vars.instanceId) });
    },
  });
}

/** Mutation hook to delete a stored secret for a thread instance. */
export function useDeleteInstanceSecret() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { instanceId: number; name: string }) =>
      deleteInstanceSecretRequest(input.instanceId, input.name),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: instanceSecretsKey(vars.instanceId) });
    },
  });
}
