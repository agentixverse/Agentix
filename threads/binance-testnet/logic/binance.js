/**
 * What Binance's answers mean in the spec's words, with nothing to reach: so it can be tested against
 * replies recorded from the real testnet. Binance's own decimals are 8 for every coin.
 */
export const DECIMALS = 8;
const STEP = 10n ** BigInt(DECIMALS);

export const assetOf = (coin) => `binance:${coin}`;
/** Binance's own name for an asset, and for a list of them: `binance:ETH` is ETH, `[ETH, USDT]` is ETHUSDT. */
export const coinOf = (asset) => asset.replace(/^binance:/, "");
export const symbolOf = (assets) => assets.map(coinOf).join("");
const trim = (d) => (d.includes(".") ? d.replace(/0+$/, "").replace(/\.$/, "") : d);

/** "1.50000000" in whole units of `decimals`, exactly. Never through a float. */
export function units(decimal, decimals = DECIMALS) {
  const [whole, part = ""] = String(decimal).split(".");
  const kept = part.slice(0, decimals).padEnd(decimals, "0");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(kept || "0");
}
/** A whole amount as Binance's decimal text. */
export function decimalOf(amount, decimals) {
  const n = BigInt(amount);
  const scale = 10n ** BigInt(decimals);
  const part = String(n % scale).padStart(decimals, "0");
  return trim(`${n / scale}.${part}`);
}

/** One of `exchangeInfo.symbols` as an instrument, or null if it can't be traded as spot now. */
export function instrumentOf(s) {
  if (s.status !== "TRADING" || !s.isSpotTradingAllowed) return null;
  const filter = (type) => s.filters.find((f) => f.filterType === type);
  const lot = filter("LOT_SIZE");
  const tick = filter("PRICE_FILTER");
  const notional = filter("NOTIONAL") ?? filter("MIN_NOTIONAL");
  const base = assetOf(s.baseAsset);
  return {
    assets: [base, assetOf(s.quoteAsset)],
    display: `${s.baseAsset}/${s.quoteAsset}`,
    kind: "spot",
    base,
    quote: assetOf(s.quoteAsset),
    quote_decimals: DECIMALS,
    settle: assetOf(s.quoteAsset),
    price_asset: assetOf(s.quoteAsset),
    qty_asset: base,
    qty_decimals: DECIMALS,
    contract_size: "1",
    contract_asset: base,
    lot_step: trim(lot.stepSize),
    min_qty: trim(lot.minQty),
    ...(notional?.minNotional ? { min_notional: trim(notional.minNotional) } : {}),
    tick_size: trim(tick.tickSize),
  };
}

/** Closed bars only, in the spec's shape. */
export const barsFrom = (klines, stepMs, from, to, now) =>
  klines.filter((k) => k[0] >= from && k[0] < to && k[0] + stepMs <= now).map((k) => [k[0], Number(k[1]), Number(k[2]), Number(k[3]), Number(k[4]), Number(k[5])]);

/** What an error from Binance means: `{ kind, retry_after_ms }` for what stops a call, or a reason a trade was refused. */
export function whyFrom(status, retryAfterSeconds, body) {
  const code = body?.code;
  if (status === 429 || status === 418) return { kind: "rate_limited", ...(retryAfterSeconds ? { retry_after_ms: retryAfterSeconds * 1000 } : {}) };
  if (status >= 500) return { kind: "venue_down" };
  if (status === 401 || status === 403 || code === -2014 || code === -2015 || code === -1022 || code === -2008) return { kind: "unauthorized" };
  return null;
}

/** What one order and its trades come to, as the door reads it. */
export function reportFrom(actionId, order, trades, qty) {
  const executed = units(order.executedQty ?? "0");
  const moved = new Map();
  const add = (asset, by) => moved.set(asset, (moved.get(asset) ?? 0n) + by);
  const [base, quote] = [assetOf(order.baseAsset), assetOf(order.quoteAsset)];
  const buying = order.side === "BUY";
  let spent = 0n;
  let fee = null;
  for (const t of trades) {
    const q = units(t.qty);
    const paid = units(t.quoteQty);
    spent += paid;
    add(base, buying ? q : -q);
    add(quote, buying ? -paid : paid);
    const charged = units(t.commission);
    if (charged > 0n) {
      add(assetOf(t.commissionAsset), -charged);
      fee = { amount: String(BigInt(fee?.amount ?? 0) + charged), asset: assetOf(t.commissionAsset), decimals: DECIMALS };
    }
  }
  const state = { FILLED: "filled", NEW: "resting", PARTIALLY_FILLED: "resting", PENDING_NEW: "resting", CANCELED: "cancelled", EXPIRED: "cancelled", EXPIRED_IN_MATCH: "cancelled", REJECTED: "rejected" }[order.status] ?? "resting";
  const filled = (executed * 10n ** BigInt(qty.decimals)) / STEP;
  return {
    action_id: actionId,
    state,
    filled: { amount: String(filled), asset: qty.asset, decimals: qty.decimals },
    ...(executed > 0n ? { price: decimalOf((spent * STEP) / executed, DECIMALS) } : {}),
    ...(fee ? { fee } : {}),
    ...(trades.length ? { moved: [...moved].map(([asset, amount]) => ({ amount: String(amount), asset, decimals: DECIMALS })) } : {}),
    at: order.transactTime ?? order.updateTime ?? order.time,
    simulated: true,
  };
}

/** The account as a statement: what it holds, its fees, and what is still waiting. */
/** `listOf` turns Binance's symbol back into its list, from what the exchange said it is. */
export function statementFrom(account, openOrders, began, listOf) {
  return {
    address: null,
    as_of: began,
    next: "",
    balances: account.balances
      .map((b) => ({ amount: String(units(b.free) + units(b.locked)), asset: assetOf(b.asset), decimals: DECIMALS }))
      .filter((b) => b.amount !== "0"),
    fees: { taker_bps: Number(account.commissionRates?.taker ?? 0) * 10_000, fee_in: "received" },
    open_orders: openOrders.map((o) => ({ client_id: o.clientOrderId, assets: listOf(o.symbol), side: o.side.toLowerCase() })),
    simulated: true,
  };
}
