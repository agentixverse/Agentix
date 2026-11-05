import type { Database } from "bun:sqlite";
import { z } from "zod";
import { MoneyWire } from "@agentix/kernel";

// The sector's append-only record. One schema per type, checked on write, so a row can't say
// POSITION_EXITED and carry anything else (17 F02). The database refuses updates and deletes.
// One shape for money on the wire, everywhere: the journal, thread replies, the API.
export { MoneyWire };

const Scope = z.strictObject({ kind: z.enum(["sector", "orb"]), id: z.number().int() });

// A kill's shape, here so the journal can check it on write; its rules live in kills.ts.
/** Each name says what is still allowed. */
export const KILL_LEVELS = ["reduce", "flatten", "freeze"] as const;
export const KillScope = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tradespace") }),
  z.strictObject({ kind: z.enum(["sector", "orb", "strategy", "mission"]), id: z.number().int() }),
  z.strictObject({ kind: z.literal("release"), hash: z.string().min(1) }),
]);
export const KillEntry = z.strictObject({ id: z.string(), reason: z.string(), scope: KillScope, level: z.enum(KILL_LEVELS), why: z.string() });

const SCHEMAS = {
  "mission.started": z.strictObject({ mission_id: z.number(), orb_id: z.number(), pair: z.string(), side: z.enum(["buy", "sell"]) }),
  "mission.closed": z.strictObject({ mission_id: z.number() }),
  blocked: z.strictObject({ orb_id: z.number(), pair: z.string().optional(), reason: z.string() }),
  refused: z.strictObject({ mission_id: z.number().nullable(), effect: z.string(), step: z.string(), reason: z.string() }),
  fill: z.strictObject({
    action_id: z.string(),
    mission_id: z.number(),
    pair: z.string(),
    side: z.enum(["buy", "sell"]),
    qty: MoneyWire,
    price: z.string(),
    fee: MoneyWire.optional(),
    pnl: MoneyWire.optional(),
    moved: z.array(MoneyWire).optional(),
    simulated: z.boolean(),
  }),
  "fill.not_applied": z.strictObject({ action_id: z.string(), reason: z.string(), said: z.unknown() }),
  "action.written_off": z.strictObject({ action_id: z.string(), note: z.string() }),
  kill: KillEntry,
  "kill.lifted": z.strictObject({ id: z.string(), why: z.string() }),
  "policy.changed": z.strictObject({ scope: Scope, policy: z.unknown() }),
  signal: z.strictObject({
    key: z.string(),
    deployment_id: z.number(),
    orb_id: z.number(),
    pair: z.string(),
    bar_t: z.number(),
    input: z.strictObject({ thread: z.string(), uri: z.string(), from: z.number(), to: z.number(), fingerprint: z.string() }),
  }),
  no_go: z.strictObject({ key: z.string(), reason: z.string() }),
  "scout.decided": z.strictObject({ key: z.string(), go: z.boolean(), reason: z.string(), brief_hash: z.string(), ms: z.number().int() }),
  chat: z.strictObject({ mission_id: z.number(), text: z.string() }),
  "manager.said": z.strictObject({ mission_id: z.number(), text: z.string(), through_seq: z.number().int() }),
  "manager.failed": z.strictObject({ mission_id: z.number(), reason: z.string(), through_seq: z.number().int() }),
  "block.unknown": z.strictObject({ block: z.string(), reason: z.string() }),
  "reconcile.baseline": z.strictObject({ orb_id: z.number(), balances: z.array(MoneyWire), as_of: z.number() }),
  "reconcile.unexplained": z.strictObject({ orb_id: z.number(), asset: z.string(), expected: z.string(), reported: z.string(), as_of: z.number() }),
} as const;

export type EntryType = keyof typeof SCHEMAS;
/** Who wrote an entry, started a mission or asked for an action. */
export const BY_KINDS = ["reflex", "scout", "manager", "user", "host", "thread", "policy"] as const;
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
