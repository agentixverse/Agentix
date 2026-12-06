/**
 * True Markets UAT thread worker on `agentix:thread`.
 * Uses Own-Account API Key auth (EC P-256 / ES256) — never `TM-On-Behalf-Of`.
 */
import { thread, publish, publishError, Says, record, recorded, assetsOfWord, barItem, barList, keep, msOf } from "agentix:thread";
import {
  DEFAULT_HOST,
  candlesToBars,
  clockTickAt,
  coinOf,
  createClockBackoff,
  createTokenManager,
  instrumentsFromAssets,
  orderPayloadFrom,
  parseCredentials,
  quoteFromCandles,
  reportFromOrder,
  signEs256,
  statementFromBalances,
  whyFrom,
} from "./truemarkets.js";

const HOST = DEFAULT_HOST;
const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const stepOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const ASSETS_TTL_MS = 300_000;
const RECENT_REPORTS = 50;

const tokens = createTokenManager({ host: HOST });

// ── credentials & HTTP ───────────────────────────────
async function readCreds(env) {
  if (!env.secrets) throw new Says("no secrets binding is available", { kind: "unauthorized" });
  const [apiKeyJson, keyId, privateKey] = await Promise.all([
    env.secrets.get("api_key_json"),
    env.secrets.get("key_id"),
    env.secrets.get("private_key"),
  ]);
  try {
    const creds = parseCredentials({ apiKeyJson, keyId, privateKey });
    if (!creds) throw new Says("no api_key_json (or key_id + private_key) is stored for this orb", { kind: "unauthorized" });
    return creds;
  } catch (e) {
    if (e instanceof Says) throw e;
    throw new Says(`invalid True Markets credentials: ${e.message}`, { kind: "unauthorized" });
  }
}

async function send(method, path, { query, body, headers = {} } = {}) {
  const qs = query ? new URLSearchParams(query).toString() : "";
  const url = `${HOST}${path}${qs ? `?${qs}` : ""}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    throw new Says(`True Markets UAT can't be reached: ${e.message}`, { kind: "venue_down" });
  }
  const parsed = await res.json().catch(() => null);
  if (res.ok) return parsed;
  const why = whyFrom(res.status, Number(res.headers.get("retry-after")) || 0, parsed);
  const msg = parsed?.message ?? parsed?.error ?? `True Markets UAT said ${res.status}`;
  if (why) throw new Says(msg, why);
  // Any other answer is True Markets refusing this request, said in the one error shape (threads/errors.mdx rule 1).
  throw Object.assign(new Says(msg, { kind: "refused" }), { status: res.status, body: parsed });
}

const pub = (path, query) => send("GET", path, { query });

async function authed(env, method, path, opts = {}, retried = false) {
  const creds = await readCreds(env);
  let jwt;
  try {
    jwt = await tokens.getAccessToken(creds, { forceRefresh: retried });
  } catch (e) {
    const why = whyFrom(e.status ?? 401, 0, e.body);
    throw new Says(e.message, why ?? { kind: "unauthorized" });
  }
  try {
    return await send(method, path, {
      ...opts,
      headers: { ...(opts.headers ?? {}), Authorization: `Bearer ${jwt}` },
    });
  } catch (e) {
    if (!retried && e instanceof Says && e.kind === "unauthorized") {
      tokens.invalidate();
      return authed(env, method, path, opts, true);
    }
    throw e;
  }
}

// ── public market data ───────────────────────────────
let assetCache = null;
async function cachedAssets() {
  if (!assetCache || Date.now() - assetCache.at > ASSETS_TTL_MS) {
    const payload = await pub("/v1/gateway/assets");
    assetCache = { at: Date.now(), instruments: instrumentsFromAssets(payload) };
  }
  return assetCache.instruments;
}

async function assets(input = {}) {
  const { network, assets: ids, query, after, limit } = input ?? {};
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const start = Math.max(0, Number(after) || 0);
  const q = query ? String(query).toLowerCase() : null;
  const inst = await cachedAssets();
  const byAsset = new Map();
  for (const i of inst) {
    for (const asset of i.assets ?? []) {
      if (!byAsset.has(asset)) {
        const symbol = coinOf(asset);
        const isBase = asset === i.qty_asset || asset === i.base;
        byAsset.set(asset, {
          asset,
          network: null,
          symbol,
          name: symbol,
          decimals: isBase ? Number(i.qty_decimals ?? 8) : 8,
          logo: null,
        });
      }
    }
  }
  const filtered = [...byAsset.values()].filter((a) => {
    if (network && a.network !== network) return false;
    if (Array.isArray(ids) && ids.length && !ids.includes(a.asset)) return false;
    if (q && ![a.symbol, a.name, a.asset].some((f) => String(f).toLowerCase().includes(q))) return false;
    return true;
  });
  const items = filtered.slice(start, start + lim);
  const next = start + lim < filtered.length ? String(start + lim) : null;
  return { items, next, as_of: Date.now() };
}

async function instruments(input) {
  const all = await cachedAssets();
  if (input && input.assets !== undefined) {
    const want = JSON.stringify(input.assets);
    return all.find((i) => JSON.stringify(i.assets) === want) ?? null;
  }
  return all;
}

const DEFAULT_QUOTE_TTL_MS = 5_000;
const MIN_QUOTE_TTL_MS = 500;
const MAX_QUOTE_TTL_MS = 60_000;
const QUOTE_BATCH_CONCURRENCY = 8;

/** Per-symbol short-lived quote cache + in-flight request coalescing (thread-side caching, Quote Rule 9). */
const quoteCache = new Map();
const quoteInflight = new Map();

function resolveQuoteTtlMs(source) {
  const raw = Number(source?.ttl_ms ?? source?.QUOTE_CACHE_TTL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_QUOTE_TTL_MS;
  return Math.min(MAX_QUOTE_TTL_MS, Math.max(MIN_QUOTE_TTL_MS, raw));
}

async function cachedCandleQuote(sym, now, ttlMs = DEFAULT_QUOTE_TTL_MS) {
  const hit = quoteCache.get(sym);
  if (hit && now - hit.at < ttlMs) return hit.quote;
  const inflight = quoteInflight.get(sym);
  if (inflight) return inflight;
  const p = pub("/v1/defi/market/prices/candles", { symbol: sym })
    .then((payload) => {
      const q = quoteFromCandles(payload, Date.now());
      if (!q) throw new Says(`no quote available for ${sym}`, { kind: "refused" });
      quoteCache.set(sym, { at: Date.now(), quote: q });
      return q;
    })
    .finally(() => {
      quoteInflight.delete(sym);
    });
  quoteInflight.set(sym, p);
  return p;
}

async function quote({ assets }, now, ttlMs = DEFAULT_QUOTE_TTL_MS) {
  const [base, quoted] = assets;
  const sym = coinOf(base);
  if (quoted === "fiat:usd" && (sym === "USDC" || sym === "USDT")) {
    return { bid: "1", ask: "1", bid_size: null, ask_size: null, as_of: now, simulated: true };
  }
  return cachedCandleQuote(sym, now, ttlMs);
}

async function quotes(input, now, env) {
  const lists = Array.isArray(input?.lists) ? input.lists : [];
  const ttlMs = resolveQuoteTtlMs(input?.ttl_ms !== undefined ? input : env);
  const results = new Array(lists.length);

  // Deduplicate symbols to fetch with bounded concurrency so multi-asset orbs don't serialize or flood UAT.
  const symbols = [];
  const seen = new Set();
  for (const assets of lists) {
    if (!Array.isArray(assets) || assets.length !== 2) continue;
    const [base, quoted] = assets;
    const sym = coinOf(base);
    if (quoted === "fiat:usd" && (sym === "USDC" || sym === "USDT")) continue;
    if (!seen.has(sym)) {
      seen.add(sym);
      symbols.push(sym);
    }
  }

  const fetched = new Map();
  for (let i = 0; i < symbols.length; i += QUOTE_BATCH_CONCURRENCY) {
    const chunk = symbols.slice(i, i + QUOTE_BATCH_CONCURRENCY);
    await Promise.all(
      chunk.map(async (sym) => {
        try {
          fetched.set(sym, { quote: await cachedCandleQuote(sym, now, ttlMs) });
        } catch (error) {
          fetched.set(sym, { error: error instanceof Error ? error.message : String(error) });
        }
      }),
    );
  }

  for (let i = 0; i < lists.length; i++) {
    const assets = lists[i];
    if (!Array.isArray(assets) || assets.length !== 2) {
      results[i] = { assets, error: `invalid asset list: ${JSON.stringify(assets)}` };
      continue;
    }
    const [base, quoted] = assets;
    const sym = coinOf(base);
    if (quoted === "fiat:usd" && (sym === "USDC" || sym === "USDT")) {
      results[i] = { assets, quote: { bid: "1", ask: "1", bid_size: null, ask_size: null, as_of: now, simulated: true } };
      continue;
    }
    const entry = fetched.get(sym);
    if (entry?.quote) results[i] = { assets, quote: entry.quote };
    else results[i] = { assets, error: entry?.error ?? `no quote available for ${sym}` };
  }
  return { items: results };
}

async function venueBars(assets, interval, from, to) {
  const step = stepOf(interval);
  const sym = coinOf(assets[0]);
  // The candles endpoint takes a window ending at `as_of` and a resolution (docs.truemarkets.co/market-data/overview).
  // One call covers [from, to): the window is the span in hours (in days past 30 days), ending at `to`.
  const hours = Math.max(1, Math.ceil((to - from) / 3_600_000));
  const window = hours <= 720 ? `${hours}h` : `${Math.ceil(hours / 24)}d`;
  const asOf = new Date(Math.min(to, Date.now())).toISOString();
  const payload = await pub("/v1/defi/market/prices/candles", { symbol: sym, window, resolution: interval, as_of: asOf });
  return candlesToBars(payload, step, from, to, Date.now()).map(([t, open, high, low, close, volume]) =>
    barItem(t, step, { open, high, low, close, volume }),
  );
}

async function bars({ assets, interval, from, to }, env) {
  if (!UNITS[interval?.slice(-1)] || !(from < to)) {
    throw new Says("interval, from and to are required", { kind: "refused" });
  }
  // One venue call for the whole range, then kept for later reads. Asking chunk by chunk made a 7-day test
  // ~20 sequential calls, past the 10 s answer limit, and the venue has minutes with no candle, so the store
  // can't be the judge of what's missing.
  const items = (await venueBars(assets, interval, from, to)).filter((i) => i.time >= from && i.time < to);
  await keep(env.store, { source: "truemarkets-uat", assets, interval }, items);
  return items;
}

// ── isolated storage for order tracking ──────────────
const EMPTY_RECORD = { orders: {}, burned: {} };

// ── account & trading ────────────────────────────────
async function statement(env, now) {
  const [balances, openOrders] = await Promise.all([
    // The portfolio carries the account's own totals (total_usd, cash_usd) beside each balance.
    authed(env, "GET", "/v1/gateway/portfolio"),
    authed(env, "GET", "/v1/gateway/orders", { query: { status: "open" } }).catch(() => []),
  ]);
  const openList = Array.isArray(openOrders) ? openOrders : Array.isArray(openOrders?.data) ? openOrders.data : [];
  return statementFromBalances(balances, openList, now);
}

async function reportOf(env, actionId, placed) {
  const path = placed.order_id
    ? `/v1/gateway/orders/${encodeURIComponent(placed.order_id)}`
    : `/v1/gateway/orders`;
  const order = placed.order_id
    ? await authed(env, "GET", path)
    : await authed(env, "GET", path, { query: { client_order_id: actionId } });
  const row = order?.data ?? order;
  return reportFromOrder(actionId, Array.isArray(row) ? row[0] : row, placed.qty);
}

async function status({ action_id: id }, env) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const placed = r.orders[id];
  if (!placed) {
    await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }), EMPTY_RECORD);
    return { action_id: id, state: "not_found" };
  }
  try {
    return await reportOf(env, id, placed);
  } catch (e) {
    if (e.status === 404) {
      await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [id]: true } }), EMPTY_RECORD);
      return { action_id: id, state: "not_found" };
    }
    throw e;
  }
}

const qtso = (a) => a.qty ?? { amount: "0", asset: a.base?.asset ?? "truemarkets:UNKNOWN", decimals: a.base?.decimals ?? 8 };
const refused = (a, reason) => ({
  action_id: a.action_id,
  state: "rejected",
  filled: { amount: "0", asset: qtso(a).asset, decimals: qtso(a).decimals },
  at: Date.now(),
  reason,
  simulated: true,
});

async function trade(called, env) {
  const { spot, ...envelope } = called;
  if (!spot) {
    throw new Says(
      `this thread trades spot, and this trade names ${Object.keys(envelope).filter((k) => k !== "action_id").join(", ") || "no mode"}`,
      { kind: "refused" },
    );
  }
  const a = { ...envelope, ...spot };
  const payload = orderPayloadFrom(a);
  const placed = { qty: qtso(a), resting: a.type !== "market", order_id: null };
  const claimed = await record(
    env.storage,
    (x) => {
      if (x.burned[a.action_id]) return { skip: true, value: { burned: true } };
      return { next: { ...x, orders: { ...x.orders, [a.action_id]: placed } }, value: { burned: false } };
    },
    EMPTY_RECORD,
  );
  if (claimed.burned) return refused(a, "this id was already answered as not found");

  let created;
  try {
    created = await authed(env, "POST", "/v1/gateway/orders", { body: payload });
  } catch (e) {
    // A kinded error on a trade promises nothing reached the venue (threads/errors.mdx rule 2). A dropped
    // connection or a 5xx can't promise that, so it is thrown plain and the action stays unknown (rule 3).
    if (e instanceof Says && e.kind === "venue_down") throw new Error(e.message);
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

  let order = created?.data ?? created;
  const orderId = order?.id ?? order?.order_id ?? null;
  if (orderId) {
    placed.order_id = String(orderId);
    await record(env.storage, (x) => ({ ...x, orders: { ...x.orders, [a.action_id]: placed } }), EMPTY_RECORD);
  }

  // Handle 2-step execution if True Markets returns unsigned payloads to sign & execute.
  if (orderId && Array.isArray(order?.payloads) && order.payloads.length > 0) {
    const creds = await readCreds(env);
    const signatures = await Promise.all(
      order.payloads.map(async (p) => {
        const msg = typeof p === "string" ? p : (p.message ?? p.payload ?? JSON.stringify(p));
        return {
          ...(typeof p === "object" && p?.id ? { id: p.id } : {}),
          signature: await signEs256(creds.private_key, msg),
        };
      }),
    );
    const executed = await authed(env, "POST", `/v1/gateway/orders/${encodeURIComponent(orderId)}/execute`, {
      body: { signatures },
    });
    order = executed?.data ?? executed;
  }

  return reportFromOrder(a.action_id, order, placed.qty);
}

async function cancel(a, env) {
  const r = await recorded(env.storage, EMPTY_RECORD);
  const placed = r.orders[a.target];
  if (!placed) {
    await record(env.storage, (x) => ({ ...x, burned: { ...x.burned, [a.target]: true } }), EMPTY_RECORD);
  } else if (placed.order_id) {
    try {
      await authed(env, "DELETE", `/v1/gateway/orders/${encodeURIComponent(placed.order_id)}`);
    } catch (e) {
      if (e instanceof Says || e.status !== 404) throw e;
    }
  }
  return { action_id: a.action_id, state: "filled", at: Date.now(), simulated: true };
}

// ── clock polling ────────────────────────────────────
let rooms = [];
let recentReports = [];
const clockBackoff = createClockBackoff();

async function sayStatement(env, tickAt) {
  if (!clockBackoff.ready("statement", tickAt)) return;
  try {
    const s = await statement(env, Date.now());
    clockBackoff.ok("statement");
    publish("statement.truemarkets-uat", [s], { time: s.as_of });
  } catch (e) {
    clockBackoff.fail("statement", tickAt, e);
    if (e instanceof Says && e.kind) publishError("statement.truemarkets-uat", e);
  }
}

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
  recentReports = [...reports.reverse(), ...recentReports].slice(0, RECENT_REPORTS);
  publish("orders.truemarkets-uat.report", recentReports, { time: recentReports[0].at ?? Date.now() });
}

async function onClock(env, at) {
  const tickAt = clockTickAt(at);
  await sayStatement(env, tickAt);
  for (const r of rooms) {
    if (!r.name.startsWith("market.truemarkets-uat.")) continue;
    const assets = assetsOfWord(r.assets);
    if (r.name.endsWith(".quote")) {
      const key = `quote:${r.name}`;
      if (!clockBackoff.ready(key, tickAt)) continue;
      try {
        const q = await quote({ assets }, Date.now());
        clockBackoff.ok(key);
        if (q) publish(r.name, [q], { time: q.as_of });
      } catch (e) {
        clockBackoff.fail(key, tickAt, e);
      }
    } else if (r.name.includes(".bar.")) {
      const interval = r.interval;
      if (!interval || !UNITS[interval.slice(-1)]) continue;
      const key = `bar:${r.name}`;
      if (!clockBackoff.ready(key, tickAt)) continue;
      try {
        const ms = msOf(interval);
        const list = await bars({ assets, interval, from: tickAt - r.last * ms, to: tickAt }, env);
        clockBackoff.ok(key);
        if (list.length) publish(r.name, ...barList(list, r.last));
      } catch (e) {
        clockBackoff.fail(key, tickAt, e);
      }
    }
  }
  await sayReports(env).catch(() => {});
}

export default thread({
  serves: {
    assets: (input) => assets(input ?? {}),
    instruments: (input) => instruments(input ?? {}),
    quote: (input, env) => quote(input, Date.now(), resolveQuoteTtlMs(env)),
    quotes: (input, env) => quotes(input, Date.now(), env),
    bars: async (input, env) => ({
      items: (await bars(input, env))
        .map(({ time, visible_at, body }) => ({ time, ...(visible_at !== undefined ? { visible_at } : {}), body }))
        .reverse(),
      simulated: true,
    }),
    status: (input, env) => status(input, env),
    statement: (_input, env) => statement(env, Date.now()),
    trade,
    cancel,
  },
  async onRooms(next) {
    rooms = next;
  },
  async on(room, _ticks, env, _error, at) {
    if (room === "clock.5s") await onClock(env, at);
  },
});
