// The runtime and the schema agree. For each committed schema, ajv reads its JSON (as the runtime reads it: see
// runtimeView) and the runtime reads the same JSON as zod. Both must give the same verdict on every sample: each
// doc example and case fixture that names the schema, every branch of every anyOf, the schema's minimal and full
// instances, and bounded negatives of all of them. A disagreement fails the build. A control runs the same check on
// a runtime that drops every `required`, and must find disagreements, so a check that finds nothing can't pass.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import Ajv2020 from "ajv/dist/2020";
import { schemaIds } from "../generate/types";
import { SHAPES } from "../index";
import { fromJson, readSchema, runtimeView, type Json } from "../runtime/load";
import { branchSamples, caseSamples, docExamples, instanceOf, mutate, SYNTHETIC, type Sample } from "./samples";

const MAX_PER_BASE = 150;
const MAX_PER_SCHEMA = 2000;

const docs = docExamples();
const cases = caseSamples();

type Result = { checked: number; disagreed: number; details: string[] };

/** Every sample the schema is held to, checked by ajv and by the runtime, with the disagreements counted. */
function compare(id: string, runtimeAccepts: (value: unknown) => boolean, root: Json): Result {
  const ajv = new Ajv2020({ strict: false, allErrors: false }).compile(runtimeView(root) as object);
  const bases: Sample[] = [
    ...(docs.get(id) ?? []),
    ...(cases.get(id) ?? []),
    { source: "generated (min)", value: instanceOf(root, root, "min") },
    { source: "generated (full)", value: instanceOf(root, root, "full") },
    ...branchSamples(root),
    ...SYNTHETIC,
  ];
  const seen = new Set<string>();
  const result: Result = { checked: 0, disagreed: 0, details: [] };
  const check = (s: Sample): void => {
    result.checked++;
    const bySchema = ajv(s.value) === true;
    const byRuntime = runtimeAccepts(s.value);
    if (bySchema === byRuntime) return;
    result.disagreed++;
    if (result.details.length < 10) {
      result.details.push(`${s.source}: schema ${bySchema ? "accepts" : "refuses"}, runtime ${byRuntime ? "accepts" : "refuses"} (${JSON.stringify(s.value).slice(0, 160)})`);
    }
  };
  for (const base of bases) {
    check(base);
    let negatives = 0;
    for (const m of mutate(base.value, 3, "$")) {
      if (negatives++ >= MAX_PER_BASE || result.checked >= MAX_PER_SCHEMA) break;
      const key = JSON.stringify(m.value);
      if (seen.has(key)) continue;
      seen.add(key);
      check({ source: `${base.source} mutated ${m.path}`, value: m.value });
    }
  }
  return result;
}

// Every rule is compared, sample by sample.
describe("the runtime and the schema agree on every sample", () => {
  for (const id of schemaIds()) {
    test(id, () => {
      const runtime = fromJson(readSchema(id));
      const result = compare(id, (value) => runtime.safeParse(value).success, readSchema(id));
      expect({ checked: result.checked > 0, disagreed: result.disagreed, details: result.details }).toEqual({ checked: true, disagreed: 0, details: [] });
    }, 120_000);
  }
});

describe("the differential can fail", () => {
  test("a runtime that drops every `required` disagrees with the schema", () => {
    const withoutRequired = (node: unknown): unknown =>
      Array.isArray(node)
        ? node.map(withoutRequired)
        : node && typeof node === "object"
          ? Object.fromEntries(Object.entries(node as Json).filter(([k]) => k !== "required").map(([k, v]) => [k, withoutRequired(v)]))
          : node;
    const root = readSchema("block");
    const broken = fromJson(withoutRequired(root) as Json);
    const result = compare("block", (value) => broken.safeParse(value).success, root);
    expect(result.disagreed).toBeGreaterThan(0);
  }, 120_000);
});
