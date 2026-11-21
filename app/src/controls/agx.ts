// The agx report page's functions (9.3 C7): what a saved `agx test --json`
// report renders as — `thread`, `passed`, and every `checks` row
// (test.ts:32-33: the drawing reads those).
export type Check = { name: string; status: "pass" | "fail" | "warn" | "not_checked"; detail: string };
export type Report = { thread: string; passed: boolean; checks: Check[] };

/** A row, in the CLI's words: `name · status` with the detail when it has one. */
export function rowLine(check: Check): string {
  return `${check.name} · ${check.status}${check.detail ? ` · ${check.detail}` : ""}`;
}

/** The summary, counting the statuses as the CLI prints them. */
export function summaryLine(report: Report): string {
  const count = (s: Check["status"]) => report.checks.filter((c) => c.status === s).length;
  return `${count("pass")} passed, ${count("fail")} failed, ${count("warn")} warnings, ${count("not_checked")} not checked`;
}
