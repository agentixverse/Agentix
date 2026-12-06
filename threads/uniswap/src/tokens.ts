import { getAddress } from "viem";
import { CHAINS, chainByChainId, type SupportedChain } from "./chains";

export interface AssetItem {
  asset: string;
  network: SupportedChain;
  symbol: string;
  name: string;
  decimals: number;
  logo: string | null;
}

export interface AssetCatalog {
  as_of: number;
  items: AssetItem[];
}

const CATALOG_STORE_KEY = "assets:uniswap:v1";
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const UNISWAP_TOKEN_LIST_URL = "https://tokens.uniswap.org";

export const CORE_ASSETS: readonly AssetItem[] = [
  // Base (eip155:8453)
  { asset: "native:eip155:8453", network: "eip155:8453", symbol: "ETH", name: "Ether", decimals: 18, logo: null },
  { asset: `erc20:eip155:8453:${CHAINS["eip155:8453"].weth9}`, network: "eip155:8453", symbol: "WETH", name: "Wrapped Ether", decimals: 18, logo: null },
  { asset: `erc20:eip155:8453:${CHAINS["eip155:8453"].usdc}`, network: "eip155:8453", symbol: "USDC", name: "USD Coin", decimals: 6, logo: null },
  { asset: "erc20:eip155:8453:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", network: "eip155:8453", symbol: "cbBTC", name: "Coinbase Wrapped BTC", decimals: 8, logo: null },
  // Arbitrum One (eip155:42161)
  { asset: "native:eip155:42161", network: "eip155:42161", symbol: "ETH", name: "Ether", decimals: 18, logo: null },
  { asset: `erc20:eip155:42161:${CHAINS["eip155:42161"].weth9}`, network: "eip155:42161", symbol: "WETH", name: "Wrapped Ether", decimals: 18, logo: null },
  { asset: `erc20:eip155:42161:${CHAINS["eip155:42161"].usdc}`, network: "eip155:42161", symbol: "USDC", name: "USD Coin", decimals: 6, logo: null },
  { asset: "erc20:eip155:42161:0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", network: "eip155:42161", symbol: "WBTC", name: "Wrapped BTC", decimals: 8, logo: null },
  { asset: "erc20:eip155:42161:0x912CE59144191C1204E64559FE8253a0e49E6548", network: "eip155:42161", symbol: "ARB", name: "Arbitrum", decimals: 18, logo: null },
  { asset: "erc20:eip155:42161:0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", network: "eip155:42161", symbol: "USDT", name: "Tether USD", decimals: 6, logo: null },
];

function sanitizeLogo(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  const trimmed = uri.trim();
  return /^https:\/\/\S+$/.test(trimmed) ? trimmed : null;
}

interface RawTokenList {
  tokens?: Array<{
    chainId?: number;
    address?: string;
    symbol?: string;
    name?: string;
    decimals?: number;
    logoURI?: string;
  }>;
}

async function fetchUniswapTokens(fetchImpl: typeof fetch = fetch): Promise<AssetItem[]> {
  const res = await fetchImpl(UNISWAP_TOKEN_LIST_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(4_000),
  });
  if (!res.ok) throw new Error(`tokens.uniswap.org HTTP ${res.status}`);
  const data = (await res.json()) as RawTokenList;
  const byId = new Map<string, AssetItem>();

  for (const core of CORE_ASSETS) {
    byId.set(core.asset, core);
  }

  for (const t of data.tokens ?? []) {
    if (typeof t.chainId !== "number" || typeof t.address !== "string") continue;
    const cfg = chainByChainId(t.chainId);
    if (!cfg) continue;
    let checksummed: string;
    try {
      checksummed = getAddress(t.address);
    } catch {
      continue;
    }
    const decimals = typeof t.decimals === "number" && Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36 ? t.decimals : 18;
    const symbol = typeof t.symbol === "string" && t.symbol.trim() ? t.symbol.trim() : checksummed.slice(0, 8);
    const name = typeof t.name === "string" && t.name.trim() ? t.name.trim() : symbol;
    const asset = `erc20:${cfg.caip2}:${checksummed}`;
    const logo = sanitizeLogo(t.logoURI);
    byId.set(asset, {
      asset,
      network: cfg.caip2,
      symbol,
      name,
      decimals,
      logo,
    });
  }

  return [...byId.values()].sort((a, b) => a.asset.localeCompare(b.asset));
}

export interface StoreLike {
  read?: (key: string) => Promise<{ value: string | null; version: number } | null>;
  put?: (key: string, value: string, version: number) => Promise<unknown>;
}

export async function storeReadJson<T>(store: StoreLike | undefined, key: string): Promise<{ data: T | null; version: number }> {
  if (!store || typeof store.read !== "function") return { data: null, version: 0 };
  try {
    const res = await store.read(key);
    if (!res || res.value === null || res.value === undefined) {
      return { data: null, version: typeof res?.version === "number" ? res.version : 0 };
    }
    return { data: JSON.parse(res.value) as T, version: res.version };
  } catch {
    return { data: null, version: 0 };
  }
}

export async function storePutJson(store: StoreLike | undefined, key: string, value: unknown): Promise<void> {
  if (!store || typeof store.read !== "function" || typeof store.put !== "function") return;
  const serialized = JSON.stringify(value);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const cur = await store.read(key);
      const version = typeof cur?.version === "number" ? cur.version : 0;
      await store.put(key, serialized, version);
      return;
    } catch {
      // retry on CAS conflict, best-effort
    }
  }
}

export async function loadAssetCatalog(env: { store?: StoreLike } | undefined, now = Date.now()): Promise<AssetCatalog> {
  const { data: cached } = await storeReadJson<AssetCatalog>(env?.store, CATALOG_STORE_KEY);
  if (cached && Array.isArray(cached.items) && typeof cached.as_of === "number") {
    if (now - cached.as_of < CATALOG_TTL_MS && cached.items.length > 0) {
      return cached;
    }
  }

  try {
    const items = await fetchUniswapTokens();
    const fresh: AssetCatalog = { as_of: now, items };
    await storePutJson(env?.store, CATALOG_STORE_KEY, fresh);
    return fresh;
  } catch {
    if (cached && Array.isArray(cached.items) && cached.items.length > 0) return cached;
    return {
      as_of: now,
      items: [...CORE_ASSETS].sort((a, b) => a.asset.localeCompare(b.asset)),
    };
  }
}

const CORE_BY_LOWER = new Map<string, AssetItem>(
  CORE_ASSETS.map((item) => [item.asset.toLowerCase(), item]),
);

export async function queryAssets(
  input: { network?: string; assets?: string[]; query?: string; after?: string; limit?: number } | undefined,
  env: { store?: StoreLike } | undefined,
): Promise<{ items: AssetItem[]; next: string | null; as_of: number }> {
  const lim = Math.min(200, Math.max(1, Number(input?.limit) || 50));
  const start = Math.max(0, Number(input?.after) || 0);
  const net = input?.network ? String(input.network).trim() : null;
  const rawIds = Array.isArray(input?.assets) && input.assets.length > 0 ? input.assets.map((s) => String(s).trim()).filter(Boolean) : null;
  const idsLower = rawIds ? new Set(rawIds.map((s) => s.toLowerCase())) : null;
  const q = input?.query ? String(input.query).trim().toLowerCase() : null;

  // Fast path: exact `assets` lookups where every requested ID is already in CORE_ASSETS
  // answer immediately (<1ms) without waiting on the external Uniswap token list fetch.
  if (rawIds && !q && rawIds.every((id) => CORE_BY_LOWER.has(id.toLowerCase()))) {
    const coreFiltered = CORE_ASSETS.filter((a) => {
      if (net && a.network !== net) return false;
      if (idsLower && !idsLower.has(a.asset.toLowerCase())) return false;
      return true;
    });
    const items = coreFiltered.slice(start, start + lim);
    const next = start + lim < coreFiltered.length ? String(start + lim) : null;
    return { items, next, as_of: Date.now() };
  }

  const catalog = await loadAssetCatalog(env);
  const filtered = catalog.items.filter((a) => {
    if (net && a.network !== net) return false;
    if (idsLower && !idsLower.has(a.asset.toLowerCase())) return false;
    if (q && ![a.symbol, a.name, a.asset].some((f) => f.toLowerCase().includes(q))) return false;
    return true;
  });

  const items = filtered.slice(start, start + lim);
  const next = start + lim < filtered.length ? String(start + lim) : null;
  return { items, next, as_of: catalog.as_of };
}
