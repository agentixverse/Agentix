// The runtime's schemas: each committed JSON Schema, read as zod, as it is. A closed object refuses a key it doesn't
// name, at the runtime as under ajv: nothing is stripped (6.7e).
import { z } from "zod";
import { convertJsonSchemaToZod } from "zod-from-json-schema";
import { SCHEMA_JSON } from "./schemas";

export type Json = { [key: string]: unknown };

/** The committed JSON Schema of an id: a copy, so a caller can't change the one the runtime holds. The copy is made
 * from runtime/schemas.ts, which build.ts writes from the schema files. */
export function readSchema(id: string): Json {
  const schema = SCHEMA_JSON[id];
  if (schema === undefined) throw new Error(`no committed schema ${id}`);
  return JSON.parse(JSON.stringify(schema)) as Json;
}

/** Converts one schema. */
export function fromJson(schema: Json): z.ZodType {
  return convertJsonSchemaToZod(schema as Parameters<typeof convertJsonSchemaToZod>[0]) as z.ZodType;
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
