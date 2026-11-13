import type { Database } from "bun:sqlite";
import { z } from "zod";
import { MoneyWire } from "@agentix/kernel";
import { AssetList } from "../modes/assets";
import { KILL_LEVELS, KillEntry, KillScope, WRITTEN } from "@agentix/spec";

// The sector's append-only record. One schema per type, checked on write, so a row can't say
// POSITION_EXITED and carry anything else (17 F02). The database refuses updates and deletes.
// One shape for money on the wire, everywhere: the journal, thread replies, the API.
export { MoneyWire };

// A kill's shape, and every entry type whose writer agrees with the page, moved to @agentix/spec
// (build plan 6.1b). Their names stay here.
export { KILL_LEVELS, KillEntry, KillScope };

// Entries written before build plan M2a say `pair`, and before M2b `side` where a trade now is. They
// never change: whoever reads them takes either. A trade is its mode's JSON, as sent.
const Trade = z.record(z.string(), z.unknown());
const SCHEMAS = {
  ...WRITTEN,
  // Written here in their old shape until the step named, where the page's shape replaces them
  // (context/reports/6.1b.md lists each difference).
  "mission.started": z.strictObject({ mission_id: z.number(), orb_id: z.number(), assets: AssetList, trade: Trade }), // 6.7c
  "mission.closed": z.strictObject({ mission_id: z.number() }), // 6.7c
  "block.unknown": z.strictObject({ block: z.string(), reason: z.string() }), // 6.8b
  "agent.read": z.strictObject({ thread: z.string(), tool: z.string(), input: z.unknown().optional(), hash: z.string().optional(), bytes: z.number().int().optional(), failed: z.string().optional() }), // 6.7b
  chat: z.strictObject({ mission_id: z.number(), text: z.string() }), // 6.7a: the mission moves to its column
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
  "manager.said": z.strictObject({ mission_id: z.number(), text: z.string(), through_seq: z.number().int() }), // 6.7b
  "manager.failed": z.strictObject({ mission_id: z.number(), reason: z.string(), through_seq: z.number().int() }), // 6.7b
} as const;

export type EntryType = keyof typeof SCHEMAS;
/** Who wrote an entry, started a mission or asked for an action. */
export const BY_KINDS = ["reflex", "scout", "manager", "compliance", "user", "host", "thread", "policy", "assistant"] as const;
export type By = { kind: (typeof BY_KINDS)[number]; id?: string };

export type Entry = {
  id: number;
  sector_id: number;
  seq: number;
  type: EntryType;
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

export function append(
  db: Database,
  e: { sector_id: number; type: EntryType; by: By; cause?: string | null; content: unknown; at?: number }
): number {
  const content = SCHEMAS[e.type].parse(e.content);
  const { seq } = db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM journal WHERE sector_id = ?").get(e.sector_id) as { seq: number };
  const now = Date.now();
  db.query(
    `INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, by_id, cause, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(e.sector_id, seq, e.type, e.at ?? now, now, e.by.kind, e.by.id ?? null, e.cause ?? null, JSON.stringify(content));
  const tail = tails.get(db);
  if (tail) queueMicrotask(tail);
  return seq;
}

type Row = Omit<Entry, "by" | "content"> & { by_kind: By["kind"]; by_id: string | null; content: string };
const decode = ({ by_kind, by_id, content, ...r }: Row): Entry => ({
  ...r,
  by: { kind: by_kind, ...(by_id ? { id: by_id } : {}) },
  content: JSON.parse(content),
});

export const readJournal = (db: Database, sectorId: number, afterSeq = 0, limit = 500) =>
  (db.query("SELECT * FROM journal WHERE sector_id = ? AND seq > ? ORDER BY seq LIMIT ?").all(sectorId, afterSeq, limit) as Row[]).map(decode);

export type Fill = z.infer<(typeof SCHEMAS)["fill"]>;

/** Every fill citing this action. There is no second copy that could disagree. */
export const fillsOf = (db: Database, actionId: string): Fill[] =>
  (db.query("SELECT content FROM journal WHERE type = 'fill' AND cause = ? ORDER BY seq").all(actionId) as { content: string }[]).map(
    (r) => JSON.parse(r.content) as Fill
  );
