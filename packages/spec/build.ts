/**
 * Makes everything that comes from a shape: its JSON Schema file, and the fields the docs show.
 *
 *   bun run build     writes them
 *   bun test          fails if a written file no longer matches its shape
 *
 * Spec: docs/reference/conventions.mdx, rules 5 and 6
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { SHAPES } from "./shapes";

export const SCHEMAS = join(import.meta.dir, "schemas");
export const SNIPPETS = join(import.meta.dir, "../../docs/snippets/schema");

type Json = { [k: string]: any };

/** The JSON Schema for a shape, as committed. */
export function schemaOf(id: string): string {
  const s = z.toJSONSchema(SHAPES[id]!, { target: "draft-2020-12" }) as Json;
  const out = { $schema: s.$schema, $id: `${id}.schema.json`, ...s };
  delete out.id;
  return JSON.stringify(out, null, 2) + "\n";
}

const esc = (t: string) => t.replace(/[{}<>]/g, (c) => `&#${c.charCodeAt(0)};`);

function typeOf(s: Json): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(" | ");
  if (s.type === "array") return `${typeOf(s.items ?? {})}[]`;
  if (s.type === "integer") return "integer";
  return s.type ?? "object";
}

/** One `<ResponseField>` per field, nested fields folded in `<Expandable>`. */
function fields(s: Json, depth: number): string {
  const pad = "  ".repeat(depth);
  const props: Json = s.properties ?? {};
  const required: string[] = s.required ?? [];
  return Object.entries(props)
    .map(([name, f]) => {
      const req = required.includes(name) ? " required" : "";
      const desc = f.description ? esc(f.description) : "";
      const inner = f.type === "object" && f.properties
        ? `\n${pad}  <Expandable title="fields">\n${fields(f, depth + 2)}\n${pad}  </Expandable>`
        : "";
      return `${pad}<ResponseField name="${name}" type={${JSON.stringify(typeOf(f))}}${req}>\n${pad}  ${desc}${inner}\n${pad}</ResponseField>`;
    })
    .join("\n");
}

/** The docs snippet: the fields of every variant of a shape's one property. */
export function snippetOf(id: string): string {
  const s = JSON.parse(schemaOf(id)) as Json;
  const [key, inner] = Object.entries(s.properties as Json)[0]!;
  const variants: Json[] = inner.anyOf ?? inner.oneOf ?? [inner];
  const head = `{/* Made by packages/spec/build.ts from the shape "${id}". Don't edit: run \`bun run build\` there. */}\n\n`;
  const body = variants
    .map((v) => `<Accordion title="${esc(v.title ?? key)}">\n${fields(v, 1)}\n</Accordion>`)
    .join("\n");
  return `${head}<AccordionGroup>\n${body}\n</AccordionGroup>\n`;
}

/** The fields of one variant, by its title made into a file name, such as "market-by-quantity". */
export function variantsOf(id: string): Record<string, string> {
  const s = JSON.parse(schemaOf(id)) as Json;
  const inner = Object.values(s.properties as Json)[0] as Json;
  const out: Record<string, string> = {};
  for (const v of (inner.anyOf ?? inner.oneOf ?? []) as Json[]) {
    const slug = String(v.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    out[slug] = `{/* Made by packages/spec/build.ts from the shape "${id}", ${v.title}. Don't edit: run \`bun run build\` there. */}\n\n${fields(v, 0)}\n`;
  }
  return out;
}

/** Whether the docs' field snippets can be made from a shape today: one property wrapping its variants,
 * as the spot order is. Field snippets for every other shape are build plan 6.1c's. */
function hasSnippets(id: string): boolean {
  const s = JSON.parse(schemaOf(id)) as Json;
  const props = Object.values((s.properties ?? {}) as Json) as Json[];
  return props.length === 1 && Array.isArray(props[0]!.anyOf ?? props[0]!.oneOf);
}

export const snippetFiles = (id: string): Record<string, string> => !hasSnippets(id) ? {} : ({
  [`${id}.mdx`]: snippetOf(id),
  ...Object.fromEntries(Object.entries(variantsOf(id)).map(([slug, text]) => [`${id}/${slug}.mdx`, text])),
});

if (import.meta.main) {
  mkdirSync(SNIPPETS, { recursive: true });
  for (const id of Object.keys(SHAPES)) {
    writeFileSync(join(SCHEMAS, `${id}.schema.json`), schemaOf(id));
    for (const [file, text] of Object.entries(snippetFiles(id))) {
      mkdirSync(join(SNIPPETS, file, ".."), { recursive: true });
      writeFileSync(join(SNIPPETS, file), text);
    }
    console.log(`${id}: schema and fields written`);
  }
}
