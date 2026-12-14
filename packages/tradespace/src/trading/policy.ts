import type { Database } from "bun:sqlite";
import { append } from "../activity/journal";
import { setOrbPolicy, type Orb } from "../user/orbs";
import { setSectorPolicy } from "../user/sectors";
import { tradespacePolicy } from "./door";

export { setOrbPolicy, setSectorPolicy };

export function getTradespacePolicy(db: Database) {
  return tradespacePolicy(db);
}

export function setTradespacePolicy(db: Database, policy: unknown) {
  db.transaction(() => {
    db.query("INSERT INTO tradespace_policy (id, policy) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET policy = excluded.policy").run(
      JSON.stringify(policy),
    );
    const live = db.query("SELECT id FROM sectors WHERE mode = 'live' AND state = 'active'").all() as { id: number }[];
    for (const s of live) {
      append(db, { sector_id: s.id, mission_id: null, type: "policy.changed", by: { kind: "user" }, content: { scope: { kind: "tradespace" }, policy } });
    }
  }).immediate();
  return policy;
}

export function updateOrbPolicy(db: Database, orb: Orb, policy: unknown) {
  return setOrbPolicy(db, orb, policy);
}
