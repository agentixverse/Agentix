import type { IssueRow } from "@/api/hooks/use-issues";

const KIND_LABELS: Record<string, string> = {
  unexplained_money: "Unexplained balance",
  position_disputed: "Position mismatch",
  unresolved_at_boot: "Unresolved order",
  close_failed: "Close failed",
  expectation: "Execution check",
  review: "Compliance review",
  old_deployment: "Outdated deployment",
};

export function issueKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Human-readable title for any compliance issue — derived cleanly from its kind
 * and summary so raw internal keys (`expectation`, `stop_resting_seconds`) never
 * leak into sidebar rows, History, or detail headings.
 */
export function issueTitle(issue: Pick<IssueRow, "kind" | "summary">): string {
  const s = issue.summary ?? "";
  if (issue.kind === "expectation") {
    if (/stop_resting_seconds|stop-loss/i.test(s)) return "Stop-loss delayed";
    if (/fill_seconds|order fill/i.test(s)) return "Order fill delayed";
    if (/bar_late_seconds|market bar/i.test(s)) return "Market bar delayed";
    if (/slippage/i.test(s)) return "Slippage exceeded";
    if (/fee/i.test(s)) return "Fee exceeded";
  }
  return issueKindLabel(issue.kind);
}
