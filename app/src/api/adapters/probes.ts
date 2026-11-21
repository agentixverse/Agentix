/**
 * Probes — the library seam.
 *
 * Probes are the reusable unit (§3 of the strategy model): indexable, shared
 * across strategies, and imported by PINNING a version. That is why this is a
 * separate adapter from the strategy tree — a probe outlives any block that
 * references it, and a version is immutable once other blocks pin it.
 *
 * Mirrors `host/src/services/strategy/probe-service.ts` and
 * `probe-measurement-service.ts` (read-only reference), same hand-kept-mirror
 * discipline as the other adapters.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import api from "@/api/client";
import type { Probe, ProbeVersion } from "@/types/strategy-studio";

/* ───────────────── forward stats (the measurement shape) ────────────────── */

/**
 * Per-horizon forward-move statistics.
 *
 * Note what is absent: there is no P&L, no "return of the strategy", no win
 * rate in the trading sense. §3 and the model's appendix measured that probe
 * P&L is a harness artifact — the same scanner wrapped in three arbitrary exit
 * harnesses produced "win rates" of 30/47/27%. So a probe reports how far
 * price went after it fired, and nothing that implies a trade was taken.
 *
 * Every statistic is `| null` because a horizon can have too few measurable
 * firings to say anything. Rendered as "—", never as 0.
 */
export interface HorizonStats {
  bars: number;
  n: number;
  hit_rate: number | null;
  avg_forward_return: number | null;
  median_forward_return: number | null;
  best: number | null;
  worst: number | null;
  avg_mfe: number | null;
  avg_mae: number | null;
}

export interface ForwardStats {
  schema_version: 1;
  /**
   * Where the tape came from. Shown in the UI rather than hidden: stats
   * measured on a synthetic tape are not evidence about a real market, and a
   * user who cannot see the provenance will assume they are.
   */
  tape: {
    kind: string;
    is_market_data: boolean;
    provenance: string;
    spec: Record<string, unknown>;
    bars: number;
    first_at: string;
    last_at: string;
  };
  horizon_bars: number[];
  firings: {
    count: number;
    measurable_at_longest_horizon: number;
    rate_per_bar: number;
  };
  horizons: HorizonStats[];
  runtime_ms: number;
  measured_at: string;
  probe_version_id: number;
}

/**
 * `forward_stats` is `object | null` in the contract — `null` means never
 * measured. The only thing this does is name that, and give the value its
 * type; there is no shape-sniffing, because a measured row is a measured row.
 */
export function asForwardStats(raw: unknown): ForwardStats | null {
  return (raw as ForwardStats | null) ?? null;
}

/* ──────────────────────────────── reads ─────────────────────────────────── */

export function useProbes() {
  return useQuery({
    queryKey: ["probes"],
    queryFn: async (): Promise<Probe[]> => {
      const { data } = await api.get<{ probes: Probe[] }>("/probes");
      return data.probes;
    },
  });
}

export function useProbe(probeId: number | null | undefined) {
  return useQuery({
    queryKey: ["probe", probeId],
    queryFn: async (): Promise<Probe> => {
      const { data } = await api.get<{ probe: Probe }>(`/probes/${probeId}`);
      return data.probe;
    },
    enabled: probeId !== null && probeId !== undefined,
  });
}

/** Finds the version row a block has pinned, across the library. */
export function findVersion(
  probes: Probe[],
  probeVersionId: number | null
): { probe: Probe; version: ProbeVersion } | null {
  if (probeVersionId === null) return null;
  for (const probe of probes) {
    const version = probe.versions.find((v) => v.id === probeVersionId);
    if (version) return { probe, version };
  }
  return null;
}

/**
 * True when the pinned version is not the newest one.
 *
 * §3: "imports pin a version; upgrades are explicit." So the UI's job is to
 * make a newer version VISIBLE, never to silently follow it — a probe that
 * changed under a deployed strategy would change the strategy's behaviour
 * without anyone approving it.
 */
export function hasNewerVersion(probe: Probe, pinnedVersion: number): boolean {
  return (probe.latest_version ?? 0) > pinnedVersion;
}

/* ─────────────────────────────── writes ─────────────────────────────────── */

export function useCreateProbe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      name: string;
      code: string;
      description?: string;
    }): Promise<Probe> => {
      const { data } = await api.post<{ probe: Probe }>("/probes", input);
      return data.probe;
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ["probes"] }),
  });
}

export function useAddProbeVersion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      probeId: number;
      code: string;
    }): Promise<Probe> => {
      const { data } = await api.post<{ probe: Probe }>(
        `/probes/${input.probeId}/versions`,
        { code: input.code }
      );
      return data.probe;
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ["probes"] }),
  });
}

export function useDeleteProbe() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (probeId: number) => {
      await api.delete(`/probes/${probeId}`);
      return probeId;
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ["probes"] }),
  });
}

/**
 * A failed measurement, as the host reports it.
 *
 * The host answers 400 with `{ error, details: { kind, details[] } }` where the
 * inner `details` is the actual Python traceback — e.g. `KeyError: 'close'`
 * when a scanner reads a column the tape does not have. That is the single
 * most useful thing on the screen for someone debugging a scanner, so it is
 * surfaced verbatim rather than replaced with "measurement failed".
 */
export interface MeasureFailure {
  message: string;
  kind?: string;
  traceback: string[];
}

export function asMeasureFailure(error: unknown): MeasureFailure | null {
  const response = (error as { response?: { data?: unknown } })?.response?.data;
  if (!response || typeof response !== "object") return null;
  const body = response as {
    error?: string;
    details?: { kind?: string; details?: unknown };
  };
  if (!body.error) return null;
  return {
    message: body.error,
    kind: body.details?.kind,
    traceback: Array.isArray(body.details?.details)
      ? (body.details.details as string[])
      : [],
  };
}

/**
 * Runs a forward-move measurement on one version.
 *
 * Synchronous by A's design — the runner costs about half a second, which is
 * not worth a queue and its stuck-"running" failure mode. So this is an
 * ordinary mutation with a pending state, not a poll.
 */
export function useMeasureProbeVersion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      probeId: number;
      version: number;
      bars?: number;
      horizons?: number[];
    }) => {
      const { data } = await api.post(
        `/probes/${input.probeId}/versions/${input.version}/measure`,
        {
          ...(input.bars ? { tape: { kind: "synthetic", spec: { bars: input.bars } } } : {}),
          ...(input.horizons ? { horizons: input.horizons } : {}),
        }
      );
      return data;
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ["probes"] }),
  });
}
