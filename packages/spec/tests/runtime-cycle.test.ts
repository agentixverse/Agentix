// Spec: docs/reference/composer/runtime.mdx, "Cases". The cases in cases/runtime-cycle.json are run by
// packages/composer/tests/cases.rs (every_runtime_cycle_case): each runs its script through the composer's calls
// twice, and each answer is what the case expects. These tests hold the file to the reference: every case names
// rules that exist, and each rule the cycle builds is named by a case that proves it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rules } from "./rules";

type Case = { name: string; proves: string[]; strategy: { tree: unknown }; script: unknown[]; expect: unknown[] };
const CASES: Case[] = JSON.parse(readFileSync(join(import.meta.dir, "../cases/runtime-cycle.json"), "utf8"));
const RULES = rules();

/** The cases that name a rule. */
const proving = (rule: string) => CASES.filter((c) => c.proves.includes(rule)).map((c) => c.name);

describe("the runtime's cases", () => {
  test("every case has a name, a strategy, a script and what each answer must be", () => {
    for (const c of CASES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.strategy.tree).toBeDefined();
      expect(c.script.length).toBeGreaterThan(0);
      expect(c.expect.length).toBeGreaterThan(0);
    }
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });

  test("every rule a case names is a rule in the reference", () => {
    const named = CASES.flatMap((c) => c.proves);
    expect(named.filter((rule) => !RULES.has(rule))).toEqual([]);
  });
});

// The rules 6.6a builds that a test must name: 9, 11 and 15 wait for 6.6b (asks, clock deadlines and checks at
// every edit).
const BUILT = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 13, 14, 16];

test("each rule the cycle builds is named by a test: a `// proves:` line above one of this file's tests", () => {
  const src = readFileSync(import.meta.path, "utf8");
  const named = new Set([...src.matchAll(/\/\/ proves: composer\/runtime\.(\d+)/g)].map((m) => Number(m[1])));
  expect(BUILT.filter((n) => !named.has(n))).toEqual([]);
});

// The rules the cycle builds (build plan 6.6a's Done-when). Each is named by a case, and by a test that says so.

// proves: composer/runtime.1
test("one cycle at a time: the next event waits in the mailbox, or in what the connections hold, while a cycle runs", () => {
  expect(proving("composer/runtime.1").length).toBeGreaterThan(0);
});

// proves: composer/runtime.2
test("a cycle ends at Store when nothing is new, or the wake rule isn't met", () => {
  expect(proving("composer/runtime.2").length).toBeGreaterThan(0);
});

// proves: composer/runtime.3
test("a cycle reads one snapshot of the connections; a block sees the writes earlier blocks of its line made in the same pass", () => {
  expect(proving("composer/runtime.3").length).toBeGreaterThan(0);
});

// proves: composer/runtime.4
test("a pass goes as far as it can: each block sees what the blocks before it in its line wrote", () => {
  expect(proving("composer/runtime.4").length).toBeGreaterThan(0);
});

// proves: composer/runtime.5
test("a function that misses its deadline gives no answer that cycle, its late answer is dropped, and a held answer stays held", () => {
  expect(proving("composer/runtime.5").length).toBeGreaterThan(0);
});

// proves: composer/runtime.6
test("gathering only reads: the calls it makes are tool calls, and none moves money", () => {
  expect(proving("composer/runtime.6").length).toBeGreaterThan(0);
});

// proves: composer/runtime.7
test("commit before send: the outbox is saved with the state, and sent again after a restart", () => {
  expect(proving("composer/runtime.7").length).toBeGreaterThan(0);
});

// proves: composer/runtime.8
test("an ask's id is made from the mission, the block, the event and the try, so a replay makes the same id", () => {
  expect(proving("composer/runtime.8").length).toBeGreaterThan(0);
});

// proves: composer/runtime.10
test("the clock is a room: a clock tick wakes what waits on it, and the time comes from the tick", () => {
  expect(proving("composer/runtime.10").length).toBeGreaterThan(0);
});

// proves: composer/runtime.12
test("the newest message is the truth: a message replaced before a cycle reads it is never seen, and that is not a gap", () => {
  expect(proving("composer/runtime.12").length).toBeGreaterThan(0);
});

// proves: composer/runtime.13
test("room data and clock ticks don't queue; door, agent, edit and mission events queue in arrival order and are never merged or dropped", () => {
  expect(proving("composer/runtime.13").length).toBeGreaterThan(0);
});

// proves: composer/runtime.14
test("who an event wakes is known at load: the listeners map is built from each formula's names", () => {
  expect(proving("composer/runtime.14").length).toBeGreaterThan(0);
});

// proves: composer/runtime.16
test("a function connection with no deadline waits 2 seconds", () => {
  expect(proving("composer/runtime.16").length).toBeGreaterThan(0);
});
