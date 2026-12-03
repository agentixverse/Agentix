import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import api from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";

/** One row of `GET /issues` (laws/reconciliation.mdx#the-compliance-officer). */
export type IssueRow = {
  id: number;
  sector_id: number;
  orb_id: number | null;
  mission_id: number | null;
  key?: string;
  kind: string;
  state: "open" | "resolved";
  summary: string;
  blocked: string | null;
  opened_at: number;
  closed_at: number | null;
};

export type ProposedAdjustment = {
  id: number;
  kind: "balance" | "position";
  asset: string | null;
  decimals: number | null;
  amount: string | null;
  account: string | null;
  explanation: string;
  state: "proposed" | "posted" | "rejected" | "stale";
  created_at: number;
};

export type IssueView = IssueRow & {
  /** Standing kill id backing a `finding` issue, for `POST /sectors/:id/lift`. */
  kill_id?: string | null;
  held: { asset: string; amount: string; decimals: number }[];
  /** The orb's unanswered actions an `unresolved_at_boot` issue settles (9.2c). */
  action_ids: string[];
  /** The foreign position's exact asset list, for outside_care. Opaque on the wire. */
  outside_assets: unknown | null;
  /** The foreign position's exact asset list, for outside_care. Opaque on the wire. */
  adjustments: ProposedAdjustment[];
  messages: Record<string, unknown>[];
};

/** `GET /sectors/:id/issues?state=open`: the current sector's pinned issues (app/screens.10). */
export async function sectorIssuesQueryFn(sectorId: number): Promise<IssueRow[]> {
  const { data } = await api.get<IssueRow[]>(`/sectors/${sectorId}/issues?state=open`);
  return data ?? [];
}

export const useSectorIssues = (
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<IssueRow[]> => {
  const query = useQuery({
    queryKey: ["issues", "sector", sectorId],
    queryFn: () => sectorIssuesQueryFn(sectorId ?? 0),
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load the open issues of this sector.");
};

/** `GET /issues?state=open`: every sector's open issues, for the switcher's mark (app/screens.12). */
export async function openIssuesQueryFn(): Promise<IssueRow[]> {
  const { data } = await api.get<IssueRow[]>("/issues?state=open");
  return data ?? [];
}

export const useOpenIssues = (
  options?: { refetchInterval?: number | false }
): QueryState<IssueRow[]> => {
  const query = useQuery({
    queryKey: ["issues", "open"],
    queryFn: openIssuesQueryFn,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load the open issues.");
};

/** `GET /issues`: all issues across sectors (optionally filtered by open/resolved), for History → Issues. */
export async function allIssuesQueryFn(state?: "open" | "resolved"): Promise<IssueRow[]> {
  const qs = state ? `?state=${state}` : "";
  const { data } = await api.get<IssueRow[]>(`/issues${qs}`);
  return data ?? [];
}

export const useAllIssues = (state?: "open" | "resolved"): QueryState<IssueRow[]> => {
  const query = useQuery({
    queryKey: ["issues", "all", state ?? "all"],
    queryFn: () => allIssuesQueryFn(state),
  });
  return toQueryState(query, "Could not load compliance issues.");
};

/** `GET /issues/:id`: the same conversation screen as a mission's (laws/reconciliation.6). */
export async function issueQueryFn(issueId: number): Promise<IssueView> {
  const { data } = await api.get<IssueView>(`/issues/${issueId}`);
  return data;
}

export const useIssue = (
  issueId: number | null,
  options?: { refetchInterval?: number | false }
): QueryState<IssueView> => {
  const query = useQuery({
    queryKey: ["issues", issueId],
    queryFn: () => issueQueryFn(issueId ?? 0),
    enabled: issueId !== null && !Number.isNaN(issueId),
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load this issue.");
};

/** Chat writes words only: with no model it is refused, and the buttons still work (laws/reconciliation.4). */
export async function issueChatRequest(issueId: number, text: string): Promise<unknown> {
  const { data } = await api.post(`/issues/${issueId}/chat`, { text });
  return data;
}

export function useIssueChat() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ issueId, text }: { issueId: number; text: string }) => issueChatRequest(issueId, text),
    onSuccess: (_, { issueId }) => {
      void client.invalidateQueries({ queryKey: ["issues", issueId] });
    },
  });
}

/** Only the button reaches code: Approve posts the adjustment (laws/reconciliation.4). */
export async function adjustmentApproveRequest(adjustmentId: number): Promise<unknown> {
  const { data } = await api.post(`/adjustments/${adjustmentId}/approve`);
  return data;
}

export function useApproveAdjustment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ adjustmentId }: { adjustmentId: number }) => adjustmentApproveRequest(adjustmentId),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["issues"] });
    },
  });
}

/** Reject carries the reason: the officer hears it as words, not as a turn of its own. */
export async function adjustmentRejectRequest(adjustmentId: number, note: string): Promise<unknown> {
  const { data } = await api.post(`/adjustments/${adjustmentId}/reject`, { note });
  return data;
}

export function useRejectAdjustment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ adjustmentId, note }: { adjustmentId: number; note: string }) => adjustmentRejectRequest(adjustmentId, note),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["issues"] });
    },
  });
}

/** A review or expectation issue reviewed and waved away. */
export async function issueDismissRequest(issueId: number): Promise<unknown> {
  const { data } = await api.post(`/issues/${issueId}/dismiss`);
  return data;
}

/** Lift a standing kill (e.g. a compliance officer `finding` kill) on a sector. */
export async function liftKillRequest(sectorId: number, killId: string): Promise<unknown> {
  const { data } = await api.post(`/sectors/${sectorId}/lift`, { id: killId });
  return data;
}

export function useDismissIssue() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ issueId }: { issueId: number }) => issueDismissRequest(issueId),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["issues"] });
    },
  });
}

/* Settling money by hand (laws/reconciliation.mdx#what-each-case-becomes): each
 * keyed to what the issue pins down, and each shows what it changes before you
 * press it (the issue screen renders the preview). */

export async function acceptBalancesRequest(orbId: number): Promise<unknown> {
  const { data } = await api.post(`/orbs/${orbId}/accept_balances`, {});
  return data;
}

export async function acceptPositionRequest(missionId: number): Promise<unknown> {
  const { data } = await api.post(`/missions/${missionId}/accept_position`, {});
  return data;
}

export async function outsideCareRequest(orbId: number, assets: unknown): Promise<unknown> {
  const { data } = await api.post(`/orbs/${orbId}/outside_care`, { assets });
  return data;
}

export async function adoptPositionRequest(
  orbId: number,
  assets: string[],
  qty: { amount: string; asset: string; decimals: number },
  commandId?: string,
): Promise<unknown> {
  const { data } = await api.post(`/orbs/${orbId}/adopt`, {
    assets,
    qty,
    ...(commandId ? { command_id: commandId } : {}),
  });
  return data;
}

export async function writeOffRequest(actionId: string, note: string): Promise<unknown> {
  const { data } = await api.post(`/actions/${actionId}/write_off`, { note });
  return data;
}

/** The sector policy as served (GET /sectors/:id carries `policy`). */
export type SectorPolicy =
  | {
      model_calls_per_day?: number;
      [key: string]: unknown;
    }
  | Record<string, unknown>;

export async function sectorPolicyQueryFn(sectorId: number): Promise<Record<string, unknown>> {
  const { data } = await api.get<{ policy?: Record<string, unknown> }>(`/sectors/${sectorId}`);
  return data?.policy ?? {};
}

export async function sectorPolicyPutRequest(sectorId: number, policy: Record<string, unknown>): Promise<unknown> {
  const { data } = await api.put(`/sectors/${sectorId}/policy`, policy);
  return data;
}

export const useSectorPolicy = (
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<Record<string, unknown>> => {
  const query = useQuery({
    queryKey: ["sectors", sectorId, "policy"],
    queryFn: () => sectorPolicyQueryFn(sectorId ?? 0),
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load this sector's policy.");
};

export function useUpdateSectorPolicy() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ sectorId, policy }: { sectorId: number; policy: Record<string, unknown> }) =>
      sectorPolicyPutRequest(sectorId, policy),
    onSuccess: (_, { sectorId }) => {
      void client.invalidateQueries({ queryKey: ["sectors", sectorId, "policy"] });
    },
  });
}

/** The sector's resolved issues: past issues and reviews (done-when). */
export async function resolvedIssuesQueryFn(sectorId: number): Promise<IssueRow[]> {
  const { data } = await api.get<IssueRow[]>(`/sectors/${sectorId}/issues?state=resolved`);
  return data ?? [];
}

export const useResolvedIssues = (
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<IssueRow[]> => {
  const query = useQuery({
    queryKey: ["issues", "sector", sectorId, "resolved"],
    queryFn: () => resolvedIssuesQueryFn(sectorId ?? 0),
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load the past issues of this sector.");
};

export type DayClose = {
  seq: number;
  at: number;
  content: Record<string, unknown>;
};

/** Daily closes (`reconcile.day_closed`): the officer ends the day's work in the journal. */
export async function sectorDayClosesQueryFn(sectorId: number): Promise<DayClose[]> {
  const { data } = await api.get<
    { seq: number; type: string; at: number; content: Record<string, unknown> }[]
  >(`/sectors/${sectorId}/journal`);
  return (data ?? [])
    .filter((e) => e.type === "reconcile.day_closed")
    .map((e) => ({ seq: e.seq, at: e.at, content: e.content ?? {} }));
}

export const useSectorDayCloses = (
  sectorId: number | null | undefined,
  options?: { refetchInterval?: number | false }
): QueryState<DayClose[]> => {
  const query = useQuery({
    queryKey: ["issues", "sector", sectorId, "day-closes"],
    queryFn: () => sectorDayClosesQueryFn(sectorId ?? 0),
    enabled: sectorId !== null && sectorId !== undefined,
    refetchInterval: options?.refetchInterval,
  });
  return toQueryState(query, "Could not load the daily closes of this sector.");
};
