// The runtime's schemas: each committed JSON Schema, read as zod. The converter reads the JSON as it is, with one
// adjustment the JSON can't carry, made here and nowhere else: an `x-strip` object is opened for the converter,
// then made to strip its unknown keys, as zod's `z.object` did before the schemas were JSON. Its JSON stays closed
// (`additionalProperties: false`), for ajv and the composer, as zod wrote it.
import { z } from "zod";
import { convertJsonSchemaToZod } from "zod-from-json-schema";
import { SCHEMA_JSON } from "./schemas";
import { cloneWith, defOf, mapZod, type Def } from "./zod-tree";

export type Json = { [key: string]: unknown };

/** The committed JSON Schema of an id: a copy, so a caller can't change the one the runtime holds. The copy is made
 * from runtime/schemas.ts, which build.ts writes from the schema files. */
export function readSchema(id: string): Json {
  const schema = SCHEMA_JSON[id];
  if (schema === undefined) throw new Error(`no committed schema ${id}`);
  return JSON.parse(JSON.stringify(schema)) as Json;
}

/** The schema as the converter reads it: each `x-strip` object open to unknown keys, and the marker removed. */
export function runtimeView(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(runtimeView);
  if (node === null || typeof node !== "object") return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node as Json)) {
    if (key === "x-strip") continue;
    out[key] = runtimeView(value);
  }
  if ((node as Json)["x-strip"] === true && out.additionalProperties === false) out.additionalProperties = true;
  return out;
}

/** The converter's own catch-all for an open object: `unknown` when the JSON left additionalProperties out or set it
 * to `true` (what an `x-strip` object becomes), `any` when it said `{}` (what `z.looseObject` writes). Only the first
 * strips. */
const catchallType = (def: Def): string | undefined =>
  (def.catchall as { _zod?: { def?: { type?: string } } } | undefined)?._zod?.def?.type;

/** The runtime's rule for an object: one the converter left open to unknown keys (an `x-strip` object) strips them. */
function rules(node: z.ZodType): z.ZodType {
  const def = defOf(node);
  if (def.type !== "object" || catchallType(def) !== "unknown") return node;
  return cloneWith(node, { catchall: undefined });
}

/** Converts one schema, then gives it the runtime's rules. */
export function fromJson(schema: Json): z.ZodType {
  const converted = convertJsonSchemaToZod(runtimeView(schema) as Parameters<typeof convertJsonSchemaToZod>[0]) as z.ZodType;
  return mapZod(converted, (node) => rules(node));
}

const loaded = new Map<string, z.ZodType>();

/** The zod schema of a committed schema id, converted once. */
export function load(id: string): z.ZodType {
  const known = loaded.get(id);
  if (known) return known;
  const schema = fromJson(readSchema(id));
  loaded.set(id, schema);
  return schema;
}

/** A named definition inside a schema's `$defs`, with the same definitions in reach. */
export function loadDef(id: string, name: string): z.ZodType {
  const root = readSchema(id);
  const defs = root.$defs as Record<string, Json>;
  return fromJson({ $defs: defs, ...defs[name] });
}
