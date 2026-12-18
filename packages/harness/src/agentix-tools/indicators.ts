import type { ThreadManifest, ThreadToolSchema } from "./ports";

export interface IndicatorSummary {
  name: string;
  description: string;
  requiredParams: string[];
}

export interface IndicatorParamDetail {
  name: string;
  type: string;
  required: boolean;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  enum?: unknown[];
  description?: string;
}

export interface IndicatorDetail {
  name: string;
  description: string;
  lookbackNote?: string;
  pure: boolean;
  requiredParams: string[];
  params: IndicatorParamDetail[];
  outputSummary: string;
}

export interface IndicatorSearchResult {
  totalIndexed: number;
  query: string;
  returned: number;
  hits: IndicatorSummary[];
}

export interface IndicatorDescribeResult {
  found: IndicatorDetail[];
  notFound: Array<{ name: string; suggestions: string[] }>;
}

interface IndexedEntry {
  name: string;
  nameLower: string;
  description: string;
  descriptionLower: string;
  lookbackNote?: string;
  requiredParams: string[];
  paramNames: string[];
  paramNamesLower: string[];
  searchTokens: Set<string>;
  pure: boolean;
  params: IndicatorParamDetail[];
  outputSummary: string;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

function extractLookbackNote(description: string): string | undefined {
  const idx = description.indexOf("Lookback");
  if (idx === -1) return undefined;
  return description.slice(idx).trim();
}

function summarizeOutput(output: Record<string, unknown> | undefined): string {
  if (!output) return "unknown";
  if (output.type === "array") {
    const items = output.items as Record<string, unknown> | undefined;
    if (items?.type === "number") return "number[] (index 0 = most recent bar)";
    if (items?.type === "integer") return "integer[] (index 0 = most recent bar)";
    if (items?.type === "object" && items.properties && typeof items.properties === "object") {
      const keys = Object.keys(items.properties as Record<string, unknown>);
      return `Array<{ ${keys.join(", ")} }> (index 0 = most recent bar)`;
    }
    return "array";
  }
  if (output.type === "object" && output.properties && typeof output.properties === "object") {
    const keys = Object.keys(output.properties as Record<string, unknown>);
    return `{ ${keys.join(", ")} }`;
  }
  return typeof output.type === "string" ? output.type : "unknown";
}

function extractParams(input: Record<string, unknown> | undefined): {
  requiredParams: string[];
  params: IndicatorParamDetail[];
} {
  if (!input) return { requiredParams: [], params: [] };
  const requiredSet = new Set<string>(
    Array.isArray(input.required)
      ? input.required.filter((r): r is string => typeof r === "string")
      : [],
  );
  const props =
    input.properties && typeof input.properties === "object" && !Array.isArray(input.properties)
      ? (input.properties as Record<string, Record<string, unknown>>)
      : {};

  const params: IndicatorParamDetail[] = [];
  for (const [name, prop] of Object.entries(props)) {
    const typeStr =
      prop.type === "array" && prop.items && typeof (prop.items as Record<string, unknown>).type === "string"
        ? `${String((prop.items as Record<string, unknown>).type)}[]`
        : typeof prop.type === "string"
          ? prop.type
          : "unknown";
    params.push({
      name,
      type: typeStr,
      required: requiredSet.has(name),
      ...(prop.default !== undefined ? { default: prop.default } : {}),
      ...(typeof prop.minimum === "number" ? { minimum: prop.minimum } : {}),
      ...(typeof prop.maximum === "number" ? { maximum: prop.maximum } : {}),
      ...(typeof prop.exclusiveMinimum === "number" ? { exclusiveMinimum: prop.exclusiveMinimum } : {}),
      ...(typeof prop.exclusiveMaximum === "number" ? { exclusiveMaximum: prop.exclusiveMaximum } : {}),
      ...(Array.isArray(prop.enum) ? { enum: prop.enum } : {}),
      ...(typeof prop.description === "string" ? { description: prop.description } : {}),
    });
  }

  return {
    requiredParams: [...requiredSet],
    params,
  };
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n]!;
}

/**
 * Lightweight, deterministic in-memory search index over `threads/indicators/agx.json`.
 * Built once and reused across calls so the 277 KB manifest is never reparsed or dumped.
 */
export class IndicatorIndex {
  private readonly entries: IndexedEntry[];
  private readonly byName: Map<string, IndexedEntry>;

  constructor(manifest: ThreadManifest) {
    const tools: Record<string, ThreadToolSchema> = manifest.tools ?? {};
    const list: IndexedEntry[] = [];
    const byName = new Map<string, IndexedEntry>();

    for (const [name, schema] of Object.entries(tools)) {
      const input = schema.input;
      const description =
        typeof input?.description === "string"
          ? input.description
          : typeof schema.description === "string"
            ? schema.description
            : "";
      const { requiredParams, params } = extractParams(input);
      const paramNames = params.map((p) => p.name);
      const tokenSet = new Set<string>([
        ...tokenize(name),
        ...tokenize(description),
        ...paramNames.flatMap((p) => tokenize(p)),
      ]);

      const entry: IndexedEntry = {
        name,
        nameLower: name.toLowerCase(),
        description,
        descriptionLower: description.toLowerCase(),
        lookbackNote: extractLookbackNote(description),
        requiredParams,
        paramNames,
        paramNamesLower: paramNames.map((p) => p.toLowerCase()),
        searchTokens: tokenSet,
        pure: Boolean(schema.pure),
        params,
        outputSummary: summarizeOutput(schema.output),
      };
      list.push(entry);
      byName.set(entry.nameLower, entry);
    }

    list.sort((a, b) => a.name.localeCompare(b.name));
    this.entries = list;
    this.byName = byName;
  }

  get count(): number {
    return this.entries.length;
  }

  search(query: string, limit = 10): IndicatorSearchResult {
    const clampedLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    const qNorm = query.trim().toLowerCase();
    const tokens = tokenize(qNorm);

    if (tokens.length === 0) {
      const hits = this.entries.slice(0, clampedLimit).map((e) => ({
        name: e.name,
        description: e.description,
        requiredParams: e.requiredParams,
      }));
      return {
        totalIndexed: this.entries.length,
        query,
        returned: hits.length,
        hits,
      };
    }

    const scored: Array<{ entry: IndexedEntry; score: number }> = [];
    for (const entry of this.entries) {
      let score = 0;
      if (entry.nameLower === qNorm) {
        score += 120;
      } else if (entry.nameLower.startsWith(qNorm)) {
        score += 70;
      } else if (entry.nameLower.includes(qNorm)) {
        score += 45;
      }

      if (entry.descriptionLower.includes(qNorm)) {
        score += 40;
      }

      for (const tok of tokens) {
        if (entry.nameLower === tok) {
          score += 50;
        } else if (entry.nameLower.includes(tok)) {
          score += 22;
        }
        if (entry.searchTokens.has(tok)) {
          score += 15;
        } else if (entry.descriptionLower.includes(tok)) {
          score += 10;
        }
        if (entry.paramNamesLower.some((p) => p.includes(tok))) {
          score += 6;
        }
      }

      if (score > 0) {
        scored.push({ entry, score });
      }
    }

    scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));

    const hits = scored.slice(0, clampedLimit).map(({ entry }) => ({
      name: entry.name,
      description: entry.description,
      requiredParams: entry.requiredParams,
    }));

    return {
      totalIndexed: this.entries.length,
      query,
      returned: hits.length,
      hits,
    };
  }

  describe(names: readonly string[]): IndicatorDescribeResult {
    const capped = names.slice(0, 5);
    const found: IndicatorDetail[] = [];
    const notFound: Array<{ name: string; suggestions: string[] }> = [];

    for (const rawName of capped) {
      const key = rawName.trim().toLowerCase();
      const entry = this.byName.get(key);
      if (entry) {
        found.push({
          name: entry.name,
          description: entry.description,
          ...(entry.lookbackNote ? { lookbackNote: entry.lookbackNote } : {}),
          pure: entry.pure,
          requiredParams: entry.requiredParams,
          params: entry.params,
          outputSummary: entry.outputSummary,
        });
      } else {
        const searchHits = this.search(key, 3).hits.map((h) => h.name);
        let suggestions = searchHits;
        if (suggestions.length < 3) {
          const byDist = this.entries
            .map((e) => ({ name: e.name, dist: levenshtein(key, e.nameLower) }))
            .sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name))
            .slice(0, 3)
            .map((x) => x.name);
          suggestions = [...new Set([...suggestions, ...byDist])].slice(0, 3);
        }
        notFound.push({ name: rawName, suggestions });
      }
    }

    return { found, notFound };
  }
}

export function createIndicatorIndex(manifest: ThreadManifest): IndicatorIndex {
  return new IndicatorIndex(manifest);
}
