import type { Database } from "bun:sqlite";
import { append } from "../trading/journal";
import { tradespacePolicy } from "../trading/door";

/** The tradespace's own policy (build plan 8.1b): the first layer. It applies to live sectors only. */
export function getTradespacePolicy(db: Database) {
  return tradespacePolicy(db);
}

/** Each change is on the record of every live sector it governs, as a tradespace-scope event (packages/spec/schemas/journal.policy-changed.schema.json). */
export function setTradespacePolicy(db: Database, policy: unknown) {
  db.transaction(() => {
    db.query("UPDATE tradespace_policy SET policy = ? WHERE id = 1").run(JSON.stringify(policy));
    const live = db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all() as { id: number }[];
    for (const s of live) append(db, { sector_id: s.id, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "tradespace" }, policy } });
  }).immediate();
  return policy;
}
