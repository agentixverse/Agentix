/**
 * The proposals panel and the template chat in the studio
 * (9.2e-proposals-ui, strategy-file.mdx rules 11-12).
 *
 * Proposals are read from the sector journal the editor already loaded
 * (pending = proposed minus decided). Approve/Reject call the exact host
 * routes; a refusal is the host's sentence, verbatim, and the proposal
 * stays. Chat is the user's words to the scout about this template
 * (POST /templates/:id/chat).
 */
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import { approveProposalRequest, rejectProposalRequest, templateChatRequest } from "@/api/hooks/use-templates";
import type { JournalRow } from "@/api/hooks/use-tests";
import { Button } from "@/components/atoms/button";
import { canApprove, formatPatch, pendingProposals, refusalLines, type PendingProposal } from "./proposals";

export function ProposalsPanel({ journal }: { journal: JournalRow[] }) {
  const queryClient = useQueryClient();
  const [decidedHere, setDecidedHere] = React.useState<Set<number>>(new Set());
  const [errors, setErrors] = React.useState<Record<number, string>>({});
  const [busy, setBusy] = React.useState<number | null>(null);

  const pending = pendingProposals(journal).filter((p) => !decidedHere.has(p.entryId));

  const decide = async (proposal: PendingProposal, action: "approve" | "reject") => {
    setBusy(proposal.entryId);
    setErrors((e) => ({ ...e, [proposal.entryId]: "" }));
    try {
      if (action === "approve") await approveProposalRequest(proposal.entryId);
      else await rejectProposalRequest(proposal.entryId);
      setDecidedHere((s) => new Set(s).add(proposal.entryId));
      // Approving saves a new template version: the file list and any
      // deployment's upgrade offer move with it.
      void queryClient.invalidateQueries({ queryKey: ["templates"] });
      void queryClient.invalidateQueries({ queryKey: ["deployments"] });
    } catch (e) {
      setErrors((prev) => ({ ...prev, [proposal.entryId]: getApiErrorMessage(e, `The host refused the ${action}.`) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3" data-testid="proposals-panel">
      <p className="text-sm font-semibold">Proposals</p>
      {pending.length === 0 ? (
        <p className="text-muted-foreground text-sm">No proposals waiting on you. The scout's changes land here before anything is saved.</p>
      ) : (
        pending.map((p) => (
          <div key={p.entryId} className="flex flex-col gap-2 rounded-md border p-2" data-testid={`proposal-${p.entryId}`}>
            <p className="text-muted-foreground font-mono text-[11px]">
              #{p.entryId} · base <span className="break-all">{p.baseVersion}</span> · proposed {p.hash}
            </p>
            <ul className="flex flex-col gap-1" data-testid="proposal-patch">
              {formatPatch(p.patch).map((line, i) => (
                <li key={i} className="font-mono text-xs break-all">
                  {line}
                </li>
              ))}
            </ul>
            {p.check.passed ? (
              <p className="text-xs text-green-700 dark:text-green-400" data-testid="proposal-check">
                check passed
              </p>
            ) : (
              <div data-testid="proposal-check">
                {refusalLines(p.check).map((reason, i) => (
                  <p key={i} className="text-xs text-red-600">
                    {reason}
                  </p>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy === p.entryId || !canApprove(p)} onClick={() => void decide(p, "approve")} data-testid="proposal-approve">
                {busy === p.entryId ? <Loader2 className="size-3.5 animate-spin" /> : null} Approve
              </Button>
              <Button size="sm" variant="outline" disabled={busy === p.entryId} onClick={() => void decide(p, "reject")} data-testid="proposal-reject">
                Reject
              </Button>
            </div>
            {errors[p.entryId] ? (
              <p className="text-sm text-red-600" data-testid="proposal-error">
                {errors[p.entryId]}
              </p>
            ) : null}
          </div>
        ))
      )}
    </section>
  );
}

export function TemplateChatPanel({ sectorId, templateId }: { sectorId: number; templateId: number }) {
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const send = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      await templateChatRequest(templateId, sectorId, trimmed);
      setText("");
      setSent(true);
    } catch (e) {
      setError(getApiErrorMessage(e, "The host refused the message."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2 rounded-lg border p-3" data-testid="template-chat">
      <p className="text-sm font-semibold">Tell the scout</p>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">instructions about this template</span>
        <textarea
          className="rounded border bg-background px-2 py-1 text-sm"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid="template-chat-input"
        />
      </label>
      <div>
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send()} data-testid="template-chat-send">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : null} Send
        </Button>
      </div>
      {sent ? (
        <p className="text-sm text-green-700 dark:text-green-400" data-testid="template-chat-sent">
          Sent. The scout's reply lands in the sector journal.
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-red-600" data-testid="template-chat-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
