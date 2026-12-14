import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  MoneyWire,
  RoomRefused,
  row,
  rows,
  type Declared,
  type RoomMessage,
  type Rooms,
} from "@agentix/kernel";
import { AssetList } from "@agentix/modes";
import { BY_KINDS, KILL_LEVELS, KillEntry, KillScope, NARRATIVE, SHAPES, UNWRITTEN, WRITTEN } from "@agentix/spec";

// The sector's append-only record. One schema per type, checked on write.
export { MoneyWire, KILL_LEVELS, KillEntry, KillScope };

const SCHEMAS = {
  ...NARRATIVE,
  ...WRITTEN,
  ...UNWRITTEN,
  "block.unknown": z.strictObject({ block: z.string(), reason: z.string() }),
  "agent.read": z.union([
    z.strictObject({
      thread: z.string(),
      tool: z.string(),
      input: z.unknown().optional(),
      hash: z.string().optional(),
      bytes: z.number().int().optional(),
      failed: z.string().optional(),
    }),
    z.strictObject({ tool: z.string(), input: z.unknown(), answer: z.unknown() }),
  ]),
  signal: z.strictObject({
    close: z.number().optional(),
    key: z.string(),
    deployment_id: z.number(),
    orb_id: z.number(),
    assets: AssetList,
    bar_t: z.number(),
    input: z.strictObject({ thread: z.string(), uri: z.string(), from: z.number(), to: z.number(), fingerprint: z.string() }),
  }),
  no_go: z.strictObject({ key: z.string(), reason: z.string() }),
  "scout.decided": z.strictObject({ key: z.string(), go: z.boolean(), reason: z.string(), brief_hash: z.string(), ms: z.number().int() }),
} as const;

export type EntryType = keyof typeof SCHEMAS;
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

// Live tail listeners (SSE & rooms relay). Runs in a microtask after synchronous SQLite commit.
const tails = new WeakMap<Database, Set<() => void>>();

export function onAppended(db: Database, listener: () => void): () => void {
  let set = tails.get(db);
  if (!set) {
    set = new Set();
    tails.set(db, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

function insert(
  db: Database,
  e: {
    sector_id: number;
    mission_id: number | null;
    deployment_id?: number | null;
    type: string;
    by: By;
    cause?: string | null;
    content: unknown;
    at?: number;
  },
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
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    e.sector_id,
    e.mission_id,
    e.deployment_id ?? null,
    seq,
    e.type,
    e.at ?? now,
    now,
    e.by.kind,
    e.by.id ?? null,
    e.cause ?? null,
    JSON.stringify(e.content),
  );
  const listeners = tails.get(db);
  if (listeners?.size) {
    queueMicrotask(() => {
      for (const fn of listeners) fn();
    });
  }
  return seq;
}

export function append(
  db: Database,
  e: {
    sector_id: number;
    mission_id: number | null;
    deployment_id?: number | null;
    type: EntryType;
    by: By;
    cause?: string | null;
    content: unknown;
    at?: number;
  },
): number {
  if (!Object.hasOwn(SCHEMAS, e.type)) throw new Error(`${e.type} isn't an entry type the host writes`);
  return insert(db, { ...e, content: SCHEMAS[e.type].parse(e.content) });
}

export function appendAsThread(
  db: Database,
  thread: { name: string; contributes?: { journal_types?: Record<string, unknown> } },
  e: { sector_id: number; mission_id: number | null; deployment_id?: number | null; type: string; cause?: string | null; content: unknown; at?: number },
  validate?: (schema: unknown, content: unknown) => string | null,
): number {
  const prefix = `${thread.name}.`;
  if (!e.type.startsWith(prefix) || e.type.length === prefix.length) {
    throw new Error(`${thread.name} writes only ${prefix}<name> entries, not ${e.type}`);
  }
  const declared = thread.contributes?.journal_types?.[e.type.slice(prefix.length)];
  if (declared === undefined) throw new Error(`${thread.name} doesn't declare ${e.type} in contributes.journal_types`);
  if (validate) {
    const err = validate(declared, e.content);
    if (err) throw new Error(`${e.type} doesn't fit its declared shape: ${err}`);
  }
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

export const journalRoom = (sectorId: number, missionId: number | null): string =>
  missionId === null ? `journal.${sectorId}` : `journal.${sectorId}.${missionId}`;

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

export function journalRooms(): Declared[] {
  return [
    { thread: "host", pattern: "journal.{sector}", check: entryCheck },
    { thread: "host", pattern: "journal.{sector}.{mission}", check: entryCheck },
  ];
}

const HOST_PUBLISHER = { thread: "host", orb: 0, source: "host" };

function recentIn(db: Database, sectorId: number, missionId: number | null, count: number): Entry[] {
  const found =
    missionId === null
      ? db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id IS NULL ORDER BY seq DESC LIMIT ?").all(sectorId, count)
      : db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id = ? ORDER BY seq DESC LIMIT ?").all(sectorId, missionId, count);
  return (found as Row[]).map(decode);
}

export function relayJournal(db: Database, rooms: Rooms, log?: (event: string, detail?: Record<string, unknown>) => void): () => void {
  let read = (db.query("SELECT COALESCE(MAX(id), 0) AS id FROM journal").get() as { id: number }).id;
  return onAppended(db, () => {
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
      } catch (err) {
        if (!(err instanceof RoomRefused)) throw err;
        log?.("relay", { room, firstJournalId: items[0]?.id, error: err.message });
      }
    }
  });
}

export function joinJournal(
  rooms: Rooms,
  who: { sector: number } | "host",
  room: string,
  o: { name: string },
  handler: (m: RoomMessage) => void | Promise<void>,
): () => void {
  const found = /^journal\.(\d+)(?:\.\d+)?$/.exec(room);
  if (!found) throw new RoomRefused(`${room} isn't a journal room`);
  if (who !== "host" && Number(found[1]) !== who.sector) throw new RoomRefused(`${room} is private to sector ${found[1]}`);
  return rooms.subscribe(room, { last: 1, who: "host", name: o.name }, handler);
}

export const readJournal = (db: Database, sectorId: number, afterSeq = 0, limit = 500): Entry[] =>
  (db.query("SELECT * FROM journal WHERE sector_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sectorId, afterSeq, limit) as Row[]).map(decode);

export function readJournalDesc(
  db: Database,
  sectorId: number,
  o: { beforeSeq?: number; limit?: number; excludeAgentRead?: boolean } = {},
): Entry[] {
  const page = Math.min(Math.max(1, Math.floor(o.limit ?? 60)), 500);
  const filter = o.excludeAgentRead !== false ? " AND type != 'agent.read'" : "";
  const sql =
    o.beforeSeq !== undefined
      ? `SELECT * FROM journal WHERE sector_id = ?${filter} AND seq < ? ORDER BY seq DESC LIMIT ?`
      : `SELECT * FROM journal WHERE sector_id = ?${filter} ORDER BY seq DESC LIMIT ?`;
  const args = o.beforeSeq !== undefined ? [sectorId, o.beforeSeq, page] : [sectorId, page];
  return (db.query(sql).all(...args) as Row[]).map(decode);
}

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

export function journalWindow(db: Database, o: { sector_id: number; mission_id: number; limit?: number }): Entry[] {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 200)), 200);
  return recentIn(db, o.sector_id, o.mission_id, n).reverse();
}

export function deploymentWindow(db: Database, o: { sector_id: number; deployment_id: number; limit?: number }): Entry[] {
  const n = Math.min(Math.max(1, Math.floor(o.limit ?? 200)), 200);
  return (db.query("SELECT * FROM journal WHERE sector_id = ? AND deployment_id = ? ORDER BY seq DESC LIMIT ?").all(o.sector_id, o.deployment_id, n) as Row[])
    .map(decode)
    .reverse();
}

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
    db.query(`SELECT * FROM journal WHERE sector_id = ? AND ${whereMission} AND type != 'agent.read'${whereSeq} ORDER BY seq DESC LIMIT ?`).all(...args),
  );
  return { entries: list.map((r) => bodyOf(decode(r))) };
}

export const readMissionJournal = (db: Database, missionId: number, afterSeq = 0, limit = 500): Entry[] => {
  const m = db.query("SELECT sector_id FROM missions WHERE id = ?").get(missionId) as { sector_id: number } | null;
  if (!m) return [];
  const page = Math.min(Math.max(Math.floor(limit), 1), 500);
  return (db.query("SELECT * FROM journal WHERE sector_id = ? AND mission_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(m.sector_id, missionId, afterSeq, page) as Row[]).map(decode);
};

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

export const fillsOf = (db: Database, actionId: string): Fill[] =>
  (db.query("SELECT content FROM journal WHERE type = 'fill' AND cause = ? ORDER BY seq").all(actionId) as { content: string }[]).map(
    (r) => JSON.parse(r.content) as Fill,
  );
