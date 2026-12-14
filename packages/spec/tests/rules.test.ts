// Spec: docs/reference/conventions.mdx, "Rules". The docs are the spec, and the tests are written
// against them: a test names the rule it proves, and a rule can't be removed or renumbered without
// the tests that name it failing here.
import { describe, expect, test } from "bun:test";
import { proved, rules } from "./rules";

const RULES = rules();
const PROVED = proved();

describe("the rules in the reference", () => {
  // proves: conventions.2
  test("on every page, rules are numbered 1, 2, 3 with none missing", () => {
    const last = new Map<string, number>();
    const gaps: string[] = [];
    for (const id of RULES.keys()) {
      const dot = id.lastIndexOf(".");
      const [page, n] = [id.slice(0, dot), Number(id.slice(dot + 1))];
      if (n !== (last.get(page) ?? 0) + 1) gaps.push(id);
      last.set(page, n);
    }
    expect(gaps).toEqual([]);
  });

  // proves: conventions.4
  test("every rule a test names exists", () => {
    expect(PROVED.filter((p) => !RULES.has(p.rule))).toEqual([]);
  });

  test("how much of the spec has a test", () => {
    const named = new Set(PROVED.map((p) => p.rule));
    console.log(`${named.size} of ${RULES.size} rules are named by a test`);
    expect(RULES.size).toBeGreaterThan(100);
  });
});
