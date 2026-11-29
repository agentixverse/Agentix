import type { IssueRow } from "@/api/hooks/use-issues";

/** A run of same-kind issues on the same orb, newest first. Nothing is dropped: `issues` holds every row. */
export type IssueRun = { key: string; kind: string; orbId: number | null; issues: IssueRow[] };

/**
 * Sort issues newest first, then fold each unbroken run of the same kind on
 * the same orb into one row ("no_statement × 9"). Display only — every record
 * stays reachable through `issues`.
 */
export function collapseIssueRuns(rows: readonly IssueRow[]): IssueRun[] {
  const sorted = [...rows].sort((a, b) => (b.closed_at ?? b.opened_at) - (a.closed_at ?? a.opened_at) || b.id - a.id);
  const runs: IssueRun[] = [];
  for (const row of sorted) {
    const last = runs[runs.length - 1];
    if (last && last.kind === row.kind && last.orbId === row.orb_id) {
      last.issues.push(row);
      continue;
    }
    runs.push({ key: `${row.id}`, kind: row.kind, orbId: row.orb_id, issues: [row] });
  }
  return runs;
}
