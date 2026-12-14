import type { Database } from "bun:sqlite";
import { StaleMove, type MoneyWire } from "@agentix/kernel";
import { append } from "../activity/journal";
import type { SandboxPort } from "../ports";
import { accounts, post, postedSeq, type Leg } from "../trading/books";
import { connectFailed, connected, getOrb, statementRead, type Orb } from "./orbs";

export type ThreadCaller = {
  connect(orb: { id: number; sector_id: number; instance_id: number; thread: string; network: string; release_hash: string }): Promise<{ address: string | null }>;
};

export const CONNECT_JOB = "orb.connect";

/**
 * Idempotently posts an orb's opening balances to the double-entry `postings` ledger
 * with a `reconcile.baseline` journal anchor.
 */
export function ensureOpeningPosted(
  db: Database,
  orb: { id: number; sector_id: number },
  openingBalances: readonly MoneyWire[],
  asOf = Date.now(),
  lineIds: string[] = [],
): number | null {
  const entry = `opening:${orb.id}`;
  const existing = postedSeq(db, entry, orb.id);
  if (existing !== null) return existing;
  const nonZero = openingBalances.filter((m) => BigInt(m.amount) !== 0n);
  if (!nonZero.length) return null;
  const seq = append(db, {
    sector_id: orb.sector_id,
    mission_id: null,
    type: "reconcile.baseline",
    by: { kind: "host" },
    content: {
      orb_id: orb.id,
      balances: nonZero.map((m) => ({ amount: m.amount, asset: m.asset, decimals: m.decimals })),
      as_of: asOf,
      ...(lineIds.length ? { lines: lineIds } : {}),
    },
  });
  const legs: Leg[] = [];
  for (const m of nonZero) {
    legs.push({ account: accounts.asset(m.asset), money: m });
    legs.push({ account: accounts.external, money: { ...m, amount: String(-BigInt(m.amount)) } });
  }
  post(db, { sectorId: orb.sector_id, orbId: orb.id, seq, entry, legs });
  return seq;
}

/**
 * Connects an orb (`created` -> `connected`) by invoking `open_account` + `statement`
 * on its network thread through `SandboxPort`, and posting opening capital to the ledger.
 */
export async function connectOrb(db: Database, orbId: number, sandboxes: Pick<SandboxPort, "call" | "statementOf">): Promise<Orb> {
  const row = db
    .query<{ id: number; sector_id: number; instance_id: number; thread: string; network: string; state: string; release_hash: string; paper: string | null }, [number]>(
      `SELECT o.id, o.sector_id, o.instance_id, i.thread, o.network, o.state, i.release_hash, o.paper
       FROM orbs o JOIN instances i ON i.id = o.instance_id
       WHERE o.id = ?`,
    )
    .get(orbId);
  if (!row) throw new Error(`no orb ${orbId}`);
  if (row.state === "connected") return getOrb(db, orbId);
  if (row.state !== "created") return getOrb(db, orbId);

  const scope = {
    kind: "instance" as const,
    instance_id: row.instance_id,
    release_hash: row.release_hash,
    thread: row.thread,
    orb_id: row.id,
    sector_id: row.sector_id,
  };
  try {
    const paper = row.paper ? (JSON.parse(row.paper) as { starting?: MoneyWire[]; costs?: unknown }) : {};
    const opened = (await sandboxes.call(scope, "open_account", {
      orb_id: row.id,
      ...(paper.starting ? { starting: paper.starting } : {}),
      ...(paper.costs ? { costs: paper.costs } : {}),
    })) as { address?: string | null } | null;
    const stmt = await sandboxes.statementOf(row.id, null);
    const opening = stmt?.balances?.length ? stmt.balances : (paper.starting ?? []);
    const lineIds = (stmt?.lines ?? []).map((l) => l.id);
    db.transaction(() => {
      ensureOpeningPosted(db, { id: row.id, sector_id: row.sector_id }, opening, stmt?.as_of ?? Date.now(), lineIds);
      if (stmt?.next) statementRead(db, row.id, stmt.next);
      connected(db, row.id, opened?.address ?? null);
    }).immediate();
  } catch (error) {
    if (!(error instanceof StaleMove)) {
      connectFailed(db, row.id, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
  return getOrb(db, orbId);
}

/** Generic job handler compatible with any queue runner. */
export function connectHandler(db: () => Database | null, threads: ThreadCaller): (data: unknown) => Promise<void> {
  return async (data) => {
    const { orb_id } = data as { orb_id: number };
    const d = db();
    if (!d) throw new Error("the database isn't open");
    const orb = d
      .query<{ id: number; sector_id: number; instance_id: number; thread: string; network: string; state: string; release_hash: string }, [number]>(
        `SELECT o.id, o.sector_id, o.instance_id, i.thread, o.network, o.state, i.release_hash
         FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ?`,
      )
      .get(orb_id);
    if (!orb || orb.state !== "created") return;
    try {
      const { address } = await threads.connect(orb);
      connected(d, orb.id, address);
    } catch (error) {
      if (error instanceof StaleMove) return;
      connectFailed(d, orb.id, error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
}
