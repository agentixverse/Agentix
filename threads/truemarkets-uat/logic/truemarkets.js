/**
 * Pure helpers for True Markets UAT (Own-Account Trading API, EC P-256 / ES256).
 * Kept dependency-free so unit tests and the worker share the exact same logic.
 */

export const DEFAULT_HOST = "https://api.uat.truemarkets.co";
export const DECIMALS = 8;

// ── base64url & ES256 signing ────────────────────────
export function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Parse credentials from `env.secrets`:
 * - Primary: `api_key_json` containing `{ key_id, private_key }` (from uat.truemarkets.co)
 * - Fallback: separate `key_id` + `private_key` (JWK JSON string or object)
 */
export function parseCredentials({ apiKeyJson, keyId, privateKey }) {
  if (apiKeyJson) {
    let parsed;
    try {
      parsed = typeof apiKeyJson === "string" ? JSON.parse(apiKeyJson) : apiKeyJson;
    } catch {
      throw new Error("api_key_json is not valid JSON");
    }
    const id = parsed?.key_id ?? parsed?.keyId;
    const pk = parsed?.private_key ?? parsed?.privateKey;
    if (!id || !pk) throw new Error("api_key_json must contain key_id and private_key");
    const jwk = typeof pk === "string" ? JSON.parse(pk) : pk;
    return { key_id: String(id), private_key: jwk };
  }
  if (keyId && privateKey) {
    const jwk = typeof privateKey === "string" ? JSON.parse(privateKey) : privateKey;
    return { key_id: String(keyId), private_key: jwk };
  }
  return null;
}

/**
 * Sign a UTF-8 message with an EC P-256 JWK private key using WebCrypto ECDSA/SHA-256.
 * Returns base64url (no padding).
 */
export async function signEs256(privateKeyJwk, message) {
  const key = await crypto.subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(message),
  );
  return toBase64Url(new Uint8Array(sig));
}

/** Build the Own-Account API key token request payload: `${key_id}.${timestamp}` signed with ES256. */
export async function buildApiKeyTokenRequest(creds, nowSec = Math.floor(Date.now() / 1000)) {
  const message = `${creds.key_id}.${nowSec}`;
  const signature = await signEs256(creds.private_key, message);
  return {
    key_id: creds.key_id,
    timestamp: nowSec,
    signature,
  };
}

/**
 * In-memory JWT lifecycle manager:
 * - Mints via `POST /v1/auth/api-key/token`
 * - Caches `access_token` + `refresh_token` + `expires_at`
 * - Proactively refreshes via `POST /v1/auth/token/refresh` within 30s of expiry
 * - Falls back to re-mint on refresh failure or explicit invalidation (e.g. 401)
 */
export function createTokenManager({ host = DEFAULT_HOST, fetchImpl = fetch, nowMs = () => Date.now(), refreshSkewMs = 30_000 } = {}) {
  let cached = null; // { key_id, access_token, refresh_token, expires_at }

  function storeToken(keyId, body) {
    const access = body?.access_token ?? body?.data?.access_token;
    if (!access) throw new Error("True Markets auth response missing access_token");
    const refresh = body?.refresh_token ?? body?.data?.refresh_token ?? null;
    // POST /v1/auth/api-key/token answers `expires_in` as the expiry time ("2026-09-28T18:11:27Z"),
    // not a number of seconds (docs.truemarkets.co/developer-resources/authentication). Seconds are still accepted.
    const raw = body?.expires_in ?? body?.data?.expires_in;
    const asSeconds = Number(raw);
    const asDate = typeof raw === "string" ? Date.parse(raw) : NaN;
    const expiresAt = Number.isFinite(asSeconds) && raw !== null && raw !== undefined && raw !== ""
      ? nowMs() + Math.max(10, asSeconds) * 1000
      : Number.isFinite(asDate)
        ? asDate
        : nowMs() + 300 * 1000;
    cached = {
      key_id: keyId,
      access_token: access,
      refresh_token: refresh,
      expires_at: expiresAt,
    };
    return cached.access_token;
  }

  async function mint(creds) {
    const payload = await buildApiKeyTokenRequest(creds, Math.floor(nowMs() / 1000));
    const res = await fetchImpl(`${host}/v1/auth/api-key/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(body?.message ?? body?.error ?? `Auth failed (${res.status})`);
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return storeToken(creds.key_id, body);
  }

  async function refresh(creds) {
    if (!cached?.refresh_token) return mint(creds);
    const res = await fetchImpl(`${host}/v1/auth/token/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: cached.refresh_token }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      cached = null;
      return mint(creds);
    }
    return storeToken(creds.key_id, body);
  }

  return {
    async getAccessToken(creds, { forceRefresh = false } = {}) {
      if (!forceRefresh && cached && cached.key_id === creds.key_id) {
        if (nowMs() + refreshSkewMs < cached.expires_at) return cached.access_token;
        return refresh(creds);
      }
      if (forceRefresh && cached?.refresh_token && cached.key_id === creds.key_id) {
        return refresh(creds);
      }
      cached = null;
      return mint(creds);
    },
    invalidate() {
      cached = null;
    },
    peek() {
      return cached ? { key_id: cached.key_id, expires_at: cached.expires_at, has_refresh: Boolean(cached.refresh_token) } : null;
    },
  };
}

// ── error classification ─────────────────────────────
export function whyFrom(status, retryAfterSec = 0, body = null) {
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status === 429) {
    return { kind: "rate_limited", ...(retryAfterSec > 0 ? { retry_after: retryAfterSec * 1000 } : {}) };
  }
  if (status >= 500) return { kind: "venue_down" };
  if (status === 400 || status === 422) {
    const msg = body?.message ?? body?.error ?? "";
    if (/unauthorized|jwt|token|signature/i.test(String(msg))) return { kind: "unauthorized" };
    return { kind: "refused" };
  }
  return null;
}

// ── assets, units & instruments ──────────────────────
// An asset is named for the ledger that holds it: this True Markets account (assets.mdx).
export const assetOf = (symbol) => `truemarkets:${String(symbol).toUpperCase()}`;
export const coinOf = (asset) => {
  const s = String(asset ?? "");
  return s.includes(":") ? s.split(":")[1].toUpperCase() : s.toUpperCase();
};

/** Decimal string -> smallest-unit BigInt at `decimals` places. */
export function units(decimalStr, decimals = DECIMALS) {
  const s = String(decimalStr ?? "0").trim();
  const neg = s.startsWith("-");
  const clean = neg ? s.slice(1) : s;
  const [whole = "0", frac = ""] = clean.split(".");
  const padded = (frac + "0".repeat(decimals)).slice(0, decimals);
  const val = BigInt((whole.replace(/^0+(?=\d)/, "") || "0") + padded);
  return neg ? -val : val;
}

/** Smallest-unit integer string -> human decimal string for API payloads. */
export function decimalFromMoney(money) {
  if (!money) return "0";
  const amount = String(money.amount ?? "0");
  const decimals = Number(money.decimals ?? 0);
  const neg = amount.startsWith("-");
  const digits = neg ? amount.slice(1) : amount;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals) || "0";
  const frac = decimals > 0 ? padded.slice(padded.length - decimals).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/**
 * Convert `GET /v1/gateway/assets` response (`{ data: [...] }` or `[...]`)
 * into Agentix spot instruments paired against `truemarkets:USDC`.
 */
export function instrumentsFromAssets(payload) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const seen = new Set();
  const out = [];
  for (const a of list) {
    if (!a || !a.symbol) continue;
    if (a.is_active === false || a.tradeable === false || a.stable === true) continue;
    if (a.type && a.type !== "spot") continue;
    const sym = String(a.symbol).toUpperCase();
    if (sym === "USDC" || seen.has(sym)) continue;
    seen.add(sym);
    // The spec's instrument (tool.instruments.output): every field the door fits orders to. True Markets
    // publishes no lot size or price tick (its /v1/gateway/assets gives `decimals` only), so the lot is one
    // unit of the token's own precision, capped at our 8 decimals, and prices tick in cents of USDC.
    const qtyDecimals = Math.min(Number(a.decimals ?? DECIMALS), DECIMALS);
    const lot = qtyDecimals === 0 ? "1" : `0.${"0".repeat(qtyDecimals - 1)}1`;
    const base = assetOf(sym);
    out.push({
      assets: [base, "truemarkets:USDC"],
      display: `${sym}/USDC`,
      kind: "spot",
      base,
      quote: "truemarkets:USDC",
      quote_decimals: DECIMALS,
      settle: "truemarkets:USDC",
      price_asset: "truemarkets:USDC",
      qty_asset: base,
      qty_decimals: qtyDecimals,
      contract_size: "1",
      contract_asset: base,
      lot_step: lot,
      min_qty: lot,
      tick_size: "0.01",
    });
  }
  return out;
}

// ── candles -> bars & quotes ─────────────────────────
/**
 * Parse True Markets `/v1/defi/market/prices/candles` response:
 * `{ asset_id, symbol, window, resolution, candles: [{ t, open, high, low, close, volume? }] }`
 * Aggregates into closed bars of size `stepMs` within `[from, to)`.
 */
export function candlesToBars(payload, stepMs, from, to, now = Date.now()) {
  const raw = Array.isArray(payload?.candles) ? payload.candles : Array.isArray(payload) ? payload : [];
  const end = Math.min(to, Math.floor(now / stepMs) * stepMs);
  if (end <= from || !raw.length) return [];

  const buckets = new Map();
  for (const c of raw) {
    const tMs = typeof c.t === "number" ? c.t : Date.parse(c.t);
    if (!Number.isFinite(tMs)) continue;
    const bucket = Math.floor(tMs / stepMs) * stepMs;
    if (bucket < from || bucket >= end) continue;
    const o = Number(c.open);
    const h = Number(c.high);
    const l = Number(c.low);
    const cl = Number(c.close);
    // True Markets omits `volume` when its source reports no trade sizes: that is unknown, not zero (room.bar).
    const v = c.volume === undefined || c.volume === null || c.volume === "" ? null : Number(c.volume);
    if (!Number.isFinite(o) || !Number.isFinite(cl)) continue;
    const cur = buckets.get(bucket);
    if (!cur) {
      buckets.set(bucket, { t: bucket, open: o, high: h, low: l, close: cl, volume: v, firstT: tMs, lastT: tMs });
    } else {
      if (tMs < cur.firstT) { cur.open = o; cur.firstT = tMs; }
      if (tMs >= cur.lastT) { cur.close = cl; cur.lastT = tMs; }
      if (h > cur.high) cur.high = h;
      if (l < cur.low) cur.low = l;
      cur.volume = cur.volume === null || v === null ? null : cur.volume + v;
    }
  }
  return [...buckets.values()]
    .sort((a, b) => a.t - b.t)
    .map((b) => [b.t, b.open, b.high, b.low, b.close, b.volume]);
}

export function quoteFromCandles(payload, now = Date.now()) {
  const raw = Array.isArray(payload?.candles) ? payload.candles : [];
  if (!raw.length) return null;
  const last = raw[raw.length - 1];
  const price = String(last.close ?? last.open ?? "");
  if (!price) return null;
  const ts = typeof last.t === "number" ? last.t : Date.parse(last.t);
  return {
    bid: price,
    ask: price,
    bid_size: null,
    ask_size: null,
    as_of: Number.isFinite(ts) ? ts : now,
    simulated: true,
  };
}

// ── balances -> statement ────────────────────────────
/** A USD figure True Markets gives (a decimal string or number), as the spec's money, or null when absent. */
function usdOf(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return { amount: String(units(String(v), DECIMALS)), asset: "fiat:usd", decimals: DECIMALS };
}

/**
 * The spec's statement (tool.statement.output) from `GET /v1/gateway/portfolio` (or the plain balances list).
 * The account's own totals come from True Markets, never summed here (reconciliation rule 8, statement rule 5):
 * `total_usd` is the account's equity and `cash_usd` its cash, as True Markets values them.
 */
export function statementFromBalances(payload, openOrders = [], now = Date.now()) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.balances) ? payload.balances : Array.isArray(payload?.data?.balances) ? payload.data.balances : [];
  const balances = [];
  for (const b of list) {
    const sym = b.symbol ?? b.asset;
    if (!sym) continue;
    const decimals = Number(b.decimals ?? DECIMALS);
    const rawAmount = b.total ?? b.amount ?? b.available ?? b.free ?? "0";
    const scaled = units(String(rawAmount), decimals);
    if (scaled === 0n) continue;
    balances.push({
      asset: assetOf(sym),
      amount: String(scaled),
      decimals,
    });
  }
  const totals = payload?.data && !Array.isArray(payload.data) ? payload.data : payload;
  const account = {};
  const equity = usdOf(totals?.total_usd);
  const cash = usdOf(totals?.cash_usd);
  if (equity) account.equity_usd = equity;
  if (cash) account.cash_usd = cash;
  return {
    as_of: now,
    balances,
    ...(Object.keys(account).length ? { account } : {}),
    positions: [],
    open_orders: openOrders.map((o) => ({
      client_id: String(o.client_order_id ?? o.order_id ?? o.id),
      action_id: o.client_order_id ?? o.order_id ?? o.id,
      state: "resting",
    })),
    simulated: true,
  };
}

// ── orders ───────────────────────────────────────────
export function orderPayloadFrom(a) {
  const [base, quote] = a.assets;
  const side = a.side === "sell" ? "sell" : "buy";
  const type = a.type === "limit" ? "limit" : "market";
  const body = {
    client_order_id: a.action_id,
    base_asset: coinOf(base),
    quote_asset: coinOf(quote),
    side,
    order_type: type,
    quantity: decimalFromMoney(a.qty ?? a.base),
  };
  if (type === "limit" && a.price !== undefined) {
    body.limit_price = String(a.price);
  }
  return body;
}

export function reportFromOrder(actionId, order, fallbackQty) {
  const rawState = String(order?.status ?? order?.state ?? "").toLowerCase();
  let state = "resting";
  if (["filled", "executed", "completed", "settled"].includes(rawState)) state = "filled";
  else if (["canceled", "cancelled", "expired"].includes(rawState)) state = "canceled";
  else if (["rejected", "failed", "error"].includes(rawState)) state = "rejected";
  else if (["open", "pending", "resting", "submitted", "partially_filled", "new"].includes(rawState)) state = "resting";

  const decimals = fallbackQty?.decimals ?? DECIMALS;
  const asset = fallbackQty?.asset ?? assetOf(order?.base_asset ?? order?.symbol ?? "UNKNOWN");
  const filledStr = order?.filled_quantity ?? order?.executed_qty ?? (state === "filled" ? decimalFromMoney(fallbackQty) : "0");
  const filledUnits = String(units(filledStr, decimals));
  const ts = order?.updated_at ? Date.parse(order.updated_at) : Date.now();

  return {
    action_id: actionId,
    state,
    filled: { amount: filledUnits, asset, decimals },
    ...(order?.average_price ?? order?.price ? { avg_price: String(order.average_price ?? order.price) } : {}),
    ...(order?.reason ?? order?.error ? { reason: String(order.reason ?? order.error) } : {}),
    at: Number.isFinite(ts) ? ts : Date.now(),
    simulated: true,
  };
}

// ── clock backoff ────────────────────────────────────
export function clockTickAt(at) {
  return typeof at === "number" && Number.isFinite(at) ? at : Date.now();
}

export function createClockBackoff({ baseMs = 5_000, maxMs = 60_000 } = {}) {
  const state = new Map();
  return {
    ready(key, now) {
      const s = state.get(key);
      return !s || now >= s.until;
    },
    ok(key) {
      state.delete(key);
    },
    fail(key, now, err) {
      const prev = state.get(key)?.fails ?? 0;
      const fails = prev + 1;
      const retry = err?.retry_after ?? Math.min(maxMs, baseMs * 2 ** Math.min(fails - 1, 5));
      state.set(key, { fails, until: now + retry });
    },
  };
}
