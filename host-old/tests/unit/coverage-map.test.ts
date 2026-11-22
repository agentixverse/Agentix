// Automated guard for the tests-rewrite coverage map (P2 M0).
// Verifies every old test is mapped to an existing new test file (or explicitly dropped with a reason),
// and every frozen `// proves:` rule from before the rewrite is still proved in `host-old/tests/`.
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HOST_OLD = join(import.meta.dir, "../..");
const MAP_PATH = join(HOST_OLD, "tests/coverage-map.json");

type MapEntry = {
  oldFile: string;
  oldTitle: string;
  baseline20261122: string;
  baseline82b: string;
  quiet: string;
  provesBefore: string[];
  provesAfter: string[];
  newFile: string;
  newTitle: string;
  tier: string;
  status: "mapped" | "kept_red_bug" | "dropped";
  reason?: string;
};

type CoverageMap = {
  version: number;
  frozenAtCommit: string;
  oldFileCount: number;
  provesBeforeCount: number;
  provesBefore: string[];
  tests: MapEntry[];
};

const map = JSON.parse(readFileSync(MAP_PATH, "utf8")) as CoverageMap;

describe("tests-rewrite coverage map", () => {
  test("every old test is mapped to an existing file or explicitly dropped with a reason", () => {
    expect(map.oldFileCount).toBe(63);
    expect(map.tests.length).toBeGreaterThanOrEqual(1300);
    const missing: string[] = [];
    const fileCache = new Map<string, string>();
    for (const entry of map.tests) {
      if (entry.status === "dropped") {
        if (!entry.reason || !entry.reason.trim()) missing.push(`${entry.oldFile} :: ${entry.oldTitle} (dropped without reason)`);
        continue;
      }
      const abs = join(HOST_OLD, entry.newFile);
      if (!existsSync(abs)) {
        missing.push(`${entry.oldFile} -> ${entry.newFile} (missing file)`);
        continue;
      }
      let src = fileCache.get(abs);
      if (src === undefined) {
        src = readFileSync(abs, "utf8");
        fileCache.set(abs, src);
      }
      const sep = entry.newTitle?.indexOf(" > ") ?? -1;
      const leafTitle = (sep >= 0 ? entry.newTitle.slice(sep + 3) : entry.newTitle ?? "").trim();
      const hasTestTitle =
        Boolean(leafTitle) &&
        (src.includes(`"${leafTitle}"`) || src.includes(`'${leafTitle}'`) || src.includes("`" + leafTitle + "`"));
      if (!hasTestTitle) {
        missing.push(`${entry.oldFile} -> ${entry.newFile} :: ${entry.newTitle} (missing title)`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("every frozen // proves: rule in host-old/tests/ is still proved", () => {
    // Same regex as packages/spec/tests/rules.ts:38 (cannot import packages/ directly per rules.test.ts:96).
    const found = new Set<string>();
    for (const file of new Glob("tests/**/*.test.ts").scanSync(HOST_OLD)) {
      if (file.includes("coverage-map.test.ts")) continue;
      const src = readFileSync(join(HOST_OLD, file), "utf8");
      for (const m of src.matchAll(/\/\/ proves: ([^\n]+)/g)) {
        for (const rule of m[1]!.split(",").map((r) => r.trim()).filter(Boolean)) found.add(rule);
      }
    }
    const lost = map.provesBefore.filter((r) => !found.has(r));
    expect(lost).toEqual([]);
  });
});
