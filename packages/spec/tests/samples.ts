// Samples for the tests that hold the runtime to the schemas: the doc examples and case fixtures that name each
// schema, one instance per branch of every anyOf, the schema's own minimal and full instances, and bounded
// negatives of all of them (a field removed, replaced, or added; a list shortened or repeated).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "../runtime/load";

export type Sample = { source: string; value: unknown };

const DOCS = join(import.meta.dir, "../../../docs");
const CASES = join(import.meta.dir, "../cases");

/** Each doc example, by the schema its schema marker names (the marker written as a schema comment in the page). Snippets are generated, so they are skipped. */
export function docExamples(): Map<string, Sample[]> {
  const out = new Map<string, Sample[]>();
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return e.name === "snippets" ? [] : walk(p);
      return e.name.endsWith(".mdx") ? [p] : [];
    });
  for (const file of walk(DOCS)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/^\{\/\* schema: (\S+?)(?:, built in [^*]+)? \*\/\}\n```json[^\n]*\n([\s\S]*?)^```/gm)) {
      const id = m[1]!.replace(/\.json$/, "");
      const line = text.slice(0, m.index).split("\n").length;
      out.set(id, [...(out.get(id) ?? []), { source: `doc ${file.slice(DOCS.length - 4)}:${line}`, value: JSON.parse(m[2]!) }]);
    }
  }
  return out;
}

/** Each case fixture: every object under `strategy` is a strategy, and a spot file's `order` is a spot order. */
export function caseSamples(): Map<string, Sample[]> {
  const out = new Map<string, Sample[]>();
  const add = (id: string, s: Sample) => out.set(id, [...(out.get(id) ?? []), s]);
  for (const file of readdirSync(CASES).filter((f) => f.endsWith(".json")).sort()) {
    const visit = (node: unknown, label: string): void => {
      if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${label}[${i}]`));
      if (node === null || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "strategy" && typeof v === "object" && v !== null) add("strategy", { source: `case ${file} ${label}.strategy`, value: v });
        if (k === "order" && file === "spot-order.json" && typeof v === "object" && v !== null) add("spot.order", { source: `case ${file} ${label}.order`, value: v });
        visit(v, `${label}.${k}`);
      }
    };
    visit(JSON.parse(readFileSync(join(CASES, file), "utf8")), file);
  }
  return out;
}

const CANDIDATES = ["1", "1.5", "binance:SOL", "binance:USDT", "2030-01-01", "call", "buy", "x"];

/** A string the schema accepts, when one of a few common values does: a number, an asset, a date, a word. */
function stringOf(o: Json): string {
  const minLength = Math.max(1, Number(o.minLength ?? 0));
  const pattern = typeof o.pattern === "string" ? new RegExp(o.pattern) : undefined;
  const fits = (s: string) => s.length >= minLength && (!pattern || pattern.test(s));
  return CANDIDATES.find(fits) ?? "x".repeat(minLength);
}

/** A value the schema describes: `min` has only the required fields, `full` every field. Refs resolve in `root`. */
export function instanceOf(node: unknown, root: Json, mode: "min" | "full"): unknown {
  const resolve = (ref: string): unknown => ref.replace(/^#\//, "").split("/").reduce<unknown>((n, k) => (n as Json | undefined)?.[k], root);
  const build = (s: unknown, depth: number): unknown => {
    if (depth > 8 || s === undefined) return null;
    if (s === true) return {};
    if (s === false || typeof s !== "object" || s === null) return null;
    const o = s as Json;
    if (typeof o.$ref === "string") return build(resolve(o.$ref), depth + 1);
    if ("const" in o) return o.const;
    if (Array.isArray(o.enum) && o.enum.length) return o.enum[0];
    for (const k of ["anyOf", "oneOf"]) if (Array.isArray(o[k]) && (o[k] as unknown[]).length) return build((o[k] as unknown[])[0], depth + 1);
    if (Array.isArray(o.allOf)) return Object.assign({}, ...(o.allOf as unknown[]).map((p) => build(p, depth + 1)).filter((v): v is Json => !!v && typeof v === "object" && !Array.isArray(v)));
    if (Array.isArray(o.prefixItems)) return (o.prefixItems as unknown[]).map((p) => build(p, depth + 1));
    const type = Array.isArray(o.type) ? o.type[0] : o.type;
    if (type === "string" || (!type && o.minLength !== undefined)) return stringOf(o);
    if (type === "integer" || type === "number") return Math.max(1, Number(o.minimum ?? 1));
    if (type === "boolean") return true;
    if (type === "null") return null;
    if (type === "array") return Array.from({ length: Number(o.minItems ?? 0) }, () => build(o.items ?? {}, depth + 1));
    if (type === "object" || o.properties) {
      const required = new Set<string>((o.required as string[] | undefined) ?? []);
      const out: Json = {};
      for (const [k, v] of Object.entries((o.properties as Json | undefined) ?? {})) if (mode === "full" || required.has(k)) out[k] = build(v, depth + 1);
      return out;
    }
    return {};
  };
  return build(node, 0);
}

/** One sample per alternative of every anyOf and oneOf in the schema, each built from that alternative alone. */
export function branchSamples(root: Json): Sample[] {
  const out: Sample[] = [];
  const visit = (node: unknown, at: string): void => {
    if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${at}[${i}]`));
    if (node === null || typeof node !== "object") return;
    const o = node as Json;
    for (const key of ["anyOf", "oneOf"]) {
      const alternatives = o[key];
      if (Array.isArray(alternatives)) alternatives.forEach((alt, i) => out.push({ source: `${at}/${key}/${i}`, value: instanceOf(alt, root, "full") }));
    }
    for (const [k, v] of Object.entries(o)) visit(v, `${at}/${k}`);
  };
  visit(root, "#");
  return out;
}

const REPLACEMENTS: (() => unknown)[] = [() => null, () => 0, () => -1, () => 1.5, () => "x", () => "", () => true, () => [], () => ({})];

/** Every bounded negative of a value: one change at a time, to `depth` levels. */
export function* mutate(value: unknown, depth: number, path: string): Generator<{ value: unknown; path: string }> {
  if (depth <= 0 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length) {
      yield { value: value.slice(0, -1), path: `${path}: last item removed` };
      yield { value: [null, ...value.slice(1)], path: `${path}: first item null` };
      yield { value: [...value, value[0]], path: `${path}: first item repeated` };
    }
    for (let i = 0; i < value.length; i++) {
      for (const m of mutate(value[i], depth - 1, `${path}[${i}]`)) {
        const copy = [...value];
        copy[i] = m.value;
        yield { value: copy, path: m.path };
      }
    }
    return;
  }
  const obj = value as Json;
  yield { value: { ...obj, zz_unknown_key: 1 }, path: `${path}: unknown key added` };
  for (const key of Object.keys(obj)) {
    const without = { ...obj };
    delete without[key];
    yield { value: without, path: `${path}.${key}: removed` };
    for (const r of REPLACEMENTS) yield { value: { ...obj, [key]: r() }, path: `${path}.${key}: set to ${JSON.stringify(r())}` };
    for (const m of mutate(obj[key], depth - 1, `${path}.${key}`)) yield { value: { ...obj, [key]: m.value }, path: m.path };
  }
}

/** The values every schema is held to, whatever it says. */
export const SYNTHETIC: Sample[] = [{}, [], null, 0, "x", true].map((value, i) => ({ source: `synthetic ${i}`, value }));
