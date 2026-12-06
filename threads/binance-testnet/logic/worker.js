/**
 * Binance Spot, on its testnet: fake money and a real venue. It signs for itself, with the key you
 * gave it in `env.secrets`, and answers as the spec says (docs/reference/threads/manifest.mdx).
 *
 * Written against `agentix:thread` (build plan 6.2c). Its bars are pushed: it holds Binance's kline
 * stream open in its Durable Object, and publishes each bar room when a bar closes, keeping every bar in
 * its store and serving `bars` from it. Its quotes, statement and order reports go out on `clock.5s`.
 */
import { thread, publish, publishError, Says, record, recorded, assetsOfWord, barItem, barList, keep, keptBars } from "agentix:thread";
import { DECIMALS, assetOf, barsFrom, changedTradeSymbols, clockTickAt, coinOf, createClockBackoff, instrumentOf, orderRequest, reportFrom, reportFromOco, statementFrom, symbolOf, units, whyFrom } from "./binance.js";

const HOST = "https://testnet.binance.vision";
const STREAM = "https://stream.testnet.binance.vision";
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
  throw Object.assign(new Says(body?.msg ?? `Binance said ${res.status}`, { kind: "refused" }), { code: body?.code });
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
let infoInflight = null;
async function exchangeInfo() {
  if (info && Date.now() - info.at <= INFO_FOR_MS) return info.symbols;
  if (infoInflight) return infoInflight;
  infoInflight = pub("/api/v3/exchangeInfo")
    .then((res) => {
      info = { at: Date.now(), symbols: res.symbols };
      return info.symbols;
    })
    .finally(() => {
      infoInflight = null;
    });
  return infoInflight;
}
const symbolInfo = async (symbol) => (await exchangeInfo()).find((s) => s.symbol === symbol) ?? null;

async function instruments(input) {
  const list = (await exchangeInfo()).map(instrumentOf).filter(Boolean);
  if (input && Array.isArray(input.assets)) {
    const [a, b] = input.assets.map(String);
    return list.find((i) => i.assets[0] === a && i.assets[1] === b) ?? null;
  }
  return list;
}

// The asset catalog (Decision 73): every coin exchangeInfo names, venue-custody, so no network and no logo.
// Binance writes every coin in DECIMALS, so the catalog does too. Kept in the store for a day, and served
// from there when Binance can't be reached.
const ASSETS_STORE_KEY = "assets:binance-testnet:v1";
const ASSETS_TTL_MS = 24 * 3600 * 1000;
const byAsset = (a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0);

function assetsFromSymbols(symbols) {
  const coins = new Map();
  for (const s of symbols ?? []) {
    for (const coin of [s.baseAsset, s.quoteAsset]) {
      if (typeof coin === "string" && coin && !coins.has(coin)) {
        coins.set(coin, { asset: assetOf(coin), network: null, symbol: coin, name: coin, decimals: DECIMALS, logo: null });
      }
    }
  }
  return [...coins.values()].sort(byAsset);
}

function pageAssets(all, { network, assets, query, after, limit } = {}) {
  const as_of = Date.now();
  if (network != null && String(network) !== "") return { items: [], next: null, as_of };
  let items = [...all].sort(byAsset);
  if (Array.isArray(assets) && assets.length) {
    const wanted = [...new Set(assets.map(String))];
    const found = new Map(items.map((i) => [i.asset, i]));
    items = wanted.filter((id) => found.has(id)).map((id) => found.get(id));
  }
  if (typeof query === "string" && query.trim() !== "") {
    const q = query.trim().toLowerCase();
    items = items.filter((i) => [i.symbol, i.name, i.asset].some((f) => String(f).toLowerCase().includes(q)));
  }
  const rawLim = Number(limit);
  const lim = Number.isFinite(rawLim) && rawLim > 0 ? Math.min(200, Math.floor(rawLim)) : 50;
  const start = Math.max(0, Number(after) || 0);
  const page = items.slice(start, start + lim);
  return { items: page, next: start + page.length < items.length ? String(start + page.length) : null, as_of };
}

async function storedAssets(store) {
  if (!store) return null;
  try {
    const { value } = await store.read(ASSETS_STORE_KEY);
    const parsed = value ? JSON.parse(value) : null;
    return parsed && Array.isArray(parsed.items) && typeof parsed.as_of === "number" ? parsed : null;
  } catch {
    return null;
  }
}

async function storeAssets(store, items, as_of) {
  if (!store) return;
  try {
    for (let tries = 0; tries < 10; tries++) {
      const { version } = await store.read(ASSETS_STORE_KEY);
      if (await store.put(ASSETS_STORE_KEY, JSON.stringify({ items, as_of }), version)) return;
    }
  } catch {
    // The catalog cache is best-effort; a miss just costs the next fetch.
  }
}

async function assets(input, env) {
  const stored = await storedAssets(env?.store);
  if (stored && Date.now() - stored.as_of < ASSETS_TTL_MS) {
    return { ...pageAssets(stored.items, input), as_of: stored.as_of };
  }
  try {
    const items = assetsFromSymbols(await exchangeInfo());
    await storeAssets(env?.store, items, Date.now());
    return pageAssets(items, input);
  } catch (e) {
    if (!stored) throw e;
    return { ...pageAssets(stored.items, input), as_of: stored.as_of };
  }
}

let bookTickerCache = null;
const DEFAULT_TICKER_TTL_MS = 5_000;
const MIN_TICKER_TTL_MS = 500;
const MAX_TICKER_TTL_MS = 60_000;
let bookTickerInflight = null;

function resolveTickerTtlMs(source) {
  const raw = Number(source?.ttl_ms ?? source?.BOOK_TICKER_TTL_MS ?? source?.QUOTE_CACHE_TTL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TICKER_TTL_MS;
  return Math.min(MAX_TICKER_TTL_MS, Math.max(MIN_TICKER_TTL_MS, raw));
}

async function allBookTickers(ttlMs = DEFAULT_TICKER_TTL_MS) {
  const now = Date.now();
  if (bookTickerCache && now - bookTickerCache.at < ttlMs) return bookTickerCache.map;
  if (bookTickerInflight) return bookTickerInflight;
  bookTickerInflight = pub("/api/v3/ticker/bookTicker")
    .then((list) => {
      const map = new Map();
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item.symbol === "string") map.set(item.symbol, item);
        }
      }
      bookTickerCache = { at: Date.now(), map };
      return map;
    })
    .finally(() => {
      bookTickerInflight = null;
    });
  return bookTickerInflight;
}

async function quoteOf(symbol, now) {
  const cached = (await allBookTickers()).get(symbol);
  const q = cached ?? (await pub("/api/v3/ticker/bookTicker", { symbol }));
  return { bid: q.bidPrice, bid_size: q.bidQty, ask: q.askPrice, ask_size: q.askQty, as_of: now, simulated: true };
}

async function quote({ assets }, now) {
  const [base, quoted] = assets;
  // A price in USD, for a limit: fake dollars are worth a dollar here, and everything else goes through them.
  if (quoted === "fiat:usd") {
    const coin = coinOf(base);
    if (coin === "USDT" || coin === "USDC" || coin === "USD") return { bid: "1", ask: "1", bid_size: null, ask_size: null, as_of: now, simulated: true };
    const tickers = await allBookTickers();
    const q = tickers.get(`${coin}USDT`);
    if (!q) throw new Says(`${coin} has no USDT price here`);
    return { bid: q.bidPrice, bid_size: q.bidQty, ask: q.askPrice, ask_size: q.askQty, as_of: now, simulated: true };
  }
  const symbol = symbolOf([base, quoted]);
  const cached = (await allBookTickers()).get(symbol);
  if (cached) return { bid: cached.bidPrice, bid_size: cached.bidQty, ask: cached.askPrice, ask_size: cached.askQty, as_of: now, simulated: true };
  if (!(await symbolInfo(symbol))) throw new Says(`no ${base} / ${quoted}`);
  return quoteOf(symbol, now);
}

async function quotes(input, now, env) {
  const lists = Array.isArray(input?.lists) ? input.lists : [];
  const ttlMs = resolveTickerTtlMs(input?.ttl_ms !== undefined ? input : env);
  const tickers = lists.length > 0 ? await allBookTickers(ttlMs) : new Map();
  const items = [];
  for (const assets of lists) {
    if (!Array.isArray(assets) || assets.length !== 2) {
      items.push({ assets, error: `invalid asset list: ${JSON.stringify(assets)}` });
      continue;
    }
    const [base, quoted] = assets;
    try {
      if (quoted === "fiat:usd") {
        const coin = coinOf(base);
        if (coin === "USDT" || coin === "USDC" || coin === "USD") {
          items.push({ assets, quote: { bid: "1", ask: "1", bid_size: null, ask_size: null, as_of: now, simulated: true } });
          continue;
        }
        const q = tickers.get(`${coin}USDT`);
        if (!q) {
          items.push({ assets, error: `${coin} has no USDT price here` });
          continue;
        }
        items.push({ assets, quote: { bid: q.bidPrice, bid_size: q.bidQty, ask: q.askPrice, ask_size: q.askQty, as_of: now, simulated: true } });
        continue;
      }
      const symbol = symbolOf([base, quoted]);
      const q = tickers.get(symbol);
      if (!q) {
        items.push({ assets, error: `no ${base} / ${quoted}` });
        continue;
      }
      items.push({ assets, quote: { bid: q.bidPrice, bid_size: q.bidQty, ask: q.askPrice, ask_size: q.askQty, as_of: now, simulated: true } });
    } catch (error) {
      items.push({ assets, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { items };
}

async function depth({ assets }, now) {
  const d = await pub("/api/v3/depth", { symbol: symbolOf(assets), limit: "100" });
  return { bids: d.bids, asks: d.asks, as_of: now, simulated: true };
}

/** Closed klines in [from, to), from the venue, as items of the bar room. */
async function venueBars(assets, interval, from, to) {
  const step = stepOf(interval);
  const out = [];
  let at = from;
  for (let page = 0; page < MOST_PAGES && at < to; page++) {
    const k = await pub("/api/v3/klines", { symbol: symbolOf(assets), interval, startTime: String(at), endTime: String(to - 1), limit: String(MOST_KLINES) });
    out.push(...k);
    if (k.length < MOST_KLINES) break;
    at = k.at(-1)[0] + step;
  }
  return barsFrom(out, step, from, to, Date.now()).map(([t, open, high, low, close, volume]) => barItem(t, step, { open, high, low, close, volume }));
}

async function bars({ assets, interval, from, to }, env) {
  if (!UNITS[interval?.slice(-1)] || !(from < to)) throw new Says("interval, from and to are required", { kind: "refused" });
  return keptBars(env.store, { source: "binance-testnet", assets, interval, from, to }, (lo, hi) => venueBars(assets, interval, lo, hi));
}

// ── its own record: which orders it placed, and ids it answered as not found ──
const EMPTY_RECORD = { orders: {}, burned: {}, reported: {} };

async function reportOf(env, actionId, placed) {
  if (placed.oco) {
    const list = await signed(env, "GET", "/api/v3/orderList", { origClientOrderId: actionId });
    const s = await symbolInfo(placed.symbol);
    const legOrders = [];
    const trades = [];
    for (const leg of list.orders ?? []) {
      const order = leg.orderId !== undefined
        ? await signed(env, "GET", "/api/v3/order", { symbol: placed.symbol, orderId: String(leg.orderId) })
        : await signed(env, "GET", "/api/v3/order", { symbol: placed.symbol, origClientOrderId: leg.clientOrderId });
      legOrders.push({ ...order, baseAsset: s.baseAsset, quoteAsset: s.quoteAsset });
      if (BigInt(units(order.executedQty ?? "0")) > 0n) trades.push(...await signed(env, "GET", "/api/v3/myTrades", { symbol: placed.symbol, orderId: String(order.orderId) }));
    }
    return reportFromOco(actionId, list, legOrders, trades, placed.qty);
  }
  const order = await signed(env, "GET", "/api/v3/order", { symbol: placed.symbol, origClientOrderId: actionId });
  const s = await symbolInfo(placed.symbol);
  const whole = { ...order, baseAsset: s.baseAsset, quoteAsset: s.quoteAsset };
  const trades = BigInt(units(order.executedQty)) > 0n ? await signed(env, "GET", "/api/v3/myTrades", { symbol: placed.symbol, orderId: String(order.orderId) }) : [];
  return reportFrom(actionId, whole, trades, placed.qty);
}

async function status({ action_id: id }, env) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const placed = r.orders[id];
  if (!placed) {
    // "Not found" is final: the id can never act now, at the venue or here.
    await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }), EMPTY_RECORD);
    return { action_id: id, state: "not_found" };
  }
  try {
    return await reportOf(env, id, placed);
  } catch (e) {
    if (e.code !== -2013) throw e;
    await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }), EMPTY_RECORD);
    return { action_id: id, state: "not_found" };
  }
}

let lastBalances = null;
let firstStatementAt = null;
const recentTradeSymbols = new Set();

async function statement(env, now) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const waiting = [...new Set(Object.values(r.orders).filter((o) => o.resting && !o.done).map((o) => o.symbol))];
  const [account, info, open] = await Promise.all([
    signed(env, "GET", "/api/v3/account"),
    exchangeInfo(),
    Promise.all(waiting.map((symbol) => signed(env, "GET", "/api/v3/openOrders", { symbol }))).then((xs) => xs.flat()),
  ]);
  const nextBalances = new Map(account.balances.map((b) => [b.asset, units(b.free) + units(b.locked)]));
  if (firstStatementAt === null) firstStatementAt = now;
  else for (const sym of changedTradeSymbols(lastBalances, nextBalances, info)) recentTradeSymbols.add(sym);
  lastBalances = nextBalances;
  const orderSymbols = Object.values(r.orders).map((o) => o.symbol);
  const tradeSymbols = [...new Set([...recentTradeSymbols, ...orderSymbols])].slice(0, 5);
  const trades =
    tradeSymbols.length && firstStatementAt !== null
      ? (await Promise.all(tradeSymbols.map((symbol) => signed(env, "GET", "/api/v3/myTrades", { symbol, startTime: String(firstStatementAt), limit: "20" }).catch(() => [])))).flat()
      : [];
  const lists = new Map(info.map((x) => [x.symbol, [assetOf(x.baseAsset), assetOf(x.quoteAsset)]]));
  return statementFrom(account, open, now, (symbol) => lists.get(symbol) ?? [assetOf(symbol)], trades);
}

// ── tools ────────────────────────────────────────────
const qtso = (a) => a.qty ?? { amount: "0", asset: a.base.asset, decimals: a.base.decimals };
const refused = (a, reason) => ({ action_id: a.action_id, state: "rejected", filled: { amount: "0", asset: qtso(a).asset, decimals: qtso(a).decimals }, at: Date.now(), reason, simulated: true });

// A trade is its mode's JSON, keyed by the mode. This thread trades spot: Binance's own spot order.
async function trade(called, env) {
  const { spot, ...envelope } = called;
  if (!spot) throw new Says(`this thread trades spot, and this trade names ${Object.keys(envelope).filter((k) => k !== "action_id").join(", ") || "no mode"}`, { kind: "refused" });
  const a = { ...envelope, ...spot };
  const symbol = symbolOf(a.assets);
  const s = await symbolInfo(symbol);
  if (!s) return refused(a, `no ${a.assets.join(" / ")}`);
  // The spot order as the spec gives it (tools/trade).
  const req = orderRequest(a, symbol);
  const placed = { symbol, qty: qtso(a), resting: a.type !== "market", ...(a.type === "oco" ? { oco: true } : {}) };
  // Atomically check burned and claim before sending: if the reply is lost, it is still asked about by this id, never sent twice.
  const claimed = await record(
    env.storage,
    (x) => {
      if (x.burned[a.action_id]) return { skip: true, value: { burned: true } };
      return { next: { ...x, orders: { ...x.orders, [a.action_id]: placed } }, value: { burned: false } };
    },
    EMPTY_RECORD,
  );
  if (claimed.burned) return refused(a, "this id was already answered as not found");
  try {
    await signed(env, req.method, req.path, req.params);
  } catch (e) {
    // Binance refuses a repeat of an id: what already happened is the answer.
    if (e.code === -2010 && /duplicate/i.test(e.message)) return reportOf(env, a.action_id, placed);
    // A kind on trade promises nothing reached the venue (threads/errors.mdx, rule 2). A timeout or an
    // unreachable venue can't promise that: the order may stand, so it is a plain failure and the action
    // goes unknown (rule 3), asked about later by this id.
    if (e instanceof Says && e.kind === "venue_down") throw new Error(`the order's outcome is unknown: ${e.message}`);
    if (e instanceof Says && e.kind !== "refused") throw e;
    await record(
      env.storage,
      (x) => {
        const { [a.action_id]: _, ...orders } = x.orders;
        return { ...x, orders, burned: { ...x.burned, [a.action_id]: true } };
      },
      EMPTY_RECORD,
    );
    return refused(a, e.message);
  }
  return reportOf(env, a.action_id, placed);
}

async function cancel(a, env) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const placed = r.orders[a.target];
  if (!placed) await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [a.target]: true } }), EMPTY_RECORD);
  else {
    try {
      if (placed.oco) await signed(env, "DELETE", "/api/v3/orderList", { symbol: placed.symbol, listClientOrderId: a.target });
      else await signed(env, "DELETE", "/api/v3/order", { symbol: placed.symbol, origClientOrderId: a.target });
    } catch (e) {
      if (e.code !== -2011) throw e; // already gone: the cancel has nothing to do
    }
  }
  return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
}

// ── what it says on the clock: its statement, its quotes, and every order that changed ──
/** How many recent reports the orders report room's list holds. The thread decides (rooms rule 5). */
const RECENT_REPORTS = 50;
let recentReports = [];

async function sayReports(env) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const reports = [];
  for (const [id, placed] of Object.entries(r.orders)) {
    if (placed.done) continue;
    const report = await reportOf(env, id, placed).catch(() => null);
    if (!report || report.state === "resting") continue;
    reports.push(report);
    await record(env.storage, (x) => ({ ...x, orders: { ...x.orders, [id]: { ...x.orders[id], done: true } } }), EMPTY_RECORD);
  }
  if (!reports.length) return;
  // The room's list is the recent reports, newest first: a new one goes at index 0, so a slow listener that
  // missed a message still finds it in the next (orders report rule 1).
  recentReports = [...reports.reverse(), ...recentReports].slice(0, RECENT_REPORTS);
  publish("orders.binance-testnet.report", recentReports, { time: recentReports[0].at ?? Date.now() });
}

const clockBackoff = createClockBackoff();

async function sayStatement(env, tickAt) {
  if (!clockBackoff.ready("statement", tickAt)) return;
  const began = Date.now();
  try {
    const s = await statement(env, began);
    clockBackoff.ok("statement");
    publish("statement.binance-testnet", [s], { time: s.as_of });
  } catch (e) {
    clockBackoff.fail("statement", tickAt, e);
    if (e instanceof Says && e.kind) publishError("statement.binance-testnet", e);
  }
}

// ── bars, pushed: one kline stream for every bar room somebody joined ──
let rooms = [];
let stream = null;
let streaming = "";

async function follow(env) {
  const barRooms = rooms.filter((r) => r.name.startsWith("market.binance-testnet.") && r.name.includes(".bar."));
  const names = barRooms.map((r) => `${symbolOf(assetsOfWord(r.assets)).toLowerCase()}@kline_${r.interval}`).sort();
  const key = names.join("/");
  if (key === streaming) return;
  streaming = key;
  try {
    stream?.close();
  } catch {}
  stream = null;
  if (!names.length) return;
  const res = await fetch(`${STREAM}/stream?streams=${names.join("/")}`, { headers: { Upgrade: "websocket" } });
  if (!res.webSocket) return;
  stream = res.webSocket;
  stream.accept();
  stream.addEventListener("message", (event) => heardKline(env, JSON.parse(String(event.data))).catch(() => {}));
  stream.addEventListener("close", () => {
    stream = null;
    streaming = "";
  });
}

/** A kline that closed: kept, then each room of its pair and interval publishes its recent bars. */
async function heardKline(env, message) {
  const k = message.data?.k ?? message.k;
  if (!k?.x) return;
  for (const r of rooms) {
    const assets = assetsOfWord(r.assets ?? "");
    if (r.interval !== k.i || symbolOf(assets) !== k.s) continue;
    const step = stepOf(k.i);
    const item = barItem(k.t, step, { open: Number(k.o), high: Number(k.h), low: Number(k.l), close: Number(k.c), volume: Number(k.v) });
    await keep(env.store, { source: "binance-testnet", assets, interval: k.i }, [item]);
    const list = await bars({ assets, interval: k.i, from: k.t - (r.last - 1) * step, to: k.t + step }, env);
    publish(r.name, ...barList(list, r.last));
  }
}

async function onClock(env, at) {
  const tickAt = clockTickAt(at);
  await sayStatement(env, tickAt);
  for (const r of rooms) {
    if (!r.name.endsWith(".quote")) continue;
    const key = `quote:${r.name}`;
    if (!clockBackoff.ready(key, tickAt)) continue;
    try {
      const q = await quote({ assets: assetsOfWord(r.assets) }, Date.now());
      clockBackoff.ok(key);
      if (q) publish(r.name, [q], { time: q.as_of });
    } catch (e) {
      clockBackoff.fail(key, tickAt, e);
    }
  }
  await sayReports(env).catch(() => {});
}

export default thread({
  serves: {
    assets: (input, env) => assets(input, env),
    instruments: (input) => instruments(input),
    quote: (input) => quote(input, Date.now()),
    quotes: (input, env) => quotes(input, Date.now(), env),
    depth: (input) => depth(input, Date.now()),
    bars: async (input, env) => ({ items: (await bars(input, env)).map(({ time, visible_at, body }) => ({ time, ...(visible_at !== undefined ? { visible_at } : {}), body })).reverse(), simulated: true }),
    status: (input, env) => status(input, env),
    statement: (_input, env) => statement(env, Date.now()),
    trade,
    cancel,
  },
  async onRooms(next, env) {
    rooms = next;
    await follow(env);
  },
  async on(room, _ticks, env, _error, at) {
    if (room === "clock.5s") await onClock(env, at);
  },
});
