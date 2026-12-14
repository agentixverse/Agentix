/**
 * The paper venue's account (docs/reference/threads/paper-venue.mdx): a simulated account over a thread's
 * prices, one per orb, apart from Agentix's books, so the two can disagree. It doesn't run between wakes:
 * every call first replays what it missed. `paper-kit.js` stands in front of the real thread and hands
 * each money tool here, giving `env.prices`, how this reads the thread's prices, and turning `Said` into
 * the kit's error.
 *
 *   tools  trade, cancel, status, statement, and from the host, open_account, deposit, drill; and
 *          `reports`, the fills not yet said, for the entry to publish
 *
 * `env.prices`: market(thread) → its market_data; quote(thread, assets, size, more); depth(thread, assets,
 * more); bars(thread, assets, interval, from, to) → [[open time, open, high, low, close, volume]];
 * instrument(thread, assets, more) → one instrument or null.
 */
import { atQuote, ceilLimit, decimal, e18, feeOf, firedAtQuote, firedInBar, moneyOf, notional, perpFundingPayment, perpLiquidationPrice, perpRealizedPnl, quoteProblem, slipped, volumeCap, walkBook } from "./fill.js";

const MAX_QUOTE_AGE_MS = 60_000;
const MAX_LINES = 5_000;
const DEFAULT_COSTS = { fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000, fee_in: "received" };
const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Why it can't answer, in one of a thread's four kinds. Each entry says it in its own kit's words. */
export class Said extends Error {
  constructor(message, { kind, retry_after_ms } = {}) {
    super(message);
    this.kind = kind;
    if (retry_after_ms !== undefined) this.retry_after_ms = retry_after_ms;
  }
}

const assetsKey = (list) => JSON.stringify(list);
const sameAssets = (a, b) => assetsKey(a) === assetsKey(b);

const intervalMs = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const money = (amount, asset, decimals) => ({ amount: String(amount), asset, decimals });
const qt = (m) => m.qty ?? m.base;
/** A spend order's base amount at a price, floored so its notional never exceeds what was asked to spend. */
export function unitsForSpend(spend, price, baseDecimals, quoteDecimals, feeBps, feeIn) {
  const scaled = (spend * 10n ** BigInt(baseDecimals) * 10n ** 18n) / 10n ** BigInt(quoteDecimals);
  let units = scaled / price;
  if (feeIn === "quote") units = (units * 10000n) / (10000n + BigInt(feeBps));
  return units;
}

export class Conflict extends Error {}

async function load(env) {
  const { data, version } = await env.account.read();
  return {
    version,
    blob: {
      balances: {},
      holds: {},
      actions: {},
      burned: {},
      resting: {},
      deposits: {},
      checked_to: {},
      cost: {},
      perpPositions: {},
      lines: [],
      line_seq: 0,
      costs: DEFAULT_COSTS,
      ...data,
    },
  };
}

function line(blob, at, kind, client_id, moved, note) {
  blob.line_seq += 1;
  blob.lines.push({ id: `l${blob.line_seq}`, at, ...(client_id ? { client_id } : {}), kind, moved, ...(note ? { note } : {}) });
  if (blob.lines.length > MAX_LINES) blob.lines.splice(0, blob.lines.length - MAX_LINES);
}

function move(blob, asset, decimals, by) {
  const was = blob.balances[asset] ?? { amount: "0", decimals };
  blob.balances[asset] = { amount: String(BigInt(was.amount) + by), decimals: was.decimals };
}

const heldOf = (blob, asset, except) => Object.entries(blob.holds).reduce((n, [id, h]) => (h.asset === asset && id !== except ? n + BigInt(h.amount) : n), 0n);
const freeOf = (blob, asset, except) => BigInt(blob.balances[asset]?.amount ?? "0") - heldOf(blob, asset, except);
const posHoldKey = (held) => `perp:${held}`;
const isTriggerType = (t) => t === "stop" || t === "stop_loss" || t === "stop_loss_limit" || t === "take_profit" || t === "take_profit_limit";

function fillBidirectional(blob, order, f, words, quoteDecimals) {
  const { action_id, assets, side, instrument } = order;
  const qty = order.qty ?? order.base;
  const held = assetsKey(assets);
  const units = f.units ?? BigInt(qty.amount);
  const isLongOrder = side === words.openSide;
  const existing = blob.perpPositions[held];

  if (order.reduce_only) {
    if (!existing || BigInt(existing.units) === 0n || existing.side === side) {
      return { refused: "no opposite position to reduce" };
    }
    const existingUnits = BigInt(existing.units);
    const closeUnits = units > existingUnits ? existingUnits : units;
    const closeNotional = notional(closeUnits, qty.decimals, f.price, quoteDecimals, isLongOrder);
    const closeFee = feeOf(closeNotional, blob.costs.fee_bps);
    const pnl = perpRealizedPnl({
      isLong: existing.isLong,
      entryPrice: BigInt(existing.entryPrice),
      exitPrice: f.price,
      units: closeUnits,
      decimals: qty.decimals,
      quoteDecimals,
    });
    const netQuote = pnl - closeFee;
    const releasedMargin = (BigInt(existing.margin) * closeUnits) / existingUnits;
    const remainingUnits = existingUnits - closeUnits;
    const remainingMargin = BigInt(existing.margin) - releasedMargin;
    if (remainingUnits === 0n) {
      delete blob.perpPositions[held];
      delete blob.holds[posHoldKey(held)];
    } else {
      existing.units = String(remainingUnits);
      existing.margin = String(remainingMargin);
      blob.holds[posHoldKey(held)] = { asset: instrument.quote, amount: String(remainingMargin) };
    }
    delete blob.holds[action_id];
    move(blob, instrument.quote, quoteDecimals, netQuote);
    const moved = [money(netQuote, instrument.quote, quoteDecimals)];
    const report = {
      action_id,
      state: "filled",
      filled: money(closeUnits, qty.asset, qty.decimals),
      price: decimal(f.price),
      fee: money(closeFee, instrument.quote, quoteDecimals),
      pnl: money(netQuote, instrument.quote, quoteDecimals),
      moved,
      at: f.at,
      simulated: true,
      basis: f.basis,
      ...(f.gap ? { gap: true } : {}),
    };
    line(blob, f.at, "trade", action_id, moved);
    if (closeFee !== 0n) line(blob, f.at, "fee", action_id, [money(-closeFee, instrument.quote, quoteDecimals)]);
    if (f.gap) line(blob, f.at, "gap", action_id, [], "decided across a gap in the bars");
    return { report };
  }

  const posNotional = notional(units, qty.decimals, f.price, quoteDecimals, isLongOrder);
  const fee = feeOf(posNotional, blob.costs.fee_bps);
  const leverage = order.leverage ?? 1;
  const reqMargin = order.margin
    ? BigInt(order.margin.amount)
    : (posNotional * 10_000n) / BigInt(Math.max(1, Math.round(leverage * 10_000)));
  const free = freeOf(blob, instrument.quote, action_id);
  if (free < reqMargin + fee) {
    return { refused: `not enough ${instrument.quote}: this needs ${reqMargin + fee}, and ${free} is free` };
  }
  delete blob.holds[action_id];
  move(blob, instrument.quote, quoteDecimals, -fee);
  if (existing && existing.side === side) {
    const prevUnits = BigInt(existing.units);
    const totalUnits = prevUnits + units;
    const avgEntry = (BigInt(existing.entryPrice) * prevUnits + f.price * units) / totalUnits;
    existing.units = String(totalUnits);
    existing.entryPrice = String(avgEntry);
    existing.margin = String(BigInt(existing.margin) + reqMargin);
  } else {
    blob.perpPositions[held] = {
      thread: order.thread,
      assets,
      side,
      isLong: isLongOrder,
      units: String(units),
      asset: qty.asset,
      decimals: qty.decimals,
      quote: instrument.quote,
      quoteDecimals,
      entryPrice: String(f.price),
      margin: String(reqMargin),
      leverage,
      maintenanceRateBps: order.maintenance_rate_bps ?? instrument.maintenance_rate_bps ?? 50,
      lastFundingAt: f.at,
      lastCheckedAt: f.at,
      mode: order.mode,
    };
  }
  blob.holds[posHoldKey(held)] = { asset: instrument.quote, amount: blob.perpPositions[held].margin };
  const moved = [money(-fee, instrument.quote, quoteDecimals)];
  const report = {
    action_id,
    state: "filled",
    filled: money(units, qty.asset, qty.decimals),
    price: decimal(f.price),
    fee: money(fee, instrument.quote, quoteDecimals),
    moved,
    at: f.at,
    simulated: true,
    basis: f.basis,
    ...(f.gap ? { gap: true } : {}),
  };
  line(blob, f.at, "trade", action_id, moved);
  if (fee !== 0n) line(blob, f.at, "fee", action_id, [money(-fee, instrument.quote, quoteDecimals)]);
  if (f.gap) line(blob, f.at, "gap", action_id, [], "decided across a gap in the bars");
  return { report };
}

/** The fill's effect on the account, and its report. A refusal changes nothing. */
function fill(env, blob, order, f) {
  const { action_id, assets, side, instrument } = order;
  const qty = order.qty ?? order.base;
  const held = assetsKey(assets);
  const quoteDecimals = blob.balances[instrument.quote]?.decimals;
  if (quoteDecimals === undefined) return { refused: `this account has never held ${instrument.quote}` };
  const modeName = order.mode?.name ?? "spot";
  const words = order.mode?.fills ?? env.PAPER.modes?.[modeName]?.fills ?? env.PAPER.mode?.fills;
  // The venue settles an order through its persisted mode, else its declared modes map, else the sandbox's own mode.
  if (!words) return { refused: "this order names no mode the venue can settle" };
  if (words.bidirectional) return fillBidirectional(blob, order, f, words, quoteDecimals);
  // A spend measured in other whole-units than the account keeps its quote coin in is a different size, never the same money remeasured.
  if (order.quote_qty && order.quote_qty.decimals !== quoteDecimals) return { refused: `this order spends ${instrument.quote} in ${order.quote_qty.decimals} decimals, and the account keeps it in ${quoteDecimals}` };
  const spend = order.quote_qty?.amount ? BigInt(order.quote_qty.amount) : null;
  let units = f.units ?? null;
  if (units === null) units = spend !== null && side === words.openSide ? unitsForSpend(spend, f.price, qty.decimals, quoteDecimals, blob.costs.fee_bps, blob.costs.fee_in) : BigInt(qty.amount);
  if (spend !== null && side === words.openSide) {
    const capped = unitsForSpend(spend, f.price, qty.decimals, quoteDecimals, blob.costs.fee_bps, blob.costs.fee_in);
    if (units > capped) units = capped;
    if (units === 0n) return { refused: "not enough to buy at this price" };
  }
  const s = moneyOf(modeName)({ units, decimals: qty.decimals, price: f.price, quoteDecimals, side, words, feeBps: blob.costs.fee_bps, feeIn: blob.costs.fee_in });
  const needsAsset = s.needsAsset === "quote" ? instrument.quote : qty.asset;
  const free = freeOf(blob, needsAsset, action_id);
  if (free < s.needs) return { refused: `not enough ${needsAsset}: this needs ${s.needs}, and ${free} is free` };

  move(blob, qty.asset, qty.decimals, s.base);
  move(blob, instrument.quote, quoteDecimals, s.quote);
  delete blob.holds[action_id];

  const feeAsset = s.feeAsset === "quote" ? instrument.quote : qty.asset;
  const feeDecimals = s.feeAsset === "quote" ? quoteDecimals : qty.decimals;
  const moved = [money(s.base, qty.asset, qty.decimals), money(s.quote, instrument.quote, quoteDecimals)];
  const report = {
    action_id,
    state: "filled",
    filled: money(units, qty.asset, qty.decimals),
    price: decimal(f.price),
    fee: money(s.fee, feeAsset, feeDecimals),
    moved,
    at: f.at,
    simulated: true,
    basis: f.basis,
    ...(f.gap ? { gap: true } : {}),
  };

  // This venue grades its own trade, against the average it paid.
  // What it holds is what it received: a fee in the coin bought never arrived.
  const cost = blob.cost[held] ?? { units: "0", spent: "0", asset: qty.asset, decimals: qty.decimals, quote: instrument.quote, quoteDecimals };
  if (side === words.openSide) {
    blob.cost[held] = {
      ...cost,
      quote: instrument.quote,
      quoteDecimals,
      units: String(BigInt(cost.units) + s.base),
      spent: String(BigInt(cost.spent) - s.quote),
    };
  } else if (BigInt(cost.units) > 0n) {
    const basis = (BigInt(cost.spent) * units) / BigInt(cost.units);
    report.pnl = money(s.quote - basis, instrument.quote, quoteDecimals);
    blob.cost[held] = {
      ...cost,
      quote: instrument.quote,
      quoteDecimals,
      units: String(BigInt(cost.units) - units),
      spent: String(BigInt(cost.spent) - basis),
    };
  }

  line(blob, f.at, "trade", action_id, moved);
  if (s.fee !== 0n) line(blob, f.at, "fee", action_id, [money(-s.fee, feeAsset, feeDecimals)]);
  if (f.gap) line(blob, f.at, "gap", action_id, [], "decided across a gap in the bars");
  return { report };
}

const urgency = (order) => (order.effect === "open" ? {} : { urgent: true }); // a close isn't held by a thread's gate

async function readQuote(env, thread, assets, size = undefined, more = {}) {
  return env.prices.quote(thread, assets, size, more);
}

/** A market order's price now, by the best data its thread serves. Null means it waits for a bar. */
async function priceNow(env, blob, order, now) {
  const market = await env.prices.market(order.thread);
  const { side, assets } = order;
  const qty = order.qty ?? order.base;
  const words = order.mode?.fills ?? env.PAPER?.modes?.[order.mode?.name ?? "spot"]?.fills;
  if (!words) return { refused: "this order names no mode the venue can settle" };
  const spend = order.quote_qty?.amount ? BigInt(order.quote_qty.amount) : null;
  const units = spend !== null ? 0n : BigInt(qty.amount);
  const sizeQuote = spend !== null ? { amount: String(spend), asset: order.quote_qty.asset, decimals: order.quote_qty.decimals } : qty;
  const size = decimal((BigInt(sizeQuote.amount) * 10n ** 18n) / 10n ** BigInt(sizeQuote.decimals));
  if (market?.depth) {
    const depth = await env.prices.depth(order.thread, assets, urgency(order));
    now = Date.now(); // as of when the book came back: a fill is never dated before what priced it
    if (now - depth.as_of > MAX_QUOTE_AGE_MS) return { refused: `the book is ${now - depth.as_of} ms old` };
    if (spend !== null && side === words.openSide) {
      // A spend order walks against the top of the book first, sized to the spend at that price; fill() caps it to what the spend actually buys at the walked average.
      const top = depth.asks?.[0] ? e18(depth.asks[0][0]) : 0n;
      if (top > 0n) {
        const quoteDecimals = blob.balances[order.instrument.quote]?.decimals ?? order.quote_qty.decimals;
        const sized = unitsForSpend(spend, top, qty.decimals, quoteDecimals, blob.costs.fee_bps, blob.costs.fee_in);
        const walked = walkBook(depth, side === words.openSide, sized, qty.decimals);
        if (!walked) return { refused: "the book shows nothing on that side" };
        return { price: walked.price, units: walked.units, at: now, basis: { source: "depth", as_of: depth.as_of } };
      }
      return { refused: "the book shows nothing on that side" };
    }
    const walked = walkBook(depth, side === words.openSide, units, qty.decimals);
    if (!walked) return { refused: "the book shows nothing on that side" };
    return { price: walked.price, units: walked.units, at: now, basis: { source: "depth", as_of: depth.as_of } };
  }
  if (market?.sized_quotes || market?.quotes) {
    const quote = await readQuote(env, order.thread, assets, market.sized_quotes ? size : undefined, urgency(order));
    now = Date.now(); // as of when the quote came back: a fill is never dated before what priced it
    const problem = quoteProblem(quote, now, MAX_QUOTE_AGE_MS);
    if (problem) return { refused: problem };
    return { price: market.sized_quotes ? e18(side === words.openSide ? quote.ask : quote.bid) : atQuote(quote, side === words.openSide, blob.costs.slippage_bps), at: now, basis: { source: market.sized_quotes ? "sized_quote" : "quote", as_of: quote.as_of, bid: quote.bid, ask: quote.ask } };
  }
  if (market?.intervals?.length) return null;
  return { refused: `${order.thread} serves no prices` };
}

function finish(blob, id, report) {
  blob.actions[id] = report;
  (blob.unreported ??= []).push(id);
  delete blob.resting[id];
  delete blob.holds[id];
}

/** Replays what happened since this list was last checked, then checks the quote. A read that fails changes nothing. */
async function wake(env, blob, now) {
  const waiting = Object.values(blob.resting);
  const groups = new Map();
  for (const order of waiting) groups.set(`${order.thread} ${assetsKey(order.assets)}`, [...(groups.get(`${order.thread} ${assetsKey(order.assets)}`) ?? []), order]);

  for (const [key, orders] of groups) {
    const { thread, assets } = orders[0];
    // Before any price read, an order whose mode no declaration supplies can't settle: cancel it with
    // zero fill. The fallback is only this sandbox's own thread's declared mode of the same name:
    // sandboxes share the paper account, so one thread's mode mustn't price another's resting order.
    // Cancellation itself is scoped likewise: only the owning sandbox may retire an order that
    // names no mode; another sandbox's wake leaves it resting, as does its owner's read failure.
    const own = (order) => (thread === env.PAPER?.thread ? env.PAPER?.modes?.[order.mode?.name ?? "spot"]?.fills ?? null : null);
    if (thread === env.PAPER?.thread) {
      for (const order of orders) {
        const words = order.mode?.fills ?? own(order);
        if (!words) finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at: now, reason: "resting order names no mode the venue can settle", simulated: true });
      }
    }
    let market;
    try {
      market = await env.prices.market(thread);
    } catch {
      continue;
    }
    const finest = (market?.intervals ?? []).slice().sort((a, b) => intervalMs(a) - intervalMs(b))[0];
    if (finest) {
      const ms = intervalMs(finest);
      const earliest = Math.min(...orders.map((o) => o.placed_at));
      const from = Math.max(blob.checked_to[key] ?? 0, earliest);
      const start = Math.floor(from / ms) * ms;
      let bars;
      try {
        bars = (await env.prices.bars(thread, assets, finest, start, now)).filter((b) => b[0] + ms <= now && b[0] + ms > from);
      } catch {
        continue;
      }
      let expected = start === from ? start : start + ms; // the bar it was placed in has begun, and can't fire it
      for (const bar of bars) {
        const gap = bar[0] > expected;
        expected = bar[0] + ms;
        for (const order of orders) {
          if (!blob.resting[order.action_id] || bar[0] < order.placed_at) continue;
          const words = order.mode?.fills ?? own(order);
          if (!words) {
            // Retire any malformed resting order naming no mode immediately on any wake (10.1e Q5) so checked_to never advances past an unretirable order.
            finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at: bar[0] + ms, reason: "resting order names no mode the venue can settle", simulated: true });
            continue;
          }
          // A limit's branch returns its fill already slipped and capped; any other order is slipped here, once.
          const fired = firedInBar(order, bar, blob.costs.slippage_bps, words);
          if (fired === null) continue;
          const price = order.order_type === "limit" ? fired : slipped(fired, blob.costs.slippage_bps, order.side === words.openSide);
          const units = order.order_type === "market" && !order.quote_qty ? volumeCap(BigInt(order.qty.amount), order.qty.decimals, bar[5], blob.costs.volume_share_bps) : undefined;
          if (units === 0n) continue;
          const done = fill(env, blob, order, { price, units, at: bar[0] + ms, gap, basis: { source: "bar", as_of: bar[0], bar } });
          finish(blob, order.action_id, done.report ?? { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at: bar[0] + ms, reason: done.refused, simulated: true });
        }
        blob.checked_to[key] = bar[0] + ms;
      }
    }
    if (!market?.quotes) continue;
    let quote;
    try {
      quote = await readQuote(env, thread, assets);
    } catch {
      continue;
    }
    // As of when the quote came back: its age, who is eligible, and the fill's time (never before its quote).
    const at = Date.now();
    if (quoteProblem(quote, at, MAX_QUOTE_AGE_MS)) continue;
    for (const order of orders) {
      if (!blob.resting[order.action_id] || at < order.placed_at) continue;
      const words = order.mode?.fills ?? own(order);
      if (!words) {
        // Retire any malformed resting order naming no mode immediately on any wake (10.1e Q5), mirroring the bar loop.
        finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at, reason: "resting order names no mode the venue can settle", simulated: true });
        continue;
      }
      // As in the bar path: a limit's fill is already slipped and capped; any other order is slipped here, once.
      const fired = firedAtQuote(order, quote, blob.costs.slippage_bps, words);
      if (fired === null) continue;
      const price = order.order_type === "limit" ? fired : slipped(fired, blob.costs.slippage_bps, order.side === words.openSide);
      const done = fill(env, blob, order, { price, at, basis: { source: "quote", as_of: quote.as_of, bid: quote.bid, ask: quote.ask } });
      finish(blob, order.action_id, done.report ?? { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at, reason: done.refused, simulated: true });
    }
  }

  for (const [key, pos] of Object.entries(blob.perpPositions ?? {})) {
    if (BigInt(pos.units) <= 0n) continue;
    let markPrice = null;
    if (typeof env.prices.mark === "function") {
      try {
        const m = await env.prices.mark(pos.thread, pos.assets);
        if (m?.mark) {
          markPrice = e18(m.mark);
          pos.lastMarkPrice = String(markPrice);
        }
      } catch {}
    }

    if (pos.mode?.accrues === "funding" && typeof env.prices.funding === "function") {
      try {
        const f = await env.prices.funding(pos.thread, pos.assets);
        const refMark = markPrice ?? BigInt(pos.entryPrice);
        const past = (f?.past ?? []).filter((p) => p.at > pos.lastFundingAt && p.at <= now).sort((a, b) => a.at - b.at);
        if (past.length > 0) {
          for (const p of past) {
            const delta = perpFundingPayment({ isLong: pos.isLong, markPrice: refMark, units: BigInt(pos.units), decimals: pos.decimals, quoteDecimals: pos.quoteDecimals, rateE18: p.rate });
            if (delta !== 0n) {
              move(blob, pos.quote, pos.quoteDecimals, delta);
              const nextMargin = BigInt(pos.margin) + delta;
              pos.margin = String(nextMargin > 0n ? nextMargin : 0n);
              blob.holds[posHoldKey(key)] = { asset: pos.quote, amount: pos.margin };
              line(blob, p.at, "funding", null, [money(delta, pos.quote, pos.quoteDecimals)]);
            }
            pos.lastFundingAt = p.at;
          }
        } else if (f?.next?.interval_ms > 0 && now - pos.lastFundingAt >= f.next.interval_ms) {
          const count = Math.floor((now - pos.lastFundingAt) / f.next.interval_ms);
          for (let i = 1; i <= count; i++) {
            const at = pos.lastFundingAt + f.next.interval_ms;
            const delta = perpFundingPayment({ isLong: pos.isLong, markPrice: refMark, units: BigInt(pos.units), decimals: pos.decimals, quoteDecimals: pos.quoteDecimals, rateE18: f.next.rate });
            if (delta !== 0n) {
              move(blob, pos.quote, pos.quoteDecimals, delta);
              const nextMargin = BigInt(pos.margin) + delta;
              pos.margin = String(nextMargin > 0n ? nextMargin : 0n);
              blob.holds[posHoldKey(key)] = { asset: pos.quote, amount: pos.margin };
              line(blob, at, "funding", null, [money(delta, pos.quote, pos.quoteDecimals)]);
            }
            pos.lastFundingAt = at;
          }
        }
      } catch {}
    }

    const liqPrice = perpLiquidationPrice({
      isLong: pos.isLong,
      entryPrice: BigInt(pos.entryPrice),
      units: BigInt(pos.units),
      decimals: pos.decimals,
      quoteDecimals: pos.quoteDecimals,
      margin: BigInt(pos.margin),
      maintenanceRateBps: pos.maintenanceRateBps ?? 50,
    });
    let breached = false;
    let liqAt = now;
    if (markPrice !== null && (pos.isLong ? markPrice <= liqPrice : markPrice >= liqPrice)) {
      breached = true;
    }
    if (!breached && typeof env.prices.bars === "function") {
      try {
        const market = await env.prices.market(pos.thread);
        const finest = (market?.intervals ?? []).slice().sort((a, b) => intervalMs(a) - intervalMs(b))[0];
        if (finest) {
          const ms = intervalMs(finest);
          const from = pos.lastCheckedAt ?? pos.lastFundingAt;
          const start = Math.floor(from / ms) * ms;
          const bars = (await env.prices.bars(pos.thread, pos.assets, finest, start, now)).filter((b) => b[0] + ms <= now && b[0] + ms > from);
          for (const bar of bars) {
            if (pos.isLong ? e18(bar[3]) <= liqPrice : e18(bar[2]) >= liqPrice) {
              breached = true;
              liqAt = bar[0] + ms;
              break;
            }
            pos.lastCheckedAt = bar[0] + ms;
          }
        }
      } catch {}
    }
    if (breached) {
      for (const order of Object.values(blob.resting)) {
        if (sameAssets(order.assets, pos.assets)) {
          finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at: liqAt, reason: "isolated margin liquidated", simulated: true });
        }
      }
      const lostMargin = BigInt(pos.margin);
      move(blob, pos.quote, pos.quoteDecimals, -lostMargin);
      delete blob.holds[posHoldKey(key)];
      delete blob.perpPositions[key];
      line(blob, liqAt, "liquidation", null, [money(-lostMargin, pos.quote, pos.quoteDecimals)], "isolated margin liquidated");
    }
  }
}

// The rejected report, from whatever size this order names (a quote spend names base, a deposit names amount).
const rejected = (args, reason, now) => {
  const size = args.qty ?? args.base ?? args.amount;
  return { action_id: args.action_id, state: "rejected", ...(size ? { filled: money(0, size.asset, size.decimals) } : {}), at: now, reason, simulated: true };
};

function hold(env, blob, order, price) {
  const quoteDecimals = blob.balances[order.instrument.quote]?.decimals;
  const words = order.mode?.fills ?? env.PAPER?.modes?.[order.mode?.name ?? "spot"]?.fills;
  if (words?.bidirectional) {
    if (order.reduce_only) return null;
    if (quoteDecimals === undefined) return `this account has never held ${order.instrument.quote}`;
    const posNotional = notional(BigInt(order.qty.amount), order.qty.decimals, price, quoteDecimals, order.side === words.openSide);
    const fee = feeOf(posNotional, blob.costs.fee_bps);
    const leverage = order.leverage ?? 1;
    const reqMargin = order.margin ? BigInt(order.margin.amount) : (posNotional * 10_000n) / BigInt(Math.max(1, Math.round(leverage * 10_000)));
    const free = freeOf(blob, order.instrument.quote);
    if (free < reqMargin + fee) return `not enough ${order.instrument.quote}: this holds ${reqMargin + fee}, and ${free} is free`;
    blob.holds[order.action_id] = { asset: order.instrument.quote, amount: String(reqMargin + fee) };
    return null;
  }
  if (order.side === words.closeSide) {
    const free = freeOf(blob, order.qty.asset);
    if (free < BigInt(order.qty.amount)) return `not enough ${order.qty.asset}: this holds ${order.qty.amount}, and ${free} is free`;
    blob.holds[order.action_id] = { asset: order.qty.asset, amount: order.qty.amount };
    return null;
  }
  if (quoteDecimals === undefined) return `this account has never held ${order.instrument.quote}`;
  const s = moneyOf(order.mode?.name ?? "spot")({ units: BigInt(order.qty.amount), decimals: order.qty.decimals, price, quoteDecimals, side: words.openSide, words, feeBps: blob.costs.fee_bps, feeIn: blob.costs.fee_in });
  const free = freeOf(blob, order.instrument.quote);
  if (free < s.needs) return `not enough ${order.instrument.quote}: this holds ${s.needs}, and ${free} is free`;
  blob.holds[order.action_id] = { asset: order.instrument.quote, amount: String(s.needs) };
  return null;
}

async function trade(env, blob, args, now) {
  const { action_id, thread, assets, side, effect, qty } = args;
  if (blob.actions[action_id]) return blob.actions[action_id];
  if (blob.burned[action_id]) return { ...rejected(args, "this id was already answered as not found", now) };

  const report = await tradeNew(env, blob, args, now);
  blob.actions[action_id] = report;
  return report;
}

async function tradeNew(env, blob, args, now) {
  const { action_id, thread, assets } = args;
  // A trade that names no size never moves money: deposits settle through the deposit command, not a trade.
  if (!args.qty && !args.quote_qty) return rejected(args, "this order names no qty to move", now);
  const order_type = args.order_type ?? (args.effect === "stop" ? "stop" : "market");
  const instrument = await env.prices.instrument(thread, assets, urgency(args));
  if (!instrument) return rejected(args, `${thread} has no ${assets.join(" / ")}`, now);
  if (!moneyOf(args.mode?.name ?? instrument.kind)) return rejected(args, `the paper venue doesn't simulate ${args.mode?.name ?? instrument.kind}`, now);
  if (blob.drills?.reject_next) {
    blob.drills.reject_next = false;
    return rejected(args, "a drill: the venue refused this order", now);
  }
  const size = args.qty ?? args.base;
  const lot = size ? (e18(instrument.lot_step) * 10n ** BigInt(size.decimals)) / 10n ** 18n : 0n;
  if (!args.quote_qty && size && lot > 0n && BigInt(size.amount) % lot !== 0n) return rejected(args, `${size.amount} isn't on the lot step of ${instrument.lot_step}`, now);
  const order = { ...args, instrument, order_type, placed_at: now, mode: args.mode };
  const words = order.mode?.fills ?? env.PAPER?.modes?.[order.mode?.name ?? "spot"]?.fills;
  // A market trade from a mode with no fill words can't be priced: refused, never a crash.
  if (!words) return rejected(args, "this order names no mode the venue can settle", now);

  if (isTriggerType(order_type)) {
    const reference = e18(args.trigger_price);
    const refused = hold(env, blob, order, reference);
    if (refused) return rejected(args, refused, now);
    blob.resting[action_id] = order;
    return { action_id, state: "resting", filled: money(0, qt(args).asset, qt(args).decimals), at: now, simulated: true };
  }

  if (order_type === "limit") {
    const limit = ceilLimit(args.price, order.side === words.openSide);
    // The trade's own latency, like a market order's: nothing reads or fills before it passes.
    if (blob.costs.delay_ms > 0) await new Promise((r) => setTimeout(r, blob.costs.delay_ms));
    // A quote already through the limit fills at once, unless post_only, which is rejected, not rested.
    let quote = null;
    try {
      quote = await readQuote(env, thread, assets);
    } catch {
      quote = null; // A read that fails changes nothing: the limit rests.
    }
    // As of when the quote came back, after the delay: its age, the fill's time, and, resting, when it may first fill.
    const at = Date.now();
    order.placed_at = at;
    if (quote && !quoteProblem(quote, at, MAX_QUOTE_AGE_MS)) {
      const through = order.side === words.openSide ? e18(quote.ask) <= limit : e18(quote.bid) >= limit;
      if (through) {
        if (args.post_only) return rejected(args, "a post_only limit that would fill on the quote is rejected, not rested", at);
        let price = atQuote(quote, order.side === words.openSide, blob.costs.slippage_bps);
        if (order.side === words.openSide ? price > limit : price < limit) price = limit;
        const done = fill(env, blob, order, { price, at, basis: { source: "quote", as_of: quote.as_of, bid: quote.bid, ask: quote.ask } });
        return done.report ?? rejected(args, done.refused, at);
      }
    }
    if (args.time_in_force === "ioc" || args.time_in_force === "fok") return rejected(args, `a ${args.time_in_force} limit that doesn't fill on the quote is rejected, not rested`, at);
    const refused = hold(env, blob, order, limit);
    if (refused) return rejected(args, refused, at);
    blob.resting[action_id] = order;
    return { action_id, state: "resting", filled: money(0, qt(args).asset, qt(args).decimals), at, simulated: true };
  }

  if (blob.costs.delay_ms > 0) await new Promise((r) => setTimeout(r, blob.costs.delay_ms));
  const priced = await priceNow(env, blob, order, Date.now());
  if (priced === null) {
    blob.resting[action_id] = order;
    return { action_id, state: "resting", filled: money(0, qt(args).asset, qt(args).decimals), at: now, simulated: true };
  }
  if (priced.refused) return rejected(args, priced.refused, now);
  const done = fill(env, blob, order, priced);
  return done.report ?? rejected(args, done.refused, now);
}

function cancel(blob, { action_id, target }, now) {
  if (blob.actions[action_id]) return blob.actions[action_id];
  const report = { action_id, state: "filled", at: now, simulated: true };
  if (blob.resting[target]) {
    finish(blob, target, { ...blob.actions[target], state: "cancelled", at: now });
  } else if (!blob.actions[target]) {
    blob.burned[target] = true; // not here yet: burn it, so it can't arrive and rest after this
  }
  blob.actions[action_id] = report;
  return report;
}

function deposit(blob, id, starting, now) {
  if (blob.deposits[id]) return;
  blob.deposits[id] = true;
  for (const m of starting) {
    move(blob, m.asset, m.decimals, BigInt(m.amount));
    line(blob, now, "deposit", null, [m]);
  }
}

/** A failure on purpose, so what it sets off can be rehearsed (docs/reference/threads/paper-venue.mdx#statements-and-drills). */
function drill(blob, d, now) {
  blob.drills ??= {};
  if (d.kind === "lose_reply") blob.drills.lose_reply = true;
  else if (d.kind === "reject_next") blob.drills.reject_next = true;
  else if (d.kind === "silence") blob.drills.silent = d.on;
  else if (d.kind === "rate_limit") blob.drills.rate_limit_ms = d.retry_after_ms;
  else if (d.kind === "change_balance") move(blob, d.money.asset, d.money.decimals, BigInt(d.money.amount));
  else if (d.kind === "foreign_position") blob.drills.foreign = { ...blob.drills.foreign, [assetsKey(d.assets)]: d.qty };
  else if (d.kind === "close_position") {
    const c = blob.cost[assetsKey(d.assets)];
    if (!c || BigInt(c.units) === 0n) return;
    for (const order of Object.values(blob.resting)) if (sameAssets(order.assets, d.assets)) finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, qt(order).asset, qt(order).decimals), at: now, reason: "a drill: the position is gone", simulated: true });
    move(blob, c.asset, c.decimals, -BigInt(c.units));
    if (d.explained) line(blob, now, "liquidation", null, [money(-BigInt(c.units), c.asset, c.decimals)], "a drill");
    blob.cost[assetsKey(d.assets)] = { ...c, units: "0", spent: "0" };
  }
}

function status(blob, id) {
  const known = blob.actions[id];
  if (known) return known;
  blob.burned[id] = true; // "not found" is final: the id can never act now
  return { action_id: id, state: "not_found" };
}

const balances = (blob) => Object.entries(blob.balances).map(([asset, b]) => money(b.amount, asset, b.decimals));

function statement(blob, after, now) {
  const seen = Number(after ?? 0);
  const lines = blob.lines.filter((l) => Number(l.id.slice(1)) > seen);
  return {
    address: null,
    as_of: now,
    next: String(blob.line_seq),
    balances: balances(blob),
    fees: { taker_bps: blob.costs.fee_bps, fee_in: blob.costs.fee_in },
    positions: [
      ...Object.entries(blob.cost)
        .filter(([, c]) => BigInt(c.units) > 0n)
        .map(([key, c]) => {
          const assets = JSON.parse(key);
          const qDec = c.quoteDecimals ?? blob.balances[assets[1]]?.decimals;
          const units = BigInt(c.units);
          const spent = BigInt(c.spent);
          const entryE18 =
            qDec !== undefined && units > 0n && spent > 0n
              ? (spent * 10n ** BigInt(c.decimals) * 10n ** 18n) / (units * 10n ** BigInt(qDec))
              : 0n;
          return {
            assets,
            side: "long",
            qty: money(c.units, c.asset, c.decimals),
            ...(entryE18 > 0n ? { entry_price: decimal(entryE18) } : {}),
          };
        }),
      ...Object.values(blob.perpPositions ?? {}).filter((p) => BigInt(p.units) > 0n).map((p) => {
        const liq = perpLiquidationPrice({
          isLong: p.isLong,
          entryPrice: BigInt(p.entryPrice),
          units: BigInt(p.units),
          decimals: p.decimals,
          quoteDecimals: p.quoteDecimals,
          margin: BigInt(p.margin),
          maintenanceRateBps: p.maintenanceRateBps ?? 50,
        });
        const upnl = p.lastMarkPrice
          ? perpRealizedPnl({ isLong: p.isLong, entryPrice: BigInt(p.entryPrice), exitPrice: BigInt(p.lastMarkPrice), units: BigInt(p.units), decimals: p.decimals, quoteDecimals: p.quoteDecimals })
          : 0n;
        return {
          assets: p.assets,
          side: p.side,
          qty: money(p.units, p.asset, p.decimals),
          entry_price: decimal(BigInt(p.entryPrice)),
          margin: money(p.margin, p.quote, p.quoteDecimals),
          leverage: p.leverage,
          liquidation_price: decimal(liq),
          unrealized_pnl: money(upnl, p.quote, p.quoteDecimals),
        };
      }),
      ...Object.entries(blob.drills?.foreign ?? {}).map(([key, qty]) => ({ assets: JSON.parse(key), side: "long", qty })),
    ],
    open_orders: Object.values(blob.resting).map((o) => ({
      client_id: o.action_id,
      assets: o.assets,
      side: o.side,
      qty: o.qty ?? { ...o.base, amount: "0" },
      order_type: o.order_type,
      status: "resting",
      ...(o.trigger_price ? { trigger_price: o.trigger_price } : {}),
      ...(o.price ? { price: o.price } : {}),
    })),
    lines,
    simulated: true,
  };
}

export async function handle(env, name, args = {}) {
  const now = Date.now();
  const { blob, version } = await load(env);
  await wake(env, blob, now);
  if (blob.drills?.rate_limit_ms && name !== "drill") {
    const retry_after_ms = blob.drills.rate_limit_ms;
    blob.drills.rate_limit_ms = 0;
    if (!(await env.account.write(blob, version))) throw new Conflict();
    throw new Said("a drill: the venue says wait", { kind: "rate_limited", retry_after_ms });
  }
  if (blob.drills?.silent && name === "statement") throw new Error("a drill: the venue isn't answering");
  let result;
  let lost = false;
  {
    if (name === "status") result = status(blob, args.action_id);
    else if (name === "statement") result = statement(blob, args.after, now);
    else if (name === "reports") {
      result = (blob.unreported ?? []).map((id) => blob.actions[id]).filter(Boolean);
      blob.unreported = [];
    } else if (name === "trade") {
      // A trade is its mode's JSON, keyed by the mode. This venue simulates the orb's declared modes, each
      // through its own money sums (MONEY, shared with a test) and, when it has a test part, its fills.
      // The mode is the envelope key, resolved against the declared modes map: one declared mode's
      // trade is never refused merely because it isn't the first one declared.
      const declared = (k) => (env.PAPER.modes && Object.hasOwn(env.PAPER.modes, k) ? env.PAPER.modes[k] : null) ?? (env.PAPER.mode?.name === k ? env.PAPER.mode : null);
      const modeName = Object.keys(args).find((k) => k !== "action_id" && declared(k));
      const mode = modeName ? declared(modeName) : null;
      if (!mode) throw new Said(`the paper venue simulates no trades, and this one names ${Object.keys(args).filter((k) => k !== "action_id").join(", ") || "no mode"}`, { kind: "refused" })
      const { [modeName]: modeTrade, ...envelope } = args;
      if (!modeTrade || typeof modeTrade !== "object") throw new Said(`the paper venue simulates ${modeName} trades, and this one sends no ${modeName} order`, { kind: "refused" });
      // The order as the spec gives it (tools/trade); the account keeps its own words for it: a stop
      // rests, the open side opens and the close side closes. A mode with no fills (a `test: null`
      // mode, whose money sums are registered but has no test part) opens, or closes by withdrawal.
      const fills = mode.fills ?? null;
      const isTrigger = isTriggerType(modeTrade.type);
      const effect = fills
        ? (isTrigger ? "stop" : fills.bidirectional ? (modeTrade.reduce_only ? "close" : "open") : (modeTrade.side === fills.openSide ? "open" : "close"))
        : (modeTrade.withdraw ? "close" : "open");
      const order_type = fills && !fills.bidirectional && modeTrade.type === fills.stopType ? "stop" : modeTrade.type;
      result = await trade(env, blob, { ...envelope, ...modeTrade, order_type, effect, thread: env.PAPER.thread, mode }, now);
      if (blob.drills?.lose_reply) {
        blob.drills.lose_reply = false;
        lost = true;
      }
    } else if (name === "drill") {
      drill(blob, args, now);
      result = {};
    }
    else if (name === "cancel") result = cancel(blob, args, now);
    else if (name === "open_account") {
      blob.costs = { ...DEFAULT_COSTS, ...(args.costs ?? {}) };
      deposit(blob, "starting", args.starting ?? [], now);
      result = {};
    } else if (name === "deposit") {
      deposit(blob, args.id, args.money ?? [], now);
      result = { balances: balances(blob) };
    } else throw new Said(`the paper venue has no ${name}`, { kind: "refused" });
  }
  if (!(await env.account.write(blob, version))) throw new Conflict();
  if (lost) throw new Error("a drill: the reply was lost");
  return result;
}

/** One money route, again after a write that lost its race. A thread that said why is passed on in the same words. */
export async function attempt(env, name, args) {
  for (let tries = 0; ; tries++) {
    try {
      return await handle(env, name, args);
    } catch (error) {
      if (error.kind) throw new Said(error.message, error);
      if (!(error instanceof Conflict) || tries >= 50) throw error;
      await new Promise((r) => setTimeout(r, Math.random() * 10 * (tries + 1)));
    }
  }
}
