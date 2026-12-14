// The examples in the docs are tests, as CommonMark's spec examples are its test suite.
//
// A JSON example is a code block with a hidden comment on the line above naming its schema:
//   {/* schema: spot.order.json */}
//   ```json Buy at a limit
// The reader sees only the title. The test reads the comment.
// The test checks it against that schema. On a page that has been converted, every JSON block must
// carry such a title. The rest of the docs are counted, so the number left to convert is printed.
//
// An example for a decided change that isn't built yet names the step that builds it:
//   {/* schema: message.json, built in 6.7e */}
// Today's schema can't check it, so the test checks that the step is in context/build-plan.md and
// that the step's Done-when says no example is marked built in it, and it prints how many wait per step.
// proves: conventions.5
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { SCHEMAS } from "../build";
import { STEPS } from "./steps";

const DOCS = join(import.meta.dir, "../../../docs");

/** Pages whose every JSON block must name its schema: all of the reference, since build plan 6.1c. */
const CONVERTED = [/^reference\//];

type Block = { page: string; line: number; lang: string; title: string; schema: string | null; built: string | null; body: string };

function blocks(): Block[] {
  const out: Block[] = [];
  for (const page of new Glob("**/*.mdx").scanSync(DOCS)) {
    if (page.startsWith("snippets/")) continue;
    const text = readFileSync(join(DOCS, page), "utf8");
    for (const m of text.matchAll(/^(?:\{\/\* schema: (\S+?)(?:, built in ([0-9]+\.[0-9]+[a-z]?))? \*\/\}\n)?```(\w+)[ \t]*([^\n]*)\n([\s\S]*?)^```/gm)) {
      out.push({ page, line: text.slice(0, m.index).split("\n").length, schema: m[1] ?? null, built: m[2] ?? null, lang: m[3]!, title: m[4]!.trim(), body: m[5]! });
    }
  }
  return out;
}

// A real JSON Schema validator, as anything outside this package reads the schema files.
const ajv = new Ajv2020({ strict: false, allErrors: true });
const schemas = new Map<string, ValidateFunction>();
function schema(file: string): ValidateFunction | null {
  const path = join(SCHEMAS, file.replace(/\.json$/, ".schema.json"));
  if (!existsSync(path)) return null;
  if (!schemas.has(file)) schemas.set(file, ajv.compile(JSON.parse(readFileSync(path, "utf8"))));
  return schemas.get(file)!;
}

const all = blocks();
const json = all.filter((b) => b.lang === "json");
const named = (b: Block) => b.schema;
const titled = json.filter((b) => named(b) !== null && !b.built);
const waiting = json.filter((b) => b.built !== null);

describe("every titled JSON example fits its schema", () => {
  test("there are examples to check", () => {
    expect(titled.length).toBeGreaterThanOrEqual(8);
  });
  for (const b of titled) {
    test(`${b.page}:${b.line} fits ${named(b)}`, () => {
      const s = schema(named(b)!);
      expect(s === null ? `no schema named ${named(b)}` : "found").toBe("found");
      s!(JSON.parse(b.body));
      expect(s!.errors ?? []).toEqual([]);
    });
  }
});

describe("converted pages name a schema above every JSON example", () => {
  for (const b of json.filter((b) => CONVERTED.some((r) => r.test(b.page)))) {
    test(`${b.page}:${b.line}`, () => {
      expect(named(b) ? "named" : "no schema: put {/* schema: spot.order.json */} on the line above it").toBe("named");
    });
  }
});

describe("examples marked built in a later step", () => {
  // A marker is only for a decided change that isn't built yet: the step must be in the plan, and its
  // Done-when must say that no example is marked built in it, so the marker is removed when it is built.
  for (const b of waiting) {
    test(`${b.page}:${b.line} waits for ${b.built}`, () => {
      const step = STEPS.find((s) => s.id === b.built);
      expect(step ? "in the plan" : `no step ${b.built} in context/build-plan.md`).toBe("in the plan");
      const says = new RegExp(`no example (in the docs )?is marked built in ${b.built!.replace(/\./g, "\\.")}\\b`, "i");
      expect(says.test(step!.text) ? "says so" : `Done-when of ${b.built} does not say no example is marked built in ${b.built}`).toBe("says so");
    });
  }
  test("how many examples wait for each step", () => {
    const per = new Map<string, number>();
    for (const b of waiting) per.set(b.built!, (per.get(b.built!) ?? 0) + 1);
    for (const [step, n] of per) console.log(`${n} examples marked built in ${step}, not checked against today's schema`);
    expect(per.size).toBeGreaterThanOrEqual(0);
  });
});

test("what is left to convert", () => {
  const left = all.filter((b) => (b.lang === "json" && !named(b)) || b.lang === "js");
  console.log(`${titled.length} examples checked against a schema; ${left.length} code blocks still to convert (build plan 6.1c)`);
  expect(true).toBe(true);
});
