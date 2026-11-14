// Writes runtime/schemas.ts: every committed schema as one object. The runtime reads its schemas from that module,
// not from the disk, because it is bundled for the browser (the host's sandbox), where there is no file system and
// no build tool. This file is build-side: it reads the disk, so nothing the runtime imports may import it.
import { schemaIds, schemaTextOf } from "./types";

/** The text of runtime/schemas.ts. Deterministic: the same schema files give the same text, in id order. */
export function schemaJsonModule(): string {
  const all: Record<string, unknown> = {};
  for (const id of schemaIds()) all[id] = JSON.parse(schemaTextOf(id));
  return [
    "/* Made by packages/spec/build.ts from schemas/*.schema.json. Don't edit: run `bun run build` there. */",
    "// Every committed schema, as one object. The runtime reads them from here, so it runs wherever it is bundled,",
    "// the host's browser sandbox among them.",
    `export const SCHEMA_JSON: Readonly<Record<string, Record<string, unknown>>> = ${JSON.stringify(all, null, 2)};`,
    "",
  ].join("\n");
}
