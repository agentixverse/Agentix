import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Clock, Loader2, Send } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useParams } from "@/hooks/navigation";
import { wholeUnitsToBaseUnits } from "@/api/hooks/use-treasury";
import { adoptPreviewText } from "@/controls/adopt";
import {
  acceptBalancesRequest,
  acceptPositionRequest,
  adjustmentApproveRequest,
  adjustmentRejectRequest,
  adoptPositionRequest,
  issueChatRequest,
  issueDismissRequest,
  liftKillRequest,
  outsideCareRequest,
  issueQueryFn,
  useIssue,
  writeOffRequest,
  type IssueView,
  type ProposedAdjustment,
} from "@/api/hooks/use-issues";
import api, { getApiErrorDetail } from "@/api/client";
import { ErrorState } from "@/components/molecules/data-surface";
import { EmptyState } from "@/components/molecules/empty-state";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { Card, CardContent } from "@/components/atoms/card";
import { Input } from "@/components/atoms/input";
import { Skeleton } from "@/components/atoms/skeleton";
import { drawEntry } from "@/journal/entries";
import { streamIssueJournal, type JournalEntry } from "@/journal/stream-issue";
import { issueTitle } from "@/utils/issue-format";

/** The issue's own screen: the same conversation screen as a mission's
 * (concepts/reconciliation.mdx), with the compliance officer. Typing approves
 * nothing (laws/reconciliation.4): Approve posts the adjustment through the
 * door's code path, and the four hand-settling buttons show what they change
 * before you press them (laws/reconciliation.mdx, "What each case becomes"). */
export interface NetworkProposalPayload {
  orbId: number;
  addressId: string;
  network: string;
  chainName: string;
  rpcUrls: string[];
  nativeCurrency: { name: string; symbol: string; decimals: number };
  blockExplorerUrls?: string[];
}

export interface UnpricedActionPayload {
  reason: "unpriced_token";
  out_asset: string;
  out_symbol: string;
  out_decimals: number;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseIssueJsonPayload(detail: unknown): Record<string, unknown> | null {
  if (isObj(detail)) return detail;
  if (typeof detail === "string" && detail.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(detail);
      if (isObj(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function readIssuePayload(issue: unknown): unknown {
  if (!isObj(issue)) return undefined;
  return issue.payload ?? issue.detail;
}

export function parseNetworkProposal(detail: unknown): NetworkProposalPayload | null {
  const obj = parseIssueJsonPayload(detail);
  if (!obj) return null;
  if (
    typeof obj.addressId !== "string" ||
    typeof obj.network !== "string" ||
    typeof obj.chainName !== "string" ||
    !Array.isArray(obj.rpcUrls) ||
    !isObj(obj.nativeCurrency)
  ) {
    return null;
  }
  const nc = obj.nativeCurrency;
  if (typeof nc.symbol !== "string" || typeof nc.decimals !== "number") return null;
  return {
    orbId: Number(obj.orbId ?? 0),
    addressId: obj.addressId,
    network: obj.network,
    chainName: obj.chainName,
    rpcUrls: obj.rpcUrls.map(String),
    nativeCurrency: {
      name: String(nc.name ?? nc.symbol),
      symbol: nc.symbol,
      decimals: nc.decimals,
    },
    blockExplorerUrls: Array.isArray(obj.blockExplorerUrls)
      ? obj.blockExplorerUrls.map(String)
      : undefined,
  };
}

export function parseUnpricedAction(detail: unknown): UnpricedActionPayload | null {
  const obj = parseIssueJsonPayload(detail);
  if (!obj || obj.reason !== "unpriced_token") return null;
  if (
    typeof obj.out_asset !== "string" ||
    typeof obj.out_symbol !== "string" ||
    typeof obj.out_decimals !== "number"
  ) {
    return null;
  }
  return {
    reason: "unpriced_token",
    out_asset: obj.out_asset,
    out_symbol: obj.out_symbol,
    out_decimals: obj.out_decimals,
  };
}

export function buildApproveActionBody(
  unpriced: UnpricedActionPayload | null,
  minOutWhole: string,
): { min_out?: string } {
  if (!unpriced) return {};
  return { min_out: wholeUnitsToBaseUnits(minOutWhole, unpriced.out_decimals) };
}

export const Route = createFileRoute("/_main/issues/$id")({
  component: IssueDetailPage,
});

/** Integer money scaled by its decimals (GPT round 1: raw atoms are not the size). */
function fmtMoney(amount: string, decimals: number): string {
  const negative = amount.startsWith("-");
  const digits = negative ? amount.slice(1) : amount;
  const scale = BigInt(10) ** BigInt(decimals);
  const v = BigInt(digits);
  const whole = v / scale;
  const frac = v % scale;
  const padded = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  const tail = padded ? `.${padded}` : "";
  return `${negative ? "-" : ""}${whole.toString()}${tail}`;
}

const asEntry = (m: Record<string, unknown>): JournalEntry => {
  const { seq, type, by, at, ...content } = m;
  return {
    id: Number(seq),
    sector_id: 0,
    mission_id: null,
    seq: Number(seq),
    type: String(type),
    at: Number(at),
    visible_at: Number(at),
    by: { kind: String(by) },
    cause: null,
    content: content as JournalEntry["content"],
  };
};

const ageText = (openedAt: number) => {
  const hours = Math.max(0, (Date.now() - openedAt) / 3_600_000);
  return hours >= 1 ? `${Math.floor(hours)}h open` : `${Math.max(1, Math.round(hours * 60))}m open`;
};

type Note = { label: string; text: string; ok: boolean };

function IssueDetailPage() {
  const params = useParams();
  const issueId = Number(params.id);
  const queryClient = useQueryClient();
  const state = useIssue(issueId);
  const issue = state.status === "ready" ? state.data : null;
  const [text, setText] = useState("");
  const [rejectNote, setRejectNote] = useState("");
  const [minOutWhole, setMinOutWhole] = useState("");
  const [proposalGasReserve, setProposalGasReserve] = useState("1");
  const [writeOffNote, setWriteOffNote] = useState("");
  const [adoptAmount, setAdoptAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [optimisticChats, setOptimisticChats] = useState<Array<{ id: string; text: string; at: number; seq?: number }>>([]);
  // The held list exactly as first shown — the preview map. If the live list
  // moved since, the accept button says so instead of settling unseen money.
  const [heldPreview, setHeldPreview] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // The issue's conversation kinds... no: join the sector journal room. This
  // joins the room the host streams (9.2a's truck), keeping only our cause.
  const [room, setRoom] = useState<JournalEntry[]>([]);
  useEffect(() => {
    // A new issue is a fresh conversation (GPT round 2): drop the old room and
    // sequence state so entries never leak across issues.
    setRoom([]);
    setOptimisticChats([]);
    if (!issueId || Number.isNaN(issueId)) return;
    if (issue?.sector_id == null || issue.sector_id <= 0) return;
    const off = streamIssueJournal(
      issue.sector_id,
      issueId,
      (e) => {
        setRoom((prev) => {
          if (prev.some((p) => p.seq === e.seq)) return prev;
          return [...prev, e];
        });
        if (e.type === "issue.resolved" || e.type === "adjustment.proposed") {
          void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
          void queryClient.invalidateQueries({ queryKey: ["issues"] });
        }
      },
      {
        onReconnect: () => {
          void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
        },
      },
    );
    return off;
  }, [issue?.sector_id, issueId, queryClient]);

  useEffect(() => {
    if (issue?.held != null && heldPreview === null) {
      setHeldPreview(JSON.stringify(issue.held));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue?.held]);

  const rows = useMemo(() => {
    const seed = (issue?.messages ?? []).map(asEntry);
    const have = new Set(seed.map((e) => e.seq));
    const more = room.filter((e) => e.cause === `issue:${issueId}` && !have.has(e.seq));
    return [...seed, ...more].sort((a, b) => a.seq - b.seq);
  }, [issue?.messages, room, issueId]);

  const pendingOptimistic = useMemo(() => {
    return optimisticChats.filter((opt) => {
      return !rows.some((r) => {
        if (r.type !== "issue.chat") return false;
        if (opt.seq !== undefined && r.seq === opt.seq) return true;
        const body = typeof r.content?.text === "string" ? r.content.text : "";
        return body === opt.text && r.at >= opt.at - 10_000;
      });
    });
  }, [optimisticChats, rows]);

  const officerThinking = useMemo(() => {
    if (issue?.state !== "open") return false;
    if (pendingOptimistic.length > 0) return true;
    const relevant = rows.filter((r) => r.type === "issue.chat" || r.type === "issue.said" || r.type === "issue.failed" || r.type === "issue.resolved");
    const last = relevant.at(-1);
    return last?.type === "issue.chat";
  }, [issue?.state, pendingOptimistic.length, rows]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [rows.length, pendingOptimistic.length, officerThinking]);

  // What the position is today, so the accept preview shows the before number.
  // The mission route is bearer-protected (GPT round 2); the host client's
  // token (sessionStorage["agentix.token"]) rides along, so no 401.
  const missionQuery = useQuery({
    queryKey: ["issue-mission-size", issue?.mission_id],
    queryFn: async () => {
      const { data } = await api.get<{
        position?: string;
        positions?: { asset: string; position: string; closable: string }[];
      }>(`/missions/${issue!.mission_id}`);
      return data;
    },
    enabled: issue?.mission_id != null,
  });

  const open = issue?.state === "open";
  const held = issue?.held ?? [];
  const heldJson = JSON.stringify(held);
  const heldStale = heldPreview !== null && heldJson !== heldPreview;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [issue?.messages.length]);

  if (state.status === "loading") {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4 justify-center">
        <ErrorState message={state.message} detail={state.detail} onRetry={state.retry} />
      </div>
    );
  }
  if (!issue) {
    return (
      <div className="flex flex-1 flex-col gap-4 p-4 justify-center">
        <EmptyState icon={AlertTriangle} title="Issue Not Found" description="The issue you're looking for doesn't exist or has been resolved." />
      </div>
    );
  }

  const hours = (Date.now() - issue.opened_at) / 3_600_000;
  const overdue = issue.state === "open" && hours >= 1;
  const isReview = issue.kind === "review";

  const note = (label: string, text: string, ok: boolean) =>
    setNotes((prev) => [{ label, text, ok }, ...prev]);

  // Each settle posts one request and surfaces what the host returned — the
  // refusal text or the resulting kills/view, so no silent 200.
  const sent = (label: string, fn: () => Promise<unknown>, summarize?: (data: unknown) => string) => async () => {
    setBusy(true);
    try {
      const data = await fn();
      note(label, summarize?.(data) ?? "OK", true);
    } catch (e) {
      note(label, getApiErrorDetail(e) ?? "The request failed.", false);
    } finally {
      setBusy(false);
    }
  };

  const short = (data: unknown): string => {
    if (Array.isArray(data)) {
      const reasons = data
        .map((k) => (k && typeof k === "object" && "reason" in k ? String(k.reason) : null))
        .filter(Boolean) as string[];
      if (reasons.length) {
        return `${data.length} standing kill(s): ${reasons.slice(0, 3).join(" / ")}${reasons.length > 3 ? " …" : ""}`;
      }
      return `[${data.length} items]`;
    }
    if (data && typeof data === "object") {
      const d = data as Record<string, unknown>;
      if (Array.isArray(d.kills)) {
        const reasons = d.kills
          .map((k) => (k && typeof k === "object" && "reason" in k ? String(k.reason) : null))
          .filter(Boolean) as string[];
        return `${d.kills.length} standing kill(s): ${reasons.slice(0, 3).join(" / ")}${reasons.length > 3 ? " …" : ""}`;
      }
      return JSON.stringify(d).slice(0, 200);
    }
    return String(data ?? "OK");
  };

  return (
    <div className="flex flex-1 flex-col h-full overflow-hidden" data-testid="issue-chat-view">
      <div className="flex items-center gap-4 p-4 pb-3 border-b">
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold">
              {issueTitle(issue)} <span className="text-muted-foreground font-normal tabular-nums">#{issue.id}</span>
            </h1>
            <Badge variant={issue.state === "open" ? "destructive" : "secondary"} className="text-xs">
              {issue.state}
            </Badge>
            {overdue && (
              <Badge variant="outline" className="text-xs border-amber-500/40 bg-amber-500/10 text-amber-600" data-testid="issue-overdue-mark">
                Overdue — open {Math.floor(hours)}h
              </Badge>
            )}
          </div>
          <div className="mt-1 text-sm text-muted-foreground">{issue.summary}</div>
          {issue.blocked && (
            <div className="mt-1 text-xs text-muted-foreground" data-testid="issue-blocked">
              {issue.blocked}
            </div>
          )}
          <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            <Clock className="size-3" />
            {open ? ageText(issue.opened_at) : `Opened ${new Date(issue.opened_at).toLocaleString()}`}
          </div>
        </div>
      </div>

      {/* What is in suspense, before anything is pressed. */}
      {held.length > 0 && (
        <div className="px-4 pt-3" data-testid="issue-held">
          <div className="text-xs font-semibold text-muted-foreground mb-1">
            In suspense on this orb{heldStale ? " — this list moved since first shown" : ""}:
          </div>
          {held.map((h) => (
            <div key={h.asset} className="text-sm">
              {fmtMoney(h.amount, h.decimals)} {h.asset}
            </div>
          ))}
        </div>
      )}

      {/* Adjustments: the button decides, not the chat. */}
      {issue.adjustments.length > 0 && (
        <div className="px-4 pt-3 space-y-2" data-testid="issue-adjustments">
          {issue.adjustments.map((a: ProposedAdjustment) => (
            <Card key={a.id}>
              <CardContent className="p-3 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">
                    {a.kind === "balance" ? `Clear ${fmtMoney(a.amount ?? "0", a.decimals ?? 0)} ${a.asset} suspense` : `Correct a position`}
                  </div>
                  <div className="text-xs text-muted-foreground">{a.explanation}</div>
                  <Badge variant="outline" className="mt-1 text-[10px] uppercase">
                    {a.state}
                  </Badge>
                </div>
                {a.state === "proposed" && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      disabled={busy}
                      data-testid={`approve-adjustment-${a.id}`}
                      onClick={sent(`Approve #${a.id}`, () => adjustmentApproveRequest(a.id), short)}
                    >
                      Approve
                    </Button>
                    <Input
                      value={rejectNote}
                      onChange={(e) => setRejectNote(e.target.value)}
                      placeholder="Why not"
                      className="h-8 w-32 text-xs"
                      data-testid={`reject-note-${a.id}`}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !rejectNote.trim()}
                      data-testid={`reject-adjustment-${a.id}`}
                      onClick={sent(`Reject #${a.id}`, () => adjustmentRejectRequest(a.id, rejectNote.trim()), short)}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Approve or decline a chain action waiting for human approval ("needs you"). */}
      {open && issue.kind === "needs_you" && (() => {
        const actionId = issue.key?.startsWith("needs_you:")
          ? issue.key.slice("needs_you:".length)
          : issue.summary.match(/^Action\s+(\S+)\s+needs your approval/)?.[1] ?? null;
        if (!actionId) return null;
        const unpriced = parseUnpricedAction(readIssuePayload(issue));
        let minOutValid = !unpriced;
        if (unpriced) {
          try {
            wholeUnitsToBaseUnits(minOutWhole, unpriced.out_decimals);
            minOutValid = true;
          } catch {
            minOutValid = false;
          }
        }
        return (
          <div className="px-4 pt-3" data-testid="needs-you-approval">
            <Card className="border-amber-500/30 bg-amber-500/5">
              <CardContent className="flex flex-wrap items-center gap-2 py-3">
                {unpriced ? (
                  <div className="flex items-center gap-2">
                    <Input
                      value={minOutWhole}
                      onChange={(e) => setMinOutWhole(e.target.value)}
                      placeholder={`Least ${unpriced.out_symbol} out (required)`}
                      data-testid="unpriced-min-out-input"
                      className="h-8 w-56 text-xs"
                    />
                  </div>
                ) : null}
                <Button
                  size="sm"
                  disabled={busy || !minOutValid}
                  data-testid="approve-action-button"
                  onClick={sent(
                    `Approve ${actionId}`,
                    async () => {
                      const body = buildApproveActionBody(unpriced, minOutWhole);
                      const res = await api.post(`/actions/${encodeURIComponent(actionId)}/approve`, body);
                      void queryClient.invalidateQueries({ queryKey: ["issues"] });
                      void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
                      return res.data;
                    },
                    () => `Action ${actionId} approved and sent.`,
                  )}
                >
                  Approve
                </Button>
                <Input
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  placeholder="Decline reason (optional)"
                  className="h-8 max-w-xs text-xs"
                />
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  data-testid="decline-action-button"
                  onClick={sent(
                    `Decline ${actionId}`,
                    async () => {
                      const res = await api.post(`/actions/${encodeURIComponent(actionId)}/decline`, {
                        reason: rejectNote.trim() || undefined,
                      });
                      void queryClient.invalidateQueries({ queryKey: ["issues"] });
                      void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
                      return res.data;
                    },
                    () => `Action ${actionId} declined.`,
                  )}
                >
                  Decline
                </Button>
              </CardContent>
            </Card>
          </div>
        );
      })()}

      {/* Approve or dismiss a thread's EIP-3085 network proposal (decision 66). */}
      {open && issue.kind === "network_proposed" && (() => {
        const proposal = parseNetworkProposal(readIssuePayload(issue));
        if (!proposal || !issue.sector_id) return null;
        return (
          <div className="px-4 pt-3" data-testid="network-proposed-card">
            <Card className="border-blue-500/30 bg-blue-500/5">
              <CardContent className="space-y-2 py-3 text-xs">
                <div className="font-medium">
                  Proposed network: {proposal.chainName} ({proposal.network})
                </div>
                <div className="text-muted-foreground">Node: {proposal.rpcUrls.join(", ")}</div>
                {proposal.blockExplorerUrls && proposal.blockExplorerUrls.length > 0 ? (
                  <div className="text-muted-foreground">
                    Explorer: {proposal.blockExplorerUrls.join(", ")}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Input
                    value={proposalGasReserve}
                    onChange={(e) => setProposalGasReserve(e.target.value)}
                    placeholder={`Gas reserve (${proposal.nativeCurrency.symbol})`}
                    data-testid="network-proposal-gas-reserve"
                    className="h-8 w-44 text-xs"
                  />
                  <Button
                    size="sm"
                    disabled={busy || !proposalGasReserve.trim()}
                    data-testid="approve-network-proposal-button"
                    onClick={sent(
                      `Approve ${proposal.network}`,
                      async () => {
                        const gasReserve = wholeUnitsToBaseUnits(
                          proposalGasReserve,
                          proposal.nativeCurrency.decimals,
                        );
                        const res = await api.post(
                          `/sectors/${encodeURIComponent(String(issue.sector_id))}/treasury/addresses/${encodeURIComponent(proposal.addressId)}/networks`,
                          { network: proposal.network, gasReserve, issueId: issue.id },
                        );
                        void queryClient.invalidateQueries({ queryKey: ["issues"] });
                        void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
                        return res.data;
                      },
                      () => `Network ${proposal.network} approved.`,
                    )}
                  >
                    Approve
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        );
      })()}

      {/* Lift kill for a compliance finding. */}
      {open && issue.kind === "finding" && issue.kill_id && (
        <div className="px-4 pt-3">
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            data-testid="lift-kill-button"
            onClick={sent(
              "Lift kill",
              async () => {
                const res = await liftKillRequest(issue.sector_id, issue.kill_id!);
                void queryClient.invalidateQueries({ queryKey: ["issues"] });
                void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
                void queryClient.invalidateQueries({ queryKey: ["kills"] });
                void queryClient.invalidateQueries({ queryKey: ["sectors"] });
                return res;
              },
              () => "Kill lifted and issue resolved.",
            )}
          >
            Lift kill
          </Button>
        </div>
      )}

      {/* Dismiss, for a review or expectation issue. */}
      {open && (isReview || issue.kind === "expectation") && (
        <div className="px-4 pt-3">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            data-testid="dismiss-issue-button"
            onClick={sent(
              "Dismiss",
              async () => {
                const res = await issueDismissRequest(issue.id);
                void queryClient.invalidateQueries({ queryKey: ["issues"] });
                void queryClient.invalidateQueries({ queryKey: ["issues", issueId] });
                return res;
              },
              short,
            )}
          >
            Dismiss — you looked, and it is fine
          </Button>
        </div>
      )}

      {/* Settling money by hand, each previewing its change. */}
      {open && (
        <div className="px-4 pt-3 space-y-2" data-testid="issue-settle">
          {issue.orb_id !== null && held.length > 0 && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || heldStale}
                data-testid="settle-accept-balances"
                onClick={async () => {
                  // Fresh read immediately before posting (GPT round 2): the
                  // route settles whatever suspense exists at POST time, so the
                  // preview must be the same read the press posts against.
                  try {
                    const fresh = await issueQueryFn(issue.id);
                    const freshHeld = fresh.held ?? [];
                    if (JSON.stringify(freshHeld) !== heldPreview) {
                      note("Accept balances", "the suspense moved since the preview — review the fresh list first.", false);
                      setHeldPreview(JSON.stringify(freshHeld));
                      return;
                    }
                  } catch (e) {
                    note("Accept balances", getApiErrorDetail(e) ?? "Could not re-read the issue.", false);
                    return;
                  }
                  void sent("Accept balances", () => acceptBalancesRequest(issue.orb_id!), short)();
                }}
              >
                Accept this orb's balances
              </Button>
              <span className="text-xs text-muted-foreground">
                {heldStale
                  ? "the suspense moved since first shown — the list above is current as of last read; review before pressing"
                  : "moves the suspense entries above onto the books"}
              </span>
              {heldStale && (
                <Button size="sm" variant="ghost" onClick={() => setHeldPreview(heldJson)}>
                  Use this list
                </Button>
              )}
            </div>
          )}
          {issue.mission_id !== null && issue.kind === "position_disputed" && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                data-testid="settle-accept-position"
                disabled={busy || missionQuery.isLoading || missionQuery.isError}
                onClick={sent("Accept position", () => acceptPositionRequest(issue.mission_id!), short)}
              >
                Accept mission #{issue.mission_id}'s size
              </Button>
              <span className="text-xs text-muted-foreground">
                {missionQuery.isLoading
                  ? "reading the current position…"
                  : missionQuery.isError
                    ? "could not read the current position — do not settle until it reads"
                    : missionQuery.data?.positions?.length
                      ? `today the gate holds ${missionQuery.data.positions.map((p) => `${p.position} ${p.asset}`).join(", ")}; this records the size as the venue states it now`
                      : `today the gate holds ${missionQuery.data?.position ?? "?"}` + "; this records the position as the venue states it now"}
              </span>
            </div>
          )}
          {issue.orb_id !== null && issue.outside_assets !== null && (() => {
            const pair = Array.isArray(issue.outside_assets)
              ? (issue.outside_assets as unknown[]).flat(Infinity as never).map(String)
              : [];
            const baseAsset = pair[0] ?? "";
            const heldMatch = (issue.held ?? []).find((h) => h.asset === baseAsset);
            const decimals = heldMatch?.decimals ?? 8;
            const amountText = adoptAmount.trim() || heldMatch?.amount || "";
            const preview = adoptPreviewText(amountText, decimals, baseAsset, pair, issue.orb_id!, fmtMoney);
            return (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    data-testid="settle-outside-care"
                    onClick={sent("Outside care", () => outsideCareRequest(issue.orb_id!, issue.outside_assets!), short)}
                  >
                    Mark outside Agentix's care
                  </Button>
                  <span className="text-xs text-muted-foreground" data-testid="outside-care-preview">
                    marks the foreign position ({pair.length ? pair.join(", ") : "?"}) as outside Agentix's care
                  </span>
                </div>
                {pair.length >= 2 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={adoptAmount}
                      onChange={(e) => setAdoptAmount(e.target.value)}
                      placeholder={heldMatch ? heldMatch.amount : "amount (atoms)"}
                      className="h-8 w-44 text-xs font-mono"
                      data-testid="adopt-amount"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !preview.valid}
                      data-testid="settle-adopt-position"
                      onClick={sent(
                        "Adopt position",
                        () =>
                          adoptPositionRequest(
                            issue.orb_id!,
                            pair,
                            { amount: amountText, asset: baseAsset, decimals },
                            `adopt-${issue.id}-${Date.now()}`,
                          ),
                        short,
                      )}
                    >
                      Adopt into Agentix
                    </Button>
                    <span className="text-xs text-muted-foreground" data-testid="adopt-preview">
                      {preview.text}
                    </span>
                  </div>
                )}
              </div>
            );
          })()}
          {issue.action_ids.length > 0 && (
            <div className="flex items-center gap-2">
              <Input
                value={writeOffNote}
                onChange={(e) => setWriteOffNote(e.target.value)}
                placeholder="What happened"
                className="h-8 w-48 text-xs"
                data-testid="writeoff-note"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !writeOffNote.trim()}
                data-testid="settle-write-off"
                onClick={async () => {
                  setBusy(true);
                  for (const id of issue.action_ids) {
                    try {
                      const data = (await writeOffRequest(id, writeOffNote.trim())) as { state?: string } | null;
                      note(`Write off ${id}`, data?.state ? `now ${data.state}` : "OK", true);
                    } catch (e) {
                      note(`Write off ${id}`, getApiErrorDetail(e) ?? "The request failed.", false);
                    }
                  }
                  setBusy(false);
                }}
              >
                Write off {issue.action_ids.join(", ")}
              </Button>
              <span className="text-xs text-muted-foreground">records each unanswered action as never sent</span>
            </div>
          )}
        </div>
      )}

      {notes.length > 0 && (
        <div className="px-4 pt-3" data-testid="issue-results">
          {notes.map((n, idx) => (
            <p key={idx} className={`text-xs ${n.ok ? "text-muted-foreground" : "text-red-600"}`}>
              <strong>{n.label}:</strong> {n.text}
            </p>
          ))}
        </div>
      )}

      {/* The conversation itself: the same entries table as a mission's, plus
          the journal room's live tail. */}
      <div className="flex-1 overflow-auto p-4 space-y-4" data-testid="issue-message-stream">
        {rows.length === 0 && pendingOptimistic.length === 0 ? (
          <EmptyState icon={AlertTriangle} title="No conversation yet" description="Say something to the compliance officer." />
        ) : (
          <>
            {rows.map((entry) => {
              const drawn = drawEntry(entry);
              return (
                <div key={entry.seq} className="flex items-start gap-3" data-testid={`issue-message-${entry.seq}`}>
                  <div className="flex-1">
                    <div className="text-xs font-medium text-muted-foreground">
                      {drawn.who} — {drawn.title}
                    </div>
                    {drawn.body && <p className="text-sm whitespace-pre-wrap">{drawn.body}</p>}
                  </div>
                </div>
              );
            })}
            {pendingOptimistic.map((opt) => (
              <div key={opt.id} className="flex items-start gap-3 opacity-80" data-testid="issue-message-optimistic">
                <div className="flex-1">
                  <div className="text-xs font-medium text-muted-foreground">You — chat</div>
                  <p className="text-sm whitespace-pre-wrap">{opt.text}</p>
                </div>
              </div>
            ))}
            {officerThinking && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="issue-officer-thinking">
                <Loader2 className="size-3.5 animate-spin" />
                <span>Compliance officer is thinking…</span>
              </div>
            )}
          </>
        )}
        <div ref={endRef} />
      </div>

      {/* Chat writes words only: no amount of "yes" approves anything. */}
      <div className="sticky bottom-0 border-t bg-background/95 backdrop-blur p-4">
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !busy) {
                  e.preventDefault();
                  const trimmed = text.trim();
                  if (!trimmed) return;
                  const optId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                  setText("");
                  setOptimisticChats((prev) => [...prev, { id: optId, text: trimmed, at: Date.now() }]);
                  setBusy(true);
                  void issueChatRequest(issue.id, trimmed)
                    .then((res) => {
                      const seq = res && typeof res === "object" && "seq" in res && typeof (res as { seq?: unknown }).seq === "number" ? (res as { seq: number }).seq : undefined;
                      if (seq !== undefined) {
                        setOptimisticChats((prev) => prev.map((o) => (o.id === optId ? { ...o, seq } : o)));
                      }
                    })
                    .catch((err) => {
                      setOptimisticChats((prev) => prev.filter((o) => o.id !== optId));
                      note("Chat", getApiErrorDetail(err) ?? "The request failed.", false);
                    })
                    .finally(() => setBusy(false));
                }
              }}
              placeholder="Ask the compliance officer about this issue..."
              className="min-h-[44px]"
              data-testid="issue-chat-input"
            />
          </div>
          <Button
            onClick={() => {
              const trimmed = text.trim();
              if (!trimmed || busy) return;
              const optId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
              setText("");
              setOptimisticChats((prev) => [...prev, { id: optId, text: trimmed, at: Date.now() }]);
              setBusy(true);
              void issueChatRequest(issue.id, trimmed)
                .then((res) => {
                  const seq = res && typeof res === "object" && "seq" in res && typeof (res as { seq?: unknown }).seq === "number" ? (res as { seq: number }).seq : undefined;
                  if (seq !== undefined) {
                    setOptimisticChats((prev) => prev.map((o) => (o.id === optId ? { ...o, seq } : o)));
                  }
                })
                .catch((err) => {
                  setOptimisticChats((prev) => prev.filter((o) => o.id !== optId));
                  note("Chat", getApiErrorDetail(err) ?? "The request failed.", false);
                })
                .finally(() => setBusy(false));
            }}
            disabled={!text.trim() || busy}
            data-testid="issue-chat-send"
          >
            <Send className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
