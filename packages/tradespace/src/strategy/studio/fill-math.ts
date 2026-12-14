/**
 * Exact BigInt e18 order fill, slippage, fee, volume-cap, stop/limit, and tie-handling math.
 * Clean TypeScript port of Agentix's `fill.js` — zero float drift, zero cross-package dependency on sandbox.
 */
import type { Bar } from "../bars";

const PLACES = 18;
const SCALE = 10n ** BigInt(PLACES);

export type FillWords = { openSide: string; closeSide: string };

export function e18(value: number | string | bigint): bigint {
  if (typeof value === "bigint") return value;
  const text = typeof value === "number" ? value.toFixed(12) : String(value);
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`${text} isn't a price`);
  const [whole, part = ""] = text.split(".");
  return BigInt(whole + part.slice(0, PLACES).padEnd(PLACES, "0"));
}

export function decimal(n: bigint): string {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const text = abs.toString().padStart(PLACES + 1, "0");
  const part = text.slice(-PLACES).replace(/0+$/, "");
  return (neg ? "-" : "") + text.slice(0, -PLACES) + (part ? `.${part}` : "");
}

export function ceilLimit(price: number | string, askward: boolean): bigint {
  const base = e18(price);
  if (askward) return base;
  const frac = String(price).split(".")[1] ?? "";
  return frac.length > 18 && /[1-9]/.test(frac.slice(18)) ? base + 1n : base;
}

function q12(n: number, ceil: boolean): bigint {
  let text = String(n);
  if (text.includes("e") || text.includes("E")) text = n.toFixed(18);
  const [whole, frac = ""] = text.split(".");
  const rest = frac.slice(12);
  const extra = /[1-9]/.test(rest);
  const base = BigInt(whole + frac.slice(0, 12).padEnd(PLACES, "0"));
  return ceil && extra ? base + 1n : base;
}

const up = (top: bigint, bottom: bigint): bigint => (top + bottom - 1n) / bottom;

export function notional(units: bigint, unitDecimals: number, price: bigint, quoteDecimals: number, roundUp: boolean): bigint {
  const top = units * price * 10n ** BigInt(quoteDecimals);
  const bottom = 10n ** BigInt(unitDecimals) * SCALE;
  return roundUp ? up(top, bottom) : top / bottom;
}

export const feeOf = (amount: bigint, bps: number): bigint => up(amount * BigInt(bps), 10_000n);

export function unitsForBudget(budget: bigint, price: bigint, baseDecimals: number, quoteDecimals: number, quoteFeeBps: number): bigint {
  if (price <= 0n || budget <= 0n) return 0n;
  const notionalLimit = budget * 10_000n / (10_000n + BigInt(quoteFeeBps));
  return notionalLimit * SCALE * 10n ** BigInt(baseDecimals) / (price * 10n ** BigInt(quoteDecimals));
}

export function slipped(price: bigint, bps: number, askward: boolean): bigint {
  const by = up(price * BigInt(bps), 10_000n);
  return askward ? price + by : price > by ? price - by : 0n;
}

export function quoteProblem(
  quote: { bid?: string | null; ask?: string | null; as_of: number; closed?: boolean } | null | undefined,
  now: number,
  maxAgeMs: number,
): string | null {
  if (!quote) return "there is no quote";
  if (quote.closed) return "the market is closed";
  if (quote.bid === null || quote.ask === null || quote.bid === undefined || quote.ask === undefined) return "the quote has only one side";
  if (e18(quote.bid) === 0n || e18(quote.ask) === 0n) return "the quote is zero";
  if (e18(quote.bid) > e18(quote.ask)) return "the quote is crossed";
  if (now - quote.as_of > maxAgeMs) return `the quote is ${now - quote.as_of} ms old`;
  return null;
}

export const atQuote = (quote: { bid: string; ask: string }, askward: boolean, slippageBps: number): bigint =>
  slipped(e18(askward ? quote.ask : quote.bid), slippageBps, askward);

export function walkBook(
  depth: { asks: readonly [string, string][]; bids: readonly [string, string][] },
  askward: boolean,
  units: bigint,
  decimals: number,
): { units: bigint; price: bigint } | null {
  const one = 10n ** BigInt(decimals);
  let left = units;
  let cost = 0n;
  for (const [price, size] of askward ? depth.asks : depth.bids) {
    if (left === 0n) break;
    const here = (e18(size) * one) / SCALE;
    const taken = here < left ? here : left;
    cost += taken * e18(price);
    left -= taken;
  }
  const filled = units - left;
  if (filled === 0n) return null;
  return { units: filled, price: askward ? up(cost, filled) : cost / filled };
}

export function volumeCap(units: bigint, decimals: number, volume: number | null | undefined, shareBps: number): bigint {
  if (volume === null || volume === undefined) return units;
  const cap = (((e18(volume) * 10n ** BigInt(decimals)) / SCALE) * BigInt(shareBps)) / 10_000n;
  return cap < units ? cap : units;
}

export function firedInBar(
  order: { order_type?: string; side?: string; trigger_price?: string; price?: string },
  bar: readonly [number, number, number, number, number, number | null],
  slippageBps = 0,
  words: FillWords,
): bigint | null {
  const open = e18(bar[1]);
  const high = e18(bar[2]);
  const low = e18(bar[3]);
  const trigger = e18(order.trigger_price ?? "0");
  const close = order.side === words.closeSide;
  if (order.order_type === "stop" || order.order_type === "stop_loss" || order.order_type === "stop_loss_limit") {
    if (close) return low <= trigger ? (open <= trigger ? open : trigger) : null;
    return high >= trigger ? (open >= trigger ? open : trigger) : null;
  }
  if (order.order_type === "take_profit" || order.order_type === "take_profit_limit") {
    if (close) return high >= trigger ? (open >= trigger ? open : trigger) : null;
    return low <= trigger ? (open <= trigger ? open : trigger) : null;
  }
  if (order.order_type === "limit") {
    const limit = ceilLimit(order.price ?? "0", !close);
    if (!close) {
      if (!(q12(bar[3], true) <= limit)) return null;
      const fill = slipped(open <= limit ? open : limit, slippageBps, true);
      return fill <= limit ? fill : limit;
    }
    if (!(q12(bar[2], false) >= limit)) return null;
    const fill = slipped(open >= limit ? open : limit, slippageBps, false);
    return fill >= limit ? fill : limit;
  }
  return open;
}

export function firedAtQuote(
  order: { order_type?: string; side?: string; trigger_price?: string; price?: string },
  quote: { bid: string; ask: string },
  slippageBps = 0,
  words: FillWords,
): bigint | null {
  const bid = e18(quote.bid);
  const ask = e18(quote.ask);
  const trigger = e18(order.trigger_price ?? "0");
  const close = order.side === words.closeSide;
  if (order.order_type === "stop" || order.order_type === "stop_loss" || order.order_type === "stop_loss_limit") {
    if (close) return bid <= trigger ? bid : null;
    return ask >= trigger ? ask : null;
  }
  if (order.order_type === "take_profit" || order.order_type === "take_profit_limit") {
    if (close) return bid >= trigger ? bid : null;
    return ask <= trigger ? ask : null;
  }
  if (order.order_type === "limit") {
    const limit = ceilLimit(order.price ?? "0", !close);
    if (!close) {
      if (!(ask <= limit)) return null;
      const fill = slipped(ask, slippageBps, true);
      return fill <= limit ? fill : limit;
    }
    if (!(bid >= limit)) return null;
    const fill = slipped(bid, slippageBps, false);
    return fill >= limit ? fill : limit;
  }
  return null;
}

export function firstTouched(smallBars: readonly Bar[], loLevel: string | number, hiLevel: string | number): "low" | "high" | null {
  const lo = e18(loLevel);
  const hi = e18(hiLevel);
  for (const sub of smallBars) {
    const high = e18(sub[2]);
    const low = e18(sub[3]);
    const loHit = low <= lo;
    if (loHit && high >= hi) return null;
    if (high >= hi) return "high";
    if (loHit) return "low";
  }
  return null;
}

export function losesMore(priceA: string | number, priceB: string | number, side: string, words: FillWords): "a" | "b" {
  const a = e18(priceA);
  const b = e18(priceB);
  if (a === b) return "a";
  return (side === words.closeSide && a < b) || (side === words.openSide && a > b) ? "a" : "b";
}

export type SettleInput = {
  units: bigint;
  decimals: number;
  price: bigint;
  quoteDecimals: number;
  side: string;
  words: FillWords;
  feeBps: number;
  feeIn: "received" | "quote";
};

export type SettleResult = {
  needs: bigint;
  needsAsset: "base" | "quote";
  fee: bigint;
  feeAsset: "base" | "quote";
  base: bigint;
  quote: bigint;
};

export function settleSpot(c: SettleInput): SettleResult {
  const amount = notional(c.units, c.decimals, c.price, c.quoteDecimals, c.side === c.words.openSide);
  const inBase = c.side === c.words.openSide && c.feeIn === "received";
  const fee = feeOf(inBase ? c.units : amount, c.feeBps);
  if (c.side === c.words.openSide) {
    return inBase
      ? { needs: amount, needsAsset: "quote", fee, feeAsset: "base", base: c.units - fee, quote: -amount }
      : { needs: amount + fee, needsAsset: "quote", fee, feeAsset: "quote", base: c.units, quote: -(amount + fee) };
  }
  return { needs: c.units, needsAsset: "base", fee, feeAsset: "quote", base: -c.units, quote: amount - fee };
}

export function settlePerpIsolated(c: SettleInput): SettleResult {
  const amount = notional(c.units, c.decimals, c.price, c.quoteDecimals, c.side === c.words.openSide);
  const fee = feeOf(amount, c.feeBps);
  if (c.side === c.words.openSide) {
    return { needs: fee, needsAsset: "quote", fee, feeAsset: "quote", base: c.units, quote: -fee };
  }
  return { needs: c.units, needsAsset: "base", fee, feeAsset: "quote", base: -c.units, quote: -fee };
}

const MONEY: Record<string, (c: SettleInput) => SettleResult> = {
  spot: settleSpot,
  "perp::isolated": settlePerpIsolated,
};

export function moneyOf(mode: string): (c: SettleInput) => SettleResult {
  const fn = MONEY[mode];
  if (!fn) throw new Error(`no fill settlement math for mode ${mode}`);
  return fn;
}
