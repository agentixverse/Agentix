import { Says } from "agentix:thread";
import type { Address } from "viem";
import { CHAINS, POOL_PROBE_ORDER, parseAssetId, type SupportedChain } from "./chains";
import { computePoolAddress, discoverRoutes, type EvmProviderLike } from "./router";
import { storePutJson, storeReadJson, type StoreLike } from "./tokens";

const GECKO_BASE = "https://api.geckoterminal.com/api/v2";

const INTERVAL_MAP: Record<string, { timeframe: "minute" | "hour" | "day"; aggregate: number; stepMs: number }> = {
  "1m": { timeframe: "minute", aggregate: 1, stepMs: 60_000 },
  "5m": { timeframe: "minute", aggregate: 5, stepMs: 300_000 },
  "15m": { timeframe: "minute", aggregate: 15, stepMs: 900_000 },
  "1h": { timeframe: "hour", aggregate: 1, stepMs: 3_600_000 },
  "4h": { timeframe: "hour", aggregate: 4, stepMs: 14_400_000 },
  "1d": { timeframe: "day", aggregate: 1, stepMs: 86_400_000 },
};

export function stepMsOf(interval: string): number | null {
  return INTERVAL_MAP[interval]?.stepMs ?? null;
}

interface PoolOrientationCache {
  pool: string;
  baseTokenAddr: string;
  as_of: number;
}

async function geckoFetch(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": "Agentix-Uniswap/1.0 (+https://tokens.uniswap.org)",
      },
    });
  } catch (e) {
    throw new Says(`GeckoTerminal unreachable: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers.get("retry-after") ?? "5");
    const retryMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 5000;
    throw new Says("GeckoTerminal rate limited", { kind: "rate_limited", retry_after_ms: retryMs });
  }
  return res;
}

async function resolveGeckoPool(
  chain: SupportedChain,
  baseWrapped: Address,
  quoteWrapped: Address,
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
): Promise<{ pool: string; tokenParam: "base" | "quote"; priceUsdOrRatio?: number }> {
  const cfg = CHAINS[chain];
  const cacheKey = `gecko:pool:${chain}:${baseWrapped.toLowerCase()}:${quoteWrapped.toLowerCase()}`;
  const { data: cached } = await storeReadJson<PoolOrientationCache>(store, cacheKey);
  if (cached && cached.pool && cached.baseTokenAddr) {
    const tokenParam = cached.baseTokenAddr.toLowerCase() === baseWrapped.toLowerCase() ? "base" : "quote";
    return { pool: cached.pool, tokenParam };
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

  for (const pool of candidatePools) {
    const url = `${GECKO_BASE}/networks/${cfg.geckoNetwork}/pools/${pool.toLowerCase()}`;
    const res = await geckoFetch(url);
    if (!res.ok) continue;
    const json = (await res.json()) as {
      data?: {
        attributes?: { base_token_price_quote_token?: string; quote_token_price_base_token?: string };
        relationships?: { base_token?: { data?: { id?: string } } };
      };
    };
    const baseId = json.data?.relationships?.base_token?.data?.id ?? "";
    const baseTokenAddr = baseId.includes("_") ? baseId.split("_").pop()! : "";
    if (!baseTokenAddr) continue;

    await storePutJson(store, cacheKey, {
      pool: pool.toLowerCase(),
      baseTokenAddr: baseTokenAddr.toLowerCase(),
      as_of: Date.now(),
    });
    const isBase = baseTokenAddr.toLowerCase() === baseWrapped.toLowerCase();
    const priceStr = isBase
      ? json.data?.attributes?.base_token_price_quote_token
      : json.data?.attributes?.quote_token_price_base_token;
    const priceNum = priceStr ? Number(priceStr) : undefined;
    return {
      pool: pool.toLowerCase(),
      tokenParam: isBase ? "base" : "quote",
      ...(priceNum && Number.isFinite(priceNum) ? { priceUsdOrRatio: priceNum } : {}),
    };
  }

  throw new Says(`No Uniswap v3 pool found on ${cfg.name} for this pair`, { kind: "refused" });
}

export async function fetchGeckoPrice(
  assets: [string, string],
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
): Promise<string> {
  const base = parseAssetId(assets[0]);
  const quote = parseAssetId(assets[1]);
  if (!base || !quote || base.chain !== quote.chain) {
    throw new Says("Pair must contain two assets on the same supported chain", { kind: "refused" });
  }
  const cfg = CHAINS[base.chain];
  const info = await resolveGeckoPool(base.chain, base.wrappedAddress, quote.wrappedAddress, provider, store);
  if (info.priceUsdOrRatio && info.priceUsdOrRatio > 0) {
    return info.priceUsdOrRatio.toFixed(8);
  }
  const res = await geckoFetch(`${GECKO_BASE}/networks/${cfg.geckoNetwork}/pools/${info.pool}`);
  if (!res.ok) throw new Says(`GeckoTerminal pool HTTP ${res.status}`, { kind: "venue_down" });
  const json = (await res.json()) as {
    data?: { attributes?: { base_token_price_quote_token?: string; quote_token_price_base_token?: string } };
  };
  const raw =
    info.tokenParam === "base"
      ? json.data?.attributes?.base_token_price_quote_token
      : json.data?.attributes?.quote_token_price_base_token;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Says("GeckoTerminal returned no pool price", { kind: "venue_down" });
  }
  return n.toFixed(8);
}

export type BarTuple = [number, number, number, number, number, number];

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

export async function fetchUniswapBars(
  input: { assets?: unknown; interval?: string; from?: number; to?: number },
  provider: EvmProviderLike | null,
  store: StoreLike | undefined,
  now = Date.now(),
): Promise<BarsOutput> {
  const interval = input.interval ?? "1h";
  const spec = INTERVAL_MAP[interval];
  if (!spec) {
    throw new Says(`Unsupported interval: ${interval}`, { kind: "refused" });
  }

  const pair = Array.isArray(input.assets) && input.assets.length === 2 ? input.assets.map(String) : null;
  if (!pair) {
    throw new Says("bars requires a 2-asset spot pair", { kind: "refused" });
  }
  const base = parseAssetId(pair[0]!);
  const quote = parseAssetId(pair[1]!);
  if (!base || !quote || base.chain !== quote.chain) {
    throw new Says("bars pair must be two assets on the same supported chain", { kind: "refused" });
  }

  const cfg = CHAINS[base.chain];
  const { pool, tokenParam } = await resolveGeckoPool(
    base.chain,
    base.wrappedAddress,
    quote.wrappedAddress,
    provider,
    store,
  );

  const cacheKey = `bars:v1:${base.chain}:${pool}:${tokenParam}:${interval}`;
  const { data: cachedRaw } = await storeReadJson<{ bars?: BarTuple[] }>(store, cacheKey);
  const cachedBars: BarTuple[] = Array.isArray(cachedRaw?.bars) ? cachedRaw.bars : [];

  const toMs = typeof input.to === "number" ? input.to : now;
  const beforeSec = Math.floor(toMs / 1000) + Math.floor(spec.stepMs / 1000);

  const url =
    `${GECKO_BASE}/networks/${cfg.geckoNetwork}/pools/${pool}/ohlcv/${spec.timeframe}` +
    `?aggregate=${spec.aggregate}&before_timestamp=${beforeSec}&limit=200&currency=token&token=${tokenParam}`;

  const byTime = new Map<number, BarTuple>();
  for (const b of cachedBars) byTime.set(b[0], b);

  const res = await geckoFetch(url);
  if (!res.ok) {
    if (cachedBars.length === 0) {
      throw new Says(`GeckoTerminal OHLCV HTTP ${res.status}`, { kind: "venue_down" });
    }
  } else {
    const json = (await res.json()) as {
      data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
    };
    const rawList = json.data?.attributes?.ohlcv_list ?? [];
    for (const row of rawList) {
      const tMs = row[0] < 1e12 ? row[0] * 1000 : row[0];
      byTime.set(tMs, [tMs, Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4]), Number(row[5])]);
    }

    const closed = [...byTime.values()]
      .filter((b) => b[0] + spec.stepMs <= now)
      .sort((a, b) => a[0] - b[0])
      .slice(-1000);
    await storePutJson(store, cacheKey, { bars: closed });
  }

  // tool.bars.output.schema.json: closed bars only, [from, to) on open time, sorted newest-first
  const items: BarItem[] = [...byTime.values()]
    .filter((b) => {
      if (b[0] + spec.stepMs > now) return false;
      if (typeof input.from === "number" && b[0] < input.from) return false;
      if (typeof input.to === "number" && b[0] >= input.to) return false;
      return true;
    })
    .sort((a, b) => b[0] - a[0])
    .map((b) => ({
      time: b[0],
      visible_at: b[0] + spec.stepMs,
      body: {
        open: b[1],
        high: b[2],
        low: b[3],
        close: b[4],
        volume: b[5],
      },
    }));

  return { items, simulated: false };
}
