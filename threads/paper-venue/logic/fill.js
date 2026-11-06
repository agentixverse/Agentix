/**
 * What an order fills at, as plain functions: no storage, no clock, no reads. Money is whole
 * numbers and prices are whole numbers at 18 places, so nothing rounds by accident. A test's
 * engine uses these same functions (build plan 2.4). The rules are docs/threads/paper.mdx#how-an-order-fills.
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

/** Did this bar fire a resting order, and at what price, before slippage? */
export function firedInBar(order, bar) {
  const [, open, high, low] = bar.map((n, i) => (i === 0 ? n : e18(n)));
  const trigger = e18(order.trigger_price ?? order.limit_price ?? "0");
  if (order.order_type === "stop") {
    if (order.side === "sell") return low <= trigger ? (open <= trigger ? open : trigger) : null;
    return high >= trigger ? (open >= trigger ? open : trigger) : null;
  }
  if (order.order_type === "limit") {
    // Through it, not touching it: its place in the queue is unknown.
    if (order.side === "buy") return low < trigger ? (open < trigger ? open : trigger) : null;
    return high > trigger ? (open > trigger ? open : trigger) : null;
  }
  return open; // a market order waiting for a bar fills at its open
}

/** The same question, of the quote. */
export function firedAtQuote(order, quote) {
  const bid = e18(quote.bid);
  const ask = e18(quote.ask);
  const trigger = e18(order.trigger_price ?? order.limit_price ?? "0");
  if (order.order_type === "stop") {
    if (order.side === "sell") return bid <= trigger ? bid : null;
    return ask >= trigger ? ask : null;
  }
  if (order.order_type === "limit") {
    if (order.side === "buy") return ask < trigger ? ask : null;
    return bid > trigger ? bid : null;
  }
  return null;
}

/**
 * What a fill does to the account: what it needs free, and what moves. A buy's fee can come out of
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

// What a simulation can stand behind (docs/threads/paper.mdx#what-it-trades). A wrong simulation is
// worse than none: a perp that should have been liquidated looks like a winner. One table, for the
// paper venue and a test's engine alike.
const NOT_SIMULATED = {
  perp: "instruments carry no margin tiers, so liquidation would be a guess",
  future: "it needs margin, or settlement at expiry",
  option: "it needs margin, or settlement at expiry",
  outcome: "no read says how a market resolved",
  pool: "gas, reverts and approvals are real behaviour here",
};

/** Why a simulation can't trade this, or null when it can. A sell that opens is a short. */
export function cantSimulate(kind, opensSide) {
  if (kind !== "spot") return `a simulation doesn't simulate ${kind}: ${NOT_SIMULATED[kind] ?? "nothing says how it behaves"}`;
  if (opensSide === "sell") return "a simulation doesn't simulate short: borrowing and its interest aren't modelled";
  return null;
}
