// Buy the coin and hold it (docs/modes/outright.mdx#spot). Nothing is borrowed, so it only opens with
// a buy, and a close can't flip. Its trade is Binance's own spot order: a side, a quantity in the base,
// an order type and a stop_loss's trigger. Its money is `settle` in threads/kit/fill.js, shared by a test and paper.
import { Money, MoneyWire } from "@agentix/kernel";
import { z } from "zod";
import { AssetList } from "./assets";
import { DECIMAL, places, scaled, times, type Instrument } from "../threads/market";
import { Refused } from "../trading/engine";
import type { Mode } from "./index";

const Trade = z
  .strictObject({
    assets: AssetList,
    side: z.enum(["buy", "sell"]),
    qty: MoneyWire,
    // The spot order's own words (docs/reference/modes/spot/overview.mdx; tools/trade): what the door sends.
    type: z.enum(["market", "limit", "stop_loss"]).default("market"),
    trigger_price: z.string().regex(/^\d+(\.\d+)?$/).optional(),
  })
  .refine((t) => (t.type === "stop_loss") === (t.trigger_price !== undefined), "a stop_loss needs its trigger_price, and only a stop_loss has one");
export type SpotTrade = z.infer<typeof Trade>;

/** A size on the lot step, rounded down because a venue must never get more than was asked. */
function onLot(i: Instrument, qty: MoneyWire, minimum: boolean): MoneyWire {
  if (qty.asset !== i.qty_asset) throw new Refused("instrument", `${i.display} counts in ${i.qty_asset}, not ${qty.asset}`);
  const at = Math.max(18, qty.decimals, places(i.lot_step), places(i.min_qty));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) throw new Refused("instrument", `${i.display} has a lot step of zero`);
  // A step finer than the smallest unit has nothing to round.
  const fitted = amount - (amount % step);
  // A close has no minimum: what can be sold, goes.
  if (minimum && fitted < scaled(i.min_qty, at)) throw new Refused("instrument", `${qty.amount} is below the minimum of ${i.min_qty} on ${i.display}, once on its lot step of ${i.lot_step}`);
  return { ...qty, amount: String(fitted / unit) };
}

/** A stop's trigger on the tick, on the side that triggers sooner, since it is there to protect. */
function onTick(i: Instrument, trigger: string, side: "buy" | "sell"): string {
  if (!DECIMAL.test(trigger)) throw new Refused("instrument", `${trigger} isn't a price`);
  const at = Math.max(places(trigger), places(i.tick_size));
  const price = scaled(trigger, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) throw new Refused("instrument", `${i.display} has a tick of zero`);
  const below = price - (price % tick);
  const fitted = side === "buy" || below === price ? below : below + tick;
  const text = String(fitted).padStart(at + 1, "0");
  const whole = text.slice(0, text.length - at);
  const fraction = text.slice(text.length - at).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const spot: Mode<SpotTrade> = {
  name: "spot",
  kind: "spot",
  assets: ["base", "quote"],
  settings: z.strictObject({ order_types: z.array(z.enum(["market", "limit", "stop_loss"])).min(1), brackets: z.boolean().optional() }),
  simulates: ["market", "stop_loss"],
  trade: Trade,
  openProblem: (t) =>
    t.side !== "buy" ? "spot can't open with a sell: shorting is a mode of its own, and it isn't built"
    : t.type !== "market" ? `spot opens with a market order, not ${t.type}`
    : null,
  moves: (t) => t.qty,
  fit(t, i, venue, as) {
    if (as === "stop") return { ...t, trigger_price: onTick(i, t.trigger_price!, t.side) };
    const qty = onLot(i, t.qty, as === "open");
    if (as === "open" && i.min_notional) {
      const price = t.side === "buy" ? venue?.ask : venue?.bid;
      if (price) {
        const worth = times(BigInt(qty.amount), qty.decimals, price);
        const at = Math.max(worth.decimals, places(i.min_notional));
        if (worth.amount * 10n ** BigInt(at - worth.decimals) < scaled(i.min_notional, at)) throw new Refused("instrument", `${i.display} has a minimum value of ${i.min_notional}`);
      }
    }
    return { ...t, qty };
  },
  atRisk(i, held) {
    const size = times(BigInt(held.amount), held.decimals, i.contract_size);
    return Money.of(size.amount, i.base, size.decimals);
  },
  close: (open, held, trigger) => ({
    assets: open.assets,
    side: open.side === "buy" ? "sell" : "buy",
    qty: held,
    ...(trigger === undefined ? { type: "market" as const } : { type: "stop_loss" as const, trigger_price: trigger }),
  }),
  matches: (t, said) => (said.side !== undefined && said.side !== t.side ? `the report says ${said.side}` : null),
  heldAs: (open) => (open.side === "buy" ? "long" : "short"),
  meets: (t) => (t.side === "buy" ? "ask" : "bid"),
};
