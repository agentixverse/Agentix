// Pure tool execution & Cap'n Web Phase 1 pure-gather plan runner:
// runs `pure: true` tools (`threads/indicators/` in-process, or any delegated pure runner)
// with topological `$ref` pipelining, `$map` `{ jobs }` batching, and a 256-call cycle cap.
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

const fn = <F>() => z.custom<F>((f) => typeof f === "function");

const IndicatorExports = z.object({
  memory: z.instanceof(WebAssembly.Memory),
  indicators_alloc: fn<(len: number) => number>(),
  indicators_free: fn<(ptr: number, len: number) => void>(),
  indicators_call: fn<(pt: number, lt: number, pi: number, li: number) => bigint | number>(),
});
type IndicatorExports = z.infer<typeof IndicatorExports>;

const IndicatorReply = z.looseObject({
  ok: z.unknown().optional(),
  error: z
    .looseObject({
      kind: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const JobsInput = z.looseObject({
  jobs: z.array(z.unknown()),
});

const JobsOutput = z.looseObject({
  jobs: z.array(z.unknown()),
});

export type PureToolResult =
  | { output: unknown }
  | { error: { kind: string; message: string } };

export const MAX_PURE_CALLS_PER_CYCLE = 256;

export const GatherPlanCallNode = z.strictObject({
  scope: z.string().min(1),
  tool: z.string().min(1),
  input: z.unknown(),
});

export const GatherPlanMapNode = z.strictObject({
  $map: z.strictObject({
    items: z.unknown(),
    scope: z.string().min(1),
    tool: z.string().min(1),
    template: z.unknown(),
  }),
});

export const GatherPlanNode = z.union([GatherPlanCallNode, GatherPlanMapNode]);
export type GatherPlanNode = z.infer<typeof GatherPlanNode>;

export const GatherPlan = z.record(z.string().regex(/^p[0-9]+$/), GatherPlanNode);
export type GatherPlan = z.infer<typeof GatherPlan>;

export type UsesMap = Record<string, { orb?: string; thread?: string; in_test?: string }>;

export type PureInvokeFn = (
  thread: string,
  tool: string,
  input: unknown,
) => Promise<PureToolResult> | PureToolResult;

const RefObj = z.strictObject({ $ref: z.string().min(1) });
const ItemObj = z.strictObject({ $item: z.union([z.literal(true), z.string().min(1)]) });
const RecordObj = z.record(z.string(), z.unknown());

const enc = new TextEncoder();
const dec = new TextDecoder();

let indicatorsInstance: IndicatorExports | null = null;

function loadIndicators(): IndicatorExports {
  if (!indicatorsInstance) {
    const path = new URL("../../../threads/indicators/logic/indicators.wasm", import.meta.url);
    if (!existsSync(path)) {
      throw new Error(`indicators.wasm is missing at ${path}`);
    }
    const mod = new WebAssembly.Module(readFileSync(path));
    indicatorsInstance = IndicatorExports.parse(new WebAssembly.Instance(mod, {}).exports);
  }
  return indicatorsInstance;
}

function writeStr(ex: IndicatorExports, s: string): [number, number] {
  const bytes = enc.encode(s);
  const ptr = ex.indicators_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return [ptr, bytes.length];
}

function readPacked(ex: IndicatorExports, packed: bigint | number): string {
  const v = typeof packed === "bigint" ? packed : BigInt(packed);
  const ptr = Number((v >> 32n) & 0xffffffffn);
  const len = Number(v & 0xffffffffn);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  ex.indicators_free(ptr, len);
  return out;
}

function callIndicatorOne(ex: IndicatorExports, name: string, input: unknown) {
  const [pt, lt] = writeStr(ex, name);
  const [pi, li] = writeStr(ex, JSON.stringify(input ?? {}));
  try {
    return IndicatorReply.parse(JSON.parse(readPacked(ex, ex.indicators_call(pt, lt, pi, li))));
  } finally {
    ex.indicators_free(pt, lt);
    ex.indicators_free(pi, li);
  }
}

/** Runs a `pure: true` tool in-process for replay/runtime. Returns `null` if no pure runner handles `toolKey`. */
export function runPureTool(toolKey: string, input: unknown): PureToolResult | null {
  if (toolKey.startsWith("indicators.")) {
    const name = toolKey.slice("indicators.".length);
    if (!name) return null;
    const ex = loadIndicators();
    const batch = JobsInput.safeParse(input);
    if (batch.success) {
      return {
        output: {
          jobs: batch.data.jobs.map((job) => {
            const res = callIndicatorOne(ex, name, job);
            return res.error ? { error: res.error } : res.ok;
          }),
        },
      };
    }
    const res = callIndicatorOne(ex, name, input);
    if (res.error) {
      return {
        error: {
          kind: res.error.kind ?? "tool",
          message: res.error.message ?? `indicator ${name} failed`,
        },
      };
    }
    return { output: res.ok };
  }
  return null;
}

/** Resolves a `uses` capability handle (`scope`) to its backing thread/orb name. */
export function resolveThreadFromUses(scope: string, uses?: UsesMap): string {
  const entry = uses?.[scope];
  if (entry?.thread) return entry.thread;
  if (entry?.orb) return entry.orb;
  return scope;
}

/** Parse a `$ref` string like `"p0"`, `"p0.value"`, `"p0[0]"`, or `"p0/0/close"` into base node id + path segments. */
function parseRefPath(ref: string): { id: string; segments: string[] } {
  const match = /^(p[0-9]+)(.*)$/.exec(ref);
  if (!match) return { id: ref, segments: [] };
  const id = match[1]!;
  const rest = match[2] ?? "";
  if (!rest) return { id, segments: [] };
  const segments: string[] = [];
  if (rest.startsWith("/")) {
    for (const part of rest.slice(1).split("/")) {
      if (part) segments.push(part.replace(/~1/g, "/").replace(/~0/g, "~"));
    }
  } else {
    for (const seg of rest.matchAll(/\.([^.[\]]+)|\[(\d+)\]/g)) {
      const token = seg[1] ?? seg[2];
      if (token !== undefined) segments.push(token);
    }
  }
  return { id, segments };
}

function readPath(value: unknown, segments: readonly string[]): unknown {
  let cur: unknown = value;
  for (const seg of segments) {
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else {
      const rec = RecordObj.safeParse(cur);
      if (!rec.success || !(seg in rec.data)) return undefined;
      cur = rec.data[seg];
    }
  }
  return cur;
}

function collectRefIds(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectRefIds(item, out);
    return;
  }
  const ref = RefObj.safeParse(value);
  if (ref.success) {
    out.add(parseRefPath(ref.data.$ref).id);
    return;
  }
  const rec = RecordObj.safeParse(value);
  if (!rec.success) return;
  for (const v of Object.values(rec.data)) collectRefIds(v, out);
}

function resolveValue(
  value: unknown,
  results: ReadonlyMap<string, unknown>,
  itemCtx?: { active: boolean; value: unknown },
): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((v) => resolveValue(v, results, itemCtx));
  }
  const ref = RefObj.safeParse(value);
  if (ref.success) {
    const { id, segments } = parseRefPath(ref.data.$ref);
    if (!results.has(id)) {
      throw new Error(`gather plan $ref "${ref.data.$ref}" points to unresolved node "${id}"`);
    }
    return readPath(results.get(id), segments);
  }
  if (itemCtx?.active) {
    const itemRef = ItemObj.safeParse(value);
    if (itemRef.success) {
      if (itemRef.data.$item === true) return itemCtx.value;
      const segs = itemRef.data.$item.split(".").filter(Boolean);
      return readPath(itemCtx.value, segs);
    }
  }
  const rec = RecordObj.safeParse(value);
  if (!rec.success) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec.data)) {
    out[k] = resolveValue(v, results, itemCtx);
  }
  return out;
}

function topologicalOrder(plan: GatherPlan): string[] {
  const keys = Object.keys(plan).sort();
  const keySet = new Set(keys);
  const deps = new Map<string, Set<string>>();

  for (const id of keys) {
    const node = plan[id]!;
    const set = new Set<string>();
    if ("$map" in node) {
      collectRefIds(node.$map.items, set);
      collectRefIds(node.$map.template, set);
    } else {
      collectRefIds(node.input, set);
    }
    for (const dep of set) {
      if (!keySet.has(dep)) {
        throw new Error(`gather plan node "${id}" references unknown node "${dep}"`);
      }
    }
    deps.set(id, set);
  }

  const state = new Map<string, "visiting" | "visited">();
  const order: string[] = [];

  const visit = (id: string) => {
    const cur = state.get(id);
    if (cur === "visited") return;
    if (cur === "visiting") {
      throw new Error(`gather plan contains a $ref cycle involving "${id}"`);
    }
    state.set(id, "visiting");
    for (const dep of deps.get(id) ?? []) visit(dep);
    state.set(id, "visited");
    order.push(id);
  };

  for (const id of keys) visit(id);
  return order;
}

const defaultInvoke: PureInvokeFn = (thread, tool, input) => {
  const res = runPureTool(`${thread}.${tool}`, input);
  if (!res) {
    return { error: { kind: "missing_runner", message: `no pure runner handles ${thread}.${tool}` } };
  }
  return res;
};

/**
 * Executes a Cap'n Web Phase 1 pure-gather DAG plan in topological order:
 * - Resolves `{ "$ref": "pM" }` chains (with optional path/index suffixes)
 * - Batches `$map` nodes into one `{ jobs: [...] }` call per thread
 * - Enforces the 256-pure-call per-cycle safety cap and refuses `$ref` cycles
 */
export async function runGatherPlan(
  plan: GatherPlan,
  invoke: PureInvokeFn = defaultInvoke,
  uses?: UsesMap,
): Promise<Record<string, unknown>> {
  const validated = GatherPlan.parse(plan);
  const order = topologicalOrder(validated);
  const results = new Map<string, unknown>();
  let totalCalls = 0;

  for (const id of order) {
    const node = validated[id]!;
    if ("$map" in node) {
      const { scope, tool, items, template } = node.$map;
      const resolvedItems = resolveValue(items, results);
      if (!Array.isArray(resolvedItems)) {
        results.set(id, {
          error: { kind: "invalid_map_items", message: `$map.items for "${id}" did not resolve to an array` },
        });
        continue;
      }
      totalCalls += resolvedItems.length;
      if (totalCalls > MAX_PURE_CALLS_PER_CYCLE) {
        throw new Error(`gather plan exceeds maximum of ${MAX_PURE_CALLS_PER_CYCLE} pure calls per cycle`);
      }
      if (resolvedItems.length === 0) {
        results.set(id, []);
        continue;
      }
      const jobs = resolvedItems.map((el) => resolveValue(template, results, { active: true, value: el }));
      const thread = resolveThreadFromUses(scope, uses);
      const reply = await invoke(thread, tool, { jobs });
      if ("error" in reply) {
        results.set(id, { error: reply.error });
      } else {
        const batched = JobsOutput.safeParse(reply.output);
        results.set(id, batched.success ? batched.data.jobs : reply.output);
      }
      continue;
    }

    totalCalls += 1;
    if (totalCalls > MAX_PURE_CALLS_PER_CYCLE) {
      throw new Error(`gather plan exceeds maximum of ${MAX_PURE_CALLS_PER_CYCLE} pure calls per cycle`);
    }
    const resolvedInput = resolveValue(node.input, results);
    const thread = resolveThreadFromUses(node.scope, uses);
    const reply = await invoke(thread, node.tool, resolvedInput);
    if ("error" in reply) {
      results.set(id, { error: reply.error });
    } else {
      results.set(id, reply.output);
    }
  }

  return Object.fromEntries(results);
}
