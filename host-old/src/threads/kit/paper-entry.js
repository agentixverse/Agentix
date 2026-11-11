/**
 * What a paper orb adds (docs/reference/threads/paper-venue.mdx): an entry in front of the real thread that answers
 * the spec's money routes, and passes everything else to the thread, which is unchanged and isn't
 * told. A simulated account over that thread's prices, one per orb, apart from Agentix's books, so
 * the two can disagree. It doesn't run between wakes: every call first replays what it missed.
 *
 *   tools      trade, cancel, and from the host, open_account, deposit, drill
 *   resources  status://action/{id}, statement://orb
 */
import { heard } from "agentix:broadcast";
import { assetsKey, assetsPath, sameAssets, serve, Says } from "agentix:mcp";
import thread from "./worker.js";
import { atQuote, decimal, e18, firedAtQuote, firedInBar, moneyOf, quoteProblem, slipped, volumeCap, walkBook } from "./fill.js";

const MAX_QUOTE_AGE_MS = 60_000;
const MAX_LINES = 5_000;
const DEFAULT_COSTS = { fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000, fee_in: "received" };
const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

const intervalMs = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const money = (amount, asset, decimals) => ({ amount: String(amount), asset, decimals });

class Conflict extends Error {}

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

/** The fill's effect on the account, and its report. A refusal changes nothing. */
function fill(blob, order, f) {
  const { action_id, assets, side, qty, instrument } = order;
  const held = assetsKey(assets);
  const quoteDecimals = blob.balances[instrument.quote]?.decimals;
  if (quoteDecimals === undefined) return { refused: `this account has never held ${instrument.quote}` };
  const units = f.units ?? BigInt(qty.amount);
  const s = moneyOf(instrument.kind)({ units, decimals: qty.decimals, price: f.price, quoteDecimals, side, feeBps: blob.costs.fee_bps, feeIn: blob.costs.fee_in });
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
  const cost = blob.cost[held] ?? { units: "0", spent: "0", asset: qty.asset, decimals: qty.decimals };
  if (side === "buy") {
    blob.cost[held] = { ...cost, units: String(BigInt(cost.units) + s.base), spent: String(BigInt(cost.spent) - s.quote) };
  } else if (BigInt(cost.units) > 0n) {
    const basis = (BigInt(cost.spent) * units) / BigInt(cost.units);
    report.pnl = money(s.quote - basis, instrument.quote, quoteDecimals);
    blob.cost[held] = { ...cost, units: String(BigInt(cost.units) - units), spent: String(BigInt(cost.spent) - basis) };
  }

  line(blob, f.at, "trade", action_id, moved);
  if (s.fee !== 0n) line(blob, f.at, "fee", action_id, [money(-s.fee, feeAsset, feeDecimals)]);
  if (f.gap) line(blob, f.at, "gap", action_id, [], "decided across a gap in the bars");
  return { report };
}

const urgency = (order) => (order.effect === "open" ? {} : { urgent: true }); // a close isn't held by a thread's gate

async function readQuote(env, thread, assets, query = "", more = {}) {
  return env.orb.read(thread, `market://${assetsPath(assets)}/quote${query}`, more);
}

/** A market order's price now, by the best data its thread serves. Null means it waits for a bar. */
async function priceNow(env, blob, order, now) {
  const market = await env.orb.market(order.thread);
  const { side, qty, assets } = order;
  const units = BigInt(qty.amount);
  const size = decimal((units * 10n ** 18n) / 10n ** BigInt(qty.decimals));
  if (market?.depth) {
    const depth = await env.orb.read(order.thread, `market://${assetsPath(assets)}/depth`, urgency(order));
    if (now - depth.as_of > MAX_QUOTE_AGE_MS) return { refused: `the book is ${now - depth.as_of} ms old` };
    const walked = walkBook(depth, side, units, qty.decimals);
    if (!walked) return { refused: "the book shows nothing on that side" };
    return { price: walked.price, units: walked.units, at: now, basis: { source: "depth", as_of: depth.as_of } };
  }
  if (market?.sized_quotes || market?.quotes) {
    const quote = await readQuote(env, order.thread, assets, market.sized_quotes ? `?size=${size}` : "", urgency(order));
    const problem = quoteProblem(quote, now, MAX_QUOTE_AGE_MS);
    if (problem) return { refused: problem };
    return { price: market.sized_quotes ? e18(side === "buy" ? quote.ask : quote.bid) : atQuote(quote, side, blob.costs.slippage_bps), at: now, basis: { source: market.sized_quotes ? "sized_quote" : "quote", as_of: quote.as_of, bid: quote.bid, ask: quote.ask } };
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
    let market;
    try {
      market = await env.orb.market(thread);
    } catch {
      continue;
    }
    const finest = (market?.intervals ?? []).slice().sort((a, b) => intervalMs(a) - intervalMs(b))[0];
    if (finest) {
      const ms = intervalMs(finest);
      const from = blob.checked_to[key] ?? Math.min(...orders.map((o) => o.placed_at));
      const start = Math.floor(from / ms) * ms;
      let bars;
      try {
        bars = (await env.orb.read(thread, `market://${assetsPath(assets)}/ohlc?interval=${finest}&from=${start}&to=${now}`)).bars.filter((b) => b[0] + ms <= now && b[0] + ms > from);
      } catch {
        continue;
      }
      let expected = start === from ? start : start + ms; // the bar it was placed in has begun, and can't fire it
      for (const bar of bars) {
        const gap = bar[0] > expected;
        expected = bar[0] + ms;
        for (const order of orders) {
          if (!blob.resting[order.action_id] || bar[0] < order.placed_at) continue;
          const fired = firedInBar(order, bar);
          if (fired === null) continue;
          const price = slipped(fired, blob.costs.slippage_bps, order.side);
          const units = order.order_type === "market" ? volumeCap(BigInt(order.qty.amount), order.qty.decimals, bar[5], blob.costs.volume_share_bps) : undefined;
          if (units === 0n) continue;
          const done = fill(blob, order, { price, units, at: bar[0] + ms, gap, basis: { source: "bar", as_of: bar[0], bar } });
          finish(blob, order.action_id, done.report ?? { action_id: order.action_id, state: "cancelled", filled: money(0, order.qty.asset, order.qty.decimals), at: bar[0] + ms, reason: done.refused, simulated: true });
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
    if (quoteProblem(quote, now, MAX_QUOTE_AGE_MS)) continue;
    for (const order of orders) {
      if (!blob.resting[order.action_id] || now < order.placed_at) continue;
      const fired = firedAtQuote(order, quote);
      if (fired === null) continue;
      const price = slipped(fired, blob.costs.slippage_bps, order.side);
      const done = fill(blob, order, { price, at: now, basis: { source: "quote", as_of: quote.as_of, bid: quote.bid, ask: quote.ask } });
      finish(blob, order.action_id, done.report ?? { action_id: order.action_id, state: "cancelled", filled: money(0, order.qty.asset, order.qty.decimals), at: now, reason: done.refused, simulated: true });
    }
  }
}

const rejected = (args, reason, now) => ({ action_id: args.action_id, state: "rejected", filled: money(0, args.qty.asset, args.qty.decimals), at: now, reason, simulated: true });

function hold(blob, order, price) {
  const quoteDecimals = blob.balances[order.instrument.quote]?.decimals;
  if (order.side === "sell") {
    const free = freeOf(blob, order.qty.asset);
    if (free < BigInt(order.qty.amount)) return `not enough ${order.qty.asset}: this holds ${order.qty.amount}, and ${free} is free`;
    blob.holds[order.action_id] = { asset: order.qty.asset, amount: order.qty.amount };
    return null;
  }
  if (quoteDecimals === undefined) return `this account has never held ${order.instrument.quote}`;
  const s = moneyOf(order.instrument.kind)({ units: BigInt(order.qty.amount), decimals: order.qty.decimals, price, quoteDecimals, side: "buy", feeBps: blob.costs.fee_bps, feeIn: blob.costs.fee_in });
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
  const order_type = args.order_type ?? (args.effect === "stop" ? "stop" : "market");
  const instrument = await env.orb.read(thread, `instruments://${assetsPath(assets)}`, urgency(args));
  if (!instrument) return rejected(args, `${thread} has no ${assets.join(" / ")}`, now);
  if (!moneyOf(instrument.kind)) return rejected(args, `the paper venue doesn't simulate ${instrument.kind}`, now);
  if (blob.drills?.reject_next) {
    blob.drills.reject_next = false;
    return rejected(args, "a drill: the venue refused this order", now);
  }
  const lot = (e18(instrument.lot_step) * 10n ** BigInt(args.qty.decimals)) / 10n ** 18n;
  if (lot > 0n && BigInt(args.qty.amount) % lot !== 0n) return rejected(args, `${args.qty.amount} isn't on the lot step of ${instrument.lot_step}`, now);
  const order = { ...args, instrument, order_type, placed_at: now };

  if (order_type === "stop") {
    const reference = e18(args.trigger_price);
    const refused = hold(blob, order, reference);
    if (refused) return rejected(args, refused, now);
    blob.resting[action_id] = order;
    return { action_id, state: "resting", filled: money(0, args.qty.asset, args.qty.decimals), at: now, simulated: true };
  }

  if (blob.costs.delay_ms > 0) await new Promise((r) => setTimeout(r, blob.costs.delay_ms));
  const priced = await priceNow(env, blob, order, Date.now());
  if (priced === null) {
    blob.resting[action_id] = order;
    return { action_id, state: "resting", filled: money(0, args.qty.asset, args.qty.decimals), at: now, simulated: true };
  }
  if (priced.refused) return rejected(args, priced.refused, now);
  const done = fill(blob, order, priced);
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
    for (const order of Object.values(blob.resting)) if (sameAssets(order.assets, d.assets)) finish(blob, order.action_id, { action_id: order.action_id, state: "cancelled", filled: money(0, order.qty.asset, order.qty.decimals), at: now, reason: "a drill: the position is gone", simulated: true });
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

function statement(blob, uri, now) {
  const seen = Number(/[?&]after=(\d+)/.exec(uri)?.[1] ?? 0);
  const lines = blob.lines.filter((l) => Number(l.id.slice(1)) > seen);
  return {
    address: null,
    as_of: now,
    next: String(blob.line_seq),
    balances: balances(blob),
    fees: { taker_bps: blob.costs.fee_bps, fee_in: blob.costs.fee_in },
    positions: [
      ...Object.entries(blob.cost).filter(([, c]) => BigInt(c.units) > 0n).map(([key, c]) => ({ assets: JSON.parse(key), side: "long", qty: money(c.units, c.asset, c.decimals) })),
      ...Object.entries(blob.drills?.foreign ?? {}).map(([key, qty]) => ({ assets: JSON.parse(key), side: "long", qty })),
    ],
    open_orders: Object.values(blob.resting).map((o) => ({ client_id: o.action_id, assets: o.assets, side: o.side, qty: o.qty, ...(o.trigger_price ? { trigger_price: o.trigger_price } : {}) })),
    lines,
    simulated: true,
  };
}

async function handle(env, method, params) {
  const now = Date.now();
  const { blob, version } = await load(env);
  await wake(env, blob, now);
  if (blob.drills?.rate_limit_ms && !(method === "tools/call" && params?.name === "drill")) {
    const retry_after_ms = blob.drills.rate_limit_ms;
    blob.drills.rate_limit_ms = 0;
    if (!(await env.account.write(blob, version))) throw new Conflict();
    throw new Says("a drill: the venue says wait", { kind: "rate_limited", retry_after_ms });
  }
  const uriAsked = String(params?.uri ?? "");
  if (blob.drills?.silent && uriAsked.startsWith("statement://")) throw new Error("a drill: the venue isn't answering");
  let result;
  let lost = false;
  if (method === "resources/read") {
    const uri = String(params?.uri ?? "");
    if (uri.startsWith("status://action/")) result = status(blob, uri.slice("status://action/".length));
    else if (uri.startsWith("statement://orb")) result = statement(blob, uri, now);
    else if (uri === "reports://new") {
      result = (blob.unreported ?? []).map((id) => blob.actions[id]).filter(Boolean);
      blob.unreported = [];
    }
    else throw new Says(`there is no ${uri} here`);
  } else if (method === "tools/call") {
    const args = params?.arguments ?? {};
    if (params?.name === "trade") {
      // A trade is its mode's JSON, keyed by the mode. This venue simulates spot, and keeps a spot
      // order's own fields; any other mode is refused, as the host never sends one it can't simulate.
      const { spot, ...envelope } = args;
      if (!spot) throw new Says(`the paper venue simulates spot trades, and this one names ${Object.keys(envelope).filter((k) => k !== "action_id" && k !== "effect").join(", ") || "no mode"}`);
      result = await trade(env, blob, { ...envelope, ...spot, thread: env.PAPER.thread }, now);
      if (blob.drills?.lose_reply) {
        blob.drills.lose_reply = false;
        lost = true;
      }
    } else if (params?.name === "drill") {
      drill(blob, args, now);
      result = {};
    }
    else if (params?.name === "cancel") result = cancel(blob, args, now);
    else if (params?.name === "open_account") {
      blob.costs = { ...DEFAULT_COSTS, ...(args.costs ?? {}) };
      deposit(blob, "starting", args.starting ?? [], now);
      result = {};
    } else if (params?.name === "deposit") {
      deposit(blob, args.id, args.money ?? [], now);
      result = { balances: balances(blob) };
    }
  }
  if (!(await env.account.write(blob, version))) throw new Conflict();
  if (lost) throw new Error("a drill: the reply was lost");
  return result;
}

// What it says on the clock: its statement, and every fill that happened since it last spoke.
const sayFills = async (app, env) => {
  for (const report of await app.read("reports://new", env)) await env.bus.publish("orders.{orb}.report", "order.report", report);
};
const SAYS = { name: "paper", statement: true, more: sayFills };

async function attempt(env, method, params) {
  for (let tries = 0; ; tries++) {
    try {
      return await handle(env, method, params);
    } catch (error) {
      // The thread it reads said why, and nothing happened here: pass it on in the same words.
      if (error.kind) throw new Says(error.message, error);
      if (!(error instanceof Conflict) || tries >= 50) throw error;
      await new Promise((r) => setTimeout(r, Math.random() * 10 * (tries + 1)));
    }
  }
}
const tool = (name) => (args, env) => attempt(env, "tools/call", { name, arguments: args });

const paper = serve({
  name: "paper",
  read: (uri, env) => attempt(env, "resources/read", { uri }),
  tools: { trade: tool("trade"), cancel: tool("cancel"), drill: tool("drill"), open_account: tool("open_account"), deposit: tool("deposit") },
});

const MONEY_READ = /^(statement|status):\/\//;
const OURS = ["statement.{orb}", "orders.{orb}.report"];

/** What the thread gets: what it asked for, and no account, with what it would say about money dropped. */
function threadsEnv(env) {
  const { PAPER, account, bus, orb, ...own } = env;
  if (PAPER.asked.orb) own.orb = orb;
  if (PAPER.asked.bus) {
    own.bus = { publish: (subject, ...rest) => (OURS.includes(subject) || subject === `orders.${env.SCOPE.orb_id}.report` || subject === `statement.${env.SCOPE.orb_id}` ? undefined : bus.publish(subject, ...rest)) };
  }
  return own;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/bus") {
      // Only the network's entry speaks for the account: an orb has one.
      const m = env.PAPER.speaks ? await request.clone().json() : null;
      if (m?.subject === "schedule.recheck") await heard(new Request(request.url, { method: "POST", body: JSON.stringify(m) }), env, ctx, paper, SAYS);
      return env.PAPER.asked.bus ? thread.fetch(request, threadsEnv(env), ctx) : new Response(null, { status: 204 });
    }
    const m = await request.clone().json().catch(() => null);
    // Every tool is ours, so the thread's order code is never reached, and what isn't a money route is refused.
    if (m?.method === "tools/call" || (m?.method === "resources/read" && MONEY_READ.test(String(m.params?.uri)))) return paper.fetch(request, env, ctx);
    return thread.fetch(request, threadsEnv(env), ctx);
  },
};
