import type { Database } from "bun:sqlite";
import { ClockBody, SHAPES } from "@agentix/spec";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { z } from "zod";
import { row } from "@agentix/kernel";
import { installedThreads } from "../reflex/commands";
import { onPaper } from "../threads/paper";
import { MONEY_TOOLS, type Manifest } from "../threads/manifest";
import { Statement } from "../sandbox/sandboxes";
import type { Sandboxes } from "../sandbox/sandboxes";
import { DEFAULT_MAX, type Declared } from "./rooms";
import type { Check, Delivered, ToolSpec } from "./tools";

// What the router routes: the host's own rooms (build plan 6.2a); the rooms and tools each installed
// thread declares in its manifest (`rooms`, `tools`); and those its capabilities imply, from the table in
// capabilities "What each capability must serve" (6.2b), so they need no entry.

const zodCheck =
  (shape: z.ZodType): Check =>
  (v) => {
    const r = shape.safeParse(v);
    return r.success ? null : (r.error.issues[0]?.message ?? "wrong shape");
  };

const ajv = new Ajv2020({ strict: false, allErrors: false });
const compiled = new Map<string, ValidateFunction>();
/** A manifest's JSON Schema, as a check. A schema that doesn't compile refuses everything, saying so. */
export function schemaCheck(schema: object): Check {
  const key = JSON.stringify(schema);
  let v = compiled.get(key);
  if (!v) {
    try {
      v = ajv.compile(schema);
    } catch (error) {
      const why = `its schema doesn't compile: ${error instanceof Error ? error.message : String(error)}`;
      return () => why;
    }
    compiled.set(key, v);
  }
  const validate = v;
  return (value) => (validate(value) ? null : `${validate.errors?.[0]?.instancePath || "/"} ${validate.errors?.[0]?.message ?? "doesn't fit"}`);
}

const anything: Check = () => null;

/** The host's own rooms. */
export const HOST_ROOMS: readonly Declared[] = [
  { thread: "host", pattern: "clock.{interval}", check: zodCheck(ClockBody), max: DEFAULT_MAX },
  // A thread still on the old kit (the test fixtures, until 6.2e) says its statement and its orders on the
  // old subjects, and the host copies each into these rooms. A thread on the kit publishes them itself.
  { thread: "host", pattern: "statement.{orb}", check: zodCheck(Statement), max: 1 },
  { thread: "host", pattern: "orders.{orb}.report", check: anything, max: DEFAULT_MAX },
];

const shape = (key: string): Check => zodCheck(SHAPES[key]!);

/** The rooms a thread's capabilities imply, as patterns, with their body and the tool that serves their past. */
export function impliedRooms(m: Manifest): { pattern: string; check: Check; history?: string }[] {
  const c = m.capabilities;
  const md = c.market_data;
  return [
    ...(md?.intervals?.length ? [{ pattern: `market.${m.name}.{assets}.bar.{interval}`, check: shape("room.bar"), history: "bars" }] : []),
    ...(md?.quotes ? [{ pattern: `market.${m.name}.{assets}.quote`, check: shape("room.quote") }] : []),
    ...(md?.depth ? [{ pattern: `market.${m.name}.{assets}.depth`, check: shape("room.depth") }] : []),
    // A data room's body is the topic's own: the page gives it no schema of ours.
    ...(c.data?.topics ?? []).map((t) => ({ pattern: `data.${m.name}.${t.name}`, check: anything, history: "items" })),
    ...(c.trade ? [{ pattern: "orders.{orb}.report", check: shape("room.orders-report") }] : []),
    ...(c.statement ? [{ pattern: "statement.{orb}", check: shape("room.statement") }] : []),
  ];
}

/** The tools a thread's capabilities imply, by name. */
export function impliedTools(m: Manifest): string[] {
  const c = m.capabilities;
  const md = c.market_data;
  const tools = [
    ...(md?.intervals?.length ? ["bars"] : []),
    ...(md?.quotes ? ["quote"] : []),
    ...(md?.depth ? ["depth"] : []),
    ...(md?.marks ? ["mark"] : []),
    ...(md?.funding ? ["funding"] : []),
    ...(c.data ? ["items"] : []),
    ...(c.instruments ? ["instruments"] : []),
    ...(c.trade ? ["trade", "cancel", "status"] : []),
    ...(c.statement ? ["statement"] : []),
    ...(c.transfer ? ["transfer", "status"] : []),
  ];
  return [...new Set(tools)];
}

/** Every room declared now: each installed thread's, implied and its own, then the host's. A thread's comes first, so its listeners are its. */
export function declaredRooms(d: Database | null): Declared[] {
  const out: Declared[] = [];
  if (d) {
    for (const t of installedThreads(d)) {
      const m = t.manifest;
      for (const r of impliedRooms(m)) out.push({ thread: m.name, pattern: r.pattern, check: r.check, max: DEFAULT_MAX, ...(r.history ? { history: r.history } : {}) });
      for (const [pattern, room] of Object.entries(m.rooms ?? {})) {
        out.push({ thread: m.name, pattern, check: schemaCheck(room.body), max: room.max ?? DEFAULT_MAX, ...(room.history ? { history: room.history } : {}) });
      }
    }
  }
  return [...out, ...HOST_ROOMS];
}

/** A tool, `<thread>.<tool>`: one a capability implies, or one of its own, which only reads (manifest "Fields"). */
export function declaredTool(d: Database | null, name: string, orb = 0): ToolSpec | null {
  const dot = name.indexOf(".");
  if (!d || dot <= 0) return null;
  const thread = name.slice(0, dot);
  const tool = name.slice(dot + 1);
  const t = installedThreads(d).find((x) => x.manifest.name === thread);
  if (!t) return null;
  if (impliedTools(t.manifest).includes(tool)) {
    return { thread, name: tool, input: shape(`tool.${tool}.input`), output: shape(`tool.${tool}.output`), movesMoney: MONEY_TOOLS.includes(tool), pure: tool === "bars" || tool === "items" };
  }
  const spec = t.manifest.tools?.[tool];
  // On a paper orb the paper venue answers `statement` and `status` for the network thread, whatever it declares.
  if (!spec && orb !== 0 && (tool === "statement" || tool === "status") && onPaper(d, orb) && row(z.object({ n: z.number() }), d.query("SELECT 1 AS n FROM threads WHERE orb_id = ? AND name = ? AND role = 'network' AND state = 'attached'").get(orb, thread))) {
    return { thread, name: tool, input: shape(`tool.${tool}.input`), output: shape(`tool.${tool}.output`), movesMoney: false, pure: false };
  }
  if (!spec) return null;
  return { thread, name: tool, input: schemaCheck(spec.input), output: schemaCheck(spec.output), movesMoney: false, pure: spec.pure === true };
}

const Attached = z.object({ release_hash: z.string(), sector_id: z.number() });

/** Hands a call to the thread: on an orb, the release attached there; with no orb, the installed release. */
export async function deliverTool(d: Database | null, sb: Pick<Sandboxes, "tool">, t: ToolSpec, orb: number, input: unknown, deadline: number): Promise<Delivered> {
  if (!d) throw new Error("the database is closed");
  const at =
    orb === 0
      ? (() => {
          const r = installedThreads(d).find((x) => x.manifest.name === t.thread);
          return r ? { release_hash: r.hash, sector_id: 0 } : null;
        })()
      : row(Attached, d.query("SELECT t.release_hash, o.sector_id FROM threads t JOIN orbs o ON o.id = t.orb_id WHERE t.orb_id = ? AND t.name = ? AND t.state = 'attached'").get(orb, t.thread));
  if (!at) throw new Error(`${t.thread} isn't on orb ${orb}`);
  return sb.tool({ release_hash: at.release_hash, thread: t.thread, orb_id: orb, sector_id: at.sector_id }, t.name, input, Math.max(1, deadline - Date.now()));
}
