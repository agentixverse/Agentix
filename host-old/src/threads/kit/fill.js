/**
 * What an order fills at, as plain functions: no storage, no clock, no reads. Money is whole
 * numbers and prices are whole numbers at 18 places, so nothing rounds by accident. A test's
 * engine uses these same functions (build plan 2.4). The rules are docs/reference/threads/paper-venue.mdx#how-an-order-fills.
 */
const PLACES = 18;
const SCALE = 10n ** BigInt(PLACES);

/** A decimal string or a bar's number, as a whole number at 18 places. */
export function e18(value) {
  const text = typeof value === "number" ? value.toFixed(12) : String(value);
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`${text} isn't a price`);
  const [whole, part = ""] = text.split(".");
  return BigInt(whole + part.slice(0, PLACES).padEnd(PLACES, "0"));
}

export function decimal(n) {
  const text = n.toString().padStart(PLACES + 1, "0");
  const part = text.slice(-PLACES).replace(/0+$/, "");
  return text.slice(0, -PLACES) + (part ? `.${part}` : "");
}

/** The cap a fill may not cross, at e18: the floor for a buy, the ceiling for a sell.
 * A price with more than 18 decimal places is truncated by e18; a sell fill at the truncated
 * (floored) value would sit below its true limit. Flooring a buy is always safe (the fill is already never above it),
 * and a sell rounds up.
 */
export function ceilLimit(price, side) {
  const base = e18(price);
  if (side === "buy") return base;
  const frac = String(price).split(".")[1] ?? "";
  return frac.length > 18 && /[1-9]/.test(frac.slice(18)) ? base + 1n : base;
}

/** A bar's number at 12 places, so a limit never fires on rounding: for a buy's low the value rounds up (the low the bar truly reached); for a sell's high it rounds down. Above 12 places e18 truncates the 13th digit away before the trigger comparison. */
function q12(n, ceil) {
  let text = String(n);
  if (text.includes("e") || text.includes("E")) text = n.toFixed(18);
  const [whole, frac = ""] = text.split(".");
  const rest = frac.slice(12);
  const extra = /[1-9]/.test(rest);
  const base = BigInt(whole + frac.slice(0, 12).padEnd(PLACES, "0"));
  return ceil && extra ? base + 1n : base;
}

const up = (top, bottom) => (top + bottom - 1n) / bottom;

/** What a quantity costs, in whole units of the quote. Rounded by who it is against. */
export function notional(units, unitDecimals, price, quoteDecimals, roundUp) {
  const top = units * price * 10n ** BigInt(quoteDecimals);
  const bottom = 10n ** BigInt(unitDecimals) * SCALE;
  return roundUp ? up(top, bottom) : top / bottom;
}

/** A fee is rounded up: it is never less than the rate. */
export const feeOf = (amount, bps) => up(amount * BigInt(bps), 10_000n);

/** Worse for whoever is trading: a buy pays more, a sell gets less. */
export function slipped(price, bps, side) {
  const by = up(price * BigInt(bps), 10_000n);
  return side === "buy" ? price + by : price > by ? price - by : 0n;
}

/** Why this quote can't be traded on, or null. */
export function quoteProblem(quote, now, maxAgeMs) {
  if (!quote) return "there is no quote";
  if (quote.closed) return "the market is closed";
  if (quote.bid === null || quote.ask === null || quote.bid === undefined || quote.ask === undefined) return "the quote has only one side";
  if (e18(quote.bid) === 0n || e18(quote.ask) === 0n) return "the quote is zero";
  if (e18(quote.bid) > e18(quote.ask)) return "the quote is crossed";
  if (now - quote.as_of > maxAgeMs) return `the quote is ${now - quote.as_of} ms old`;
  return null;
}

/** A market order at the far side of the quote. */
export const atQuote = (quote, side, slippageBps) => slipped(e18(side === "buy" ? quote.ask : quote.bid), slippageBps, side);

/** Walks a book. What it doesn't show isn't filled. */
export function walkBook(depth, side, units, decimals) {
  const one = 10n ** BigInt(decimals);
  let left = units;
  let cost = 0n;
  for (const [price, size] of side === "buy" ? depth.asks : depth.bids) {
    if (left === 0n) break;
    const here = (e18(size) * one) / SCALE;
    const taken = here < left ? here : left;
    cost += taken * e18(price);
    left -= taken;
  }
  const filled = units - left;
  if (filled === 0n) return null;
  return { units: filled, price: side === "buy" ? up(cost, filled) : cost / filled };
}

/** At most this share of a bar's volume. */
export function volumeCap(units, decimals, volume, shareBps) {
  const cap = (((e18(volume) * 10n ** BigInt(decimals)) / SCALE) * BigInt(shareBps)) / 10_000n;
  return cap < units ? cap : units;
}

/** Did this bar fire a resting order, and at what price? A stop reports before slippage, as its callers slip it; a limit reports the fill, with slippage applied and capped at its limit, so a buy never fills above its limit and a sell never below. */
export function firedInBar(order, bar, slippageBps = 0) {
  const [, open, high, low] = bar.map((n, i) => (i === 0 ? n : e18(n)));
  const trigger = e18(order.trigger_price ?? "0");
  if (order.order_type === "stop") {
    if (order.side === "sell") return low <= trigger ? (open <= trigger ? open : trigger) : null;
    return high >= trigger ? (open >= trigger ? open : trigger) : null;
  }
  if (order.order_type === "limit") {
    const limit = ceilLimit(order.price ?? "0", order.side);
    if (order.side === "buy") {
      // The bar's low, rounded up: the fill never fires on a low the bar did not show.
      if (!(q12(bar[3], true) <= limit)) return null;
      const fill = slipped(open <= limit ? open : limit, slippageBps, "buy");
      return fill <= limit ? fill : limit;
    }
    // The bar's high, rounded down: the fill never fires on a high the bar did not show.
    if (!(q12(bar[2], false) >= limit)) return null;
    const fill = slipped(open >= limit ? open : limit, slippageBps, "sell");
    return fill >= limit ? fill : limit;
  }
  return open; // a market order waiting for a bar fills at its open
}

/** The same question, of the quote. A stop reports before slippage, as its caller slips it; a limit reports the fill, with slippage applied and capped at the ceiling of its limit, so a buy never fills above its limit and a sell never below. */
export function firedAtQuote(order, quote, slippageBps = 0) {
  const bid = e18(quote.bid);
  const ask = e18(quote.ask);
  const trigger = e18(order.trigger_price ?? "0");
  if (order.order_type === "stop") {
    if (order.side === "sell") return bid <= trigger ? bid : null;
    return ask >= trigger ? ask : null;
  }
  if (order.order_type === "limit") {
    const limit = ceilLimit(order.price ?? "0", order.side);
    if (order.side === "buy") {
      if (!(ask <= limit)) return null;
      const fill = slipped(ask, slippageBps, "buy");
      return fill <= limit ? fill : limit;
    }
    if (!(bid >= limit)) return null;
    const fill = slipped(bid, slippageBps, "sell");
    return fill >= limit ? fill : limit;
  }
  return null;
}

/** Which of two resting levels a bar touches first, from smaller bars (build plan 9.4b). `loLevel` is the
 * lower price and `hiLevel` the higher one; each smaller bar is read in time order, and the first smaller
 * bar that shows one of them decides. When one smaller bar contains BOTH levels, or no smaller bar
 * contains either, it returns null: the order is unknowable from what is there, and the caller takes the
 * guess rule (build plan 9.4b: the one that loses more). */
export function firstTouched(smallBars, loLevel, hiLevel) {
  const lo = e18(loLevel);
  const hi = e18(hiLevel);
  for (const sub of smallBars) {
    const high = e18(sub[2]);
    const low = e18(sub[3]);
    const loHit = low <= lo;
    if (loHit && high >= hi) return null; // both levels in one smaller bar
    if (high >= hi) return "high";
    if (loHit) return "low";
  }
  return null;
}

/** With no smaller bars, the one that loses more (build plan 9.4b). Between two exit levels of one
 * trade (both sells of a long, or both buys of a short): for sells the LOWER price loses more; for
 * buys the HIGHER one. The "first" of the pair is `priceA`, the "second" is `priceB`. */
export function losesMore(priceA, priceB, side) {
  const a = e18(priceA);
  const b = e18(priceB);
  if (a === b) return "a";
  return (side === "sell" && a < b) || (side === "buy" && a > b) ? "a" : "b";
}

/**
 * `spot`: what a fill does to the account: what it needs free, and what moves. A buy's fee can come out of
 * the coin received, so what you hold is less than what you bought.
 */
export function settle(c) {
  const amount = notional(c.units, c.decimals, c.price, c.quoteDecimals, c.side === "buy");
  const inBase = c.side === "buy" && c.feeIn === "received";
  const fee = feeOf(inBase ? c.units : amount, c.feeBps);
  if (c.side === "buy") {
    return inBase
      ? { needs: amount, needsAsset: "quote", fee, feeAsset: "base", base: c.units - fee, quote: -amount }
      : { needs: amount + fee, needsAsset: "quote", fee, feeAsset: "quote", base: c.units, quote: -(amount + fee) };
  }
  return { needs: c.units, needsAsset: "base", fee, feeAsset: "quote", base: -c.units, quote: amount - fee };
}

// Each mode's money, by name. A test and a paper orb both come here, so one mode has one set of sums.
const MONEY = { spot: settle };

/** The sums for this mode. Nothing asks for one that isn't built: the door has refused it by now. */
export const moneyOf = (mode) => MONEY[mode];
