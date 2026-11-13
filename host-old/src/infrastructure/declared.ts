import type { Database } from "bun:sqlite";
import { ClockBody } from "@agentix/spec";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { z } from "zod";
import { row } from "@agentix/kernel";
import { installedThreads } from "../reflex/commands";
import { Statement } from "../sandbox/sandboxes";
import type { Sandboxes } from "../sandbox/sandboxes";
import { DEFAULT_MAX, type Declared } from "./rooms";
import type { Check, Delivered, ToolSpec } from "./tools";

// What the router routes (build plan 6.2a): the host's own rooms, and the rooms and tools each installed
// thread declares in its manifest (`rooms`, `tools`). The rooms and tools a capability implies are made
// from the capability table in 6.2b, with the kit.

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

/** The host's own rooms. */
export const HOST_ROOMS: readonly Declared[] = [
  { thread: "host", pattern: "clock.{interval}", check: zodCheck(ClockBody), max: DEFAULT_MAX },
  // Until 6.2c the shipped threads publish their statement on the old subject `statement.<orb>`, and the
  // host copies each into this room, one item a message, as its page says (statement room). Reconciliation
  // listens here. In 6.2c the network thread publishes it itself, as the capability implies.
  { thread: "host", pattern: "statement.{orb}", check: zodCheck(Statement), max: 1 },
];

/** Every room declared now: the host's own, and each installed thread's own `rooms`. */
export function declaredRooms(d: Database | null): Declared[] {
  const out: Declared[] = [...HOST_ROOMS];
  if (!d) return out;
  for (const t of installedThreads(d)) {
    for (const [pattern, room] of Object.entries(t.manifest.rooms ?? {})) {
      out.push({ thread: t.manifest.name, pattern, check: schemaCheck(room.body), max: room.max ?? DEFAULT_MAX, ...(room.history ? { history: room.history } : {}) });
    }
  }
  return out;
}

/** A thread's own tool, `<thread>.<tool>`. A tool of its own only reads (manifest "Fields"). */
export function declaredTool(d: Database | null, name: string): ToolSpec | null {
  const dot = name.indexOf(".");
  if (!d || dot <= 0) return null;
  const thread = name.slice(0, dot);
  const tool = name.slice(dot + 1);
  const t = installedThreads(d).find((x) => x.manifest.name === thread);
  const spec = t?.manifest.tools?.[tool];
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
