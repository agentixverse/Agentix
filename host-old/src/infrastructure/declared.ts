import type { Database } from "bun:sqlite";
import { ClockBody, SHAPES } from "@agentix/spec";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { z } from "zod";
import { row } from "@agentix/kernel";
import { installedThreads } from "../reflex/commands";
import { MODES } from "../modes";
import { onPaper } from "../threads/paper";
import { MONEY_TOOLS, impliedRoomList, type Manifest } from "../threads/manifest";
import { Statement } from "../sandbox/sandboxes";
import type { Sandboxes } from "../sandbox/sandboxes";
import type { Declared } from "./rooms";
import type { CallTarget, Check, Delivered, ToolSpec } from "./tools";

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
const checkedByObj = new WeakMap<object, Check>();
/** A manifest's JSON Schema, as a check. A schema that doesn't compile refuses everything, saying so. */
export function schemaCheck(schema: object): Check {
  const hit = checkedByObj.get(schema);
  if (hit) return hit;
  const key = JSON.stringify(schema);
  let v = compiled.get(key);
  if (!v) {
    try {
      v = ajv.compile(schema);
    } catch (error) {
      const why = `its schema doesn't compile: ${error instanceof Error ? error.message : String(error)}`;
      const fn: Check = () => why;
      checkedByObj.set(schema, fn);
      return fn;
    }
    compiled.set(key, v);
  }
  const validate = v;
  const fn: Check = (value) => (validate(value) ? null : `${validate.errors?.[0]?.instancePath || "/"} ${validate.errors?.[0]?.message ?? "doesn't fit"}`);
  checkedByObj.set(schema, fn);
  return fn;
}

/** The host's own rooms. */
export const HOST_ROOMS: readonly Declared[] = [
  { thread: "host", pattern: "clock.{interval}", check: zodCheck(ClockBody) },
  // On a paper orb the kit's paper venue publishes the orb's statement and its order reports as the host,
  // checked against the same shapes a live thread's are (rooms rule 8).
  { thread: "host", pattern: "statement.{thread}", check: zodCheck(Statement) },
  { thread: "host", pattern: "orders.{thread}.report", check: zodCheck(SHAPES["room.orders-report"]!) },
];

const shape = (key: string): Check => zodCheck(SHAPES[key]!);

/** The rooms a thread's capabilities imply, as patterns, with their body's check and the tool that serves their past (manifest.ts, `impliedRoomList`). */
export function impliedRooms(m: Manifest): { pattern: string; check: Check; history?: string }[] {
  return impliedRoomList(m).map((r) => ({ pattern: r.pattern, check: r.shape ? shape(r.shape) : schemaCheck(r.schema!), ...(r.history ? { history: r.history } : {}) }));
}

/** The tools a thread's capabilities imply, by name. */
export function impliedTools(m: Manifest): string[] {
  const c = m.capabilities;
  const md = c.market_data;
  const tools = [
    ...(md?.intervals?.length ? ["bars"] : []),
    ...(md?.quotes ? ["quote", "quotes"] : []),
    ...(md?.depth ? ["depth"] : []),
    ...(md?.marks ? ["mark"] : []),
    ...(md?.funding ? ["funding"] : []),
    ...(md?.margin ? ["margin"] : []),
    ...(c.data ? ["items"] : []),
    ...(c.instruments ? ["assets", "instruments"] : []),
    ...(c.trade ? ["trade", "cancel", "status", ...Object.keys(c.trade).flatMap((k) => MODES[k]?.impliedTools ?? [])] : []),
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
      for (const r of impliedRooms(m)) out.push({ thread: m.name, pattern: r.pattern, check: r.check, ...(r.history ? { history: r.history } : {}) });
      for (const [pattern, room] of Object.entries(m.rooms ?? {})) {
        out.push({ thread: m.name, pattern, check: schemaCheck(room.body), ...(room.history ? { history: room.history } : {}) });
      }
    }
  }
  return [...out, ...HOST_ROOMS];
}

/** A tool, `<thread>.<tool>`: one a capability implies, or one of its own, which only reads (manifest "Fields"). */
export function declaredTool(d: Database | null, name: string, target?: CallTarget): ToolSpec | null {
  const dot = name.indexOf(".");
  if (!d || dot <= 0) return null;
  const thread = name.slice(0, dot);
  const tool = name.slice(dot + 1);
  const t = installedThreads(d).find((x) => x.manifest.name === thread);
  if (!t) return null;
  if (impliedTools(t.manifest).includes(tool)) {
    return { thread, name: tool, input: shape(`tool.${tool}.input`), output: shape(`tool.${tool}.output`), movesMoney: MONEY_TOOLS.includes(tool), pure: tool === "bars" || tool === "items" };
  }
  if (tool === "add_network" && (t.manifest.capabilities.sign?.chains?.length ?? 0) > 0) {
    return { thread, name: "add_network", input: shape("tool.add-network.input"), output: shape("tool.add-network.output"), movesMoney: false, pure: false };
  }
  const spec = t.manifest.tools?.[tool];
  // On a paper orb the paper venue answers `statement` and `status` for the network thread, whatever it declares.
  const orbId = target?.kind === "instance" ? target.orbId : null;
  if (
    !spec &&
    orbId !== null &&
    (tool === "statement" || tool === "status") &&
    onPaper(d, orbId) &&
    row(
      z.object({ n: z.number() }),
      d.query("SELECT 1 AS n FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ? AND i.thread = ? AND i.state = 'attached'").get(orbId, thread),
    )
  ) {
    return { thread, name: tool, input: shape(`tool.${tool}.input`), output: shape(`tool.${tool}.output`), movesMoney: false, pure: false };
  }
  if (!spec) return null;
  return { thread, name: tool, input: schemaCheck(spec.input), output: schemaCheck(spec.output), movesMoney: false, pure: spec.pure === true };
}

/** Hands a call to the target worker in one branch (instance or public). */
export async function deliverTool(d: Database | null, sb: Pick<Sandboxes, "tool">, t: ToolSpec, target: CallTarget, input: unknown, deadline: number): Promise<Delivered> {
  if (!d) throw new Error("the database is closed");
  const scope: import("../sandbox/sandboxes").Scope =
    target.kind === "public"
      ? { kind: "public", release_hash: target.releaseHash, thread: target.thread }
      : {
          kind: "instance",
          instance_id: target.instanceId,
          release_hash: target.releaseHash,
          thread: target.thread,
          orb_id: target.orbId,
          sector_id: target.sectorId,
        };
  return sb.tool(scope, t.name, input, Math.max(1, deadline - Date.now()));
}
