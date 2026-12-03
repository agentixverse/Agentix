import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Amounts, Money, type MoneyWire, rows } from "@agentix/kernel";
import { append } from "./journal";

// The books (docs/reference/laws/reconciliation.mdx#double-entry). Every orb keeps its own accounts, and
// every movement is one entry whose legs cancel out coin by coin, with a trading account per coin
// carrying an exchange. Postings are never changed or deleted: a correction is a new entry.

export type Leg = { account: string; money: MoneyWire };
export class Unbalanced extends Error {}

export const accounts = {
  /** What the orb holds of one coin, on the platform. */
  asset: (asset: string) => `asset:${asset}`,
  /** One open trade's size, in its coin. */
  position: (missionId: number) => `position:${missionId}`,
  /** What the platform charged. */
  fees: "fees",
  /** What you moved in or out. */
  external: "external",
  /** What moved between your own orbs (source: moved). */
  transfer: "transfer",
  /** What the platform did on its own: a liquidation, funding, interest. */
  platform: "platform",
  /** Any difference nobody has explained yet. */
  suspense: "suspense",
  /** One coin's side of an exchange, so each coin balances on its own. */
  trading: (asset: string) => `trading:${asset}`,
};

const negate = (m: MoneyWire): MoneyWire => ({ ...m, amount: String(-BigInt(m.amount)) });

/** Each coin's total over some legs, refusing a coin written in two different decimals. */
function totals(legs: readonly Leg[], entry: string) {
  const sums = new Map<string, { total: bigint; decimals: number }>();
  for (const { money } of legs) {
    const s = sums.get(money.asset);
    if (s && s.decimals !== money.decimals) throw new Unbalanced(`${entry}: ${money.asset} is written in ${s.decimals} and ${money.decimals} decimals`);
    sums.set(money.asset, { total: (s?.total ?? 0n) + BigInt(money.amount), decimals: money.decimals });
  }
  return sums;
}

/**
 * Writes one entry in the caller's transaction, `seq` being the journal entry it records. Refused,
 * with nothing written, unless every coin sums to zero.
 */
export function post(db: Database, e: { sectorId: number; orbId: number; seq: number; entry: string; legs: readonly Leg[] }) {
  const off = [...totals(e.legs, e.entry)].filter(([, s]) => s.total !== 0n);
  if (off.length) throw new Unbalanced(`${e.entry} doesn't balance: ${off.map(([asset, s]) => `${asset} by ${s.total}`).join(", ")}`);
  const insert = db.query("INSERT INTO postings (sector_id, orb_id, seq, entry, account, asset, decimals, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const l of e.legs) {
    if (BigInt(l.money.amount) !== 0n) insert.run(e.sectorId, e.orbId, e.seq, e.entry, l.account, l.money.asset, l.money.decimals, l.money.amount);
  }
}

/**
 * A fill as one entry. Its position moves by what filled: an entry adds, a close or a stop takes
 * away. The orb's coins move by what the venue says moved, the fee included. The fee is charged.
 * Whatever is left in each coin is that coin's side of the exchange, in its trading account.
 */
export function fillLegs(f: { missionId: number; opens: boolean; qty: MoneyWire; fee?: MoneyWire; moved?: readonly MoneyWire[] }): Leg[] {
  // A fee taken from the coin bought was never received, so the position can't be sold back for it.
  const net = f.opens && f.fee?.asset === f.qty.asset ? { ...f.qty, amount: String(BigInt(f.qty.amount) - BigInt(f.fee.amount)) } : f.qty;
  const legs: Leg[] = [{ account: accounts.position(f.missionId), money: f.opens ? net : negate(net) }];
  for (const m of f.moved ?? []) legs.push({ account: accounts.asset(m.asset), money: m });
  if (f.fee && BigInt(f.fee.amount) !== 0n) legs.push({ account: accounts.fees, money: f.fee });
  for (const [asset, s] of totals(legs, "a fill")) {
    if (s.total !== 0n) legs.push({ account: accounts.trading(asset), money: { amount: String(-s.total), asset, decimals: s.decimals } });
  }
  return legs;
}

/** The journal seq an entry was posted under on an orb, or `null` when it never was (one entry posts once). */
export function postedSeq(db: Database, entry: string, orbId: number): number | null {
  const row = db.query<{ seq: number }, [string, number]>("SELECT seq FROM postings WHERE entry = ? AND orb_id = ? LIMIT 1").get(entry, orbId);
  return row ? row.seq : null;
}

const Posting = z.object({ asset: z.string(), decimals: z.number(), amount: z.string() });

/** One account's balance in whole units, for one coin only, on one orb when named. A position's account can hold several coins. */
export function balanceOf(db: Database, account: string, asset: string, orbId?: number): bigint {
  const q = orbId === undefined
    ? db.query("SELECT asset, decimals, amount FROM postings WHERE account = ? AND asset = ?").all(account, asset)
    : db.query("SELECT asset, decimals, amount FROM postings WHERE account = ? AND asset = ? AND orb_id = ?").all(account, asset, orbId);
  return rows(Posting, q).reduce((n, p) => n + BigInt(p.amount), 0n);
}

/** What the orb's coins moved by, by coin: since the journal entry `afterSeq`, or in all. */
export function balancesOf(db: Database, orbId: number, afterSeq = 0): Amounts {
  const legs = rows(Posting, db.query("SELECT asset, decimals, amount FROM postings WHERE orb_id = ? AND account LIKE 'asset:%' AND seq > ? ORDER BY id").all(orbId, afterSeq));
  return new Amounts().addAll(legs.map((p) => Money.of(p.amount, p.asset, p.decimals)));
}

/**
 * Posts a once-only fee-only entry for gas burned by a reverted on-chain send (transfer or swap).
 * Writes `reconcile.posted`, posts balanced native-out / `fees`-in legs, and guards with `entry` + `orb_id`.
 */
export function postGasBurned(
  db: Database,
  input: {
    sectorId: number;
    orbId: number;
    entry: string;
    asset: string;
    decimals?: number;
    feeWei: bigint;
    at?: number;
  },
): number | null {
  if (input.feeWei <= 0n) return null;
  const fee: MoneyWire = {
    amount: input.feeWei.toString(),
    asset: input.asset,
    decimals: input.decimals ?? 18,
  };
  return db.transaction(() => {
    const seen = postedSeq(db, input.entry, input.orbId);
    if (seen !== null) return seen;
    const seq = append(db, {
      sector_id: input.sectorId,
      mission_id: null,
      type: "reconcile.posted",
      by: { kind: "host" },
      content: {
        orb_id: input.orbId,
        line: {
          id: input.entry,
          kind: "transfer",
          moved: [negate(fee)],
          at: input.at ?? Date.now(),
        },
      },
    });
    post(db, {
      sectorId: input.sectorId,
      orbId: input.orbId,
      seq,
      entry: input.entry,
      legs: [
        { account: accounts.asset(fee.asset), money: negate(fee) },
        { account: accounts.fees, money: fee },
      ],
    });
    return seq;
  })();
}
