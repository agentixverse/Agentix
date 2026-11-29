/**
 * Makes everything that comes from a schema: its TypeScript type, in types/, the fields the docs show, and the
 * runtime's copy of the schemas, in runtime/schemas.ts.
 *
 *   bun run build     writes them
 *   bun test          fails if a written file no longer matches its schema
 *
 * The schemas in schemas/ are the source. Spec: docs/reference/conventions.mdx, rules 5 and 6
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCHEMAS_DIR, TYPES_DIR, schemaIds, schemaTextOf, typesOf } from "./generate/types";
import { schemaJsonModule } from "./generate/schema-json";

export { SCHEMAS_DIR as SCHEMAS, TYPES_DIR as TYPES, schemaIds, typesOf };
export const SNIPPETS = join(import.meta.dir, "../../docs/snippets/schema");
/** The runtime's copy of every schema, as one module the browser bundle can read. */
export const RUNTIME_SCHEMAS = join(import.meta.dir, "runtime/schemas.ts");

type Json = { [k: string]: any };

/** The JSON Schema for a shape, as committed. */
export function schemaOf(id: string): string {
  return schemaTextOf(id);
}

const esc = (t: string) => t.replace(/[{}<>]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A `$ref` into the schema's own `$defs`, followed. */
let DEFS: Json = {};
const deref = (s: Json): Json => (s?.$ref ? deref(DEFS[String(s.$ref).replace("#/$defs/", "")] ?? {}) : s ?? {});

function typeOf(raw: Json): string {
  // A named shape is shown by its name, which also stops a shape that holds itself, such as a list of assets.
  if (raw?.$ref) return String(raw.$ref).replace("#/$defs/", "");
  const s = raw ?? {};
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(" | ");
  if (s.anyOf ?? s.oneOf) return [...new Set(((s.anyOf ?? s.oneOf) as Json[]).map(typeOf))].join(" | ");
  if (s.type === "array" && s.prefixItems) return `[${(s.prefixItems as Json[]).map(typeOf).join(", ")}]`;
  if (s.type === "array") { const t = typeOf(s.items ?? {}); return t.includes(" | ") ? `(${t})[]` : `${t}[]`; }
  if (!s.type && !s.properties && !s.const && !s.enum) return "any";
  if (s.type === "integer") return "integer";
  if (Array.isArray(s.type)) return s.type.join(" | ");
  return s.type ?? "object";
}

/** One `<ResponseField>` per field, nested fields folded in `<Expandable>`. */
function fields(raw: Json, depth: number): string {
  const s = deref(raw);
  const pad = "  ".repeat(depth);
  const props: Json = s.properties ?? {};
  const required: string[] = s.required ?? [];
  return Object.entries(props)
    .map(([name, f0]) => {
      const f = deref(f0);
      const req = required.includes(name) ? " required" : "";
      const desc = (f0.description ?? f.description) ? esc(f0.description ?? f.description) : "";
      const inner = f.type === "object" && f.properties
        ? `\n${pad}  <Expandable title="fields">\n${fields(f, depth + 2)}\n${pad}  </Expandable>`
        : "";
      const description = desc ? `\n${pad}  ${desc}` : "";
      return `${pad}<ResponseField name="${name}" type={${JSON.stringify(typeOf(f0))}}${req}>${description}${inner}\n${pad}</ResponseField>`;
    })
    .join("\n");
}

/** The docs snippet: the fields of every variant of a shape's one property. */
export function snippetOf(id: string): string {
  const s = JSON.parse(schemaOf(id)) as Json;
  DEFS = s.$defs ?? {};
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
  DEFS = s.$defs ?? {};
  const inner = Object.values(s.properties as Json)[0] as Json;
  const out: Record<string, string> = {};
  for (const v of (inner.anyOf ?? inner.oneOf ?? []) as Json[]) {
    const slug = String(v.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    out[slug] = `{/* Made by packages/spec/build.ts from the shape "${id}", ${v.title}. Don't edit: run \`bun run build\` there. */}\n\n${fields(v, 0)}\n`;
  }
  return out;
}

/** Whether a shape is one property wrapping its variants, as the spot order is: its snippet is one
 * accordion per variant, and one file per variant beside it. */
function wrapsVariants(id: string): boolean {
  const s = JSON.parse(schemaOf(id)) as Json;
  const props = Object.values((s.properties ?? {}) as Json) as Json[];
  return props.length === 1 && Array.isArray(props[0]!.anyOf ?? props[0]!.oneOf);
}

/** The fields of any other shape: its properties, or one accordion per variant of a union. */
export function fieldsOf(id: string): string {
  const s = JSON.parse(schemaOf(id)) as Json;
  DEFS = s.$defs ?? {};
  const head = `{/* Made by packages/spec/build.ts from the shape "${id}". Don't edit: run \`bun run build\` there. */}\n\n`;
  const top = deref(s);
  const variants: Json[] | undefined = top.anyOf ?? top.oneOf;
  if (variants) {
    const body = variants.map((v, i) => `<Accordion title="${esc(deref(v).title ?? `variant ${i + 1}`)}">\n${fields(v, 1)}\n</Accordion>`).join("\n");
    return `${head}<AccordionGroup>\n${body}\n</AccordionGroup>\n`;
  }
  if (top.type === "array") {
    const item = deref(top.items ?? {});
    if (item.properties) return `${head}A list, each item:\n\n${fields(item, 0)}\n`;
    return `${head}<ResponseField name="${esc(top.title ?? id)}" type={${JSON.stringify(typeOf(top))}}>\n  ${esc(top.description ?? "")}\n</ResponseField>\n`;
  }
  const body = fields(top, 0);
  return body ? `${head}${body}\n` : `${head.trimEnd()}\n`;
}

const slugOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A top-level union's variants, one file each, so a page can show only its own, as the logic page does. */
function unionParts(id: string): Record<string, string> {
  const s = JSON.parse(schemaOf(id)) as Json;
  DEFS = s.$defs ?? {};
  const variants: Json[] | undefined = deref(s).anyOf ?? deref(s).oneOf;
  if (!variants) return {};
  const out: Record<string, string> = {};
  for (const v of variants) {
    const title = deref(v).title;
    if (!title) continue;
    out[`${id}/${slugOf(title)}.mdx`] = `{/* Made by packages/spec/build.ts from the shape "${id}", ${title}. Don't edit: run \`bun run build\` there. */}\n\n${fields(v, 0)}\n`;
  }
  return out;
}

/** Shapes whose properties each have a page of their own, such as each capability: one file per property. */
const SPLIT = new Set(["capabilities"]);
function propertyParts(id: string): Record<string, string> {
  if (!SPLIT.has(id)) return {};
  const s = JSON.parse(schemaOf(id)) as Json;
  DEFS = s.$defs ?? {};
  const out: Record<string, string> = {};
  for (const [name, f] of Object.entries((deref(s).properties ?? {}) as Json)) {
    const one = { type: "object", properties: { [name]: f } };
    out[`${id}/${slugOf(name)}.mdx`] = `{/* Made by packages/spec/build.ts from the shape "${id}", ${name}. Don't edit: run \`bun run build\` there. */}\n\n${fields(one, 0)}\n`;
  }
  return out;
}

export const snippetFiles = (id: string): Record<string, string> =>
  wrapsVariants(id)
    ? { [`${id}.mdx`]: snippetOf(id), ...Object.fromEntries(Object.entries(variantsOf(id)).map(([slug, text]) => [`${id}/${slug}.mdx`, text])) }
    : { [`${id}.mdx`]: fieldsOf(id), ...unionParts(id), ...propertyParts(id) };

export const RUNTIME_POLICY = join(import.meta.dir, "runtime/policy.ts");

/** The policy schemas as zods, for the door to validate the policies it reads (build plan 8.1b). The schema file is the source; this is its one generated copy. */
export function policyModule(): string {
  const defs = (JSON.parse(schemaOf("policy")) as Json).$defs;
  return `/* Made by packages/spec/build.ts from schemas/policy.schema.json. Don't edit: run \`bun run build\` there. */\nimport { convertJsonSchemaToZod } from "zod-from-json-schema";\nimport { typed } from "./typed";\nimport type { OrbPolicy as OrbPolicyS, SectorPolicy as SectorPolicyS, TradespacePolicy as TradespacePolicyS } from "../types/policy";\n\nconst defs: Record<string, unknown> = ${JSON.stringify(defs)};\n\nexport const SectorPolicy = typed<SectorPolicyS>(convertJsonSchemaToZod({ ...(defs.sector_policy as Record<string, unknown>), $defs: defs } as never));\nexport const OrbPolicy = typed<OrbPolicyS>(convertJsonSchemaToZod({ ...(defs.orb_policy as Record<string, unknown>), $defs: defs } as never));\nexport const TradespacePolicy = typed<TradespacePolicyS>(convertJsonSchemaToZod({ ...(defs.tradespace_policy as Record<string, unknown>), $defs: defs } as never));\n\nexport type SectorPolicyT = SectorPolicyS;\nexport type OrbPolicyT = OrbPolicyS;\nexport type TradespacePolicyT = TradespacePolicyS;\n`;
}

async function main(): Promise<void> {
  mkdirSync(TYPES_DIR, { recursive: true });
  mkdirSync(SNIPPETS, { recursive: true });
  const ids = schemaIds();
  const journalIds = ids.filter((id) => id.startsWith("journal.") && id !== "journal.head");
  const roomJournal = JSON.parse(schemaOf("room.journal")) as Json;
  const ownType = (roomJournal.anyOf as Json[]).filter((b) => b?.title === "a thread's own type");
  const defs: Json = { ...(roomJournal.$defs ?? {}) };
  const inlined = journalIds.map((id) => {
    const s = JSON.parse(schemaOf(id)) as Json;
    if (s.$defs) Object.assign(defs, s.$defs);
    const { $schema: _s, $id: _i, $defs: _d, ...rest } = s;
    return rest;
  });
  roomJournal.anyOf = [...inlined, ...ownType];
  if (Object.keys(defs).length > 0) roomJournal.$defs = defs;
  writeFileSync(join(SCHEMAS_DIR, "room.journal.schema.json"), JSON.stringify(roomJournal, null, 2) + "\n");
  for (const id of ids) {
    writeFileSync(join(TYPES_DIR, `${id}.ts`), await typesOf(id));
    for (const [file, text] of Object.entries(snippetFiles(id))) {
      mkdirSync(join(SNIPPETS, file, ".."), { recursive: true });
      writeFileSync(join(SNIPPETS, file), text);
    }
  }
  writeFileSync(RUNTIME_SCHEMAS, schemaJsonModule());
  writeFileSync(RUNTIME_POLICY, policyModule());
  console.log(`${ids.length} schemas: types, fields and runtime/schemas.ts written`);
}

if (import.meta.main) await main();
