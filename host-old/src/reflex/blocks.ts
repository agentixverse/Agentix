import { readFileSync } from "node:fs";
import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";
import type { Sandboxes } from "../sandbox/sandboxes";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { MCP_VERSION } from "../threads/mcp";
import { Manifest } from "../threads/manifest";
import { storeFiles } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import type { Bar } from "./bars";
import type { LiveInputs } from "./needs";

// A block is an expression (docs/concepts/strategies.mdx#a-block): data, handed to the one reflex.
// The reflex is cel_wasm, in its own workerd sandbox: no network, no bindings, nothing of the host.
export const BlockKind = z.enum(["probe", "condition", "auto_exit"]);
export const BlockInput = z.strictObject({
  kind: BlockKind,
  name: z.string().trim().min(1).max(100),
  code: z.string().min(1).max(20_000),
});
/** One thing a block reads beyond its own bars, read from it by the checker. */
export const Read = z.object({ kind: z.enum(["bars", "data", "quote"]), interval: z.string().optional(), reach: z.number().optional(), role: z.string().optional(), field: z.string().optional() });
export type Read = z.infer<typeof Read>;
/** A block as saved, with what the checks read from it. */
export const StoredBlock = z.object({ kind: BlockKind, name: z.string(), code: z.string(), hash: z.string(), warm_up: z.number(), reads: z.array(Read).optional() });
export type Block = z.infer<typeof StoredBlock>;
/** Named numbers a strategy states: they go into its blocks before they are checked. */
export type Values = Record<string, number>;
export type Outcome = { outcome: "fired" | "quiet" | "unknown"; reason?: string; value?: number };

/** What to send when a probe fires and its conditions pass. A stop and a target are expressions that give prices. */
// What a strategy opens is its deployment's trade, so an entry says only when and with what levels.
// Entries stored before build plan M2b carry a `side`, which is read past.
export const EntryInput = z.strictObject({ stop: z.string().min(1).max(20_000).optional(), target: z.string().min(1).max(20_000).optional() });
export const StoredEntry = z.object({ stop: z.string().optional(), target: z.string().optional(), warm_up: z.number().optional(), reads: z.array(Read).optional() });
export type Entry = z.infer<typeof StoredEntry>;
export const DEFAULT_ENTRY: Entry = {};

type CelKind = z.infer<typeof BlockKind> | "threshold" | "stop" | "target";
const Report = z.object({ ok: z.boolean(), errors: z.array(z.string()).optional(), warm_up: z.number(), trade: z.boolean().optional(), reads: z.array(Read).optional() });
const Answer = z.object({ value: z.union([z.boolean(), z.number()]).optional(), unknown: z.string().optional() });

const WASM = new URL("../../../packages/tradespace/src/strategy/reflex/cel_wasm/dist/", import.meta.url);

// S2: the worker lists the module among its own, and starts it on first use.
const worker = (more: { head: string; methods: string }) => `import "./wasm_exec.js";
import cel from "./cel_wasm.wasm";
${more.head}
let started;
const start = () => (started ??= (async () => {
  const go = new Go();
  go.run(await WebAssembly.instantiate(cel, go.importObject));
  while (!globalThis.celReady) await new Promise((r) => setTimeout(r, 0));
})());
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request) {
    const { id, method, params: p } = await request.json();
    if (method === "server/discover") return rpc(id, { result: { supportedVersions: ["${MCP_VERSION}"] } });
    await start();
    ${more.methods}
    return rpc(id, { error: { message: "no such method" } });
  },
};
`;
const REFLEX_WORKER = worker({
  head: "",
  methods: `if (method === "reflex/check") return rpc(id, { result: JSON.parse(celCheck(p.kind, p.code, JSON.stringify(p.values ?? {}))) });
    if (method === "reflex/evaluate") return rpc(id, { result: JSON.parse(celEvaluate(p.kind, p.code, JSON.stringify(p.bars ?? []), JSON.stringify(p.vars ?? {}), JSON.stringify(p.inputs ?? {}))) });`,
});
// A test's own sandbox: the same reflex with the engine beside it, and no way out at all.
const STUDIO_WORKER = worker({
  head: `import { runBatch } from "./backtest.js";`,
  methods: `if (method === "test/run") {
      try {
        // As text, hashed here: a year's report would hold up the host if it had to read it to store it.
        const body = JSON.stringify(await runBatch(p, globalThis));
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
        const report_hash = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
        return rpc(id, { result: { report: '{"report_hash":"' + report_hash + '",' + body.slice(1) } });
      } catch (error) {
        return rpc(id, { error: { message: error.message } });
      }
    }`,
});

export function createCel(sandboxes: Pick<Sandboxes, "call">, dataDir: string, timeoutMs = 10_000) {
  let hash: string | undefined;
  const scope = () => {
    if (!hash) {
      const encode = (s: string) => new TextEncoder().encode(s);
      const manifest = Manifest.parse({ name: "reflex", version: "1.0.0", author: "agentix", hosts: [], permissions: [] });
      try {
        hash = storeFiles(dataDir, manifest, {
          "agx.json": encode(JSON.stringify(manifest)),
          "logic/worker.js": encode(REFLEX_WORKER),
          "logic/wasm_exec.js": readFileSync(new URL("wasm_exec.js", WASM)),
          "logic/cel_wasm.wasm": readFileSync(new URL("cel_wasm.wasm", WASM)),
        });
      } catch (error) {
        throw new ThreadUnavailable(`the reflex isn't built, so run bun run build:cel: ${(error as Error).message}`);
      }
    }
    // Pure code, so it holds no scope: orb 0 means no orb.
    return { release_hash: hash, thread: "reflex", orb_id: 0, sector_id: 0 };
  };

  /** Refused with the reason, or how far back it reads. */
  async function report(kind: CelKind, name: string, code: string, values: Values = {}) {
    const r = Report.safeParse(await sandboxes.call(scope(), "reflex/check", { kind, code, values }, timeoutMs));
    if (!r.success) throw new ThreadUnavailable("the reflex answered in the wrong shape");
    if (!r.data.ok) throw new Refusal(400, `block ${name}: ${(r.data.errors ?? []).join("; ")}`);
    return r.data;
  }
  const check = async (kind: CelKind, name: string, code: string, values: Values = {}) => (await report(kind, name, code, values)).warm_up;
  let studio: Promise<string> | undefined;

  return {
    check,

    /** Every block checked before it can be saved, with the values it would run under. */
    async checked(blocks: readonly z.infer<typeof BlockInput>[], values: Values = {}): Promise<Block[]> {
      return Promise.all(
        blocks.map(async (b) => {
          const r = await report(b.kind, b.name, b.code, values);
          return { ...b, warm_up: r.warm_up, ...(r.reads?.length ? { reads: r.reads } : {}), hash: canonicalHash({ kind: b.kind, code: b.code }) };
        })
      );
    },

    async checkedEntry(entry: Entry, values: Values = {}): Promise<Entry> {
      const reports = await Promise.all((["stop", "target"] as const).filter((k) => entry[k]).map((k) => report(k, `entry ${k}`, entry[k]!, values)));
      const reads = reports.flatMap((r) => r.reads ?? []);
      return { ...entry, warm_up: Math.max(1, ...reports.map((r) => r.warm_up)), ...(reads.length ? { reads } : {}) };
    },

    /** The release a test runs in: the reflex and the engine, built from their source, with no permissions at all. */
    studioRelease() {
      studio ??= (async () => {
        const built = await Bun.build({ entrypoints: [new URL("./backtest-impl.ts", import.meta.url).pathname], target: "browser", format: "esm", minify: false });
        if (!built.success || !built.outputs[0]) throw new ThreadUnavailable(`the engine didn't build: ${built.logs.join("; ")}`);
        const encode = (t: string) => new TextEncoder().encode(t);
        const manifest = Manifest.parse({ name: "studio", version: "1.0.0", author: "agentix", hosts: [], permissions: [] });
        try {
          return storeFiles(dataDir, manifest, {
            "agx.json": encode(JSON.stringify(manifest)),
            "logic/worker.js": encode(STUDIO_WORKER),
            "logic/backtest.js": encode(await built.outputs[0].text()),
            "logic/wasm_exec.js": readFileSync(new URL("wasm_exec.js", WASM)),
            "logic/cel_wasm.wasm": readFileSync(new URL("cel_wasm.wasm", WASM)),
          });
        } catch (error) {
          throw new ThreadUnavailable(`the reflex isn't built, so run bun run build:cel: ${(error as Error).message}`);
        }
      })();
      return studio;
    },

    /** Only a real answer counts. Anything else is "can't say", never "no". */
    async evaluate(block: { kind: CelKind; code: string }, input: { bars?: readonly Bar[]; vars?: Record<string, unknown>; inputs?: LiveInputs & { values?: Values } } = {}): Promise<Outcome> {
      try {
        const answer = Answer.safeParse(await sandboxes.call(scope(), "reflex/evaluate", { kind: block.kind, code: block.code, ...input }, timeoutMs));
        if (!answer.success) return { outcome: "unknown", reason: "the reflex answered in the wrong shape" };
        const { value, unknown } = answer.data;
        if (value === true) return { outcome: "fired" };
        if (value === false) return { outcome: "quiet" };
        if (typeof value === "number") return { outcome: "fired", value };
        return { outcome: "unknown", reason: unknown ?? "it gave no answer" };
      } catch (error) {
        if (error instanceof ThreadUnavailable) return { outcome: "unknown", reason: error.message };
        throw error;
      }
    },
  };
}
export type Cel = ReturnType<typeof createCel>;
export type Evaluate = Cel["evaluate"];
