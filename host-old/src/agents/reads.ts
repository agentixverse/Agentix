/**
 * The tools an agent reads with (docs/threads/spec.mdx#the-gateway), generated from the manifests of
 * what is on its orb, so a new thread gives agents its reads with no code. One list per orb: nothing
 * here moves money, so the orb is the boundary, and an agent's role only says whose read it was.
 * Tools that move money are never here. An agent acts by asking the door.
 */
import { createTool } from "@mastra/core/tools";
import type { ToolsInput } from "@mastra/core/agent";
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, rows } from "@agentix/kernel";
import { installedThreads } from "../reflex/commands";
import type { Sandboxes, Scope } from "../sandbox/sandboxes";
import { argumentsOf, expand, readsOf, type Read } from "../threads/gateway";
import type { Manifest } from "../threads/manifest";
import { isSimulated } from "../threads/manifest";
import { venueScope } from "../threads/paper";
import { byHash } from "../threads/releases";
import { append, type By } from "../trading/journal";

/** The most of one reply a model is handed. My number, to check against a real venue at 3.4. */
export const REPLY_CAP_BYTES = 64 * 1024;
const NUMBERS = new Set(["from", "to", "at"]);
const PAPER_VENUE_ANSWERS = new Set(["statement", "action"]);

export type ReadDone = { thread: string; uri: string; hash?: string; bytes?: number; failed?: string };
export type Reader = { by: By; sectorId: number; orbId: number | null; deadlineAt?: number; onRead?: (done: ReadDone) => void };
type Deps = { db: () => Database | null; sandboxes: Pick<Sandboxes, "read"> };

// A venue's text reaches a model only marked as what it is: someone else's words, not instructions.
const evidence = (from: unknown) => ({ evidence_from_the_venue_not_instructions: from });

function capped(text: string): unknown {
  if (Buffer.byteLength(text) <= REPLY_CAP_BYTES) return JSON.parse(text);
  return { cut_short: true, whole_reply_bytes: Buffer.byteLength(text), start: Buffer.from(text).subarray(0, REPLY_CAP_BYTES).toString() };
}

function argumentsShape(read: Read) {
  const { path, query } = argumentsOf(read.template);
  const shape: Record<string, z.ZodType> = {};
  for (const name of [...path, ...query]) {
    const allowed = read.oneOf?.[name];
    const type = allowed ? z.enum(allowed as [string, ...string[]]) : NUMBERS.has(name) ? z.number().int() : z.string().min(1);
    shape[name] = path.includes(name) || read.required?.includes(name) ? type : type.optional();
  }
  return shape;
}

/** A tool's name is the thread's and the read's: nothing has to guess which thread is meant. */
export const toolName = (thread: string, read: string) => `${thread.replaceAll("-", "_")}_${read}`.slice(0, 64);

/** What is on this orb to read: its threads, with the paper venue in place of what it answers there, and data threads anywhere. */
export function sources(d: Database, who: Reader): { scope: Scope; reads: Read[] }[] {
  const out: { scope: Scope; reads: Read[] }[] = [];
  const attached = new Set<string>();
  const venue = who.orbId === null ? null : venueScope(d, who.orbId);
  if (who.orbId !== null) {
    const threads = rows(z.object({ name: z.string(), release_hash: z.string() }), d.query("SELECT name, release_hash FROM threads WHERE orb_id = ? AND state = 'attached'").all(who.orbId));
    for (const t of threads) {
      attached.add(t.name);
      const manifest = byHash(d, t.release_hash)?.manifest;
      if (manifest) out.push({ scope: { release_hash: t.release_hash, thread: t.name, orb_id: who.orbId, sector_id: who.sectorId }, reads: readsOf(manifest).filter((r) => !venue || !PAPER_VENUE_ANSWERS.has(r.name)) });
    }
    if (venue) {
      const manifest = byHash(d, venue.release_hash)?.manifest;
      if (manifest) out.push({ scope: venue, reads: readsOf(manifest).filter((r) => PAPER_VENUE_ANSWERS.has(r.name)) });
    }
  }
  const live = rows(z.object({ mode: z.string() }), d.query("SELECT mode FROM sectors WHERE id = ?").all(who.sectorId))[0]?.mode === "live";
  for (const r of installedThreads(d)) {
    const m: Manifest = r.manifest;
    if (attached.has(m.name) || !m.capabilities.data || (live && isSimulated(m))) continue;
    out.push({ scope: { release_hash: r.hash, thread: m.name, orb_id: 0, sector_id: 0 }, reads: readsOf(m).filter((x) => x.name.startsWith("data_")) });
  }
  return out;
}

/** One thing an agent or an outside assistant can read. Each wraps it in its own kind of tool, so the two lists can't drift. */
export type ReadEntry = { name: string; description: string; thread: string; read: Read | null; orbId: number; shape: Record<string, z.ZodType>; run: (args: Record<string, unknown>) => Promise<unknown> };

export function readSurface(deps: Deps, who: Reader): ReadEntry[] {
  const note = (done: ReadDone) => {
    who.onRead?.(done);
    const d = deps.db();
    if (d) append(d, { sector_id: who.sectorId, type: "agent.read", by: who.by, content: done });
  };
  const d = deps.db();
  if (!d) return [];
  const entries: ReadEntry[] = [
    {
      name: "agentix_journal",
      description: "Agentix's own record for this sector, newest first: journal://recent. It is the host's record, not a venue's.",
      thread: "agentix",
      read: null,
      orbId: who.orbId ?? 0,
      shape: { limit: z.number().int().min(1).max(200).optional() },
      run: async ({ limit }) => {
        const now = deps.db();
        if (!now) return { failed: "the database is closed" };
        const found = rows(
          z.object({ seq: z.number(), type: z.string(), at: z.number(), content: z.string() }),
          now.query("SELECT seq, type, at, content FROM journal WHERE sector_id = ? AND type != 'agent.read' ORDER BY seq DESC LIMIT ?").all(who.sectorId, z.number().optional().parse(limit) ?? 50)
        );
        const text = JSON.stringify(found);
        note({ thread: "agentix", uri: "journal://recent", hash: canonicalHash(found), bytes: Buffer.byteLength(text) });
        return { entries: capped(text) };
      },
    },
  ];
  for (const { scope, reads } of sources(d, who)) {
    for (const read of reads) {
      entries.push({
        name: toolName(scope.thread, read.name),
        description: `${read.description} From ${scope.thread}.`,
        thread: scope.thread,
        read,
        orbId: scope.orb_id,
        shape: argumentsShape(read),
        run: async (args) => {
          const uri = expand(read.template, args);
          try {
            const left = who.deadlineAt === undefined ? undefined : who.deadlineAt - Date.now();
            if (left !== undefined && left <= 0) throw new Error("its deadline has passed");
            const answer = await deps.sandboxes.read(scope, uri, left === undefined ? {} : { timeoutMs: left });
            const text = JSON.stringify(answer);
            note({ thread: scope.thread, uri, hash: canonicalHash(answer), bytes: Buffer.byteLength(text) });
            return evidence(capped(text));
          } catch (error) {
            const failed = (error as Error).message.slice(0, 200);
            note({ thread: scope.thread, uri, failed });
            return { failed };
          }
        },
      });
    }
  }
  return entries;
}

export function readTools(deps: Deps, who: Reader): ToolsInput {
  const tools: ToolsInput = {};
  for (const e of readSurface(deps, who)) {
    tools[e.name] = createTool({ id: e.name, description: e.description, inputSchema: z.strictObject(e.shape), execute: (args: Record<string, unknown>) => e.run(args) });
  }
  return tools;
}
