// Generator-only adaptation of a JSON Schema (draft 2020-12) for json-schema-to-typescript 16.0.0.
// The committed schema files are never changed; only the copy given to the generator is.
//
// Two adaptations, both applied only where the walk knows a node is a schema:
//   1. `prefixItems` becomes the legacy tuple form `items: [...]`. `minItems` and `maxItems` stay, so the
//      generator keeps the tuple's exact length. Without them it emits `never[][]` (6.6c spike 1b).
//   2. A schema that holds only annotations (title, description, ...) becomes `{}`, which the generator reads
//      as `unknown`, the exact type of something unconstrained.
//
// The walk classifies every keyword at a schema position. A keyword it doesn't know throws, so a new kind of
// schema can't be rewritten silently.

type Json = unknown;
type Obj = Record<string, Json>;

/** Keywords whose value is an annotation: a title, a description, an id. Never a property name. */
const ANNOTATIONS = new Set(["title", "description", "$comment", "examples", "default", "deprecated", "readOnly", "writeOnly", "$id", "$schema", "id"]);

/** Keywords whose value is one schema. */
const ONE_SCHEMA = new Set(["items", "additionalProperties", "additionalItems", "contains", "propertyNames", "not", "if", "then", "else", "unevaluatedItems", "unevaluatedProperties", "contentSchema"]);
/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = new Set(["allOf", "anyOf", "oneOf"]);
/** Keywords whose value maps names to schemas. The names are property names, never keywords. */
const SCHEMA_MAP = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);
/** Keywords whose value is data, copied as it is: an enum's values, a required list, a title, the `x-strip` marker. */
const DATA = new Set([
  "type", "enum", "const", "required", "dependentRequired", "format", "pattern", "minLength", "maxLength",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems",
  "minProperties", "maxProperties", "title", "description", "$comment", "examples", "default", "deprecated",
  "readOnly", "writeOnly", "$id", "$schema", "$ref", "$anchor", "$dynamicRef", "$dynamicAnchor", "contentEncoding",
  "contentMediaType", "id", "x-strip",
]);

const isObject = (x: Json): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

function fail(path: string, why: string): never {
  throw new Error(`${path}: ${why}`);
}

/** Adapts a schema for the generator. Pure: the input is not changed. */
export function adapt(node: Json, path = "#"): Json {
  if (typeof node === "boolean") return node;
  if (!isObject(node)) fail(path, "a schema must be an object or a boolean");
  // Only the schema's own keys decide whether it is annotation-only. A `properties` map is walked below, so a
  // property named `title` or `description` is a property, not an annotation.
  if (Object.keys(node).every((k) => ANNOTATIONS.has(k))) return {};
  const hasTuple = "prefixItems" in node;
  const out: Obj = {};
  for (const [key, value] of Object.entries(node)) {
    const at = `${path}/${key}`;
    if (key === "prefixItems") {
      if (!Array.isArray(value)) fail(at, "prefixItems must be a list");
      out.items = value.map((s, i) => adapt(s, `${at}/${i}`));
      continue;
    }
    if (key === "items" && hasTuple) {
      // A tuple's extra items: the schema here only allows none, which `maxItems` already says.
      if (value !== false) fail(at, "a tuple with extra items is not handled");
      continue;
    }
    if (key === "items" && Array.isArray(value)) {
      out.items = value.map((s, i) => adapt(s, `${at}/${i}`));
      continue;
    }
    if (ONE_SCHEMA.has(key)) {
      out[key] = adapt(value, at);
      continue;
    }
    if (SCHEMA_LIST.has(key)) {
      if (!Array.isArray(value)) fail(at, `${key} must be a list`);
      out[key] = value.map((s, i) => adapt(s, `${at}/${i}`));
      continue;
    }
    if (SCHEMA_MAP.has(key)) {
      if (!isObject(value)) fail(at, `${key} must be a map`);
      out[key] = Object.fromEntries(Object.entries(value).map(([name, s]) => [name, adapt(s, `${at}/${name}`)]));
      continue;
    }
    if (DATA.has(key)) {
      out[key] = value;
      continue;
    }
    fail(at, `unknown keyword "${key}"`);
  }
  return out;
}
