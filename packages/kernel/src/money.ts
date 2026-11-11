/**
 * Money that carries its asset; Amounts summed per asset, never across; MoneyWire, the one wire shape; AssetId, type:address.
 *
 * Owns:    —
 * Offers:  Money, Amounts, MoneyWire, AssetId, MixedAssets
 * Asks:    —
 * Spec:    docs/reference/threads/assets.mdx
 * Status:  built
 */
import { z } from "zod";

// Money always carries what it is counted in. Two amounts in different assets can't be added,
// subtracted or compared: that takes a price, and a price is a decision, never an accident.
// The same asset name at different decimals is a different asset.

/** `type:address`, from the agentixverse standard: `paper:usdc`, `erc20:0xA0b8…`, `equity:GOOG`. */
export const AssetId = z.string().regex(/^[a-z0-9_]+:[^\s:]+(:[^\s:]+)*$/, "an asset is named type:address");

/** What crosses a boundary: a thread's reply, a journal row. Amounts are whole numbers in strings. */
export const MoneyWire = z.strictObject({
  amount: z.string().regex(/^-?\d+$/, "an amount is a whole number in a string"),
  asset: AssetId,
  decimals: z.number().int().min(0).max(36),
});
export type MoneyWire = z.infer<typeof MoneyWire>;

export class MixedAssets extends Error {
  constructor(a: Money, b: Money) {
    super(`${a.asset} (${a.decimals} decimals) and ${b.asset} (${b.decimals} decimals) can't be combined without a price`);
  }
}

export class Money {
  private constructor(
    readonly amount: bigint,
    readonly asset: string,
    readonly decimals: number
  ) {}

  static of(amount: bigint | string, asset: string, decimals: number): Money {
    return new Money(typeof amount === "bigint" ? amount : BigInt(amount), asset, decimals);
  }
  static from(w: MoneyWire): Money {
    return new Money(BigInt(w.amount), w.asset, w.decimals);
  }
  static zero(like: { asset: string; decimals: number }): Money {
    return new Money(0n, like.asset, like.decimals);
  }

  sameAs(o: { asset: string; decimals: number }): boolean {
    return this.asset === o.asset && this.decimals === o.decimals;
  }
  private check(o: Money) {
    if (!this.sameAs(o)) throw new MixedAssets(this, o);
  }

  plus(o: Money): Money {
    this.check(o);
    return new Money(this.amount + o.amount, this.asset, this.decimals);
  }
  minus(o: Money): Money {
    this.check(o);
    return new Money(this.amount - o.amount, this.asset, this.decimals);
  }
  negate(): Money {
    return new Money(-this.amount, this.asset, this.decimals);
  }
  compare(o: Money): -1 | 0 | 1 {
    this.check(o);
    return this.amount < o.amount ? -1 : this.amount > o.amount ? 1 : 0;
  }
  gt = (o: Money) => this.compare(o) > 0;
  lt = (o: Money) => this.compare(o) < 0;
  isZero = () => this.amount === 0n;

  toWire(): MoneyWire {
    return { amount: String(this.amount), asset: this.asset, decimals: this.decimals };
  }
  toString() {
    return `${this.amount} ${this.asset}`;
  }
}

/** Amounts in several assets, summed per asset and never across. */
export class Amounts {
  private readonly held = new Map<string, Money>();

  add(m: Money): this {
    const was = this.held.get(m.asset);
    this.held.set(m.asset, was ? was.plus(m) : m);
    return this;
  }
  addAll(ms: Iterable<Money>): this {
    for (const m of ms) this.add(m);
    return this;
  }
  get = (asset: string) => this.held.get(asset);
  assets = () => [...this.held.keys()];
  toWire = (): MoneyWire[] => [...this.held.values()].map((m) => m.toWire());
  /** Per asset, as whole-number strings, for a report. */
  toRecord = (): Record<string, string> => Object.fromEntries([...this.held].map(([a, m]) => [a, String(m.amount)]));

  /** Every asset where the two disagree, counting a missing asset as zero, in asset order. */
  differences(got: Amounts): { asset: string; want: bigint; got: bigint }[] {
    const out: { asset: string; want: bigint; got: bigint }[] = [];
    for (const asset of [...new Set([...this.assets(), ...got.assets()])].sort()) {
      const w = this.get(asset);
      const g = got.get(asset);
      if (w && g) w.compare(g); // the same asset at two decimals is a mismatch, not a sum
      const want = w?.amount ?? 0n;
      const have = g?.amount ?? 0n;
      if (want !== have) out.push({ asset, want, got: have });
    }
    return out;
  }
}
