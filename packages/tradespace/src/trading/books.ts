import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Amounts, Money, rows, type MoneyWire } from "@agentix/kernel";

export type Leg = { account: string; money: MoneyWire };
export class Unbalanced extends Error {}

export const accounts = {
  asset: (asset: string) => `asset:${asset}`,
  position: (missionId: number) => `position:${missionId}`,
  fees: "fees",
  external: "external",
  transfer: "transfer",
  platform: "platform",
  suspense: "suspense",
  trading: (asset: string) => `trading:${asset}`,
};

const negate = (m: MoneyWire): MoneyWire => ({ ...m, amount: String(-BigInt(m.amount)) });

function totals(legs: readonly Leg[], entry: string) {
  const sums = new Map<string, { total: bigint; decimals: number }>();
  for (const { money } of legs) {
    const s = sums.get(money.asset);
    if (s && s.decimals !== money.decimals) {
      throw new Unbalanced(`${entry}: ${money.asset} is written in ${s.decimals} and ${money.decimals} decimals`);
    }
    sums.set(money.asset, { total: (s?.total ?? 0n) + BigInt(money.amount), decimals: money.decimals });
  }
  return sums;
}

export function post(db: Database, e: { sectorId: number; orbId: number; seq: number; entry: string; legs: readonly Leg[] }): void {
  const off = [...totals(e.legs, e.entry)].filter(([, s]) => s.total !== 0n);
  if (off.length) throw new Unbalanced(`${e.entry} doesn't balance: ${off.map(([asset, s]) => `${asset} by ${s.total}`).join(", ")}`);
  const insert = db.query("INSERT INTO postings (sector_id, orb_id, seq, entry, account, asset, decimals, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const l of e.legs) {
    if (BigInt(l.money.amount) !== 0n) {
      insert.run(e.sectorId, e.orbId, e.seq, e.entry, l.account, l.money.asset, l.money.decimals, l.money.amount);
    }
  }
}

export function fillLegs(f: { missionId: number; opens: boolean; qty: MoneyWire; fee?: MoneyWire; moved?: readonly MoneyWire[] }): Leg[] {
  const net = f.opens && f.fee?.asset === f.qty.asset ? { ...f.qty, amount: String(BigInt(f.qty.amount) - BigInt(f.fee.amount)) } : f.qty;
  const legs: Leg[] = [{ account: accounts.position(f.missionId), money: f.opens ? net : negate(net) }];
  for (const m of f.moved ?? []) legs.push({ account: accounts.asset(m.asset), money: m });
  if (f.fee && BigInt(f.fee.amount) !== 0n) legs.push({ account: accounts.fees, money: f.fee });
  for (const [asset, s] of totals(legs, "a fill")) {
    if (s.total !== 0n) legs.push({ account: accounts.trading(asset), money: { amount: String(-s.total), asset, decimals: s.decimals } });
  }
  return legs;
}

export function postedSeq(db: Database, entry: string, orbId: number): number | null {
  const r = db.query<{ seq: number }, [string, number]>("SELECT seq FROM postings WHERE entry = ? AND orb_id = ? LIMIT 1").get(entry, orbId);
  return r ? r.seq : null;
}

const Posting = z.object({ asset: z.string(), decimals: z.number(), amount: z.string() });

export function balanceOf(db: Database, account: string, asset: string, orbId?: number): bigint {
  const q =
    orbId === undefined
      ? db.query("SELECT asset, decimals, amount FROM postings WHERE account = ? AND asset = ?").all(account, asset)
      : db.query("SELECT asset, decimals, amount FROM postings WHERE account = ? AND asset = ? AND orb_id = ?").all(account, asset, orbId);
  return rows(Posting, q).reduce((n, p) => n + BigInt(p.amount), 0n);
}

export function balancesOf(db: Database, orbId: number, afterSeq = 0): Amounts {
  const legs = rows(
    Posting,
    db.query("SELECT asset, decimals, amount FROM postings WHERE orb_id = ? AND account LIKE 'asset:%' AND seq > ? ORDER BY id").all(orbId, afterSeq),
  );
  return new Amounts().addAll(legs.map((p) => Money.of(p.amount, p.asset, p.decimals)));
}
