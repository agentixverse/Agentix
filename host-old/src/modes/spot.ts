// Buy the coin and hold it (docs/modes/outright.mdx#spot). Nothing is borrowed, so it only opens with
// a buy, and a close can't flip. Its trade is Binance's own spot order: a side, a quantity in the base,
// an order type and a stop_loss's trigger. Its money is `settle` in threads/kit/fill.js, shared by a test and paper.
import { Money, MoneyWire } from "@agentix/kernel";
import { z } from "zod";
import { AssetList } from "./assets";
import { DECIMAL, places, scaled, times, type Instrument } from "../threads/market";
import { Refused } from "../trading/engine";
import type { Exit, Mode } from "./index";

const DecimalString = z.string().regex(/^\d+(\.\d+)?$/);
const Attachment = z.strictObject({ trigger_price: DecimalString, price: DecimalString.optional() });
const Trade = z
  .strictObject({
    assets: AssetList,
    side: z.enum(["buy", "sell"]),
    qty: MoneyWire.optional(),
    // A market buy by a set amount of the quote coin (`order.mdx` rule 9). The base coin is stamped by `fit`.
    // The spot order's own words (docs/reference/modes/spot/overview.mdx; tools/trade): what the door sends.
    type: z.enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"]).default("market"),
    price: DecimalString.optional(),
    quote_qty: MoneyWire.optional(),
    base: z.strictObject({ asset: z.string(), decimals: z.number() }).optional(),
    trigger_price: DecimalString.optional(),
    time_in_force: z.string().optional(),
    post_only: z.boolean().optional(),
    stop_loss: Attachment.optional(),
    take_profit: Attachment.optional(),
  })
  .superRefine((t, ctx) => {
    const triggerTypes = new Set(["stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]);
    if ((t.qty === undefined) === (t.quote_qty === undefined)) ctx.addIssue({ code: "custom", message: "a size is either qty, of the base, or quote_qty, of the quote" });
    if (t.quote_qty !== undefined && (t.type !== "market" || t.side !== "buy")) ctx.addIssue({ code: "custom", message: "only a market buy spends a set amount of the quote" });
    if (triggerTypes.has(t.type) && t.trigger_price === undefined) ctx.addIssue({ code: "custom", message: `${t.type} needs its trigger_price` });
    if (!triggerTypes.has(t.type) && t.trigger_price !== undefined && t.type !== "oco") ctx.addIssue({ code: "custom", message: `only a stop or take-profit order has a trigger_price` });
    const priceTypes = new Set(["limit", "stop_loss_limit", "take_profit_limit"]);
    if (priceTypes.has(t.type) && t.price === undefined) ctx.addIssue({ code: "custom", message: `${t.type} needs its price` });
    if (!priceTypes.has(t.type) && t.price !== undefined) ctx.addIssue({ code: "custom", message: `only a limit order has a price` });
    if (t.type === "oco" && !(t.stop_loss && t.take_profit)) ctx.addIssue({ code: "custom", message: "an oco needs a stop_loss and a take_profit" });
    if (t.type !== "market" && t.type !== "limit" && t.type !== "oco" && (t.stop_loss || t.take_profit)) ctx.addIssue({ code: "custom", message: "an attachment is only on a market or limit order" });
  });
export type SpotTrade = z.infer<typeof Trade>;

/** A size on the lot step. A size the asker wrote is refused off the lot; a size the door worked out floors. */
function onLot(i: Instrument, qty: MoneyWire, minimum: boolean, strict = false): MoneyWire {
  if (qty.asset !== i.qty_asset) throw new Refused("instrument", `${i.display} counts in ${i.qty_asset}, not ${qty.asset}`);
  const at = Math.max(18, qty.decimals, places(i.lot_step), places(i.min_qty));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) return qty;
  const fitted = amount - (amount % step);
  if (minimum && fitted < scaled(i.min_qty, at)) throw new Refused("instrument", `${qty.amount} is below the minimum of ${i.min_qty} on ${i.display}, once on its lot step of ${i.lot_step}`);
  if (strict && amount % step !== 0n) throw new Refused("instrument", `${qty.amount} isn't a whole number of lot steps of ${i.lot_step} on ${i.display}`);
  return { ...qty, amount: String(fitted / unit) };
}

/** A price the asker wrote must already sit on the tick: it is refused, never moved. */
function requireTick(i: Instrument, price: string): string {
  if (!DECIMAL.test(price)) throw new Refused("instrument", `${price} isn't a price`);
  const at = Math.max(places(price), places(i.tick_size));
  const value = scaled(price, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) return price;
  if (value % tick !== 0n) throw new Refused("instrument", `${price} isn't on the tick of ${i.tick_size} on ${i.display}`);
  return price;
}
function floorTick(i: Instrument, trigger: string, side: "buy" | "sell"): string {
  if (!DECIMAL.test(trigger)) throw new Refused("instrument", `${trigger} isn't a price`);
  const at = Math.max(places(trigger), places(i.tick_size));
  const price = scaled(trigger, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) return trigger;
  const below = price - (price % tick);
  // Already on the tick: unchanged, as written.
  if (below === price) return trigger;
  const fitted = side === "buy" ? below : below + tick;
  const text = String(fitted).padStart(at + 1, "0");
  const whole = text.slice(0, text.length - at);
  const fraction = text.slice(text.length - at).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
/** An exit's price onto the tick on the side that never loosens it (door rule 4): a sell's goes up, a buy's down. */
function onTick(i: Instrument, price: string, side: string | undefined): string {
  if (side !== "buy" && side !== "sell") throw new Refused("instrument", `an exit at ${price} names no side to fit it by`);
  return floorTick(i, price, side);
}

export const spot: Mode<SpotTrade> = {
  name: "spot",
  kind: "spot",
  assets: ["base", "quote"],
  settings: z.strictObject({ order_types: z.array(z.enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"])).min(1), brackets: z.boolean().optional() }),
  simulates: ["market", "limit", "stop_loss"],
  swapAdmission: true,
  sides: ["buy", "sell"],
  orderRole: (raw) =>
    raw.side === "buy" ? "entry"
    : raw.side === "sell" || raw.type === "stop_loss" || raw.type === "stop_loss_limit" || raw.type === "oco" ? "exit"
    : null,
  trade: Trade,
  openProblem: (t) =>
    t.side !== "buy" ? "spot can't open with a sell: shorting is a mode of its own, and it isn't built"
    : t.type === "oco" ? "an oco that buys can't open: it is an exit"
    : null,
  moves: (t) => (t.quote_qty !== undefined ? { kind: "spend", spend: t.quote_qty, base: t.base! } : { kind: "size", qty: t.qty! }),
  fit(t, i, venue, as, asked = false) {
    // A spend-sized buy: its quote coin and its minimum value are the only rules; lot steps don't apply to it (law B (4)). The base coin is stamped for every later reader.
    if (t.quote_qty !== undefined) {
      if (t.quote_qty.asset !== i.quote) throw new Refused("instrument", `${i.display} spends the quote coin ${i.quote}, not ${t.quote_qty.asset}`);
      // The asker's decimals are how the spend's money is measured; the instrument keeps its quote coin in one way only, so a spend in other whole-units is a different size, not an approximation of this one.
      if (t.quote_qty.decimals !== i.quote_decimals) throw new Refused("instrument", `${i.display} keeps its quote coin in ${i.quote_decimals} decimals, and the spend is in ${t.quote_qty.decimals} whole-units`);
      if (BigInt(t.quote_qty.amount) <= 0n) throw new Refused("instrument", `${i.display} has to spend a positive amount of the quote coin, not ${t.quote_qty.amount}`);
      if (i.min_notional) {
        const at = Math.max(t.quote_qty.decimals, places(i.min_notional));
        if (BigInt(t.quote_qty.amount) * 10n ** BigInt(at - t.quote_qty.decimals) < scaled(i.min_notional, at)) throw new Refused("instrument", `${i.display} has a minimum value of ${i.min_notional}`);
      }
      return { ...t, base: { asset: i.qty_asset, decimals: i.qty_decimals } };
    }
    // An entry's size is refused off the lot. An exit's size floors onto it, never up (door rule 4): a strategy sizes
    // it from what filled, net of a fee in base, so it is rarely on the lot. An exit that will be sent must still
    // reach the minimum. A price the asker wrote is refused off the tick either way (spot rule 8).
    const strictQty = as === "open";
    // An entry's prices are refused off the tick; an exit's are put onto it by side, a literal one and a computed one alike.
    const strictPrice = as === "open";
    const minimum = as === "open" || asked !== false;
    const lotted = (q: MoneyWire) => {
      const fitted = onLot(i, q, minimum, strictQty);
      // Nothing left on the lot step is refused, never sent as 0, even where the venue names no minimum.
      if (as !== "open" && asked !== false && BigInt(fitted.amount) === 0n) throw new Refused("instrument", `nothing of ${q.amount}${asked === "held" ? " held" : ""} is a whole lot step of ${i.lot_step} on ${i.display}`);
      return fitted;
    };
    if (as === "stop") return { ...t, qty: lotted(t.qty!), trigger_price: onTick(i, t.trigger_price!, t.side), ...(t.price !== undefined ? { price: onTick(i, t.price, t.side) } : {}) };
    const qty = lotted(t.qty!);
    t = { ...t, qty };
    // An entry's price sits on the tick or is refused, never moved; an exit's is put onto it by side (door rule 4).
    {
      const fit = (p: string) => (strictPrice ? requireTick(i, p) : onTick(i, p, t.side));
      const fitted = { ...t };
      if (fitted.price !== undefined) fitted.price = fit(fitted.price);
      if (fitted.trigger_price !== undefined) fitted.trigger_price = fit(fitted.trigger_price);
      for (const key of ["stop_loss", "take_profit"] as const) {
        const attachment = fitted[key];
        if (!attachment) continue;
        fitted[key] = { ...attachment, trigger_price: fit(attachment.trigger_price), ...(attachment.price !== undefined ? { price: fit(attachment.price) } : {}) };
      }
      t = fitted as SpotTrade;
    }
    if (as === "open" && i.min_notional) {
      const price = t.side === "buy" ? venue?.ask : venue?.bid;
      if (price) {
        const worth = times(BigInt(qty.amount), qty.decimals, price);
        const at = Math.max(worth.decimals, places(i.min_notional));
        if (worth.amount * 10n ** BigInt(at - worth.decimals) < scaled(i.min_notional, at)) throw new Refused("instrument", `${i.display} has a minimum value of ${i.min_notional}`);
      }
    }
    return t;
  },
  atRisk(i, held) {
    const size = times(BigInt(held.amount), held.decimals, i.contract_size);
    return Money.of(size.amount, held.asset, size.decimals);
  },
  // An exit is the other side of what opened, for what is held, with the asker's own type and prices. An `oco` is only
  // ever this: a sell guarding a holding (oco rule 3).
  close: (open, held, exit: Exit = { type: "market" }) => ({
    assets: open.assets,
    side: open.side === "buy" ? "sell" : "buy",
    qty: held,
    type: exit.type,
    ...(exit.price !== undefined ? { price: exit.price } : {}),
    ...(exit.trigger_price !== undefined ? { trigger_price: exit.trigger_price } : {}),
    ...(exit.time_in_force !== undefined ? { time_in_force: exit.time_in_force } : {}),
    ...(exit.stop_loss ? { stop_loss: exit.stop_loss } : {}),
    ...(exit.take_profit ? { take_profit: exit.take_profit } : {}),
  }),
  matches: (t, said) => (said.side !== undefined && said.side !== t.side ? `the report says ${said.side}` : null),
  heldAs: (open) => (open.side === "buy" ? "long" : "short"),
  meets: (t) => (t.side === "buy" ? "ask" : "bid"),
  // The ticket its order checks may place and live adoption adopts through, independent of the test part.
  sampleOpen: (assets, qty) => ({ assets, side: "buy", qty, type: "market" }),
  // Its test part (docs/concepts/strategies.mdx, "A test"): spot replays bars, fills at the market's own price
  // with the same sums in a test and a simulation, and accrues nothing while it is held.
  test: {
    reads: "bars",
    fills: { stopType: "stop_loss", openSide: "buy", closeSide: "sell" },
    accrues: null,
  },
};
