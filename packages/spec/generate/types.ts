// Generates the TypeScript type of every committed schema, through the keyword-aware adapter. The schema files
// are never changed; the files in types/ are written from them by build.ts, and a test writes them again in
// memory and compares, so a schema edited without a build fails.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { compile } from "json-schema-to-typescript";
import { adapt } from "./adapt";

export const SCHEMAS_DIR = join(import.meta.dir, "../schemas");
export const TYPES_DIR = join(import.meta.dir, "../types");

/** Every schema id, from its file name: `tool.bars.output` for `tool.bars.output.schema.json`. */
export function schemaIds(): string[] {
  return readdirSync(SCHEMAS_DIR)
    .filter((f) => f.endsWith(".schema.json"))
    .map((f) => f.replace(/\.schema\.json$/, ""))
    .sort();
}

/** The committed text of one schema. */
export const schemaTextOf = (id: string): string => readFileSync(join(SCHEMAS_DIR, `${id}.schema.json`), "utf8");

/** The top-level type's name: `tool.bars.output` becomes `ToolBarsOutput`. */
export const typeNameOf = (id: string): string => id.split(/[.-]/).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");

const banner = (id: string) =>
  `/* Made by packages/spec/build.ts from schemas/${id}.schema.json. Don't edit: run \`bun run build\` there. */`;

/** The generated TypeScript for one schema. Deterministic: the same schema gives the same text. */
export async function typesOf(id: string): Promise<string> {
  const root: Record<string, unknown> = JSON.parse(schemaTextOf(id));
  // A root's title names its type (`AnAmount` for money, `AReport` for a report), and an id names it too
  // (`KillEntrySchemaJson`). The generator's copy names every root by its id instead, so the names don't move
  // when a title is reworded. Nested titles still name the nested types.
  root.title = typeNameOf(id);
  delete root.$id;
  const text = await compile(adapt(root) as Parameters<typeof compile>[0], typeNameOf(id), { bannerComment: banner(id) });
  // The asset list is `readonly` (values.ts). JSON Schema can't say that, so every alias built from it is readonly.
  return text.replace(/= \(string \| (AListOfAssets\d?)\)\[\];/g, "= readonly (string | $1)[];");
}
