/**
 * Binance Spot, on its testnet: fake money and a real venue. It signs for itself, with the key you
 * gave it in `env.secrets`, and answers as the spec says (docs/reference/threads/manifest.mdx).
 */
import { heard } from "agentix:broadcast";
import { Says, assetsFrom, serve } from "agentix:mcp";
import { assetOf, barsFrom, coinOf, decimalOf, instrumentOf, reportFrom, statementFrom, symbolOf, units, whyFrom } from "./binance.js";

const HOST = "https://testnet.binance.vision";
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const stepOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const MOST_KLINES = 1000;
const MOST_PAGES = 40;
const INFO_FOR_MS = 300_000;

// ── asking ───────────────────────────────────────────
let clockOffset = 0;

async function send(method, path, params, headers = {}) {
  let res;
  try {
    res = await fetch(`${HOST}${path}${params ? `?${params}` : ""}`, { method, headers });
  } catch (e) {
    throw new Says(`Binance can't be reached: ${e.message}`, { kind: "venue_down" });
  }
  const body = await res.json().catch(() => null);
  if (res.ok) return body;
  const why = whyFrom(res.status, Number(res.headers.get("retry-after")) || 0, body);
  if (why) throw new Says(`Binance said ${res.status}: ${body?.msg ?? ""}`, why);
  throw Object.assign(new Error(body?.msg ?? `Binance said ${res.status}`), { code: body?.code });
}

const pub = (path, q = {}) => send("GET", path, new URLSearchParams(q).toString());

async function key(env, name) {
  const value = env.secrets ? await env.secrets.get(name) : null;
  if (!value) throw new Says(`no ${name} is stored for this orb`, { kind: "unauthorized" });
  return value;
}

async function sign(secret, text) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signed(env, method, path, q = {}, retried = false) {
  const [apiKey, secret] = [await key(env, "api_key"), await key(env, "api_secret")];
  const text = new URLSearchParams({ ...q, recvWindow: "5000", timestamp: String(Date.now() + clockOffset) }).toString();
  try {
    return await send(method, path, `${text}&signature=${await sign(secret, text)}`, { "X-MBX-APIKEY": apiKey });
  } catch (e) {
    // Our clock and theirs: set by what they say, and tried once more.
    if (e.code !== -1021 || retried) throw e;
    clockOffset = (await pub("/api/v3/time")).serverTime - Date.now();
    return signed(env, method, path, q, true);
  }
}

// ── reads ────────────────────────────────────────────
let info = null;
async function exchangeInfo() {
  if (!info || Date.now() - info.at > INFO_FOR_MS) info = { at: Date.now(), symbols: (await pub("/api/v3/exchangeInfo")).symbols };
  return info.symbols;
}
const symbolInfo = async (symbol) => (await exchangeInfo()).find((s) => s.symbol === symbol) ?? null;

async function instruments(uri) {
  const asked = uri.slice("instruments://".length);
  if (!asked) return (await exchangeInfo()).map(instrumentOf).filter(Boolean);
  const s = await symbolInfo(symbolOf(assetsFrom(asked)));
  return s ? instrumentOf(s) : null;
}

async function quoteOf(symbol, now) {
  const q = await pub("/api/v3/ticker/bookTicker", { symbol });
  return { bid: q.bidPrice, bid_size: q.bidQty, ask: q.askPrice, ask_size: q.askQty, as_of: now, simulated: true };
}

async function quote(uri, now) {
  const [base, quoted] = assetsFrom(/^market:\/\/(.+)\/quote/.exec(uri)[1]);
  // A price in USD, for a limit: fake dollars are worth a dollar here, and everything else goes through them.
  if (quoted === "fiat:usd") {
    const coin = coinOf(base);
    if (coin === "USDT") return { bid: "1", ask: "1", bid_size: null, ask_size: null, as_of: now, simulated: true };
    if (!(await symbolInfo(`${coin}USDT`))) throw new Says(`${coin} has no USDT price here`);
    return quoteOf(`${coin}USDT`, now);
  }
  const symbol = symbolOf([base, quoted]);
  if (!(await symbolInfo(symbol))) throw new Says(`no ${base} / ${quoted}`);
  return quoteOf(symbol, now);
}

async function depth(uri, now) {
  const assets = assetsFrom(/^market:\/\/(.+)\/depth/.exec(uri)[1]);
  const d = await pub("/api/v3/depth", { symbol: symbolOf(assets), limit: "100" });
  return { bids: d.bids, asks: d.asks, as_of: now, simulated: true };
}

async function bars(uri, now) {
  const [path, query] = uri.split("?");
  const assets = assetsFrom(/^market:\/\/(.+)\/ohlc/.exec(path)[1]);
  const q = new URLSearchParams(query);
  const interval = q.get("interval");
  const [from, to] = [Number(q.get("from")), Number(q.get("to"))];
  if (!UNITS[interval?.slice(-1)] || !(from < to)) throw new Says("interval, from and to are required");
  const step = stepOf(interval);
  const out = [];
  let at = from;
  for (let page = 0; page < MOST_PAGES && at < to; page++) {
    const k = await pub("/api/v3/klines", { symbol: symbolOf(assets), interval, startTime: String(at), endTime: String(to - 1), limit: String(MOST_KLINES) });
    out.push(...k);
    if (k.length < MOST_KLINES) break;
    at = k.at(-1)[0] + step;
  }
  return { bars: barsFrom(out, step, from, to, Date.now()), simulated: true };
}

// ── its own record: which orders it placed, and ids it answered as not found ──
async function record(env, change) {
  for (let tries = 0; tries < 20; tries++) {
    const { data, version } = await env.storage.read();
    const next = change({ orders: {}, burned: {}, reported: {}, ...data });
    if (await env.storage.write(next, version)) return next;
    await new Promise((r) => setTimeout(r, Math.random() * 20 * (tries + 1)));
  }
  throw new Says("its own record is too busy", { kind: "venue_down" });
}
const recorded = async (env) => ({ orders: {}, burned: {}, reported: {}, ...(await env.storage.read()).data });

async function reportOf(env, actionId, placed) {
  const order = await signed(env, "GET", "/api/v3/order", { symbol: placed.symbol, origClientOrderId: actionId });
  const s = await symbolInfo(placed.symbol);
  const whole = { ...order, baseAsset: s.baseAsset, quoteAsset: s.quoteAsset };
  const trades = BigInt(units(order.executedQty)) > 0n ? await signed(env, "GET", "/api/v3/myTrades", { symbol: placed.symbol, orderId: String(order.orderId) }) : [];
  return reportFrom(actionId, whole, trades, placed.qty);
}

async function status(uri, env) {
  const id = uri.slice("status://action/".length);
  const r = await recorded(env);
  const placed = r.orders[id];
  if (!placed) {
    // "Not found" is final: the id can never act now, at the venue or here.
    await record(env, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }));
    return { action_id: id, state: "not_found" };
  }
  try {
    return await reportOf(env, id, placed);
  } catch (e) {
    if (e.code !== -2013) throw e;
    await record(env, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }));
    return { action_id: id, state: "not_found" };
  }
}

async function statement(env, now) {
  const r = await recorded(env);
  const waiting = [...new Set(Object.values(r.orders).filter((o) => o.stop && !o.done).map((o) => o.symbol))];
  const open = (await Promise.all(waiting.map((symbol) => signed(env, "GET", "/api/v3/openOrders", { symbol })))).flat();
  const lists = new Map((await exchangeInfo()).map((x) => [x.symbol, [assetOf(x.baseAsset), assetOf(x.quoteAsset)]]));
  return statementFrom(await signed(env, "GET", "/api/v3/account"), open, now, (symbol) => lists.get(symbol) ?? [assetOf(symbol)]);
}

// ── tools ────────────────────────────────────────────
const refused = (a, reason) => ({ action_id: a.action_id, state: "rejected", filled: { amount: "0", asset: a.qty.asset, decimals: a.qty.decimals }, at: Date.now(), reason, simulated: true });

// A trade is its mode's JSON, keyed by the mode. This thread trades spot: Binance's own spot order.
async function trade(called, env) {
  const { spot, ...envelope } = called;
  if (!spot) throw new Says(`this thread trades spot, and this trade names ${Object.keys(envelope).filter((k) => k !== "action_id" && k !== "effect").join(", ") || "no mode"}`);
  const a = { ...envelope, ...spot };
  const r = await recorded(env);
  if (r.burned[a.action_id]) return refused(a, "this id was already answered as not found");
  if (a.side === "sell" && a.effect === "open") return refused(a, "this thread doesn't short");
  const symbol = symbolOf(a.assets);
  const s = await symbolInfo(symbol);
  if (!s) return refused(a, `no ${a.assets.join(" / ")}`);
  const stop = a.order_type === "stop" || a.effect === "stop";
  const placed = { symbol, qty: a.qty, stop };
  // Written first: if the reply is lost, it is still asked about by this id, never sent twice.
  await record(env, (x) => ({ ...x, orders: { ...x.orders, [a.action_id]: placed } }));
  const q = { symbol, side: a.side.toUpperCase(), type: stop ? "STOP_LOSS" : "MARKET", quantity: decimalOf(a.qty.amount, a.qty.decimals), newClientOrderId: a.action_id, newOrderRespType: "FULL", ...(stop ? { stopPrice: a.trigger_price } : {}) };
  try {
    await signed(env, "POST", "/api/v3/order", q);
  } catch (e) {
    if (e instanceof Says) throw e;
    // Binance refuses a repeat of an id: what already happened is the answer.
    if (e.code === -2010 && /duplicate/i.test(e.message)) return reportOf(env, a.action_id, placed);
    await record(env, (x) => {
      const { [a.action_id]: _, ...orders } = x.orders;
      return { ...x, orders, burned: { ...x.burned, [a.action_id]: true } };
    });
    return refused(a, e.message);
  }
  return reportOf(env, a.action_id, placed);
}

async function cancel(a, env) {
  const r = await recorded(env);
  const placed = r.orders[a.target];
  if (!placed) await record(env, (x) => ({ ...x, burned: { ...x.burned, [a.target]: true } }));
  else {
    try {
      await signed(env, "DELETE", "/api/v3/order", { symbol: placed.symbol, origClientOrderId: a.target });
    } catch (e) {
      if (e instanceof Says || e.code !== -2011) throw e; // already gone: the cancel has nothing to do
    }
  }
  return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
}

// ── what it says on the clock: every order that changed since it last spoke ──
const sayReports = async (_app, env, m) => {
  if (m.subject !== "schedule.recheck") return;
  const r = await recorded(env);
  for (const [id, placed] of Object.entries(r.orders)) {
    if (placed.done) continue;
    const report = await reportOf(env, id, placed).catch(() => null);
    if (!report || report.state === "resting") continue;
    await env.bus.publish("orders.{orb}.report", "order.report", report);
    await record(env, (x) => ({ ...x, orders: { ...x.orders, [id]: { ...x.orders[id], done: true } } }));
  }
};
const SAYS = { name: "binance-testnet", bars: true, quotes: true, statement: true, more: sayReports };

export default serve({
  name: "binance-testnet",
  resources: [
    { uri: "instruments://", name: "Instruments", mimeType: "application/json" },
    { uri: "statement://orb", name: "Statement", mimeType: "application/json" },
  ],
  templates: [
    { uriTemplate: "instruments://{+assets}", name: "One instrument", mimeType: "application/json" },
    { uriTemplate: "market://{+assets}/ohlc{?interval,from,to}", name: "Bars", mimeType: "application/json" },
    { uriTemplate: "market://{+assets}/quote", name: "Quote", mimeType: "application/json" },
    { uriTemplate: "market://{+assets}/depth", name: "Depth", mimeType: "application/json" },
    { uriTemplate: "status://action/{id}", name: "One action", mimeType: "application/json" },
  ],
  read(uri, env) {
    const now = Date.now();
    if (uri.startsWith("instruments://")) return instruments(uri);
    if (uri.startsWith("statement://")) return statement(env, now);
    if (uri.startsWith("status://")) return status(uri, env);
    if (uri.includes("/quote")) return quote(uri, now);
    if (uri.includes("/depth")) return depth(uri, now);
    if (uri.includes("/ohlc")) return bars(uri, now);
    throw new Says(`no ${uri}`);
  },
  tools: { trade, cancel },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
