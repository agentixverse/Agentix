// The agx report page's functions (9.3 C7): recorded report shapes only, no
// fs, no DOM. Rows of a saved `agx test --json` report (test.ts:32-33): the
// drawing reads `thread`, `passed` and every `checks` row.
import { describe, expect, test } from "bun:test";
import { rowLine, summaryLine, type Report } from "../../src/controls/agx";

// A recorded report, as `agx test --json` prints it (test.ts Report).
const REPORT: Report = {
  thread: "paper-dex",
  passed: false,
  checks: [
    { name: "manifest", status: "pass", detail: "" },
    { name: "declares and doesn't answer: trade, cancel, status", status: "fail", detail: "reported 4 actions" },
    { name: "peak quote delay", status: "not_checked", detail: "no hooks" },
  ],
};

describe("agx report page functions", () => {
  test("every check is a row: name, status, detail", () => {
    expect(rowLine(REPORT.checks[1])).toBe("declares and doesn't answer: trade, cancel, status · fail · reported 4 actions");
    expect(rowLine(REPORT.checks[0])).toBe("manifest · pass");
  });

  test("the summary counts the statuses, in the CLI's words", () => {
    expect(summaryLine(REPORT)).toBe("1 passed, 1 failed, 0 warnings, 1 not checked");
  });
});
