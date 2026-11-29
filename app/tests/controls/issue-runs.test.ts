import { describe, expect, test } from "bun:test";

import type { IssueRow } from "../../src/api/hooks/use-issues";
import { collapseIssueRuns } from "../../src/controls/issue-runs";

const row = (id: number, kind: string, orb_id: number | null, at: number): IssueRow => ({
  id, sector_id: 1, orb_id, mission_id: null, kind, state: "resolved", summary: kind, blocked: null, opened_at: at, closed_at: at,
});

describe("collapseIssueRuns", () => {
  test("folds a run of the same kind on the same orb, newest first, keeping every row", () => {
    const rows = [row(1, "no_statement", 2, 10), row(2, "no_statement", 2, 20), row(3, "no_statement", 2, 30), row(4, "drift", 2, 40)];
    const runs = collapseIssueRuns(rows);
    expect(runs.map((r) => [r.kind, r.issues.length])).toEqual([["drift", 1], ["no_statement", 3]]);
    expect(runs[1]!.issues.map((i) => i.id)).toEqual([3, 2, 1]);
  });

  test("a different orb or an interleaved kind breaks the run", () => {
    const rows = [row(1, "no_statement", 2, 10), row(2, "no_statement", 3, 20), row(3, "drift", 2, 30), row(4, "no_statement", 2, 40)];
    expect(collapseIssueRuns(rows).map((r) => r.issues.length)).toEqual([1, 1, 1, 1]);
  });
});
