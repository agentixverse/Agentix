import { keptBars, Says } from "agentix:thread";
import type { Address } from "viem";
import { CHAINS, POOL_PROBE_ORDER, parseAssetId, type SupportedChain } from "./chains";
import { computePoolAddress, discoverRoutes, type EvmProviderLike } from "./router";
import { storePutJson, storeReadJson, type StoreLike } from "./tokens";

const CMC_PRO_BASE = "https://pro-api.coinmarketcap.com";
const CMC_PUBLIC_BASE = "https://pro-api.coinmarketcap.com/public-api";

const RATE_LIMIT_CODES = new Set(["1022", "1008", "1009", "1010", "1011"]);
const AUTH_ERROR_CODES = new Set(["1001", "1002", "1006", "1007", "1013"]);

export const INTERVAL_MAP: Record<string, { cmcInterval: string; stepMs: number }> = {
  "1m": { cmcInterval: "1min", stepMs: 60_000 },
  "5m": { cmcInterval: "5min", stepMs: 300_000 },
  "15m": { cmcInterval: "15min", stepMs: 900_000 },
  "1h": { cmcInterval: "1h", stepMs: 3_600_000 },
  "4h": { cmcInterval: "4h", stepMs: 14_400_000 },
  "1d": { cmcInterval: "1d", stepMs: 86_400_000 },
};

export function stepMsOf(interval: string): number | null {
  return INTERVAL_MAP[interval]?.stepMs ?? null;
}

interface CmcEnvelope<T = unknown> {
  data?: T;
  status?: {
    error_code?: string | number;
    error_message?: string;
  };
}

interface CmcQuoteEntry {
  price_by_quote_asset?: number;
  last_updated?: string;
}

interface CmcPairItem {
  contract_address?: string;
  base_asset_contract_address?: string;
  quote_asset_contract_address?: string;
  last_updated?: string;
  quote?: CmcQuoteEntry[];
}

interface PoolOrientationCache {
  pool: string;
  baseTokenAddr: string;
  quoteTokenAddr: string;
  as_of: number;
}

export async function cmcFetch<T = unknown>(pathAndQuery: string, apiKey?: string): Promise<T> {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  const base = key ? CMC_PRO_BASE : CMC_PUBLIC_BASE;
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers["X-CMC_PRO_API_KEY"] = key;

  let res: Response;
  try {
    res = await fetch(`${base}${pathAndQuery}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Says(`CoinMarketCap unreachable: ${e instanceof Error ? e.message : String(e)}`, {
      kind: "venue_down",
    });
  }

  let json: CmcEnvelope<T> | null = null;
  try {
    json = (await res.json()) as CmcEnvelope<T>;
  } catch {
    json = null;
  }

  const rawCode = json?.status?.error_code;
  const code = rawCode !== undefined && rawCode !== null ? String(rawCode) : "";
  const msg = json?.status?.error_message || res.statusText || `HTTP ${res.status}`;

  if (res.status === 429 || RATE_LIMIT_CODES.has(code)) {
    const retryAfterSec = Number(res.headers.get("retry-after") ?? "");
    const retryMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? Math.round(retryAfterSec * 1000) : 5_000;
    throw new Says("CoinMarketCap rate limited", { kind: "rate_limited", retry_after_ms: retryMs });
  }

  if (res.status === 401 || res.status === 403 || AUTH_ERROR_CODES.has(code)) {
    throw new Says(`CoinMarketCap auth/plan error (${code || res.status}): ${msg}`, { kind: "unauthorized" });
  }

  if (!res.ok || (code !== "" && code !== "0")) {
    throw new Says(`CoinMarketCap unreachable: ${msg} (HTTP ${res.status}${code ? `, code ${code}` : ""})`, {
      kind: "venue_down",
    });
  }

  return json?.data as T;
}

function parseAsOf(quoteUpdated?: string, itemUpdated?: string): number {
  const raw = quoteUpdated ?? itemUpdated;
  if (raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function pairPriceFromQuote(item: CmcPairItem, inverted: boolean): { price: number; as_of: number } | null {
  const q0 = item.quote?.[0];
  const ratio = typeof q0?.price_by_quote_asset === "number" ? q0.price_by_quote_asset : Number(q0?.price_by_quote_asset);
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const price = inverted ? 1 / ratio : ratio;
  if (!Number.isFinite(price) || price <= 0) return null;
  return { price, as_of: parseAsOf(q0?.last_updated, item.last_updated) };
}

export async function resolveCmcPool(
  chain: SupportedChain,
  baseWrapped: Address,
  quoteWrapped: Address,
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  apiKey?: string,
): Promise<{ pool: string; inverted: boolean; price?: number; as_of?: number }> {
  const cfg = CHAINS[chain];
  const baseLower = baseWrapped.toLowerCase();
  const quoteLower = quoteWrapped.toLowerCase();
  const cacheKey = `cmc:pool:v1:${chain}:${baseLower}:${quoteLower}`;
  const { data: cached } = await storeReadJson<PoolOrientationCache>(store, cacheKey);
  if (cached && cached.pool && cached.baseTokenAddr) {
    const inverted = cached.baseTokenAddr.toLowerCase() !== baseLower;
    return { pool: cached.pool.toLowerCase(), inverted };
  }

  let candidatePools: Address[] = [];
  if (provider) {
    try {
      const routes = await discoverRoutes(provider, chain, baseWrapped, quoteWrapped);
      candidatePools = routes.filter((r) => r.kind === "single").map((r) => r.poolAddress);
    } catch {
      // fall through to deterministic CREATE2
    }
  }
  if (candidatePools.length === 0) {
    candidatePools = POOL_PROBE_ORDER.map((fee) => computePoolAddress(cfg.factory, baseWrapped, quoteWrapped, fee));
  }

  for (const candidate of candidatePools) {
    const poolLower = candidate.toLowerCase();
    const data = await cmcFetch<CmcPairItem[]>(
      `/v4/dex/pairs/quotes/latest?contract_address=${poolLower}&network_slug=${cfg.cmcNetwork}`,
      apiKey,
    );
    const item = Array.isArray(data) ? data[0] : undefined;
    const baseTokenAddr = item?.base_asset_contract_address?.toLowerCase() ?? "";
    const quoteTokenAddr = item?.quote_asset_contract_address?.toLowerCase() ?? "";
    if (!item || !baseTokenAddr) continue;

    let inverted: boolean;
    if (baseTokenAddr === baseLower) {
      inverted = false;
    } else if (baseTokenAddr === quoteLower) {
      inverted = true;
    } else {
      continue;
    }

    const priced = pairPriceFromQuote(item, inverted);
    const asOf = priced?.as_of ?? parseAsOf(item.quote?.[0]?.last_updated, item.last_updated);
    await storePutJson(store, cacheKey, {
      pool: poolLower,
      baseTokenAddr,
      quoteTokenAddr,
      as_of: asOf,
    });

    return {
      pool: poolLower,
      inverted,
      ...(priced ? { price: priced.price, as_of: priced.as_of } : {}),
    };
  }

  throw new Says(`No Uniswap v3 pool found on ${cfg.name} for this pair`, { kind: "refused" });
}

export async function fetchCmcQuote(
  assets: [string, string],
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  apiKey?: string,
): Promise<{ price: string; as_of: number }> {
  const base = parseAssetId(assets[0]);
  const quote = parseAssetId(assets[1]);
  if (!base || !quote || base.chain !== quote.chain) {
    throw new Says("Pair must contain two assets on the same supported chain", { kind: "refused" });
  }
  const cfg = CHAINS[base.chain];
  const info = await resolveCmcPool(base.chain, base.wrappedAddress, quote.wrappedAddress, provider, store, apiKey);
  if (info.price !== undefined && info.price > 0) {
    return { price: info.price.toFixed(8), as_of: info.as_of ?? Date.now() };
  }

  const data = await cmcFetch<CmcPairItem[]>(
    `/v4/dex/pairs/quotes/latest?contract_address=${info.pool.toLowerCase()}&network_slug=${cfg.cmcNetwork}`,
    apiKey,
  );
  const item = Array.isArray(data) ? data[0] : undefined;
  const priced = item ? pairPriceFromQuote(item, info.inverted) : null;
  if (!priced) {
    throw new Says("CoinMarketCap returned no pool price", { kind: "venue_down" });
  }
  return { price: priced.price.toFixed(8), as_of: priced.as_of };
}

export interface BarItem {
  time: number;
  visible_at: number;
  body: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  };
}

export interface BarsOutput {
  items: BarItem[];
  simulated: false;
}

export async function fetchUniswapVenueBars(
  pair: [string, string],
  interval: string,
  lo: number,
  hi: number,
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  apiKey?: string,
  now = Date.now(),
): Promise<BarItem[]> {
  const spec = INTERVAL_MAP[interval];
  if (!spec) {
    throw new Says(`Unsupported interval: ${interval}`, { kind: "refused" });
  }
  const base = parseAssetId(pair[0]);
  const quote = parseAssetId(pair[1]);
  if (!base || !quote || base.chain !== quote.chain) {
    throw new Says("bars pair must be two assets on the same supported chain", { kind: "refused" });
  }

  const cfg = CHAINS[base.chain];
  const { pool, inverted } = await resolveCmcPool(
    base.chain,
    base.wrappedAddress,
    quote.wrappedAddress,
    provider,
    store,
    apiKey,
  );

  const fromSec = Math.floor(lo / 1000);
  const toSec = Math.ceil(hi / 1000);
  const limit = Math.min(500, Math.max(10, Math.ceil((hi - lo) / spec.stepMs) + 2));

  const data = await cmcFetch<unknown[]>(
    `/v1/k-line/candles?platform=${cfg.cmcNetwork}&address=${pool.toLowerCase()}&interval=${spec.cmcInterval}&from=${fromSec}&to=${toSec}&unit=quote&pm=p&limit=${limit}`,
    apiKey,
  );

  const rows = Array.isArray(data) ? data : [];
  const byTime = new Map<number, BarItem>();
  for (const raw of rows) {
    if (!Array.isArray(raw) || raw.length < 6) continue;
    const o = Number(raw[0]);
    const h = Number(raw[1]);
    const l = Number(raw[2]);
    const c = Number(raw[3]);
    const v = Number(raw[4]);
    const ts = Number(raw[5]);
    if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c) || !Number.isFinite(ts)) {
      continue;
    }
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0) continue;

    const tMs = ts < 1e12 ? ts * 1000 : ts;
    if (tMs + spec.stepMs > now) continue;
    if (tMs < lo || tMs >= hi) continue;

    const open = inverted ? 1 / o : o;
    const high = inverted ? 1 / l : h;
    const low = inverted ? 1 / h : l;
    const close = inverted ? 1 / c : c;
    const volume = Number.isFinite(v) && v >= 0 ? v : 0;

    byTime.set(tMs, {
      time: tMs,
      visible_at: tMs + spec.stepMs,
      body: { open, high, low, close, volume },
    });
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export async function fetchUniswapKeptBars(
  input: { assets?: unknown; interval?: string; from?: number; to?: number },
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  apiKey?: string,
  now = Date.now(),
): Promise<BarItem[]> {
  const interval = input.interval ?? "1h";
  const spec = INTERVAL_MAP[interval];
  if (!spec) {
    throw new Says(`Unsupported interval: ${interval}`, { kind: "refused" });
  }

  const pair = Array.isArray(input.assets) && input.assets.length === 2 ? (input.assets.map(String) as [string, string]) : null;
  if (!pair) {
    throw new Says("bars requires a 2-asset spot pair", { kind: "refused" });
  }
  const base = parseAssetId(pair[0]);
  const quote = parseAssetId(pair[1]);
  if (!base || !quote || base.chain !== quote.chain) {
    throw new Says("bars pair must be two assets on the same supported chain", { kind: "refused" });
  }

  const to = typeof input.to === "number" ? input.to : now;
  const from = typeof input.from === "number" ? input.from : to - 200 * spec.stepMs;

  const list = await keptBars(
    store,
    { source: "uniswap", assets: pair, interval, from, to },
    (lo, hi) => fetchUniswapVenueBars(pair, interval, lo, hi, provider, store, apiKey, now),
    { now },
  );

  return list.map((b) => ({
    time: b.time,
    visible_at: b.visible_at ?? b.time + spec.stepMs,
    body: b.body,
  }));
}

export async function fetchUniswapBars(
  input: { assets?: unknown; interval?: string; from?: number; to?: number },
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  apiKey?: string,
  now = Date.now(),
): Promise<BarsOutput> {
  const oldestFirst = await fetchUniswapKeptBars(input, provider, store, apiKey, now);
  return { items: [...oldestFirst].reverse(), simulated: false };
}
