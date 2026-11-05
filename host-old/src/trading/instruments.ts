import { Money, type MoneyWire } from "@agentix/kernel";
import { DECIMAL, type Instrument, type Quote } from "../threads/market";
import { Refused } from "./door";
import type { Side } from "./positions";

// A venue's rules for one pair, applied before a refusal could reach the venue
// (docs/threads/spec.mdx#instruments). Whole numbers, at 18 places or the amount's own, whichever is more.

const places = (d: string) => (d.split(".")[1] ?? "").length;
const scaled = (d: string, to: number) => {
  const [whole, fraction = ""] = d.split(".");
  return BigInt(whole + fraction.padEnd(to, "0"));
};

/** A size on the lot step, rounded down because a venue must never get more than was asked. Below the minimum is refused. */
export function fitQty(i: Instrument, qty: MoneyWire): MoneyWire {
  if (qty.asset !== i.qty_asset) throw new Refused("instrument", `${i.pair} counts in ${i.qty_asset}, not ${qty.asset}`);
  const at = Math.max(18, qty.decimals, places(i.lot_step), places(i.min_qty));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) throw new Refused("instrument", `${i.pair} has a lot step of zero`);
  // A step finer than the smallest unit has nothing to round.
  const onStep = amount - amount % step;
  if (onStep < scaled(i.min_qty, at)) throw new Refused("instrument", `${qty.amount} is below the minimum of ${i.min_qty} on ${i.pair}, once on its lot step of ${i.lot_step}`);
  return { ...qty, amount: String(onStep / unit) };
}

/** A stop's trigger on the tick, on the side that triggers sooner, since it is there to protect. */
export function fitTrigger(i: Instrument, trigger: string, side: Side): string {
  if (!DECIMAL.test(trigger)) throw new Refused("instrument", `${trigger} isn't a price`);
  const at = Math.max(places(trigger), places(i.tick_size));
  const price = scaled(trigger, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) throw new Refused("instrument", `${i.pair} has a tick of zero`);
  const below = price - price % tick;
  const fitted = side === "buy" || below === price ? below : below + tick;
  const text = String(fitted).padStart(at + 1, "0");
  const whole = text.slice(0, text.length - at);
  const fraction = text.slice(text.length - at).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** Times a decimal string, keeping every digit. */
function times(amount: bigint, decimals: number, by: string): { amount: bigint; decimals: number } {
  return { amount: amount * scaled(by, places(by)), decimals: decimals + places(by) };
}

const venuePrice = (i: Instrument, venue: Quote | null, side: "bid" | "ask") => {
  const price = venue?.[side];
  if (!price) throw new Refused("instrument", `the venue can't say what ${i.pair} costs, and only it knows`);
  return price;
};

/**
 * The most this trade can lose, as far as that can be known, in the asset to value it in. The table
 * is docs/threads/spec.mdx#what-a-usd-limit-measures. An option's or an outcome's price is the
 * venue's, since no price source has one; everything else is valued at your source.
 */
export function atRisk(i: Instrument, side: Side, qty: MoneyWire, venue: Quote | null): Money {
  const n = BigInt(qty.amount);
  const of = (x: { amount: bigint; decimals: number }, asset: string) => Money.of(x.amount, asset, x.decimals);
  const size = times(n, qty.decimals, i.contract_size);
  if (i.kind === "perp" || i.kind === "future" || (i.kind === "option" && side === "sell")) return of(size, i.contract_asset);
  if (i.kind === "option") return of(times(size.amount, size.decimals, venuePrice(i, venue, "ask")), i.price_asset);
  if (i.kind === "outcome" && side === "sell") return of(size, i.settle);
  if (i.kind === "outcome") return of(times(size.amount, size.decimals, venuePrice(i, venue, "ask")), i.price_asset);
  return of(size, i.base);
}

// The price can move between this check and the fill, so an entry is measured a little high.
const BUFFER_BPS = 100n;
export const withBuffer = (usd: bigint) => (usd * (10_000n + BUFFER_BPS) + 9_999n) / 10_000n;

/** What the venue says about this pair now. A venue that serves no quotes has no market state to check. */
export function checkVenue(i: Instrument, qty: MoneyWire, side: Side, venue: Quote | null, now: number) {
  if (i.expiry !== undefined && i.expiry <= now) throw new Refused("instrument", `${i.pair} has expired`);
  if (venue?.closed) throw new Refused("instrument", `the market for ${i.pair} is closed, so nothing new opens`);
  const price = side === "buy" ? venue?.ask : venue?.bid;
  if (i.min_notional && price) {
    const worth = times(BigInt(qty.amount), qty.decimals, price);
    const at = Math.max(worth.decimals, places(i.min_notional));
    if (worth.amount * 10n ** BigInt(at - worth.decimals) < scaled(i.min_notional, at)) throw new Refused("instrument", `${i.pair} has a minimum value of ${i.min_notional}`);
  }
}
