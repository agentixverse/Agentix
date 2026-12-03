import type { Database } from "bun:sqlite";
import { z } from "zod";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { MoneyWire, row, rows } from "@agentix/kernel";
import { AssetList } from "../modes/assets";
import { BY_KINDS, KILL_LEVELS, KillEntry, KillScope, NARRATIVE, SHAPES, UNWRITTEN, WRITTEN } from "@agentix/spec";
import { RoomRefused, type Declared, type Rooms, type RoomMessage } from "../infrastructure/rooms";

// The sector's append-only record. One schema per type, checked on write, so a row can't say
// POSITION_EXITED and carry anything else (17 F02). The database refuses updates and deletes.
// One shape for money on the wire, everywhere: the journal, thread replies, the API.
export { MoneyWire };

// A kill's shape, and every entry type whose writer agrees with the page, moved to @agentix/spec
// (build plan 6.1b). Their names stay here.
export { KILL_LEVELS, KillEntry, KillScope };

// Every entry's mission is a column of its own (build plan 6.7a, journal rule 2). It is never read out of content.

// Entries written before build plan M2a say `pair`, and before M2b `side` where a trade now is. They
// never change: whoever reads them takes either. A trade is its mode's JSON, as sent.
const Trade = z.record(z.string(), z.unknown());
const SCHEMAS = {
  ...NARRATIVE,
  ...WRITTEN,
  ...UNWRITTEN,
  // Written here in their old shape until the step named, where the page's shape replaces them
  // (context/reports/6.1b.md lists each difference).
  "block.unknown": z.strictObject({ block: z.string(), reason: z.string() }), // 6.8b
  "agent.read": z.union([
    z.strictObject({ thread: z.string(), tool: z.string(), input: z.unknown().optional(), hash: z.string().optional(), bytes: z.number().int().optional(), failed: z.string().optional() }), // 6.7b (reads.ts)
    z.strictObject({ tool: z.string(), input: z.unknown(), answer: z.unknown() }), // composer channel.rs / journal.agent-read.schema.json
  ]),
  "wallet.signed": z.strictObject({
    action_id: z.string(),
    account_id: z.string(),
    chain: z.string(),
    tx_hash: z.string().optional(),
    block_number: z.string().optional(),
    status: z.string(),
    fee_wei: z.string(),
    l1_fee_wei: z.string(),
    sponsor: z.string().optional(),
  }),
  // Retired: no new entry of these is written after the step named, and old ones stay readable.
  signal: z.strictObject({
    // The bar's close, which a fill is measured against.
    close: z.number().optional(),
    key: z.string(),
    deployment_id: z.number(),
    orb_id: z.number(),
    assets: AssetList,
    bar_t: z.number(),
    input: z.strictObject({ thread: z.string(), uri: z.string(), from: z.number(), to: z.number(), fingerprint: z.string() }),
  }), // 6.8b
  no_go: z.strictObject({ key: z.string(), reason: z.string() }), // 6.8b
  "scout.decided": z.strictObject({ key: z.string(), go: z.boolean(), reason: z.string(), brief_hash: z.string(), ms: z.number().int() }), // 6.8b
} as const;

export type EntryType = keyof typeof SCHEMAS;
/** Who wrote an entry: one of the eight kinds the journal's head fixes (journal "Fields"). Old entries keep the kinds they were written with. */
export type By = { kind: (typeof BY_KINDS)[number]; id?: string };

export type Entry = {
  id: number;
  sector_id: number;
  mission_id: number | null;
  deployment_id: number | null;
  seq: number;
  type: string;
  at: number;
  visible_at: number;
  by: By;
  cause: string | null;
  content: unknown;
};

// The journal's live tail. A transaction here is synchronous, so a microtask runs after it has
// committed or rolled back: whoever listens reads what is really there, and never polls.
const tails = new WeakMap<Database, () => void>();
export function onAppended(db: Database, listener: () => void) {
  tails.set(db, listener);
}

/** Writes one entry whose content has already been checked. The mission must be in the entry's own sector. */
function insert(
  db: Database,
  e: { sector_id: number; mission_id: number | null; deployment_id?: number | null; type: string; by: By; cause?: string | null; content: unknown; at?: number }
): number {
  if (!(BY_KINDS as readonly string[]).includes(e.by.kind)) {
    throw new Error(`${e.by.kind} isn't a kind of entry writer: one of ${BY_KINDS.join(", ")}`);
  }
  if (e.mission_id !== null) {
    const m = db.query("SELECT sector_id, state FROM missions WHERE id = ?").get(e.mission_id) as { sector_id: number; state: string } | null;
    if (!m || m.sector_id !== e.sector_id) throw new Error(`mission ${e.mission_id} isn't in sector ${e.sector_id}`);
    if (m.state === "closed" && e.type !== "chat" && e.type !== "scout.said" && e.type !== "user.feedback" && e.type !== "mission.closed") {
      throw new Error(`mission ${e.mission_id} is closed: cannot append ${e.type}`);
    }
  }
  const { seq } = db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM journal WHERE sector_id = ?").get(e.sector_id) as { seq: number };
  const now = Date.now();
  db.query(
    `INSERT INTO journal (sector_id, mission_id, deployment_id, seq, type, at, visible_at, by_kind, by_id, cause, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(e.sector_id, e.mission_id, e.deployment_id ?? null, seq, e.type, e.at ?? now, now, e.by.kind, e.by.id ?? null, e.cause ?? null, JSON.stringify(e.content));
  const tail = tails.get(db);
  if (tail) queueMicrotask(tail);
  return seq;
}

/**
 * Writes one entry of a type the host knows. Its content is checked against the type's schema first, so
 * an entry that fails is never written, and so never published (journal rule 5).
 */
export function append(
  db: Database,
  e: { sector_id: number; mission_id: number | null; deployment_id?: number | null; type: EntryType; by: By; cause?: string | null; content: unknown; at?: number }
): number {
  if (!Object.hasOwn(SCHEMAS, e.type)) throw new Error(`${e.type} isn't an entry type the host writes`);
  return insert(db, { ...e, content: SCHEMAS[e.type].parse(e.content) });
}

// A thread's own types (journal "Entry types with no mission", last paragraph; rule 5): `<thread>.<name>`, declared
// in its manifest's `contributes.journal_types` as `{ <name>: <JSON Schema> }`. The host checks the thread and the shape.
const ajv = new Ajv2020({ strict: false, allErrors: false });
const compiled = new Map<string, ValidateFunction>();
function validatorOf(schema: unknown): ValidateFunction | string {
  const key = JSON.stringify(schema);
  let v = compiled.get(key);
  if (!v) {
    try {
      v = ajv.compile(schema as object);
    } catch (error) {
      return `its shape doesn't compile: ${error instanceof Error ? error.message : String(error)}`;
    }
    compiled.set(key, v);
  }
  return v;
}

/** A thread writes its own entry: the type is `<its name>.<declared name>`, and the content fits what it declared. */
export function appendAsThread(
  db: Database,
  thread: { name: string; contributes?: { journal_types?: Record<string, unknown> } },
  e: { sector_id: number; mission_id: number | null; deployment_id?: number | null; type: string; cause?: string | null; content: unknown; at?: number }
) {
  const prefix = `${thread.name}.`;
  if (!e.type.startsWith(prefix) || e.type.length === prefix.length) throw new Error(`${thread.name} writes only ${prefix}<name> entries, not ${e.type}`);
  const declared = thread.contributes?.journal_types?.[e.type.slice(prefix.length)];
  if (declared === undefined) throw new Error(`${thread.name} doesn't declare ${e.type} in contributes.journal_types`);
  const v = validatorOf(declared);
  if (typeof v === "string") throw new Error(`${e.type}: ${v}`);
  if (!v(e.content)) throw new Error(`${e.type} doesn't fit its declared shape: ${v.errors?.[0]?.instancePath || "/"} ${v.errors?.[0]?.message ?? "doesn't fit"}`);
  return insert(db, { ...e, by: { kind: "thread", id: thread.name }, content: e.content });
}

type Row = {
  id: number;
  sector_id: number;
  mission_id: number | null;
  deployment_id: number | null;
  seq: number;
  type: string;
  at: number;
  visible_at: number;
  by_kind: By["kind"];
  by_id: string | null;
  cause: string | null;
  content: string;
};
const decode = ({ by_kind, by_id, content, ...r }: Row): Entry => ({
  ...r,
  by: { kind: by_kind, ...(by_id ? { id: by_id } : {}) },
  content: JSON.parse(content),
});

// ── The two rooms (docs/reference/threads/rooms/journal.mdx) ──

/** The room an entry is published in: its mission's, or the sector's when it names no mission (journal "Schema"). */
export const journalRoom = (sectorId: number, missionId: number | null): string =>
  missionId === null ? `journal.${sectorId}` : `journal.${sectorId}.${missionId}`;

/** The body an entry is published with: the journal's head, as written, and its content. */
const bodyOf = (e: Entry) => ({
  id: e.id,
  sector_id: e.sector_id,
  mission_id: e.mission_id,
  deployment_id: e.deployment_id,
  seq: e.seq,
  at: e.at,
  visible_at: e.visible_at,
  by: e.by,
  cause: e.cause,
  type: e.type,
  content: e.content,
});

/** Why a body doesn't fit the journal, or null. A thread's own type is checked when it is written, by `appendAsThread`. */
function entryCheck(body: unknown): string | null {
  const head = SHAPES["journal.head"]!.safeParse(body);
  if (!head.success) return head.error.issues[0]?.message ?? "wrong shape";
  const { type, content } = body as { type: string; content: unknown };
  if (Object.hasOwn(SCHEMAS, type)) {
    const c = (SCHEMAS as Record<string, z.ZodType>)[type]!.safeParse(content);
    return c.success ? null : (c.error.issues[0]?.message ?? "wrong shape");
  }
  return type.includes(".") ? null : `${type} isn't an entry type`;
}

/**
 * The host's two journal rooms, for the rooms router. A room holds as many entries as its listeners ask for; the
 * journal's own listeners ask for one, so each room holds its newest entry (journal rule 10).
 */
export function journalRooms(): Declared[] {
  return [
    { thread: "host", pattern: "journal.{sector}", check: entryCheck },
    { thread: "host", pattern: "journal.{sector}.{mission}", check: entryCheck },
  ];
}

const HOST_PUBLISHER = { thread: "host", orb: 0, source: "host" };

/** The newest entries of one room, newest first, at most `count`. */
function recentIn(db: Database, sectorId: number, missionId: number | null, count: number): Entry[] {
  const rows =
    missionId === null
      ? db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id IS NULL ORDER BY seq DESC LIMIT ?").all(sectorId, count)
      : db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id = ? ORDER BY seq DESC LIMIT ?").all(sectorId, missionId, count);
  return (rows as Row[]).map(decode);
}

/**
 * Publishes every entry once it is written (journal rule 5), after the transaction that wrote it commits. A room gets
 * one message for everything written since the last one: its newest entries, newest first, as many as its longest
 * listener's `last` asks for, and at least one. The message's time is the newest entry's.
 */
export function relayJournal(db: Database, rooms: Rooms, log?: (event: string, detail?: Record<string, unknown>) => void): void {
  let read = (db.query("SELECT COALESCE(MAX(id), 0) AS id FROM journal").get() as { id: number }).id;
  onAppended(db, () => {
    const fresh = db.query("SELECT * FROM journal WHERE id > ? ORDER BY id").all(read) as Row[];
    if (fresh.length === 0) return;
    read = fresh.at(-1)!.id;
    const newestIn = new Map<string, Entry>();
    for (const r of fresh) {
      const e = decode(r);
      newestIn.set(journalRoom(e.sector_id, e.mission_id), e);
    }
    const wanted = rooms.wanted("host");
    for (const [room, e] of newestIn) {
      const last = wanted.find((w) => w.room === room)?.last ?? 1;
      const items = recentIn(db, e.sector_id, e.mission_id, last);
      try {
        rooms.publish(HOST_PUBLISHER, room, items.map(bodyOf), { time: e.at, visible_at: e.visible_at });
      } catch (e) {
        // One entry that doesn't fit its room's schema must not take the
        // whole host down: the append is already committed and the cursor
        // above has advanced, so skip the room and publish the rest.
        if (!(e instanceof RoomRefused)) throw e;
        log?.("relay", { room, firstJournalId: items[0]?.id, error: e.message });
        continue;
      }
    }
  });
}

/**
 * Joins a journal room. A sector's rooms take only that sector's listeners (journal rule 8); the host takes any.
 * Each delivery is the room's newest entry, and a listener that missed some reads them by `seq` (rule 10).
 */
export function joinJournal(
  rooms: Rooms,
  who: { sector: number } | "host",
  room: string,
  o: { name: string },
  handler: (m: RoomMessage) => void | Promise<void>
): () => void {
  const found = /^journal\.(\d+)(?:\.\d+)?$/.exec(room);
  if (!found) throw new RoomRefused(`${room} isn't a journal room`);
  if (who !== "host" && Number(found[1]) !== who.sector) throw new RoomRefused(`${room} is private to sector ${found[1]}`);
  return rooms.subscribe(room, { last: 1, who: "host", name: o.name }, handler);
}

// ── Reads ──

export const readJournal = (db: Database, sectorId: number, afterSeq = 0, limit = 500) =>
  (db.query("SELECT * FROM journal WHERE sector_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sectorId, afterSeq, limit) as Row[]).map(decode);

const JournalRowSchema = z.object({
  id: z.number(),
  sector_id: z.number(),
  mission_id: z.number().nullable(),
  deployment_id: z.number().nullable(),
  seq: z.number(),
  type: z.string(),
  at: z.number(),
  visible_at: z.number(),
  by_kind: z.enum(BY_KINDS),
  by_id: z.string().nullable(),
  cause: z.string().nullable(),
  content: z.string(),
});

/** The mission's latest `limit` entries, oldest first (journal rule 13). */
export function journalWindow(db: Database, o: { sector_id: number; mission_id: number; limit?: number }): Entry[] {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 200)), 200);
  return recentIn(db, o.sector_id, o.mission_id, n).reverse();
}

/** A fitting deployment's latest `limit` entries, oldest first, as rule 13 does for a mission (journal rule 15). */
export function deploymentWindow(db: Database, o: { sector_id: number; deployment_id: number; limit?: number }): Entry[] {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 200)), 200);
  return (db.query("SELECT * FROM journal WHERE sector_id = ? AND deployment_id = ? ORDER BY seq DESC LIMIT ?").all(o.sector_id, o.deployment_id, n) as Row[])
    .map(decode)
    .reverse();
}

/** One compliance issue's latest `limit` entries, oldest first (journal rule 13). */
export function issueWindow(db: Database, o: { sector_id: number; issue_id: number; limit?: number }): Entry[] {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 200)), 200);
  return rows(
    JournalRowSchema,
    db.query("SELECT * FROM journal WHERE sector_id = ? AND cause = ? ORDER BY seq DESC LIMIT ?").all(o.sector_id, `issue:${o.issue_id}`, n)
  )
    .map(decode)
    .reverse();
}

/** `agentix.journal` tool read: newest first, at most 200 (default 50), excluding `agent.read`. */
export function queryJournal(db: Database, o: { sector_id: number; mission_id?: number; before_seq?: number; limit?: number }) {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 50)), 200);
  const missionId = o.mission_id ?? null;
  const whereMission = missionId === null ? "mission_id IS NULL" : "mission_id = ?";
  const whereSeq = o.before_seq === undefined ? "" : " AND seq < ?";
  const args = [
    o.sector_id,
    ...(missionId === null ? [] : [missionId]),
    ...(o.before_seq === undefined ? [] : [o.before_seq]),
    n,
  ];
  const list = rows(
    JournalRowSchema,
    db.query(`SELECT * FROM journal WHERE sector_id = ? AND ${whereMission} AND type != 'agent.read'${whereSeq} ORDER BY seq DESC LIMIT ?`).all(...args)
  );
  return { entries: list.map((r) => bodyOf(decode(r))) };
}

/** One mission's entries in `seq` order, at most 500 at a time (journal "Routes"). */
export const readMissionJournal = (db: Database, missionId: number, afterSeq = 0, limit = 500): Entry[] => {
  const m = db.query("SELECT sector_id FROM missions WHERE id = ?").get(missionId) as { sector_id: number } | null;
  if (!m) return [];
  const page = Math.min(Math.max(Math.floor(limit), 1), 500);
  return (db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(m.sector_id, missionId, afterSeq, page) as Row[]).map(decode);
};

/**
 * One listener's place in the journal (journal rule 10): a cursor per sector, which each listener keeps for itself.
 * `next` gives the entry after the cursor and moves the cursor onto it, so each entry is given once, in seq order, and
 * null means the listener has seen every entry. A cursor starts at the newest entry the journal holds when the listener
 * is made, as the old bus did: only what is written after that is new. A sector born later starts at its first entry.
 */
export function followJournal(db: Database): { next(sectorId: number): Entry | null } {
  const cursor = new Map<number, number>();
  for (const r of rows(z.object({ sector_id: z.number(), seq: z.number() }), db.query("SELECT sector_id, MAX(seq) AS seq FROM journal GROUP BY sector_id").all())) {
    cursor.set(r.sector_id, r.seq);
  }
  const after = db.query("SELECT * FROM journal WHERE sector_id = ? AND seq > ? ORDER BY seq LIMIT 1");
  return {
    next(sectorId: number): Entry | null {
      const r = after.get(sectorId, cursor.get(sectorId) ?? 0) as Row | null;
      if (!r) return null;
      cursor.set(sectorId, r.seq);
      return decode(r);
    },
  };
}

/**
 * A journal watcher (journal rules 8 and 10). The room's message is only its wake-up: the watcher reads the journal
 * itself, and each entry of the sector it has not seen reaches `onEntry` exactly once, in seq order, whether the room
 * handed over every message or only the newest. `types` names the types it wants; null wants all of them. An error from
 * `onEntry` stops this wake; the failed entry is retried on the next wake before any later entry.
 */
export function journalWatcher(db: Database, types: ((type: string) => boolean) | null, onEntry: (e: Entry) => void): (sectorId: number) => void {
  const follow = followJournal(db);
  const pending = new Map<number, Entry>();
  return (sectorId: number) => {
    for (let e = pending.get(sectorId) ?? follow.next(sectorId); e !== null; e = follow.next(sectorId)) {
      pending.set(sectorId, e);
      if (types === null || types(e.type)) onEntry(e);
      pending.delete(sectorId);
    }
  };
}

/**
 * The user rates an entry, up or down, or comments on it. Written as `user.feedback` in that entry's mission (journal
 * "Routes"). At least one of the rating and the comment is needed.
 */
export function rateEntry(db: Database, id: number, f: { rating?: "up" | "down"; comment?: string }): number {
  const e = row(z.object({ seq: z.number(), sector_id: z.number(), mission_id: z.number().nullable() }), db.query("SELECT seq, sector_id, mission_id FROM journal WHERE id = ?").get(id));
  if (!e) throw new Error(`no journal entry ${id}`);
  if (f.rating === undefined && f.comment === undefined) throw new Error("a rating, a comment, or both");
  return append(db, {
    sector_id: e.sector_id,
    mission_id: e.mission_id,
    type: "user.feedback",
    by: { kind: "user" },
    content: { about: e.seq, rating: f.rating ?? null, comment: f.comment ?? null },
  });
}

export type Fill = z.infer<(typeof SCHEMAS)["fill"]>;

/** Every fill citing this action. There is no second copy that could disagree. */
export const fillsOf = (db: Database, actionId: string): Fill[] =>
  (db.query("SELECT content FROM journal WHERE type = 'fill' AND cause = ? ORDER BY seq").all(actionId) as { content: string }[]).map(
    (r) => JSON.parse(r.content) as Fill
  );
