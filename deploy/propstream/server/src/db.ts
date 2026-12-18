// The arena's SQLite ledger. WAL, foreign keys on, and migrations keyed by `user_version` so opening is idempotent.
// Money is TEXT: shannons as integer strings. Nothing here is a float.
import { Database } from "bun:sqlite";

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE rounds (
    id INTEGER PRIMARY KEY,
    phase TEXT NOT NULL CHECK (phase IN ('cool_off','active','settling','settled','cancelled','voided')),
    cool_off_start INTEGER NOT NULL,
    active_start INTEGER NOT NULL,
    active_end INTEGER NOT NULL,
    reason TEXT
  );
  CREATE TABLE entries (
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    player TEXT NOT NULL,
    node_pubkey TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('awaiting_payment','paid','late','expired')),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (round_id, player)
  );
  CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    player TEXT NOT NULL,
    ask TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued','filled','rejected','cancelled')),
    reason TEXT,
    placed_at INTEGER NOT NULL
  );
  CREATE TABLE positions (
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    player TEXT NOT NULL,
    pair TEXT NOT NULL,
    position TEXT NOT NULL,
    PRIMARY KEY (round_id, player, pair)
  );
  CREATE TABLE fills (
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    order_id TEXT NOT NULL,
    player TEXT NOT NULL,
    fill TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE obligations (
    id TEXT PRIMARY KEY,
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    player TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('buy_in','payout','refund','late_credit')),
    amount_shannons TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('awaiting_payment','received','expired','owed','sending','pending_reconcile','sent','claimable')),
    payment_hash TEXT,
    preimage TEXT,
    invoice TEXT,
    error TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX obligations_once ON obligations (round_id, player, kind);
  CREATE TABLE fiber_payments (
    payment_hash TEXT PRIMARY KEY,
    obligation_id TEXT NOT NULL REFERENCES obligations(id),
    direction TEXT NOT NULL CHECK (direction IN ('in','out')),
    status TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  `,
  // v2 (m4a): an order is found by the player's own action_id (the spec's idempotency key), and a settled round
  // keeps each player's final placement for last_result.
  `
  ALTER TABLE orders ADD COLUMN action_id TEXT;
  CREATE UNIQUE INDEX orders_action ON orders (player, action_id) WHERE action_id IS NOT NULL;
  CREATE TABLE results (
    round_id INTEGER NOT NULL REFERENCES rounds(id),
    player TEXT NOT NULL,
    placement INTEGER NOT NULL,
    PRIMARY KEY (round_id, player)
  );
  `,
];

export function openDb(path = ":memory:"): Database {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: Database): void {
  const at = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = at; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
}

export type ObligationRow = {
  id: string;
  round_id: number;
  player: string;
  kind: "buy_in" | "payout" | "refund" | "late_credit";
  amount_shannons: string;
  status: "awaiting_payment" | "received" | "expired" | "owed" | "sending" | "pending_reconcile" | "sent" | "claimable";
  payment_hash: string | null;
  preimage: string | null;
  invoice: string | null;
  error: string | null;
  updated_at: number;
};

export type RoundRow = { id: number; phase: string; cool_off_start: number; active_start: number; active_end: number; reason: string | null };
export type OrderRow = { id: string; round_id: number; player: string; ask: string; status: "queued" | "filled" | "rejected" | "cancelled"; reason: string | null; placed_at: number; action_id: string | null };
export type EntryRow = { round_id: number; player: string; node_pubkey: string; status: string; joined_at: number };
