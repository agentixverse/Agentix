export const SUPPORTED_DAYS = Object.freeze([7, 30, 90]);
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOLANA_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const REGISTRY_KEY = "registry/pools.json";

const GECKOTERMINAL_BASE = "https://api.geckoterminal.com/api/v2";
const COINGECKO_PUBLIC_BASE = "https://api.coingecko.com/api/v3";
const COINGECKO_PRO_BASE = "https://pro-api.coingecko.com/api/v3";

const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PAIR_QUERY_RE = /^(\$?[A-Za-z0-9._-]+)\s*\/\s*(\$?[A-Za-z0-9._-]+)$/;

const DAY_MS = 86_400_000;
const OHLCV_PAGE_LIMIT = 1000;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 400;
const DEFAULT_POOL_TTL_MS = 300_000;
const DEFAULT_BARS_TTL_MS = 60_000;
const DEFAULT_QUOTE_TTL_MS = 20_000;
const DEFAULT_BENCHMARK_TTL_MS = 120_000;

export const INTERVAL_SPECS = Object.freeze({
  "5m": Object.freeze({ timeframe: "minute", aggregate: "5", stepMs: 300_000 }),
  "15m": Object.freeze({ timeframe: "minute", aggregate: "15", stepMs: 900_000 }),
  "1h": Object.freeze({ timeframe: "hour", aggregate: "1", stepMs: 3_600_000 }),
  "4h": Object.freeze({ timeframe: "hour", aggregate: "4", stepMs: 14_400_000 }),
  "1d": Object.freeze({ timeframe: "day", aggregate: "1", stepMs: 86_400_000 }),
});

export const FLAGSHIP_POOLS = Object.freeze([
  Object.freeze({
    asset_id: "spl:sol",
    symbol: "SOL",
    name: "Solana",
    display: "SOL/USDC",
    pool_address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    base_mint: WSOL_MINT,
    dex: "Orca",
    tiny_price: false,
  }),
  Object.freeze({
    asset_id: "spl:bonk",
    symbol: "BONK",
    name: "Bonk",
    display: "BONK/USDC",
    pool_address: "5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9",
    base_mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    dex: "Orca",
    tiny_price: true,
  }),
  Object.freeze({
    asset_id: "spl:wif",
    symbol: "WIF",
    name: "dogwifhat",
    display: "WIF/USDC",
    pool_address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx",
    base_mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    dex: "Raydium",
    tiny_price: false,
  }),
  Object.freeze({
    asset_id: "spl:jup",
    symbol: "JUP",
    name: "Jupiter",
    display: "JUP/USDC",
    pool_address: "C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg",
    base_mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    dex: "Meteora",
    tiny_price: false,
  }),
  Object.freeze({
    asset_id: "spl:ray",
    symbol: "RAY",
    name: "Raydium",
    display: "RAY/USDC",
    pool_address: "6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg",
    base_mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
    dex: "Raydium",
    tiny_price: false,
  }),
]);

const FLAGSHIP_BY_ASSET = new Map(FLAGSHIP_POOLS.map((p) => [p.asset_id, p]));
const FLAGSHIP_BY_SYMBOL = new Map(FLAGSHIP_POOLS.map((p) => [p.symbol, p]));

const poolCache = new Map();
const poolInFlight = new Map();
const barsCache = new Map();
const barsInFlight = new Map();
const quoteCache = new Map();
const quoteInFlight = new Map();
const benchmarkCache = new Map();
const benchmarkInFlight = new Map();

export function clearCoingeckoCache() {
  poolCache.clear();
  poolInFlight.clear();
  barsCache.clear();
  barsInFlight.clear();
  quoteCache.clear();
  quoteInFlight.clear();
  benchmarkCache.clear();
  benchmarkInFlight.clear();
}

function clonePlainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function normalizeSymbol(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^\$+/, "").toUpperCase();
}

function formatTickerLabel(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^\$+/, "");
  if (!cleaned) return "";
  return /^[A-Za-z0-9._-]+$/.test(cleaned) ? cleaned.toUpperCase() : cleaned;
}

/**
 * Formats a non-negative finite number as a plain decimal string matching `^\d+(\.\d{1,18})?$`.
 * Never returns scientific notation (e.g. `1.842e-5` -> `"0.00001842"`).
 */
export function plainDecimal(value, maxPlaces = 12) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid non-negative decimal value: ${value}`);
  }
  const places = Math.max(0, Math.min(18, Math.trunc(maxPlaces)));
  if (n === 0) return "0";
  const fixed = n.toFixed(places);
  if (!fixed.includes(".")) return fixed;
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed === "" ? "0" : trimmed;
}

export function sanitizeErrorMessage(input, secrets = []) {
  let msg =
    input instanceof Error
      ? input.message || input.name || "Unknown error"
      : String(input ?? "Unknown error");

  for (const secret of secrets) {
    if (typeof secret === "string" && secret.trim().length > 0) {
      msg = msg.split(secret.trim()).join("[REDACTED]");
    }
  }

  msg = msg
    .replace(/(x-cg-(?:demo|pro)-api-key\s*[:=]\s*)([^\s,;]+)/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|token|authorization)\s*[:=]\s*)([^\s&;,]+)/gi, "$1[REDACTED]")
    .replace(/\bCG-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();

  if (msg.length > 240) {
    msg = `${msg.slice(0, 237)}...`;
  }
  return msg || "Unknown error";
}

export function resolveSourceConfig(threadEnv = null) {
  const apiKey = typeof threadEnv?.COINGECKO_API_KEY === "string" ? threadEnv.COINGECKO_API_KEY.trim() : "";
  const plan = typeof threadEnv?.COINGECKO_PLAN === "string" ? threadEnv.COINGECKO_PLAN.trim().toLowerCase() : "";
  const configWarnings = [];

  if (apiKey && (plan === "demo" || plan === "pro")) {
    const isPro = plan === "pro";
    const root = isPro ? COINGECKO_PRO_BASE : COINGECKO_PUBLIC_BASE;
    const headerName = isPro ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
    return {
      mode: `coingecko-${plan}`,
      sourceLabel: `CoinGecko Onchain (${plan})`,
      dexBaseUrl: `${root}/onchain`,
      dexHeaders: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        [headerName]: apiKey,
      },
      benchmarkBaseUrl: root,
      benchmarkHeaders: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        [headerName]: apiKey,
      },
      secrets: [apiKey],
      configWarnings,
    };
  }

  if (apiKey && plan !== "demo" && plan !== "pro") {
    configWarnings.push(
      "COINGECKO_API_KEY is configured, but COINGECKO_PLAN must be 'demo' or 'pro' to use CoinGecko /onchain; falling back to public GeckoTerminal and CoinGecko endpoints.",
    );
  }

  return {
    mode: "public",
    sourceLabel: "GeckoTerminal + CoinGecko",
    dexBaseUrl: GECKOTERMINAL_BASE,
    dexHeaders: {
      Accept: "application/json;version=20230302",
      "User-Agent": USER_AGENT,
    },
    benchmarkBaseUrl: COINGECKO_PUBLIC_BASE,
    benchmarkHeaders: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    secrets: apiKey ? [apiKey] : [],
    configWarnings,
  };
}

export function validateDays(days = 30) {
  const parsed = typeof days === "string" && days.trim() !== "" ? Number(days) : days;
  if (!Number.isInteger(parsed) || !SUPPORTED_DAYS.includes(parsed)) {
    throw new Error(`Unsupported days value "${days}". Supported values are 7, 30, 90.`);
  }
  return parsed;
}

export function parseQuery(rawQuery) {
  if (typeof rawQuery !== "string") {
    throw new Error("Market query must be a non-empty string.");
  }
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    throw new Error("Market query must be a non-empty string.");
  }

  if (SOLANA_ADDRESS_RE.test(trimmed)) {
    if (trimmed === WSOL_MINT) {
      return { kind: "sol", raw: trimmed, cacheKey: `sol:${WSOL_MINT}` };
    }
    return { kind: "address", raw: trimmed, address: trimmed, cacheKey: `addr:${trimmed}` };
  }

  const pairMatch = trimmed.match(PAIR_QUERY_RE);
  if (pairMatch) {
    const baseSymbol = normalizeSymbol(pairMatch[1]);
    const quoteSymbol = normalizeSymbol(pairMatch[2]);
    if (!baseSymbol || !quoteSymbol) {
      throw new Error(`Invalid market pair query "${trimmed}".`);
    }
    if ((baseSymbol === "SOL" || baseSymbol === "WSOL") && quoteSymbol === "USDC") {
      return { kind: "sol", raw: trimmed, cacheKey: `sol:${WSOL_MINT}` };
    }
    return {
      kind: "pair",
      raw: trimmed,
      baseSymbol,
      quoteSymbol,
      cacheKey: `pair:${baseSymbol}/${quoteSymbol}`,
    };
  }

  const symbol = normalizeSymbol(trimmed);
  if (!symbol) {
    throw new Error(`Invalid market query "${trimmed}".`);
  }
  if (symbol === "SOL" || symbol === "WSOL") {
    return { kind: "sol", raw: trimmed, cacheKey: `sol:${WSOL_MINT}` };
  }
  return { kind: "symbol", raw: trimmed, symbol, cacheKey: `sym:${symbol}` };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue, fallbackMs) {
  if (!headerValue) return fallbackMs;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(seconds * 1000, 100), 3_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(dateMs - Date.now(), 100), 3_000);
  }
  return fallbackMs;
}

export class HttpStatusError extends Error {
  constructor(status, provider, detail) {
    super(`${provider} returned HTTP ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "HttpStatusError";
    this.status = status;
    this.provider = provider;
  }
}

// CoinGecko refuses anonymous clients ("Please add a descriptive User-Agent", HTTP 403); a plain product name is enough.
const USER_AGENT = "Agentix market-data thread (coingecko)";

async function fetchJson(url, { fetchImpl, headers, timeoutMs, maxRetries, retryDelayMs, provider, secrets }) {
  let attempt = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (response.ok) {
        const text = await response.text();
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(`${provider} returned invalid JSON.`);
        }
      }

      const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
      if (retryable && attempt < maxRetries) {
        const baseDelay = retryDelayMs * 2 ** attempt;
        const delayMs =
          response.status === 429
            ? parseRetryAfterMs(response.headers?.get?.("retry-after"), baseDelay)
            : Math.min(baseDelay, 3_000);
        attempt += 1;
        await sleep(delayMs);
        continue;
      }

      let detail = "";
      try {
        const bodyText = await response.text();
        if (bodyText) {
          try {
            const parsed = JSON.parse(bodyText);
            detail =
              parsed?.errors?.[0]?.title ||
              parsed?.errors?.[0]?.detail ||
              parsed?.status?.error_message ||
              parsed?.error ||
              "";
          } catch {
            detail = bodyText.slice(0, 120);
          }
        }
      } catch {
        // Ignore body read error.
      }

      throw new HttpStatusError(response.status, provider, sanitizeErrorMessage(detail, secrets));
    } catch (err) {
      if (err instanceof HttpStatusError) {
        throw err;
      }

      const isAbort = err?.name === "AbortError";
      if (attempt < maxRetries) {
        attempt += 1;
        await sleep(Math.min(retryDelayMs * 2 ** (attempt - 1), 3_000));
        continue;
      }

      if (isAbort) {
        throw new Error(`${provider} request timed out after ${timeoutMs}ms.`);
      }
      throw new Error(`${provider} request failed: ${sanitizeErrorMessage(err, secrets)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

function stripNetworkPrefix(id) {
  if (typeof id !== "string") return "";
  return id.startsWith("solana_") ? id.slice("solana_".length) : id;
}

function parsePoolNameParts(poolName) {
  if (typeof poolName !== "string") return { base: "", quote: "" };
  const idx = poolName.indexOf("/");
  if (idx === -1) return { base: poolName.trim(), quote: "" };
  return {
    base: poolName.slice(0, idx).trim(),
    quote: poolName.slice(idx + 1).trim(),
  };
}

function formatDexName(dexId, dexResource) {
  const fromIncluded = dexResource?.attributes?.name;
  if (typeof fromIncluded === "string" && fromIncluded.trim()) {
    return fromIncluded.trim();
  }
  if (typeof dexId !== "string" || !dexId.trim()) {
    return "Unknown DEX";
  }
  return dexId
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function buildIncludedMap(included) {
  const map = new Map();
  if (Array.isArray(included)) {
    for (const item of included) {
      if (item && typeof item.id === "string") {
        map.set(item.id, item);
      }
    }
  }
  return map;
}

export function normalizePoolRecord(pool, includedMap) {
  if (!pool || typeof pool !== "object") return null;
  const attrs = pool.attributes || {};
  const rels = pool.relationships || {};

  const address =
    typeof attrs.address === "string" && attrs.address.trim()
      ? attrs.address.trim()
      : stripNetworkPrefix(pool.id);
  if (!address) return null;

  const baseId = rels.base_token?.data?.id || "";
  const quoteId = rels.quote_token?.data?.id || "";
  const dexId = rels.dex?.data?.id || "";

  const baseToken = includedMap.get(baseId);
  const quoteToken = includedMap.get(quoteId);
  const dexResource = includedMap.get(dexId);

  const nameParts = parsePoolNameParts(attrs.name);

  const rawBaseSymbol = baseToken?.attributes?.symbol || nameParts.base || "";
  const rawQuoteSymbol = quoteToken?.attributes?.symbol || nameParts.quote || "";

  const baseAddress = baseToken?.attributes?.address || stripNetworkPrefix(baseId);
  const quoteAddress = quoteToken?.attributes?.address || stripNetworkPrefix(quoteId);

  const baseLabel = formatTickerLabel(rawBaseSymbol) || (baseAddress ? baseAddress.slice(0, 6) : "UNKNOWN");
  const quoteLabel = formatTickerLabel(rawQuoteSymbol) || (quoteAddress ? quoteAddress.slice(0, 6) : "UNKNOWN");

  return {
    address,
    name: `${baseLabel} / ${quoteLabel}`,
    symbol: baseLabel,
    baseName: baseToken?.attributes?.name || baseLabel,
    baseSymbolNorm: normalizeSymbol(rawBaseSymbol),
    quoteSymbolNorm: normalizeSymbol(rawQuoteSymbol),
    baseAddress,
    quoteAddress,
    baseCoinGeckoId: baseToken?.attributes?.coingecko_coin_id || null,
    quoteCoinGeckoId: quoteToken?.attributes?.coingecko_coin_id || null,
    dex: formatDexName(dexId, dexResource),
    priceUsd: toFiniteNumber(attrs.base_token_price_usd) ?? 0,
    reserveUsd: toFiniteNumber(attrs.reserve_in_usd) ?? 0,
    volume24hUsd: toFiniteNumber(attrs.volume_usd?.h24) ?? 0,
    poolCreatedAt: attrs.pool_created_at || null,
  };
}

export function extractPoolsFromResponse(payload) {
  const includedMap = buildIncludedMap(payload?.included);
  const items = Array.isArray(payload?.data)
    ? payload.data
    : payload?.data && typeof payload.data === "object"
      ? [payload.data]
      : [];

  const pools = [];
  for (const item of items) {
    const normalized = normalizePoolRecord(item, includedMap);
    if (normalized) pools.push(normalized);
  }
  return pools;
}

function comparePoolsByLiquidity(a, b) {
  if (b.reserveUsd !== a.reserveUsd) return b.reserveUsd - a.reserveUsd;
  if (b.volume24hUsd !== a.volume24hUsd) return b.volume24hUsd - a.volume24hUsd;
  return a.address.localeCompare(b.address);
}

export function selectBestPoolForMatchedToken(candidates) {
  if (!candidates.length) return null;

  const hasVerified = candidates.some((p) => Boolean(p.baseCoinGeckoId));
  let filtered = hasVerified ? candidates.filter((p) => Boolean(p.baseCoinGeckoId)) : candidates;

  const hasVolume = filtered.some((p) => p.volume24hUsd > 0);
  if (hasVolume) {
    filtered = filtered.filter((p) => p.volume24hUsd > 0);
  }

  const groups = new Map();
  for (const pool of filtered) {
    const tokenKey = pool.baseAddress || pool.baseSymbolNorm || pool.address;
    if (!groups.has(tokenKey)) groups.set(tokenKey, []);
    groups.get(tokenKey).push(pool);
  }

  const rankedTokens = [];
  for (const groupPools of groups.values()) {
    groupPools.sort(comparePoolsByLiquidity);
    const bestPool = groupPools[0];
    const totalReserve = groupPools.reduce((sum, p) => sum + p.reserveUsd, 0);
    const totalVolume24h = groupPools.reduce((sum, p) => sum + p.volume24hUsd, 0);
    rankedTokens.push({ bestPool, totalReserve, totalVolume24h });
  }

  rankedTokens.sort((a, b) => {
    if (b.bestPool.reserveUsd !== a.bestPool.reserveUsd) {
      return b.bestPool.reserveUsd - a.bestPool.reserveUsd;
    }
    if (b.totalReserve !== a.totalReserve) {
      return b.totalReserve - a.totalReserve;
    }
    if (b.totalVolume24h !== a.totalVolume24h) {
      return b.totalVolume24h - a.totalVolume24h;
    }
    return a.bestPool.address.localeCompare(b.bestPool.address);
  });

  return rankedTokens[0]?.bestPool || null;
}

function isSolUsdcPool(pool) {
  const baseMatches =
    pool.baseAddress === WSOL_MINT ||
    (!pool.baseAddress && (pool.baseSymbolNorm === "SOL" || pool.baseSymbolNorm === "WSOL"));
  const quoteMatches =
    pool.quoteAddress === USDC_MINT ||
    (!pool.quoteAddress && pool.quoteSymbolNorm === "USDC");
  return baseMatches && quoteMatches;
}

async function resolvePoolRaw(parsedQuery, ctx) {
  const { config, fetchOptions } = ctx;
  const dexFetch = (path) =>
    fetchJson(`${config.dexBaseUrl}${path}`, {
      ...fetchOptions,
      headers: config.dexHeaders,
      provider: config.sourceLabel,
      secrets: config.secrets,
    });

  if (parsedQuery.kind === "sol") {
    let candidates = [];
    try {
      const tokenPools = await dexFetch(
        `/networks/solana/tokens/${WSOL_MINT}/pools?include=base_token,quote_token,dex`,
      );
      candidates = extractPoolsFromResponse(tokenPools).filter(isSolUsdcPool);
    } catch (err) {
      if (!(err instanceof HttpStatusError && err.status === 404)) {
        throw err;
      }
    }

    if (!candidates.length) {
      const searchResp = await dexFetch(
        `/search/pools?query=SOL&network=solana&include=base_token,quote_token,dex`,
      );
      candidates = extractPoolsFromResponse(searchResp).filter(isSolUsdcPool);
    }

    const best = selectBestPoolForMatchedToken(candidates);
    if (!best) {
      throw new Error("Could not find an active Solana SOL / USDC pool.");
    }
    return { pool: best, resolvedByAddress: false };
  }

  if (parsedQuery.kind === "address") {
    const addr = parsedQuery.address;

    try {
      const poolResp = await dexFetch(
        `/networks/solana/pools/${encodeURIComponent(addr)}?include=base_token,quote_token,dex`,
      );
      const pools = extractPoolsFromResponse(poolResp);
      if (pools.length > 0) {
        return { pool: pools[0], resolvedByAddress: true };
      }
    } catch (err) {
      if (!(err instanceof HttpStatusError && err.status === 404)) {
        throw err;
      }
    }

    try {
      const tokenPoolsResp = await dexFetch(
        `/networks/solana/tokens/${encodeURIComponent(addr)}/pools?include=base_token,quote_token,dex`,
      );
      const allTokenPools = extractPoolsFromResponse(tokenPoolsResp);
      const baseMatches = allTokenPools.filter((p) => p.baseAddress === addr);
      const best = selectBestPoolForMatchedToken(baseMatches);
      if (best) {
        return { pool: best, resolvedByAddress: false };
      }
      if (allTokenPools.length > 0) {
        throw new Error(
          `Found Solana pools for token mint "${addr}", but none list it as the base token for USD base-token candles.`,
        );
      }
    } catch (err) {
      if (!(err instanceof HttpStatusError && err.status === 404)) {
        throw err;
      }
    }

    throw new Error(`No Solana pool or token mint found for address "${addr}".`);
  }

  if (parsedQuery.kind === "pair") {
    const searchResp = await dexFetch(
      `/search/pools?query=${encodeURIComponent(`${parsedQuery.baseSymbol} ${parsedQuery.quoteSymbol}`)}&network=solana&include=base_token,quote_token,dex`,
    );
    const matches = extractPoolsFromResponse(searchResp).filter(
      (p) =>
        p.baseSymbolNorm === parsedQuery.baseSymbol &&
        p.quoteSymbolNorm === parsedQuery.quoteSymbol,
    );
    const best = selectBestPoolForMatchedToken(matches);
    if (!best) {
      throw new Error(
        `No Solana pool matched pair "${parsedQuery.baseSymbol} / ${parsedQuery.quoteSymbol}".`,
      );
    }
    return { pool: best, resolvedByAddress: false };
  }

  const searchResp = await dexFetch(
    `/search/pools?query=${encodeURIComponent(parsedQuery.symbol)}&network=solana&include=base_token,quote_token,dex`,
  );
  const allPools = extractPoolsFromResponse(searchResp);
  const exactBaseMatches = allPools.filter((p) => p.baseSymbolNorm === parsedQuery.symbol);

  const best = selectBestPoolForMatchedToken(exactBaseMatches);
  if (!best) {
    throw new Error(`No Solana pool found with exact base token symbol "${parsedQuery.symbol}".`);
  }
  return { pool: best, resolvedByAddress: false };
}

export async function resolvePoolCached(parsedQuery, { config, fetchOptions, nowMs, bypassCache = false, poolTtlMs = DEFAULT_POOL_TTL_MS }) {
  const poolKey = `${config.mode}:${parsedQuery.cacheKey}`;
  if (!bypassCache) {
    const cached = poolCache.get(poolKey);
    if (cached && cached.expiresAt > nowMs) {
      return clonePlainJson(cached.value);
    }
    const existing = poolInFlight.get(poolKey);
    if (existing) {
      return clonePlainJson(await existing);
    }
  }

  const run = resolvePoolRaw(parsedQuery, { config, fetchOptions }).then((resolved) => {
    if (!bypassCache) {
      poolCache.set(poolKey, {
        value: clonePlainJson(resolved),
        expiresAt: nowMs + poolTtlMs,
      });
    }
    return resolved;
  });

  if (!bypassCache) {
    poolInFlight.set(poolKey, run);
  }
  try {
    return clonePlainJson(await run);
  } finally {
    if (!bypassCache) {
      poolInFlight.delete(poolKey);
    }
  }
}

export function deriveAssetId(pool) {
  const sym = normalizeSymbol(pool.symbol || pool.baseSymbolNorm || "");
  if (sym && FLAGSHIP_BY_SYMBOL.has(sym)) {
    const flagship = FLAGSHIP_BY_SYMBOL.get(sym);
    if (!pool.baseAddress || !flagship.base_mint || pool.baseAddress === flagship.base_mint) {
      return flagship.asset_id;
    }
  }
  const cleanSym = sym.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (cleanSym && !FLAGSHIP_BY_ASSET.has(`spl:${cleanSym}`) && cleanSym !== "usdc") {
    return `spl:${cleanSym}`;
  }
  const prefix = (pool.baseAddress || pool.address || "token").slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "");
  return cleanSym ? `spl:${cleanSym}_${prefix}` : `spl:${prefix}`;
}

export async function readPoolRegistry(store) {
  const merged = new Map();
  for (const item of FLAGSHIP_POOLS) {
    merged.set(item.asset_id, { ...item });
  }
  if (!store) return merged;
  try {
    const { value } = await store.read(REGISTRY_KEY);
    if (value) {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object") {
        for (const [assetId, entry] of Object.entries(parsed)) {
          if (entry && typeof entry === "object" && typeof entry.pool_address === "string") {
            merged.set(assetId, { ...merged.get(assetId), ...entry, asset_id: assetId });
          }
        }
      }
    }
  } catch {
    // Corrupted or unavailable registry falls back to flagship pools.
  }
  return merged;
}

export async function persistPoolEntry(store, entry) {
  if (!store || !entry?.asset_id) return;
  for (let tries = 0; tries < 6; tries += 1) {
    const { value, version } = await store.read(REGISTRY_KEY);
    let current = {};
    if (value) {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === "object") current = parsed;
      } catch {
        current = {};
      }
    }
    current[entry.asset_id] = entry;
    const ok = await store.put(REGISTRY_KEY, JSON.stringify(current), version);
    if (ok) return;
    await sleep(10 * (tries + 1));
  }
}

export function buildInstrument(entry) {
  const isTiny =
    Boolean(entry.tiny_price) ||
    entry.symbol === "BONK" ||
    (typeof entry.price_usd === "number" && entry.price_usd > 0 && entry.price_usd < 0.01);

  return {
    assets: [entry.asset_id, "spl:usdc"],
    display: `${entry.symbol}/USDC`,
    kind: "spot",
    base: entry.asset_id,
    quote: "spl:usdc",
    quote_decimals: 6,
    settle: "spl:usdc",
    price_asset: "spl:usdc",
    qty_asset: entry.asset_id,
    qty_decimals: 6,
    contract_size: "1",
    contract_asset: entry.asset_id,
    lot_step: isTiny ? "1" : "0.001",
    min_qty: isTiny ? "1" : "0.001",
    tick_size: isTiny ? "0.0000000001" : "0.0001",
    min_notional: "1",
  };
}

export function buildAssetItems(registryMap) {
  const items = [
    {
      asset: "spl:usdc",
      network: SOLANA_CAIP2,
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      logo: null,
    },
  ];
  for (const entry of registryMap.values()) {
    if (entry.asset_id === "spl:usdc") continue;
    items.push({
      asset: entry.asset_id,
      network: SOLANA_CAIP2,
      symbol: entry.symbol,
      name: entry.name || entry.symbol,
      decimals: 6,
      logo: null,
    });
  }
  return items.sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0));
}

export function assetsPageFromRegistry(registryMap, { network, assets, query, after, limit } = {}, nowMs = Date.now()) {
  if (network != null && String(network) !== "" && String(network) !== SOLANA_CAIP2) {
    return { items: [], next: null, as_of: nowMs };
  }
  let items = buildAssetItems(registryMap);
  if (Array.isArray(assets) && assets.length) {
    const wanted = [...new Set(assets.map(String))];
    const byId = new Map(items.map((i) => [i.asset, i]));
    items = wanted.filter((id) => byId.has(id)).map((id) => byId.get(id));
  }
  if (typeof query === "string" && query.trim() !== "") {
    const q = query.trim().toLowerCase();
    items = items.filter((i) => [i.symbol, i.name, i.asset].some((f) => String(f).toLowerCase().includes(q)));
  }
  const rawLim = Number(limit);
  const lim = Number.isFinite(rawLim) && rawLim > 0 ? Math.min(200, Math.floor(rawLim)) : 50;
  const start = Math.max(0, Number(after) || 0);
  const page = items.slice(start, start + lim);
  return {
    items: page,
    next: start + page.length < items.length ? String(start + page.length) : null,
    as_of: nowMs,
  };
}

export function parseOhlcvRow(row) {
  if (!Array.isArray(row) || row.length < 6) return null;
  const rawTs = toFiniteNumber(row[0]);
  const open = toFiniteNumber(row[1]);
  const high = toFiniteNumber(row[2]);
  const low = toFiniteNumber(row[3]);
  const close = toFiniteNumber(row[4]);
  const volume = toFiniteNumber(row[5]);

  if (
    rawTs === null ||
    open === null ||
    high === null ||
    low === null ||
    close === null ||
    volume === null
  ) {
    return null;
  }
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) {
    return null;
  }

  const timeMs = rawTs > 1e12 ? Math.trunc(rawTs) : Math.trunc(rawTs) * 1000;
  // GeckoTerminal OHLCV reports row[5] as USD volume, while Agentix market bars and replay volumeCap expect base token units.
  const baseVolume = volume > 0 ? volume / close : 0;
  return { time: timeMs, open, high, low, close, volume: baseVolume };
}

export async function fetchPoolBars(poolAddress, { interval, from, to }, options = {}) {
  const spec = INTERVAL_SPECS[interval];
  if (!spec) {
    throw new Error(`Unsupported interval "${interval}". Supported intervals: ${Object.keys(INTERVAL_SPECS).join(", ")}.`);
  }
  if (!(to > from)) {
    throw new Error("from and to are required, in epoch ms, with to after from.");
  }

  const config = options.config || resolveSourceConfig(options.threadEnv);
  const nowMs = typeof options.now === "function" ? options.now() : typeof options.now === "number" ? options.now : Date.now();
  const bypassCache = Boolean(options.bypassCache);
  const barsTtlMs = options.barsTtlMs ?? DEFAULT_BARS_TTL_MS;
  const fetchOptions = {
    fetchImpl: options.fetch || globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
  };

  const closedCutoffMs = Math.min(to, Math.floor(nowMs / spec.stepMs) * spec.stepMs);
  if (closedCutoffMs <= from) {
    return [];
  }

  const bucketFrom = Math.floor(from / spec.stepMs) * spec.stepMs;
  const bucketTo = Math.ceil(closedCutoffMs / spec.stepMs) * spec.stepMs;
  const cacheKey = `${config.mode}:${poolAddress}:${interval}:${bucketFrom}:${bucketTo}`;

  if (!bypassCache) {
    const cached = barsCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return clonePlainJson(cached.value);
    }
    const existing = barsInFlight.get(cacheKey);
    if (existing) {
      return clonePlainJson(await existing);
    }
  }

  const run = (async () => {
    const expectedBars = Math.max(1, Math.ceil((closedCutoffMs - from) / spec.stepMs));
    const maxPages = Math.min(12, Math.ceil(expectedBars / OHLCV_PAGE_LIMIT) + 2);
    const byTime = new Map();

    // Start paging from `to` (in seconds) if it's in the past, otherwise latest.
    let beforeTimestampSec = closedCutoffMs < nowMs - spec.stepMs ? Math.ceil(closedCutoffMs / 1000) : null;
    let oldestSeenSec = Infinity;
    let pageCount = 0;

    while (pageCount < maxPages) {
      const params = new URLSearchParams({
        aggregate: spec.aggregate,
        limit: String(OHLCV_PAGE_LIMIT),
        currency: "usd",
        token: "base",
        include_empty_intervals: "false",
      });
      if (beforeTimestampSec !== null) {
        params.set("before_timestamp", String(beforeTimestampSec));
      }

      const url = `${config.dexBaseUrl}/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/${spec.timeframe}?${params.toString()}`;
      let payload;
      try {
        payload = await fetchJson(url, {
          ...fetchOptions,
          headers: config.dexHeaders,
          provider: config.sourceLabel,
          secrets: config.secrets,
        });
      } catch (err) {
        if (err instanceof HttpStatusError && (err.status === 404 || err.status === 429) && pageCount > 0) {
          break;
        }
        throw err;
      }

      pageCount += 1;
      const rawList = payload?.data?.attributes?.ohlcv_list;
      if (!Array.isArray(rawList) || rawList.length === 0) {
        break;
      }

      let pageOldestSec = Infinity;
      for (const row of rawList) {
        const bar = parseOhlcvRow(row);
        if (!bar) continue;

        const sec = Math.trunc(bar.time / 1000);
        if (sec < pageOldestSec) pageOldestSec = sec;

        // Strictly closed candles inside [from, to)
        if (bar.time + spec.stepMs > nowMs) continue;
        if (bar.time < from || bar.time >= to) continue;

        if (!byTime.has(bar.time)) {
          byTime.set(bar.time, bar);
        }
      }

      if (!Number.isFinite(pageOldestSec) || pageOldestSec >= oldestSeenSec) {
        break;
      }
      oldestSeenSec = pageOldestSec;

      if (oldestSeenSec * 1000 <= from) {
        break;
      }

      beforeTimestampSec = oldestSeenSec - 1;
    }

    const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    if (!bypassCache && sorted.length > 0) {
      barsCache.set(cacheKey, {
        value: clonePlainJson(sorted),
        expiresAt: nowMs + barsTtlMs,
      });
    }
    return sorted;
  })();

  if (!bypassCache) {
    barsInFlight.set(cacheKey, run);
  }
  try {
    return clonePlainJson(await run);
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err, config.secrets));
  } finally {
    if (!bypassCache) {
      barsInFlight.delete(cacheKey);
    }
  }
}

export async function fetchPoolQuote(poolAddress, options = {}) {
  const config = options.config || resolveSourceConfig(options.threadEnv);
  const nowMs = typeof options.now === "function" ? options.now() : typeof options.now === "number" ? options.now : Date.now();
  const bypassCache = Boolean(options.bypassCache);
  const quoteTtlMs = options.quoteTtlMs ?? DEFAULT_QUOTE_TTL_MS;
  const fetchOptions = {
    fetchImpl: options.fetch || globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
  };

  const cacheKey = `${config.mode}:quote:${poolAddress}`;
  if (!bypassCache) {
    const cached = quoteCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return clonePlainJson(cached.value);
    }
    const existing = quoteInFlight.get(cacheKey);
    if (existing) {
      return clonePlainJson(await existing);
    }
  }

  const run = (async () => {
    const url = `${config.dexBaseUrl}/networks/solana/pools/${encodeURIComponent(poolAddress)}`;
    const payload = await fetchJson(url, {
      ...fetchOptions,
      headers: config.dexHeaders,
      provider: config.sourceLabel,
      secrets: config.secrets,
    });

    const price = toFiniteNumber(payload?.data?.attributes?.base_token_price_usd);
    if (price === null || price <= 0) {
      throw new Error(`No valid USD price returned for Solana pool ${poolAddress}.`);
    }

    const places = price < 0.01 ? 12 : 6;
    const halfSpread = 0.0005; // 10 bps total spread
    const quote = {
      bid: plainDecimal(price * (1 - halfSpread), places),
      bid_size: null,
      ask: plainDecimal(price * (1 + halfSpread), places),
      ask_size: null,
      as_of: nowMs,
    };

    if (!bypassCache) {
      quoteCache.set(cacheKey, {
        value: clonePlainJson(quote),
        expiresAt: nowMs + quoteTtlMs,
      });
    }
    return quote;
  })();

  if (!bypassCache) {
    quoteInFlight.set(cacheKey, run);
  }
  try {
    return clonePlainJson(await run);
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err, config.secrets));
  } finally {
    if (!bypassCache) {
      quoteInFlight.delete(cacheKey);
    }
  }
}

export async function resolvePoolTool(input, env, options = {}) {
  const query = input?.query;
  const days = validateDays(input?.days ?? 30);
  const parsedQuery = parseQuery(query);
  const config = options.config || resolveSourceConfig(env?.THREAD_ENV ?? options.threadEnv);
  const nowMs = typeof options.now === "function" ? options.now() : typeof options.now === "number" ? options.now : Date.now();
  const fetchOptions = {
    fetchImpl: options.fetch || globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
  };

  try {
    const { pool } = await resolvePoolCached(parsedQuery, {
      config,
      fetchOptions,
      nowMs,
      bypassCache: Boolean(options.bypassCache),
      poolTtlMs: options.poolTtlMs ?? DEFAULT_POOL_TTL_MS,
    });

    const asset_id = deriveAssetId(pool);
    const display = `${pool.symbol}/USDC`;
    const entry = {
      asset_id,
      symbol: pool.symbol,
      name: pool.baseName || pool.symbol,
      display,
      pool_address: pool.address,
      base_mint: pool.baseAddress || "",
      dex: pool.dex,
      price_usd: pool.priceUsd,
      reserve_usd: pool.reserveUsd,
      volume_24h_usd: pool.volume24hUsd,
      tiny_price: pool.priceUsd > 0 && pool.priceUsd < 0.01,
    };

    if (env?.store) {
      await persistPoolEntry(env.store, entry);
    }

    const warnings = [...config.configWarnings];
    if (!pool.baseCoinGeckoId) {
      warnings.push(`Token "${pool.symbol}" does not have a verified CoinGecko coin id on this pool.`);
    }
    if (days === 90 && config.mode === "public") {
      warnings.push("Public GeckoTerminal hourly OHLCV coverage is limited to recent history (~41d); daily bars cover up to 90d.");
    }

    return {
      asset_id,
      assets: [asset_id, "spl:usdc"],
      display,
      symbol: pool.symbol,
      pool_address: pool.address,
      dex: pool.dex,
      source: config.sourceLabel,
      price_usd: pool.priceUsd,
      reserve_usd: pool.reserveUsd,
      volume_24h_usd: pool.volume24hUsd,
      warnings,
    };
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err, config.secrets));
  }
}

export async function fetchSolBenchmarkTool(input, env, options = {}) {
  const days = validateDays(input?.days ?? 30);
  const config = options.config || resolveSourceConfig(env?.THREAD_ENV ?? options.threadEnv);
  const nowMs = typeof options.now === "function" ? options.now() : typeof options.now === "number" ? options.now : Date.now();
  const bypassCache = Boolean(options.bypassCache);
  const benchmarkTtlMs = options.benchmarkTtlMs ?? DEFAULT_BENCHMARK_TTL_MS;
  const fetchOptions = {
    fetchImpl: options.fetch || globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
  };

  const cacheKey = `${config.mode}:sol-usd:${days}`;
  if (!bypassCache) {
    const cached = benchmarkCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      return clonePlainJson(cached.value);
    }
    const existing = benchmarkInFlight.get(cacheKey);
    if (existing) {
      return clonePlainJson(await existing);
    }
  }

  const run = (async () => {
    const warnings = [...config.configWarnings];
    const url = `${config.benchmarkBaseUrl}/coins/solana/market_chart?vs_currency=usd&days=${days}`;
    try {
      const payload = await fetchJson(url, {
        ...fetchOptions,
        headers: config.benchmarkHeaders,
        provider: "CoinGecko",
        secrets: config.secrets,
      });

      const rawPrices = payload?.prices;
      if (!Array.isArray(rawPrices)) {
        warnings.push("SOL/USD benchmark unavailable: CoinGecko response did not include prices.");
        return { points: [], source: config.sourceLabel, warnings };
      }

      const byTime = new Map();
      for (const entry of rawPrices) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const t = toFiniteNumber(entry[0]);
        const price = toFiniteNumber(entry[1]);
        if (t === null || price === null || price <= 0) continue;
        const timeMs = Math.trunc(t);
        if (!byTime.has(timeMs)) {
          byTime.set(timeMs, { time: timeMs, price });
        }
      }

      const points = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
      if (points.length === 0) {
        warnings.push(`SOL/USD benchmark returned no valid observations for the ${days}d window.`);
      } else {
        const spanMs = points[points.length - 1].time - points[0].time;
        if (days > 1 && spanMs < days * DAY_MS * 0.5) {
          const coveredDays = (spanMs / DAY_MS).toFixed(1);
          warnings.push(`SOL/USD benchmark has short coverage (${coveredDays}d of requested ${days}d).`);
        }
      }

      const result = { points, source: config.sourceLabel, warnings };
      if (!bypassCache && points.length > 0) {
        benchmarkCache.set(cacheKey, {
          value: clonePlainJson(result),
          expiresAt: nowMs + benchmarkTtlMs,
        });
      }
      return result;
    } catch (err) {
      warnings.push(`SOL/USD benchmark unavailable: ${sanitizeErrorMessage(err, config.secrets)}`);
      return { points: [], source: config.sourceLabel, warnings };
    }
  })();

  if (!bypassCache) {
    benchmarkInFlight.set(cacheKey, run);
  }
  try {
    return clonePlainJson(await run);
  } finally {
    if (!bypassCache) {
      benchmarkInFlight.delete(cacheKey);
    }
  }
}

export async function lookupPoolForAssets(assets, env, options = {}) {
  if (!Array.isArray(assets) || assets.length !== 2) {
    throw new Error(`Invalid spot assets pair: ${JSON.stringify(assets)}`);
  }
  const baseId = String(assets[0]).toLowerCase();
  const quoteId = String(assets[1]).toLowerCase();
  if (quoteId !== "spl:usdc" && quoteId !== "fiat:usd") {
    throw new Error(`Unsupported quote asset "${assets[1]}"; expected "spl:usdc".`);
  }

  const registry = await readPoolRegistry(env?.store);
  const direct = registry.get(baseId);
  if (direct) return direct;

  const symbolGuess = baseId.replace(/^spl:/, "");
  if (symbolGuess) {
    const resolved = await resolvePoolTool({ query: symbolGuess }, env, options);
    const refreshed = await readPoolRegistry(env?.store);
    const found = refreshed.get(resolved.asset_id);
    if (found) return found;
    return {
      asset_id: resolved.asset_id,
      symbol: resolved.symbol,
      name: resolved.symbol,
      display: resolved.display,
      pool_address: resolved.pool_address,
      dex: resolved.dex,
      price_usd: resolved.price_usd,
      tiny_price: resolved.price_usd > 0 && resolved.price_usd < 0.01,
    };
  }

  throw new Error(`No Solana pool registered for ${JSON.stringify(assets)}.`);
}
