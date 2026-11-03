import type { Database } from "bun:sqlite";
import type { Sandboxes } from "../sandbox/sandboxes";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { liftKill, raiseKill } from "../trading/kills";
import { append, type By } from "../trading/journal";
import { Amounts, Money, type MoneyWire, sqlList } from "@agentix/kernel";
import { ACTION_IN_FLIGHT } from "../lifecycle/machines";

const REFLEX: By = { kind: "reflex" };

type Baseline = { seq: number; balances: MoneyWire[] };

function baselineOf(d: Database, sectorId: number, orbId: number): Baseline | null {
  const row = d
    .query("SELECT seq, content FROM journal WHERE sector_id = ? AND type = 'reconcile.baseline' AND json_extract(content, '$.orb_id') = ? ORDER BY seq DESC LIMIT 1")
    .get(sectorId, orbId) as { seq: number; content: string } | null;
  return row && { seq: row.seq, balances: (JSON.parse(row.content) as { balances: MoneyWire[] }).balances };
}

// A balance change no action explains: on venues that hold their own keys, money can move without
// Agentix. An action in flight may be the explanation, so this only rules once they have settled.
// The verdict compares two readings, the record and the thread, so they must be of one moment:
// nothing in flight before the read, and no action at all started since. Actions are only ever
// added, so their count says whether anything happened in between.
export async function reconcileOrb(d: Database, sandboxes: Pick<Sandboxes, "balancesOf">, orb: { id: number; sector_id: number }) {
  const busy = () => d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_IN_FLIGHT)} LIMIT 1`).get(orb.id);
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
    const expected = new Amounts().addAll(base.balances.map(Money.from));
    const fills = d
      .query(`SELECT j.content FROM journal j JOIN actions a ON a.id = j.cause WHERE j.type = 'fill' AND a.orb_id = ? AND j.seq > ?`)
      .all(orb.id, base.seq) as { content: string }[];
    for (const f of fills) expected.addAll(((JSON.parse(f.content) as { moved?: MoneyWire[] }).moved ?? []).map(Money.from));
    const reported = new Amounts().addAll(report.balances.map(Money.from));
    for (const { asset, want, got } of expected.differences(reported)) {
      const halted = d.query("SELECT 1 FROM journal WHERE type = 'reconcile.unexplained' AND cause = ?").get(`reconcile:${orb.id}:${base.seq}:${asset}`);
      if (!halted) {
        append(d, { sector_id: orb.sector_id, type: "reconcile.unexplained", by: REFLEX, cause: `reconcile:${orb.id}:${base.seq}:${asset}`, content: { orb_id: orb.id, asset, expected: String(want), reported: String(got), as_of: report.as_of } });
        raiseKill(d, orb.sector_id, { reason: "unexplained_money", scope: { kind: "orb", id: orb.id }, why: `${asset} is ${got}, and the record explains ${want}` }, REFLEX);
      }
    }
  }).immediate();
}

/** You looked. What the thread reports now is the new starting point. */
export async function acceptBalances(d: Database, sandboxes: Pick<Sandboxes, "balancesOf">, orb: { id: number; sector_id: number }) {
  const report = await sandboxes.balancesOf(orb.id);
  d.transaction(() => {
    append(d, { sector_id: orb.sector_id, type: "reconcile.baseline", by: { kind: "user" }, content: { orb_id: orb.id, balances: report.balances, as_of: report.as_of } });
    // Accepting the balance is the condition this kill ends on; lifting it by hand isn't allowed.
    liftKill(d, orb.sector_id, `unexplained_money:orb-${orb.id}`, "you looked, and accepted the balance", { kind: "user" }, "conditionMet");
  }).immediate();
}
