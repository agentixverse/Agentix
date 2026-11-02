import type { Database } from "bun:sqlite";
import type { Sandboxes } from "../sandbox/sandboxes";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { RECONCILE as KEY, liftHalt, raiseHalt } from "../trading/halts";
import { append, type By, type Money } from "../trading/journal";

const REFLEX: By = { kind: "reflex" };

type Baseline = { seq: number; balances: Money[] };

function baselineOf(d: Database, sectorId: number, orbId: number): Baseline | null {
  const row = d
    .query("SELECT seq, content FROM journal WHERE sector_id = ? AND type = 'reconcile.baseline' AND json_extract(content, '$.orb_id') = ? ORDER BY seq DESC LIMIT 1")
    .get(sectorId, orbId) as { seq: number; content: string } | null;
  return row && { seq: row.seq, balances: (JSON.parse(row.content) as { balances: Money[] }).balances };
}

// A balance change no action explains: on venues that hold their own keys, money can move without
// Agentix. An action in flight may be the explanation, so this only rules once they have settled.
// The verdict compares two readings, the record and the thread, so they must be of one moment:
// nothing in flight before the read, and no action at all started since. Actions are only ever
// added, so their count says whether anything happened in between.
export async function reconcileOrb(d: Database, sandboxes: Pick<Sandboxes, "balancesOf">, orb: { id: number; sector_id: number }) {
  const busy = () => d.query("SELECT 1 FROM actions WHERE orb_id = ? AND state IN ('requested', 'sent', 'unknown', 'resting') LIMIT 1").get(orb.id);
  const count = () => (d.query("SELECT COUNT(*) AS n FROM actions WHERE orb_id = ?").get(orb.id) as { n: number }).n;
  if (busy()) return;
  const before = count();
  let report;
  try {
    report = await sandboxes.balancesOf(orb.id);
  } catch (error) {
    if (error instanceof ThreadUnavailable) return;
    throw error;
  }
  d.transaction(() => {
    if (busy() || count() !== before) return; // something happened while we were asking
    const base = baselineOf(d, orb.sector_id, orb.id);
    if (!base) {
      append(d, { sector_id: orb.sector_id, type: "reconcile.baseline", by: REFLEX, content: { orb_id: orb.id, balances: report.balances, as_of: report.as_of } });
      return;
    }
    const expected = new Map(base.balances.map((b) => [b.asset, BigInt(b.amount)]));
    const fills = d
      .query(`SELECT j.content FROM journal j JOIN actions a ON a.id = j.cause WHERE j.type = 'fill' AND a.orb_id = ? AND j.seq > ?`)
      .all(orb.id, base.seq) as { content: string }[];
    for (const f of fills) {
      for (const m of (JSON.parse(f.content) as { moved?: Money[] }).moved ?? []) {
        expected.set(m.asset, (expected.get(m.asset) ?? 0n) + BigInt(m.amount));
      }
    }
    const reported = new Map(report.balances.map((b) => [b.asset, BigInt(b.amount)]));
    for (const asset of new Set([...expected.keys(), ...reported.keys()])) {
      const want = expected.get(asset) ?? 0n;
      const got = reported.get(asset) ?? 0n;
      if (want === got) continue;
      const halted = d.query("SELECT 1 FROM journal WHERE type = 'reconcile.unexplained' AND cause = ?").get(`reconcile:${orb.id}:${base.seq}:${asset}`);
      if (!halted) {
        append(d, { sector_id: orb.sector_id, type: "reconcile.unexplained", by: REFLEX, cause: `reconcile:${orb.id}:${base.seq}:${asset}`, content: { orb_id: orb.id, asset, expected: String(want), reported: String(got), as_of: report.as_of } });
        raiseHalt(d, orb.sector_id, { kind: "orb", id: orb.id }, KEY, `${asset} is ${got}, and the record explains ${want}`, REFLEX);
      }
    }
  }).immediate();
}

/** You looked. What the thread reports now is the new starting point. */
export async function acceptBalances(d: Database, sandboxes: Pick<Sandboxes, "balancesOf">, orb: { id: number; sector_id: number }) {
  const report = await sandboxes.balancesOf(orb.id);
  d.transaction(() => {
    append(d, { sector_id: orb.sector_id, type: "reconcile.baseline", by: { kind: "user" }, content: { orb_id: orb.id, balances: report.balances, as_of: report.as_of } });
    liftHalt(d, orb.sector_id, { kind: "orb", id: orb.id }, KEY, "you looked, and accepted the balance", { kind: "user" });
  }).immediate();
}
