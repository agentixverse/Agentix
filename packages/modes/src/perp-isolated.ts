// An isolated perpetual contract (docs/reference/modes/perp-isolated/overview.mdx), on the rules every contract mode
// shares (docs/reference/modes/contracts/overview.mdx). Each position keeps its own margin, apart from every other.
// It opens long or short, closes with the opposite side as `reduce_only`, and rehearses on bars with funding.
// Ported from agentix-full host-old/src/modes/perp-isolated.ts.
import { DECIMAL_RE, Money, MoneyWire, places, Refused, scaled, times } from "@agentix/kernel";
import type { Instrument } from "@agentix/spec";
import { z } from "zod";
import { AssetList } from "./assets";
import type { Exit, Mode } from "./index";

const DecimalString = z.string().regex(/^\d+(\.\d+)?$/);
const Trade = z
  .strictObject({
    assets: AssetList,
    side: z.enum(["long", "short"]),
    qty: MoneyWire,
    type: z
      .enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"])
      .default("market"),
    leverage: z.number().positive().optional(),
    margin: MoneyWire.optional(),
    reduce_only: z.boolean().optional(),
    price: DecimalString.optional(),
    trigger_price: DecimalString.optional(),
    time_in_force: z.string().optional(),
    post_only: z.boolean().optional(),
    subaccount: z.number().int().min(1).max(100).optional(),
  })
  .superRefine((t, ctx) => {
    const triggerTypes = new Set(["stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]);
    if (triggerTypes.has(t.type) && t.trigger_price === undefined) {
      ctx.addIssue({ code: "custom", message: `${t.type} needs its trigger_price` });
    }
    if (!triggerTypes.has(t.type) && t.trigger_price !== undefined) {
      ctx.addIssue({ code: "custom", message: "only a stop or take-profit order has a trigger_price" });
    }
    const priceTypes = new Set(["limit", "stop_loss_limit", "take_profit_limit"]);
    if (priceTypes.has(t.type) && t.price === undefined) {
      ctx.addIssue({ code: "custom", message: `${t.type} needs its price` });
    }
    if (!priceTypes.has(t.type) && t.price !== undefined) {
      ctx.addIssue({ code: "custom", message: "only a limit order has a price" });
    }
  });
export type PerpIsolatedTrade = z.infer<typeof Trade>;

function onLot(i: Instrument, qty: MoneyWire, minimum: boolean, strict = false): MoneyWire {
  if (qty.asset !== i.qty_asset) throw new Refused("instrument", `${i.display} counts in ${i.qty_asset}, not ${qty.asset}`);
  const at = Math.max(18, qty.decimals, places(i.lot_step), places(i.min_qty));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) return qty;
  const fitted = amount - (amount % step);
  if (minimum && fitted < scaled(i.min_qty, at)) {
    throw new Refused("instrument", `${qty.amount} is below the minimum of ${i.min_qty} on ${i.display}, once on its lot step of ${i.lot_step}`);
  }
  if (strict && amount % step !== 0n) {
    throw new Refused("instrument", `${qty.amount} isn't a whole number of lot steps of ${i.lot_step} on ${i.display}`);
  }
  return { ...qty, amount: String(fitted / unit) };
}

function requireTick(i: Instrument, price: string): string {
  if (!DECIMAL_RE.test(price)) throw new Refused("instrument", `${price} isn't a price`);
  const at = Math.max(places(price), places(i.tick_size));
  const value = scaled(price, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) return price;
  if (value % tick !== 0n) throw new Refused("instrument", `${price} isn't on the tick of ${i.tick_size} on ${i.display}`);
  return price;
}

/** A price floored onto the tick for the side that places it: a long (buying) rounds down, a short (selling) up. */
function floorTick(i: Instrument, trigger: string, side: "long" | "short"): string {
  if (!DECIMAL_RE.test(trigger)) throw new Refused("instrument", `${trigger} isn't a price`);
  const at = Math.max(places(trigger), places(i.tick_size));
  const price = scaled(trigger, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) return trigger;
  const below = price - (price % tick);
  if (below === price) return trigger;
  const fitted = side === "long" ? below : below + tick;
  const text = String(fitted).padStart(at + 1, "0");
  const whole = text.slice(0, text.length - at);
  const fraction = text.slice(text.length - at).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const perpIsolated: Mode<PerpIsolatedTrade> = {
  name: "perp::isolated",
  kind: "perp",
  assets: ["tracks", "settles"],
  settings: z.strictObject({
    order_types: z.array(z.enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"])).min(1),
    sides: z.array(z.enum(["long", "short"])).min(1).optional(),
    max_leverage: z.number().positive().optional(),
    brackets: z.boolean().optional(),
  }),
  simulates: ["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"],
  // A thread trading it serves the venue's margin tiers (contracts rule 3).
  impliedTools: ["margin"],
  sides: ["long", "short"],
  orderRole: (raw) =>
    raw.reduce_only === true ||
    raw.type === "stop_loss" ||
    raw.type === "stop_loss_limit" ||
    raw.type === "take_profit" ||
    raw.type === "take_profit_limit"
      ? "exit"
      : raw.side === "long" || raw.side === "short"
        ? "entry"
        : null,
  trade: Trade,
  // A reduce_only order can never open a position: whoever tells an open from a close by openProblem relies on it.
  openProblem: (t) => (t.reduce_only ? "a reduce_only order can't open a position" : null),
  moves: (t) => ({ kind: "size", qty: t.qty }),
  fit(t, i, venue, as, asked = false) {
    if (t.leverage !== undefined && i.max_leverage !== undefined && t.leverage > i.max_leverage) {
      throw new Refused("instrument", `leverage ${t.leverage}x exceeds ${i.display}'s max_leverage of ${i.max_leverage}x`);
    }
    if (t.margin !== undefined && t.margin.asset !== i.settle) {
      throw new Refused("instrument", `${i.display} settles margin in ${i.settle}, not ${t.margin.asset}`);
    }
    const strictQty = as === "open";
    const strictPrice = as === "open";
    const minimum = as === "open" || asked !== false;
    const qty = onLot(i, t.qty, minimum, strictQty);
    if (as !== "open" && asked !== false && BigInt(qty.amount) === 0n) {
      throw new Refused("instrument", `nothing of ${t.qty.amount}${asked === "held" ? " held" : ""} is a whole lot step of ${i.lot_step} on ${i.display}`);
    }
    const fitPrice = (p: string) => (strictPrice ? requireTick(i, p) : floorTick(i, p, t.side));
    const fitted: PerpIsolatedTrade = {
      ...t,
      qty,
      ...(t.price !== undefined ? { price: fitPrice(t.price) } : {}),
      ...(t.trigger_price !== undefined ? { trigger_price: fitPrice(t.trigger_price) } : {}),
    };
    if (as === "open" && i.min_notional) {
      const price = t.side === "long" ? venue?.ask : venue?.bid;
      if (price) {
        // The whole position's value (contracts rule 1): qty × contract_size, in contract_asset; priced into the
        // quote when the contract counts the tracked coin (linear), already in it when it counts the quote (inverse).
        const size = times(BigInt(qty.amount), qty.decimals, i.contract_size);
        const worth = i.contract_asset === i.price_asset ? size : times(size.amount, size.decimals, price);
        const at = Math.max(worth.decimals, places(i.min_notional));
        if (worth.amount * 10n ** BigInt(at - worth.decimals) < scaled(i.min_notional, at)) {
          throw new Refused("instrument", `${i.display} has a minimum value of ${i.min_notional}`);
        }
      }
    }
    return fitted;
  },
  // A USD limit measures the whole position: qty × contract_size, in the contract's asset (contracts rule 1).
  atRisk(i, held) {
    const size = times(BigInt(held.amount), held.decimals, i.contract_size);
    return Money.of(size.amount, i.contract_asset, size.decimals);
  },
  // Closing an isolated position places the opposite side with reduce_only: true (contracts rule 4). It has no oco.
  close: (open, held, exit: Exit = { type: "market" }) => ({
    assets: open.assets,
    side: open.side === "long" ? "short" : "long",
    qty: held,
    type: exit.type === "oco" ? "market" : exit.type,
    reduce_only: true,
    ...(open.subaccount !== undefined ? { subaccount: open.subaccount } : {}),
    ...(exit.price !== undefined ? { price: exit.price } : {}),
    ...(exit.trigger_price !== undefined ? { trigger_price: exit.trigger_price } : {}),
    ...(exit.time_in_force !== undefined ? { time_in_force: exit.time_in_force } : {}),
  }),
  matches: (t, said) => (said.side !== undefined && said.side !== t.side ? `the report says ${said.side}` : null),
  heldAs: (open) => open.side,
  meets: (t) => (t.side === "long" ? "ask" : "bid"),
  sampleOpen: (assets, qty) => ({ assets, side: "long", qty, type: "market" }),
  test: {
    reads: "bars",
    fills: { stopType: "stop_loss", openSide: "long", closeSide: "short", bidirectional: true },
    accrues: "funding",
  },
};
