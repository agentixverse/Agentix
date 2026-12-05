import { describe, expect, test } from "bun:test";

import { categoryOf, displayName, generatedReadme, groupByCategory, matches, oneLine } from "../../src/threads/catalog";
import type { PublicRelease } from "../../src/threads/install";

const release = (more: Partial<PublicRelease> = {}): PublicRelease => ({
  hash: "h",
  name: "paper-net",
  version: "2.0.1",
  state: "installed",
  trusted_by: "bundled",
  scan: null,
  kind: "network",
  hosts: [],
  permissions: ["store"],
  account: "Makes a paper account.",
  capabilities: { simulated: true, instruments: { kinds: ["spot"] } },
  custody: "thread",
  ...more,
});

describe("how the Threads screen lists a release", () => {
  test("its display name, else its id", () => {
    expect(displayName(release({ display_name: "Paper Network" }))).toBe("Paper Network");
    expect(displayName(release())).toBe("paper-net");
  });

  test("its one line: description, else its first capability", () => {
    expect(oneLine(release({ description: "Practice trading." }))).toBe("Practice trading.");
    expect(oneLine(release())).toBe("Simulated: no real money");
  });

  test("grouped by first category, in the screen's order, Other last", () => {
    const rows = [
      { release: release({ name: "z", categories: ["indicators"] }) },
      { release: release({ name: "a" }) },
      { release: release({ name: "b", categories: ["exchange"] }) },
    ];
    expect(groupByCategory(rows).map((g) => g.label)).toEqual(["Exchanges", "Indicators", "Other"]);
    expect(categoryOf(release())).toBe("Other");
  });

  test("search matches its id, name, line or category", () => {
    const r = release({ display_name: "Paper Network", categories: ["exchange"] });
    expect(matches(r, "network")).toBe(true);
    expect(matches(r, "EXCHANGE")).toBe(true);
    expect(matches(r, "PAPER")).toBe(true);
    expect(matches(r, "binance")).toBe(false);
  });

  test("a release with no README gets one written from its manifest", () => {
    const md = generatedReadme(release({ display_name: "Paper Network", hosts: ["https://x.example"] }));
    expect(md).toContain("# Paper Network");
    expect(md).toContain("Makes a paper account.");
    expect(md).toContain("`https://x.example`");
  });
});
