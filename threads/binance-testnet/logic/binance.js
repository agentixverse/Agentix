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
  if (status >= 500 || status === 408 || code === -1007) return { kind: "venue_down" };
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

/** One spot order (`a` is the spec's spot order, merged with the envelope) as Binance wants it. */
export function orderRequest(a, symbol) {
  const base = { symbol, side: a.side.toUpperCase(), newClientOrderId: a.action_id, newOrderRespType: "FULL" };
  const qty = () => decimalOf(a.qty.amount, a.qty.decimals);
  const tif = () => (a.time_in_force ?? "gtc").toUpperCase();
  switch (a.type) {
    case "market":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: "MARKET", ...(a.quote_qty ? { quoteOrderQty: decimalOf(a.quote_qty.amount, a.quote_qty.decimals) } : { quantity: qty() }) } };
    case "limit":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: a.post_only ? "LIMIT_MAKER" : "LIMIT", price: a.price, quantity: qty(), ...(a.post_only ? {} : { timeInForce: tif() }) } };
    case "stop_loss":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: "STOP_LOSS", stopPrice: a.trigger_price, quantity: qty() } };
    case "stop_loss_limit":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: "STOP_LOSS_LIMIT", stopPrice: a.trigger_price, price: a.price, timeInForce: tif(), quantity: qty() } };
    case "take_profit":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: "TAKE_PROFIT", stopPrice: a.trigger_price, quantity: qty() } };
    case "take_profit_limit":
      return { method: "POST", path: "/api/v3/order", params: { ...base, type: "TAKE_PROFIT_LIMIT", stopPrice: a.trigger_price, price: a.price, timeInForce: tif(), quantity: qty() } };
    case "oco": {
      // Spot OCO is a sell: the take-profit leg is above, the stop-loss leg below (oco.mdx rule 3).
      const leg = (att, limitType, makerType) => att.price !== undefined
        ? { type: limitType, stopPrice: att.trigger_price, price: att.price, timeInForce: "GTC" }
        : makerType === "LIMIT_MAKER" ? { type: makerType, price: att.trigger_price } : { type: makerType, stopPrice: att.trigger_price };
      const above = leg(a.take_profit, "TAKE_PROFIT_LIMIT", "LIMIT_MAKER");
      const below = leg(a.stop_loss, "STOP_LOSS_LIMIT", "STOP_LOSS");
      const strip = ({ type, stopPrice, price, timeInForce }) => ({ ...(stopPrice !== undefined ? { stopPrice } : {}), ...(price !== undefined ? { price } : {}), ...(timeInForce !== undefined ? { timeInForce } : {}), type });
      const a2 = strip(above), b2 = strip(below);
      return {
        method: "POST", path: "/api/v3/orderList/oco",
        params: {
          symbol, side: a.side.toUpperCase(), quantity: qty(), listClientOrderId: a.action_id, newOrderRespType: "FULL",
          ...(a2.stopPrice !== undefined ? { aboveStopPrice: a2.stopPrice } : {}), ...(a2.price !== undefined ? { abovePrice: a2.price } : {}), ...(a2.timeInForce !== undefined ? { aboveTimeInForce: a2.timeInForce } : {}), aboveType: a2.type,
          ...(b2.stopPrice !== undefined ? { belowStopPrice: b2.stopPrice } : {}), ...(b2.price !== undefined ? { belowPrice: b2.price } : {}), ...(b2.timeInForce !== undefined ? { belowTimeInForce: b2.timeInForce } : {}), belowType: b2.type,
        },
      };
    }
    default:
      throw new Error(`unknown spot order type: ${a.type}`);
  }
}

/** An OCO order list and its legs' trades, as the door reads it: one report for both legs. */
export function reportFromOco(actionId, list, legOrders, trades, qty) {
  let executed = 0n;
  const moved = new Map();
  const add = (asset, by) => moved.set(asset, (moved.get(asset) ?? 0n) + by);
  let spent = 0n;
  const fees = new Map();
  for (const o of legOrders) executed += units(o.executedQty ?? "0");
  for (const t of trades) {
    const q = units(t.qty);
    const paid = units(t.quoteQty);
    spent += paid;
    add(assetOf(t.baseAsset ?? legOrders[0]?.baseAsset), t.side === "BUY" || legOrders[0]?.side !== "SELL" ? q : -q);
    add(assetOf(t.quoteAsset ?? legOrders[0]?.quoteAsset), t.side === "BUY" || legOrders[0]?.side !== "SELL" ? -paid : paid);
    const charged = units(t.commission);
    if (charged > 0n) {
      add(assetOf(t.commissionAsset), -charged);
      fees.set(assetOf(t.commissionAsset), (fees.get(assetOf(t.commissionAsset)) ?? 0n) + charged);
    }
  }
  const listStatus = list?.listOrderStatus ?? list?.status ?? "";
  const anyFilled = legOrders.some((o) => o.status === "FILLED");
  const anyRejected = legOrders.some((o) => o.status === "REJECTED") || listStatus === "REJECTED";
  const state = anyFilled ? "filled" : anyRejected ? "rejected" : listStatus === "ALL_DONE" ? "cancelled" : "resting";
  const filled = (executed * 10n ** BigInt(qty.decimals)) / STEP;
  const feeEntry = fees.size ? [...fees.entries()][0] : null;
  return {
    action_id: actionId,
    state,
    filled: { amount: String(filled), asset: qty.asset, decimals: qty.decimals },
    ...(executed > 0n ? { price: decimalOf((spent * STEP) / executed, DECIMALS) } : {}),
    ...(feeEntry ? { fee: { amount: String(feeEntry[1]), asset: feeEntry[0], decimals: DECIMALS } } : {}),
    ...(trades.length ? { moved: [...moved].map(([asset, amount]) => ({ amount: String(amount), asset, decimals: DECIMALS })) } : {}),
    at: list?.updateTime ?? list?.transactTime ?? legOrders[0]?.transactTime ?? legOrders[0]?.updateTime ?? legOrders[0]?.time,
    simulated: true,
  };
}

/** Turns Binance `/api/v3/myTrades` items into statement lines (`tool.statement.output.schema.json`). */
export function tradeLinesFrom(trades, listOf) {
  return trades.map((t) => {
    const [base, quote] = listOf(t.symbol);
    const deltas = new Map();
    const add = (asset, amount) => {
      if (!asset || amount === 0n) return;
      deltas.set(asset, (deltas.get(asset) ?? 0n) + amount);
    };
    const qty = units(t.qty);
    const quoteQty = units(t.quoteQty);
    add(base, t.isBuyer ? qty : -qty);
    add(quote, t.isBuyer ? -quoteQty : quoteQty);
    if (t.commission) {
      const fee = units(t.commission);
      if (fee > 0n && t.commissionAsset) add(assetOf(t.commissionAsset), -fee);
    }
    const moved = [...deltas.entries()]
      .filter(([, amount]) => amount !== 0n)
      .map(([asset, amount]) => ({ amount: String(amount), asset, decimals: DECIMALS }));
    return { id: `t-${t.symbol}-${t.id}`, at: t.time, kind: "trade", moved };
  });
}

/** Symbols from exchangeInfo whose base and quote balances both changed since the last statement. */
export function changedTradeSymbols(prev, next, symbols, limit = 5) {
  if (!prev) return [];
  const changed = new Set();
  for (const [asset, amt] of next) if ((prev.get(asset) ?? 0n) !== amt) changed.add(asset);
  for (const [asset, amt] of prev) if ((next.get(asset) ?? 0n) !== amt) changed.add(asset);
  if (changed.size < 2) return [];
  const out = [];
  for (const s of symbols) {
    if (changed.has(s.baseAsset) && changed.has(s.quoteAsset)) {
      out.push(s.symbol);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** The account as a statement: what it holds, its fees, and what is still waiting. */
/** `listOf` turns Binance's symbol back into its list, from what the exchange said it is. */
export function statementFrom(account, openOrders, began, listOf, trades = []) {
  const lines = trades.length ? tradeLinesFrom(trades, listOf) : undefined;
  return {
    address: null,
    as_of: began,
    next: "",
    balances: account.balances
      .map((b) => ({ amount: String(units(b.free) + units(b.locked)), asset: assetOf(b.asset), decimals: DECIMALS }))
      .filter((b) => b.amount !== "0"),
    fees: { taker_bps: Number(account.commissionRates?.taker ?? 0) * 10_000, fee_in: "received" },
    open_orders: openOrders.map((o) => ({ client_id: o.clientOrderId, assets: listOf(o.symbol), side: o.side.toLowerCase() })),
    ...(lines ? { lines } : {}),
    simulated: true,
  };
}

/** Unwraps `on("clock.*")` delivery timestamp: either a bare number or `{ time }` from `agentix:thread`. */
export const clockTickAt = (at, now = Date.now()) =>
  typeof at === "number" ? at : typeof at?.time === "number" ? at.time : now;

/**
 * Per-read backoff for routine `clock.*` reads (docs/reference/threads/errors.mdx rule 11):
 * timed from the clock tick `at`, using the venue's `retry_after_ms` (capped at 5 minutes) when given,
 * otherwise 1 second doubling to at most 60 seconds, resetting once a call succeeds.
 */
export function createClockBackoff() {
  const state = new Map();
  return {
    ready(key, at) {
      const s = state.get(key);
      return !s || at >= s.nextAt;
    },
    ok(key) {
      state.delete(key);
    },
    fail(key, at, error) {
      const prev = state.get(key)?.waitMs ?? 0;
      const retry = error?.retry_after_ms;
      const waitMs =
        typeof retry === "number" && retry > 0
          ? Math.min(retry, 300_000)
          : prev
            ? Math.min(prev * 2, 60_000)
            : 1_000;
      state.set(key, { waitMs, nextAt: at + waitMs });
    },
  };
}
