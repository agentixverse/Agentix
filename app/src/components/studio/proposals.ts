/**
 * Proposals out of the sector journal (9.2e-proposals-ui, strategy-file.mdx
 * rules 11-12): a scout change is a proposal, never a save — an RFC 6902
 * patch journaled as `template.proposed` with check's answer; it is decided
 * once by a `template.approved` / `template.rejected` entry naming it.
 *
 * Pure over the journal rows the studio editor already loads (JournalRow
 * from use-tests); the panel component lives in proposals-panel.tsx.
 */
import type { JournalRow } from "@/api/hooks/use-tests";

/** One RFC 6902 operation as the host journals it. */
export interface PatchOp {
  op: string;
  path: string;
  value?: unknown;
  from?: string;
}

export interface ProposalCheck {
  passed: boolean;
  refusals: { block: string | null; pointer: string; reason: string }[];
}

export interface PendingProposal {
  /** The journal entry id the approve/reject routes take. */
  entryId: number;
  baseVersion: string;
  patch: PatchOp[];
  hash: string;
  check: ProposalCheck;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

function parseCheck(raw: unknown): ProposalCheck {
  const check = isRecord(raw) ? raw : {};
  const refusals = Array.isArray(check.refusals)
    ? check.refusals
        .filter(isRecord)
        .map((r) => ({
          block: typeof r.block === "string" ? r.block : null,
          pointer: typeof r.pointer === "string" ? r.pointer : "",
          reason: typeof r.reason === "string" ? r.reason : "refused",
        }))
    : [];
  return { passed: check.passed === true, refusals };
}

function parseProposal(row: JournalRow): PendingProposal | null {
  const c = row.content;
  if (typeof c.base_version !== "string" || !Array.isArray(c.patch)) return null;
  const patch: PatchOp[] = [];
  for (const op of c.patch) {
    if (!isRecord(op) || typeof op.op !== "string" || typeof op.path !== "string") return null;
    patch.push({
      op: op.op,
      path: op.path,
      ...(op.value !== undefined ? { value: op.value } : {}),
      ...(typeof op.from === "string" ? { from: op.from } : {}),
    });
  }
  return {
    entryId: row.id,
    baseVersion: c.base_version,
    patch,
    hash: typeof c.hash === "string" ? c.hash : "",
    check: parseCheck(c.check),
  };
}

/** Every undecided `template.proposed` in the journal, in journal order. */
export function pendingProposals(rows: JournalRow[]): PendingProposal[] {
  const decided = new Set<number>();
  for (const row of rows) {
    if ((row.type === "template.approved" || row.type === "template.rejected") && typeof row.content.proposal_id === "number") {
      decided.add(row.content.proposal_id);
    }
  }
  const pending: PendingProposal[] = [];
  for (const row of rows) {
    if (row.type !== "template.proposed" || decided.has(row.id)) continue;
    const proposal = parseProposal(row);
    if (proposal) pending.push(proposal);
  }
  return pending;
}

/** Rule 12: only a proposal whose check passed can be approved. */
export function canApprove(proposal: PendingProposal): boolean {
  return proposal.check.passed;
}

/** The patch as one line per operation: op, path, and the new value when the op carries one. */
export function formatPatch(patch: PatchOp[]): string[] {
  return patch.map((op) => {
    const from = op.from ? ` (from ${op.from})` : "";
    const value = op.value !== undefined ? ` → ${JSON.stringify(op.value)}` : "";
    return `${op.op} ${op.path}${from}${value}`;
  });
}

/** Check refusals as the host wrote them, verbatim. */
export function refusalLines(check: ProposalCheck): string[] {
  return check.refusals.map((r) => r.reason);
}
