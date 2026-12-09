/**
 * Thread release reads (9.1b P2).
 *
 * The old registry was the marketplace: rows with `provider_id`,
 * `supported_networks`, `logic_path`, `ui_entry`, a `thread_type` of
 * network_infra|dex, and a second mount `thread-registry-assets` serving
 * cached asset lists. The new host's unit is the INSTALLED release: the
 * marketplace has no twin (the map, gaps), and the identity differs —
 * `GET /threads` answers the publicRelease row (server.ts:155): hash, name,
 * version, state, trusted_by, scan, kind, hosts, permissions, account,
 * capabilities, custody, listens, panels, journal_types (the last
 * three arrived in 9.2d for the install screen; older rows read them absent).
 *
 * This hook keeps its name and returns the releases as a flat list; the
 * screens read release fields. The grouped `Record<ThreadType, …>` shape and
 * the chain-asset machinery (`useNetworkThreads`, `useChainAssets`,
 * `useThreadAssets`) are cut — no new-host twin, listed in the P2 report.
 */

import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import api, { ApiError } from "@/api/client";
import type { PublicRelease } from "@/threads/install";

/** One installed release, as `GET /threads` answers it. */
export interface ThreadRelease extends Omit<PublicRelease, "waiting" | "scan" | "network"> {
  hash: string;
  name: string;
  version: string;
  state: string;
  trusted_by: string | null;
  scan: { flags: string[]; checked: string[]; not_checked: string[] } | null;
  kind: string;
  offline?: boolean;
  network?: { id?: string; custody?: string } | null;
  hosts: string[];
  permissions: string[];
  account: string | null;
  capabilities: Record<string, unknown>;
  custody: string | null;
  sign?: { chains: string[]; contracts?: string[] };
  listens?: string[];
  panels?: string[];
  /** Slots the release declares (`manifest.ui` keys, server.ts `publicRelease`). */
  ui?: string[];
  journal_types?: string[];
  // A release mid-revocation: what it is still waiting on (served by the host
  // only while state is `revoking`, server.ts:436).
  waiting?: { orb_id: number; message: string }[];
}

export type UseThreadsResult = UseQueryResult<ThreadRelease[], Error>;

/** The installed releases, newest first — what the host serves at `GET /threads`. */
export function useThreadRegistry(): UseThreadsResult {
  return useQuery({
    queryKey: ["thread-registry"],
    queryFn: async () => {
      const { data } = await api.get<ThreadRelease[]>("/threads");
      return data;
    },
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/**
 * One row per thread name, with sector installation state and the orbs and
 * deployments using the thread.
 */
export interface SectorThreadRow {
  name: string;
  kind: string;
  installed: boolean;
  installed_at: number | null;
  instance_id: number | null;
  release: PublicRelease;
  /** Why this sector can't install it, or null (always null once installed). */
  incompatible_reason: string | null;
  used_by: { orbs: number[]; deployments: number[] };
}

const sectorThreadsKey = (sectorId: number | null | undefined) => ["sector-threads", sectorId] as const;

/** The selected sector's installed and available threads. */
export function useSectorThreads(sectorId: number | null | undefined): UseQueryResult<SectorThreadRow[], Error> {
  return useQuery({
    queryKey: sectorThreadsKey(sectorId),
    queryFn: async () => {
      const { data } = await api.get<SectorThreadRow[]>(`/sectors/${sectorId}/threads`);
      return data;
    },
    enabled: sectorId !== null && sectorId !== undefined,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
}

/** Install a thread in a sector (idempotent: 200 with the row). */
export function useInstallSectorThread(sectorId: number | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      const { data } = await api.post<SectorThreadRow>(
        `/sectors/${sectorId}/threads/${encodeURIComponent(name)}/install`,
        {},
      );
      return data;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: sectorThreadsKey(sectorId) }),
  });
}

/** Uninstall a thread from a sector. A 409 carries the server's sentence, shown verbatim. */
export function useUninstallSectorThread(sectorId: number | null | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      await api.delete(`/sectors/${sectorId}/threads/${encodeURIComponent(name)}`);
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: sectorThreadsKey(sectorId) }),
  });
}

export {
  instanceSecretsKey,
  instanceSecretsUrl,
  instanceSecretUrl,
  instanceSecretsQueryFn,
  useInstanceSecrets,
  putInstanceSecretRequest,
  deleteInstanceSecretRequest,
  usePutInstanceSecret,
  useDeleteInstanceSecret,
  type InstanceSecretsResponse,
} from "./use-orbs";

export interface CredentialFieldSpec {
  name: string;
  label: string;
  placeholder?: string;
}

/** Extract declared `capabilities.credentials.fields` from a release manifest, if any. */
export function getDataThreadCredentialFields(release: {
  capabilities?: Record<string, unknown>;
}): CredentialFieldSpec[] {
  const creds = release.capabilities?.credentials as
    | { fields?: Array<{ name?: unknown; label?: unknown; placeholder?: unknown }> }
    | undefined;
  if (!creds || !Array.isArray(creds.fields)) return [];
  return creds.fields
    .filter((f): f is { name: string; label: string; placeholder?: string } =>
      typeof f?.name === "string" && f.name.length > 0 && typeof f?.label === "string",
    )
    .map((f) => ({
      name: f.name,
      label: f.label,
      ...(typeof f.placeholder === "string" ? { placeholder: f.placeholder } : {}),
    }));
}

/** True when a release is a data thread (not a network thread) that declares credentials or secrets permission. */
export function isDataThreadWithCredentials(release: {
  kind?: string;
  network?: unknown;
  capabilities?: Record<string, unknown>;
  permissions?: string[];
}): boolean {
  const isNetwork = release.kind === "network" || Boolean(release.network);
  if (isNetwork) return false;
  const hasCredsCap = Boolean(release.capabilities?.credentials);
  const hasSecretsPerm = Array.isArray(release.permissions) && release.permissions.includes("secrets");
  return hasCredsCap || hasSecretsPerm;
}
