// Every schema is the source of its generated files: its TypeScript type (types/) and the fields the docs show
// (docs/snippets/schema), and the runtime's copy (runtime/schemas.ts), all made from it by build.ts and committed. This fails when a committed file no longer
// matches its schema, so a schema can't drift from its type or its docs. The generated types use no `any`.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME_SCHEMAS, SNIPPETS, TYPES, schemaIds, snippetFiles, typesOf } from "../build";
import { schemaJsonModule } from "../generate/schema-json";

const ids = schemaIds();

describe("the runtime's copy of the schemas matches the schema files", () => {
  test("runtime/schemas.ts", () => {
    expect(existsSync(RUNTIME_SCHEMAS) ? readFileSync(RUNTIME_SCHEMAS, "utf8") : "missing: run `bun run build`").toBe(schemaJsonModule());
  });
});

describe("every schema's generated files match it", () => {
  for (const id of ids) {
    test(`${id}: the TypeScript type`, async () => {
      const file = join(TYPES, `${id}.ts`);
      expect(existsSync(file) ? readFileSync(file, "utf8") : "missing: run `bun run build`").toBe(await typesOf(id));
    });
    for (const [name, text] of Object.entries(snippetFiles(id))) {
      test(`${id}: the fields in docs/snippets/schema/${name}`, () => {
        const file = join(SNIPPETS, name);
        expect(existsSync(file) ? readFileSync(file, "utf8") : "missing: run `bun run build`").toBe(text);
      });
    }
  }
});

describe("the generated types use no `any`", () => {
  for (const id of ids) {
    test(id, () => {
      // Comments are skipped: a description may say "any".
      const code = readFileSync(join(TYPES, `${id}.ts`), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\*|\*|\/\/)/.test(line))
        .join("\n");
      expect(/[:<|,[=]\s*any\b/.test(code)).toBe(false);
    });
  }
});

describe("the asset list stays readonly in its generated type", () => {
  test("assets.ts names the list readonly", () => {
    expect(readFileSync(join(TYPES, "assets.ts"), "utf8")).toContain("export type AListOfAssets = readonly (string | AListOfAssets)[];");
  });
});
