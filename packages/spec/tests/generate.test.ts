// The generator's adapter: the keyword-aware walk that gives json-schema-to-typescript a schema it can read. Each
// case is a way the generator used to go wrong, or a keyword it must keep. A keyword the walk doesn't know throws.
// proves: conventions.6
import { describe, expect, test } from "bun:test";
import { compile } from "json-schema-to-typescript";
import { adapt } from "../generate/adapt";

const typesOf = (schema: unknown, name = "T") => compile(adapt(schema) as Parameters<typeof compile>[0], name, { bannerComment: "" });

describe("a property named like an annotation is still a property", () => {
  const schema = { type: "object", properties: { title: { type: "string" }, description: { type: "number" } }, required: ["title"] };

  test("the properties map keeps both schemas", () => {
    expect(adapt(schema)).toEqual(schema);
  });

  test("the generated type has both properties, with title required", async () => {
    const text = await typesOf(schema);
    expect(text).toContain("title: string;");
    expect(text).toContain("description?: number;");
  });

  test("a $defs name that is an annotation word is kept", () => {
    const withDefs = { $defs: { description: { type: "string" } }, $ref: "#/$defs/description" };
    expect(adapt(withDefs)).toEqual(withDefs);
  });
});

describe("data is copied as it is, even where it looks like a schema", () => {
  test("const, enum and required keep their values", () => {
    const schema = { const: { title: "x", description: "y" }, enum: [{ title: "a" }, { description: "b" }], required: ["title"] };
    expect(adapt(schema)).toEqual(schema);
  });

  test("the x-strip marker is data", () => {
    const schema = { type: "object", properties: {}, additionalProperties: false, "x-strip": true };
    expect(adapt(schema)).toEqual(schema);
  });
});

describe("tuples keep their exact length", () => {
  const tuple = { type: "array", prefixItems: [{ type: "string", minLength: 1 }, { type: "string", minLength: 1 }, {}], items: false, minItems: 3, maxItems: 3 };

  test("prefixItems becomes items, and minItems and maxItems stay", () => {
    const adapted = adapt(tuple) as Record<string, unknown>;
    expect(adapted.items).toEqual([{ type: "string", minLength: 1 }, { type: "string", minLength: 1 }, {}]);
    expect(adapted.minItems).toBe(3);
    expect(adapted.maxItems).toBe(3);
    expect("prefixItems" in adapted).toBe(false);
  });

  test("the generated type is a tuple of exactly three", async () => {
    expect(await typesOf(tuple)).toContain("[string, string, unknown]");
  });

  test("a tuple that allows extra items is refused, not guessed", () => {
    expect(() => adapt({ type: "array", prefixItems: [{ type: "string" }], items: { type: "number" } })).toThrow("tuple with extra items");
  });
});

describe("a schema with only annotations means unknown", () => {
  test("title and description alone become {}", () => {
    expect(adapt({ title: "x", description: "y" })).toEqual({});
  });
});

describe("unknown keywords are refused by name", () => {
  test("a keyword the walk does not know throws, naming its path", () => {
    expect(() => adapt({ type: "object", properties: { a: { frobnicate: 1 } } })).toThrow('#/properties/a/frobnicate: unknown keyword "frobnicate"');
  });
});

describe("recursion", () => {
  test("a recursive $ref is kept, and the generated type recurses", async () => {
    const schema = {
      $defs: {
        node: {
          type: "object",
          properties: { children: { type: "array", items: { $ref: "#/$defs/node" } } },
          required: ["children"],
          additionalProperties: false,
        },
      },
      $ref: "#/$defs/node",
    };
    expect(await typesOf(schema, "Tree")).toMatch(/children: (Node|Tree)\[\];/);
  });
});
