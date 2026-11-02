import type { Database } from "bun:sqlite";
import { z } from "zod";

// The sector's append-only record. One schema per type, checked on write, so a row can't say
// POSITION_EXITED and carry anything else (17 F02). The database refuses updates and deletes.
export const Money = z.strictObject({
  amount: z.string().regex(/^-?\d+$/),
  asset: z.string().min(1),
  decimals: z.number().int().min(0).max(36),
});
export type Money = z.infer<typeof Money>;

const Scope = z.strictObject({ kind: z.enum(["sector", "orb"]), id: z.number().int() });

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
    qty: Money,
    price: z.string(),
    fee: Money.optional(),
    pnl: Money.optional(),
    moved: z.array(Money).optional(),
    simulated: z.boolean(),
  }),
  "fill.not_applied": z.strictObject({ action_id: z.string(), reason: z.string(), said: z.unknown() }),
  "action.written_off": z.strictObject({ action_id: z.string(), note: z.string() }),
  halt: z.strictObject({ scope: Scope, key: z.string(), reason: z.string() }),
  "halt.lifted": z.strictObject({ scope: Scope, key: z.string(), reason: z.string() }),
  "force_exit": z.strictObject({ scope: Scope, reason: z.string() }),
  "policy.changed": z.strictObject({ scope: Scope, policy: z.unknown() }),
  signal: z.strictObject({
    key: z.string(),
    deployment_id: z.number(),
    orb_id: z.number(),
    pair: z.string(),
    bar_t: z.number(),
    input: z.strictObject({ thread: z.string(), uri: z.string(), from: z.number(), to: z.number(), tape_hash: z.string() }),
  }),
  no_go: z.strictObject({ key: z.string(), reason: z.string() }),
  "scout.decided": z.strictObject({ key: z.string(), go: z.boolean(), reason: z.string(), brief_hash: z.string(), ms: z.number().int() }),
  chat: z.strictObject({ mission_id: z.number(), text: z.string() }),
  "manager.said": z.strictObject({ mission_id: z.number(), text: z.string(), through_seq: z.number().int() }),
  "manager.failed": z.strictObject({ mission_id: z.number(), reason: z.string(), through_seq: z.number().int() }),
  "block.unknown": z.strictObject({ block: z.string(), reason: z.string() }),
  "reconcile.baseline": z.strictObject({ orb_id: z.number(), balances: z.array(Money), as_of: z.number() }),
  "reconcile.unexplained": z.strictObject({ orb_id: z.number(), asset: z.string(), expected: z.string(), reported: z.string(), as_of: z.number() }),
} as const;

export type EntryType = keyof typeof SCHEMAS;
export type By = { kind: "reflex" | "scout" | "manager" | "user" | "host" | "thread" | "policy"; id?: string };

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

// What decides now. The wall clock unless this database is a studio test's, on the tape clock.
const clocks = new WeakMap<Database, () => number>();
export const useClock = (db: Database, clock: () => number) => void clocks.set(db, clock);
export const nowFor = (db: Database) => (clocks.get(db) ?? Date.now)();

export function append(
  db: Database,
  e: { sector_id: number; type: EntryType; by: By; cause?: string | null; content: unknown; at?: number }
): void {
  const content = SCHEMAS[e.type].parse(e.content);
  const { seq } = db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM journal WHERE sector_id = ?").get(e.sector_id) as { seq: number };
  const now = nowFor(db);
  db.query(
    `INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, by_id, cause, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(e.sector_id, seq, e.type, e.at ?? now, now, e.by.kind, e.by.id ?? null, e.cause ?? null, JSON.stringify(content));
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
