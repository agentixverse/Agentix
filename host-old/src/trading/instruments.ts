import type { MoneyWire } from "@agentix/kernel";
import { DECIMAL, type Instrument } from "../threads/market";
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
