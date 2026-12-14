// Spec: build plan 6.6b, "Finished shape": every rule it lists is named here, and each is proved by a case. The cases
// are in cases/runtime-asks.json, runtime-guards.json, runtime-checks.json, synthetic-events.json, and in blocks.json and
// stores-and-sets.json, where the save check's rules are; packages/composer/tests/cases.rs runs them. Rule 10 (stale data)
// is open until 9.6a measures live feed gaps: 6.6b claims none of it.
//
// proves: composer/runtime.8, composer/runtime.9, composer/runtime.11, composer/runtime.15, composer/overview.7,
// proves: composer/overview.11, composer/overview.12, composer/overview.13, composer/overview.14, composer/overview.17,
// proves: composer/overview.18, composer/overview.19, composer/blocks/order.4
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rules } from "./rules";

const CASE_FILES = ["runtime-asks.json", "runtime-guards.json", "runtime-checks.json", "synthetic-events.json", "blocks.json", "stores-and-sets.json"];
type Case = { name: string; proves: string[] };
const CASES: Case[] = CASE_FILES.flatMap((f) => JSON.parse(readFileSync(join(import.meta.dir, "../cases", f), "utf8")));
const RULES = rules();

/** The cases that name a rule. */
const proving = (rule: string) => CASES.filter((c) => c.proves.includes(rule)).map((c) => c.name);

/** The rules 6.6b's "Finished shape" lists, by the rule each one states. Rule 10 is not among them. */
const DONE_WHEN = [
  "composer/runtime.8",
  "composer/runtime.9",
  "composer/runtime.11",
  "composer/runtime.15",
  "composer/overview.7",
  "composer/overview.11",
  "composer/overview.12",
  "composer/overview.13",
  "composer/overview.14",
  "composer/overview.17",
  "composer/overview.18",
  "composer/overview.19",
  "composer/blocks/order.4",
];

describe("the 6.6b cases", () => {
  test("every case names rules that exist in the reference", () => {
    expect(CASES.flatMap((c) => c.proves).filter((rule) => !RULES.has(rule))).toEqual([]);
  });

  test("every case has a name and names at least one rule", () => {
    for (const c of CASES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.proves.length).toBeGreaterThan(0);
    }
  });

  test("6.6b claims no rule 10: stale data is open until 9.6a", () => {
    expect(CASES.flatMap((c) => c.proves)).not.toContain("composer/overview.10");
  });
});

describe("the rules 6.6b's Finished shape lists", () => {
  for (const rule of DONE_WHEN) {
    test(`${rule} exists in the reference and is proved by a case`, () => {
      expect(RULES.has(rule)).toBe(true);
      expect(proving(rule).length).toBeGreaterThan(0);
    });
  }
});
