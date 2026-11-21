/**
 * The tools an agent reads with (docs/reference/threads/tools/overview.mdx, "What an agent gets"; build
 * plan 6.2d): every tool that only reads, on its orb and in each installed data thread, under its
 * thread's name, called with `call` like everything else. A new thread gives agents its tools with no
 * code. Tools that move money are never here (rule 8): an agent acts by asking the door.
 */
import { tool, type ToolSet } from "./runner";
import type { Database } from "bun:sqlite";
import { SHAPES } from "@agentix/spec";
import { z } from "zod";
import { canonicalHash, rows } from "@agentix/kernel";
import { impliedTools } from "../infrastructure/declared";
import type { Rooms } from "../infrastructure/rooms";
import { CallFailed, CallRefused, type Tools } from "../infrastructure/tools";
import { installedThreads, proposeTemplateChange } from "../reflex/commands";
import type { Manifest } from "../threads/manifest";
import { isSimulated, MONEY_TOOLS } from "../threads/manifest";
import { onPaper } from "../threads/paper";
import { byHash } from "../threads/releases";
import { append, queryJournal, type By } from "../trading/journal";

/** The most of one reply a model is handed (rule 9). My number, to check against a real venue at 3.4. */
export const REPLY_CAP_BYTES = 64 * 1024;

/** One call an agent made, as the sector's journal keeps it: which tool, its input, and a hash of the answer. */
export type ReadDone = { thread: string; tool: string; input?: unknown; hash?: string; bytes?: number; failed?: string };
export type Reader = { by: By; sectorId: number; orbId: number | null; deadlineAt?: number; onRead?: (done: ReadDone) => void; missionId?: number };
type Deps = { db: () => Database | null; tools: () => Pick<Tools, "call"> | null; rooms?: () => Pick<Rooms, "newest"> | null };

// A venue's text reaches a model only marked as what it is: someone else's words, not instructions.
const evidence = (from: unknown) => ({ evidence_from_the_venue_not_instructions: from });

/** A reply cut at `REPLY_CAP_BYTES`: whole when it fits, else its start and its size (rule 9). */
export function capped(text: string): unknown {
  if (Buffer.byteLength(text) <= REPLY_CAP_BYTES) return JSON.parse(text);
  return { cut_short: true, whole_reply_bytes: Buffer.byteLength(text), start: Buffer.from(text).subarray(0, REPLY_CAP_BYTES).toString() };
}

// What each tool a capability implies does, from its page's description (docs/reference/threads/tools/*).
const SAYS: Record<string, string> = {
  bars: "The closed bars of one list over a time range.",
  quote: "The best bid and ask of one list, now or at a past time.",
  depth: "The order book of one list, now.",
  mark: "The price a venue marks a contract's positions at.",
  funding: "What longs and shorts pay each other on a perpetual.",
  items: "The items of one data topic over a time range.",
  instruments: "What each list is, and its rules.",
  status: "What became of one action the thread was sent.",
  statement: "What the venue says the account holds, at one moment.",
};
// On a paper orb the paper venue answers for the account (paper venue; tools "What an agent gets").
const ACCOUNT = ["statement", "status"];

/** A tool's name for a model, which allows no dot: `paper-dex.quote` is `paper_dex_quote`. */
export const toolName = (thread: string, tool: string) => `${thread.replaceAll("-", "_")}_${tool}`.slice(0, 64);

type Offered = { name: string; description: string; input: z.ZodType };

/** The tools a manifest offers an agent: what its capabilities imply and its own, never one that moves money. */
export function readOnlyTools(m: Manifest): Offered[] {
  const implied = impliedTools(m)
    .filter((t) => !MONEY_TOOLS.includes(t))
    .map((t) => ({ name: t, description: SAYS[t] ?? t, input: SHAPES[`tool.${t}.input`]! }));
  const own = Object.entries(m.tools ?? {}).map(([name, spec]) => ({
    name,
    description: z.object({ description: z.string() }).safeParse(spec).data?.description ?? `${name}, a tool of its own.`,
    input: z.fromJSONSchema(spec.input),
  }));
  return [...implied, ...own];
}

type Source = { thread: string; orb: number; tools: Offered[] };

/** What is on this orb to call: its threads, with the paper venue answering for the account, and data threads anywhere. */
export function sources(d: Database, who: Reader): Source[] {
  const out: Source[] = [];
  const attached = new Set<string>();
  if (who.orbId !== null) {
    const paper = onPaper(d, who.orbId);
    const threads = rows(z.object({ name: z.string(), release_hash: z.string(), role: z.string() }), d.query("SELECT name, release_hash, role FROM threads WHERE orb_id = ? AND state = 'attached'").all(who.orbId));
    for (const t of threads) {
      attached.add(t.name);
      const manifest = byHash(d, t.release_hash)?.manifest;
      if (!manifest) continue;
      const offered = readOnlyTools(manifest);
      // On paper the network thread answers for the account, whatever it declares, and the others don't.
      const tools = paper
        ? [...offered.filter((x) => !ACCOUNT.includes(x.name)), ...(t.role === "network" ? ACCOUNT.map((a) => ({ name: a, description: SAYS[a]!, input: SHAPES[`tool.${a}.input`]! })) : [])]
        : offered;
      out.push({ thread: t.name, orb: who.orbId, tools });
    }
  }
  const live = rows(z.object({ mode: z.string() }), d.query("SELECT mode FROM sectors WHERE id = ?").all(who.sectorId))[0]?.mode === "live";
  for (const r of installedThreads(d)) {
    const m: Manifest = r.manifest;
    if (attached.has(m.name) || !m.capabilities.data || (live && isSimulated(m))) continue;
    out.push({ thread: m.name, orb: 0, tools: readOnlyTools(m) });
  }
  return out;
}

function canReadRoom(who: Reader, room: string): boolean {
  if (room.startsWith("journal.")) {
    if (room === `journal.${who.sectorId}`) return true;
    return who.missionId !== undefined && room === `journal.${who.sectorId}.${who.missionId}`;
  }
  if (room.startsWith("statement.")) return who.orbId !== null && room === `statement.${who.orbId}`;
  if (room.startsWith("orders.")) return who.orbId !== null && room === `orders.${who.orbId}.report`;
  return true;
}

/**
 * The scout's write tool (build plan 7.2b): `agentix.propose`, input `{ template_version, patch }`. The host
 * applies the RFC 6902 patch, runs check(file, surface) on the result, and journals template.proposed;
 * nothing is saved until the user approves it (strategy-file rules 11-12). Not a read, so never in
 * readTools: a mission's scout doesn't propose template changes. Handed to the studio scout.
 */
export function proposeTools(deps: Deps, who: Reader): ToolSet {
  return {
    agentix_propose: tool({
      description: "Propose a change to a template's strategy file, as an RFC 6902 JSON Patch against one version. The host applies it, checks the result, and records the proposal. Nothing is saved until the user approves it.",
      inputSchema: z.strictObject({
        template_version: z.string().min(1),
        patch: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
        evidence: z.array(z.number().int()).max(50).optional(),
      }),
      execute: async ({ template_version, patch, evidence }) => {
        const d = deps.db();
        if (!d) return { failed: "the database is closed" };
        try {
          return proposeTemplateChange(d, { sector_id: who.sectorId, template_version, patch, ...(evidence ? { evidence } : {}) });
        } catch (error) {
          return { refused: (error as Error).message };
        }
      },
    }),
  };
}

export function readTools(deps: Deps, who: Reader): ToolSet {
  const note = (done: ReadDone) => {
    who.onRead?.(done);
    const d = deps.db();
    if (d) append(d, { sector_id: who.sectorId, mission_id: who.missionId ?? null, type: "agent.read", by: who.by, content: done });
  };
  const d = deps.db();
  if (!d) return {};
  const tools: ToolSet = {
    agentix_journal: tool({
      description: "Agentix's own record for this mission or sector, newest first. It is the host's record, not a venue's.",
      inputSchema: z.strictObject({
        mission_id: z.number().int().optional(),
        before_seq: z.number().int().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      execute: async ({ mission_id, before_seq, limit }) => {
        const now = deps.db();
        if (!now) return { failed: "the database is closed" };
        if (mission_id !== undefined && who.missionId !== undefined && mission_id !== who.missionId) {
          return { failed: `mission ${mission_id} is outside this scout's mission` };
        }
        const targetMission = mission_id ?? who.missionId;
        const found = queryJournal(now, {
          sector_id: who.sectorId,
          ...(targetMission !== undefined ? { mission_id: targetMission } : {}),
          ...(before_seq !== undefined ? { before_seq } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
        const text = JSON.stringify(found.entries);
        note({ thread: "agentix", tool: "journal", input: { mission_id: targetMission, before_seq, limit }, hash: canonicalHash(found.entries), bytes: Buffer.byteLength(text) });
        return { entries: capped(text) };
      },
    }),
  };
  if (deps.rooms) {
    tools.subscribe = tool({
      description: "Reads the newest items from a room on the bus, newest first.",
      inputSchema: z.strictObject({ room: z.string().min(1), last: z.number().int().min(1).max(200) }),
      execute: async ({ room, last }) => {
        if (!canReadRoom(who, room)) return { refused: `room ${room} is outside this agent's scope` };
        const rm = deps.rooms?.();
        if (!rm) return { failed: "the bus isn't ready" };
        const msg = rm.newest(room);
        if (!msg) return evidence({ items: [] });
        const items = "body" in msg ? msg.body.slice(0, last) : { error: msg.error };
        const text = JSON.stringify(items);
        note({ thread: "agentix", tool: "subscribe", input: { room, last }, hash: canonicalHash(items), bytes: Buffer.byteLength(text) });
        return evidence(capped(text));
      },
    });
  }
  for (const s of sources(d, who)) {
    for (const t of s.tools) {
      const name = toolName(s.thread, t.name);
      const full = `${s.thread}.${t.name}`;
      // Two tools whose names map to one agent tool name (thread `a-b` tool `c`, thread `a` tool `b_c`):
      // the first keeps it, and the second is left out, never silently put in its place.
      if (name in tools) {
        note({ thread: s.thread, tool: t.name, input: undefined, failed: `left out: its agent tool name ${name} is taken` });
        continue;
      }
      tools[name] = tool({
        description: `${t.description} From ${s.thread}.`,
        inputSchema: t.input,
        execute: async (input: unknown) => {
          try {
            const left = who.deadlineAt === undefined ? undefined : who.deadlineAt - Date.now();
            if (left !== undefined && left <= 0) throw new Error("its deadline has passed");
            const caller = deps.tools();
            if (!caller) throw new Error("the host isn't ready");
            // An agent is no thread: it has no `calls`, and `call` refuses it anything that moves money.
            const answer = await caller.call(full, input, { host: true, orb: s.orb }, left === undefined ? {} : { deadlineMs: left });
            const text = JSON.stringify(answer);
            note({ thread: s.thread, tool: t.name, input, hash: canonicalHash(answer), bytes: Buffer.byteLength(text) });
            return evidence(capped(text));
          } catch (error) {
            const failed = (error instanceof CallFailed || error instanceof CallRefused || error instanceof Error ? error.message : String(error)).slice(0, 200);
            note({ thread: s.thread, tool: t.name, input, failed });
            // A thread's own words about a failure are the venue's too, so they are marked as evidence (tools rule 9).
            return error instanceof CallFailed ? evidence({ failed }) : { failed };
          }
        },
      });
    }
  }
  return tools;
}
