// The examples in the docs are tests, as CommonMark's spec examples are its test suite.
//
// A JSON example is a code block with a hidden comment on the line above naming its schema:
//   {/* schema: spot.order.json */}
//   ```json Buy at a limit
// The reader sees only the title. The test reads the comment.
// The test checks it against that schema. On a page that has been converted, every JSON block must
// carry such a title. The rest of the docs are counted, so the number left to convert is printed.
// proves: conventions.5
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { SCHEMAS } from "../build";

const DOCS = join(import.meta.dir, "../../../docs");

/** Pages whose every JSON block must name its schema. Grows as pages are converted (build plan 6.1c). */
const CONVERTED = [/^reference\/modes\/spot\//];

type Block = { page: string; line: number; lang: string; title: string; schema: string | null; body: string };

function blocks(): Block[] {
  const out: Block[] = [];
  for (const page of new Glob("**/*.mdx").scanSync(DOCS)) {
    if (page.startsWith("snippets/")) continue;
    const text = readFileSync(join(DOCS, page), "utf8");
    for (const m of text.matchAll(/^(?:\{\/\* schema: (\S+) \*\/\}\n)?```(\w+)[ \t]*([^\n]*)\n([\s\S]*?)^```/gm)) {
      out.push({ page, line: text.slice(0, m.index).split("\n").length, schema: m[1] ?? null, lang: m[2]!, title: m[3]!.trim(), body: m[4]! });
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
const titled = json.filter((b) => named(b) !== null);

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

test("what is left to convert", () => {
  const left = all.filter((b) => (b.lang === "json" && !named(b)) || b.lang === "js");
  console.log(`${titled.length} examples checked against a schema; ${left.length} code blocks still to convert (build plan 6.1c)`);
  expect(true).toBe(true);
});
