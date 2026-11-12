// Every shape has one source, in shapes/. Its JSON Schema and the fields the docs show are made from
// it by build.ts, and committed. This fails when a committed file no longer matches its source, so a
// shape can't drift from its schema or its docs.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCHEMAS, SNIPPETS, schemaOf, snippetFiles } from "../build";
import { SHAPES } from "../shapes";

describe("every shape's files match its source", () => {
  for (const id of Object.keys(SHAPES)) {
    test(`${id}: the JSON Schema`, () => {
      const file = join(SCHEMAS, `${id}.schema.json`);
      expect(existsSync(file) ? readFileSync(file, "utf8") : "missing: run `bun run build`").toBe(schemaOf(id));
    });
    for (const [name, text] of Object.entries(snippetFiles(id))) {
      test(`${id}: the fields in docs/snippets/schema/${name}`, () => {
        const file = join(SNIPPETS, name);
        expect(existsSync(file) ? readFileSync(file, "utf8") : "missing: run `bun run build`").toBe(text);
      });
    }
  }
});
