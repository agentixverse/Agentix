/**
 * Chain Prices data thread: USD quotes for chain assets.
 * Canonical majors come from Kraken's top-of-book (sub-second);
 * everything else falls back to DefiLlama's keyless coins API.
 * Pure JS, zero external deps. Data thread: moves no money.
 */
import { thread, Says } from "agentix:thread";

const API = "https://coins.llama.fi/prices/current";
const KRAKEN_API = "https://api.kraken.com/0/public/Ticker";

// Curated canonical asset -> Kraken USD pair. NEVER match by raw symbol:
// only these exact (checksummed) chain assets are trusted.
const KRAKEN_MAP = {
  "native:eip155:1": "ETHUSD",
  "native:eip155:10": "ETHUSD",
  "native:eip155:130": "ETHUSD",
  "native:eip155:8453": "ETHUSD",
  "native:eip155:42161": "ETHUSD",
  "erc20:eip155:8453:0x4200000000000000000000000000000000000006": "ETHUSD",
  "erc20:eip155:42161:0x82af49447d8a07e3bd95bd0d56f35241523fbab1": "ETHUSD",
  "erc20:eip155:1:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "ETHUSD",
  "erc20:eip155:10:0x4200000000000000000000000000000000000006": "ETHUSD",
  "erc20:eip155:130:0x4200000000000000000000000000000000000006": "ETHUSD",
  "erc20:eip155:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDCUSD",
  "erc20:eip155:42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831": "USDCUSD",
  "erc20:eip155:1:0xa0b86991c6218b36c1d19d4a2e9eb0c3606eb48": "USDCUSD",
  "erc20:eip155:10:0x0b2c639c533813f4aa9d7837caf62653d097f85": "USDCUSD",
  "spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USDCUSD",
  "erc20:eip155:42161:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9": "USDTUSD",
  "erc20:eip155:1:0xdac17f958d2ee523a2206206994597c13d831ec7": "USDTUSD",
  "erc20:eip155:10:0x94b008aa00579c1307b0ef2c499ad98a8ce58e58": "USDTUSD",
  "erc20:eip155:8453:0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": "XBTUSD",
  "erc20:eip155:42161:0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f": "XBTUSD",
  "erc20:eip155:1:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": "XBTUSD",
  "erc20:eip155:42161:0x912ce59144191c1204e64559fe8253a0e49e6548": "ARBUSD",
  "native:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "SOLUSD",
};

// Kraken answers some pairs under canonical exchange names.
const KRAKEN_ALIAS = { ETHUSD: "XETHZUSD", XBTUSD: "XXBTZUSD", USDTUSD: "USDTZUSD" };

/** Curated Kraken pair for a chain asset, or null. EVM ids match case-insensitively; Solana ids are case-sensitive. */
export function krakenPairFor(asset) {
  const s = String(asset ?? "");
  const norm = /^erc20:|^native:eip155:/.test(s) ? s.toLowerCase() : s;
  return KRAKEN_MAP[norm] ?? null;
}
const ZERO = "0x0000000000000000000000000000000000000000";

// CAIP-2 network -> DefiLlama chain prefix.
const PREFIX = {
  "eip155:1": "ethereum",
  "eip155:10": "optimism",
  "eip155:130": "unichain",
  "eip155:177": "hsk",
  "eip155:8453": "base",
  "eip155:42161": "arbitrum",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "solana",
};

// Canonical WETH9 per chain (checksummed; compared case-insensitively).
const WETH9 = {
  "eip155:1": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  "eip155:10": "0x4200000000000000000000000000000000000006",
  "eip155:130": "0x4200000000000000000000000000000000000006",
  "eip155:8453": "0x4200000000000000000000000000000000000006",
  "eip155:42161": "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
};

/** Asset id -> { key, weth?: { network, nativeKey } } or null if unsupported. */
export function llamaKey(asset) {
  const s = String(asset ?? "");
  let m = s.match(/^native:(eip155:\d+)$/);
  if (m) {
    const p = PREFIX[m[1]];
    return p ? { key: `${p}:${ZERO}` } : null;
  }
  m = s.match(/^erc20:(eip155:\d+):(0x[0-9a-fA-F]{40})$/);
  if (m) {
    const p = PREFIX[m[1]];
    if (!p) return null;
    const addr = m[2];
    const weth = WETH9[m[1]];
    if (weth && addr.toLowerCase() === weth.toLowerCase()) {
      return { key: `${p}:${addr.toLowerCase()}`, weth: { network: m[1], nativeKey: `${p}:${ZERO}` } };
    }
    return { key: `${p}:${addr.toLowerCase()}` };
  }
  if (s === "native:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp") {
    return { key: "coingecko:solana" };
  }
  m = s.match(/^spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:(.+)$/);
  if (m) return { key: `solana:${m[1]}` };
  return null;
}

/** Decimal string with no scientific notation. */
export function toDecimalString(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  let s = String(n);
  if (!/[eE]/.test(s)) return s;
  s = n.toFixed(12);
  s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" || s === "" ? "0" : s;
}

function validEntry(e) {
  if (!e) return null;
  const price = Number(e.price);
  const conf = Number(e.confidence);
  const ts = Number(e.timestamp);
  if (!Number.isFinite(price) || price <= 0) return "invalid price";
  if (!Number.isFinite(conf) || conf < 0.8) return "low confidence";
  if (!Number.isFinite(ts) || ts <= 0) return "invalid timestamp";
  return null;
}

/** Pick the effective entry for one requested key, applying the WETH freshness fix. */
export function pickEntry(coins, mapped, nowSec) {
  const own = coins[mapped.key];
  const ownErr = validEntry(own);
  if (!mapped.weth) {
    if (ownErr) return { error: ownErr === "low confidence" ? "low confidence" : "no quote available" };
    return { entry: own };
  }
  const nat = coins[mapped.weth.nativeKey];
  const natErr = validEntry(nat);
  if (ownErr) {
    // WETH unusable: fall back to native ETH if it is usable.
    if (!natErr) return { entry: nat };
    return { error: "no quote available" };
  }
  if (!natErr) {
    const wethAge = nowSec - Number(own.timestamp);
    const natAge = nowSec - Number(nat.timestamp);
    const within2 = Math.abs(Number(nat.price) - Number(own.price)) / Number(own.price) <= 0.02;
    if (wethAge > 45 && natAge < wethAge && within2) return { entry: nat };
  }
  return { entry: own };
}

async function fetchCoins(keys) {
  const unique = [...new Set(keys)];
  if (!unique.length) return {};
  let res;
  try {
    res = await fetch(`${API}/${unique.join(",")}`);
  } catch (e) {
    throw new Says(`DefiLlama can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
  if (!res.ok) {
    throw new Says(`DefiLlama said ${res.status}`, { kind: "venue_down" });
  }
  const parsed = await res.json().catch(() => null);
  return parsed?.coins ?? {};
}

function checkPair(assets) {
  if (!Array.isArray(assets) || assets.length !== 2) {
    throw new Says(`expected [asset, "fiat:usd"], got ${JSON.stringify(assets)}`, { kind: "refused" });
  }
  const [base, quoted] = assets;
  if (quoted !== "fiat:usd") {
    throw new Says(`only fiat:usd quotes are supported, got ${String(quoted)}`, { kind: "refused" });
  }
  return base;
}

/** Trim a Kraken price string to a plain decimal ("1400.95000" -> "1400.95"). */
export function trimDecimal(s) {
  const str = String(s ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(str)) return null;
  if (!str.includes(".")) return str;
  const t = str.replace(/0+$/, "").replace(/\.$/, "");
  return t === "" ? "0" : t;
}

/** One Kraken batch call. Map<pair, quote> or null on any failure (caller falls back). */
async function fetchKraken(pairs) {
  const wanted = [...new Set(pairs.map((p) => KRAKEN_MAP[p.norm]))];
  if (!wanted.length) return new Map();
  let parsed;
  try {
    const res = await fetch(`${KRAKEN_API}?pair=${wanted.join(",")}`);
    if (!res.ok) return null;
    parsed = await res.json().catch(() => null);
  } catch {
    return null;
  }
  if (!parsed || (Array.isArray(parsed.error) && parsed.error.length)) return null;
  const result = parsed.result ?? {};
  const now = Date.now();
  const out = new Map();
  for (const pair of wanted) {
    const entry = result[KRAKEN_ALIAS[pair] ?? pair] ?? result[pair];
    const bid = entry ? trimDecimal(entry.b?.[0]) : null;
    const ask = entry ? trimDecimal(entry.a?.[0]) : null;
    if (!bid || !ask) continue;
    if (Number(bid) > Number(ask)) continue;
    out.set(pair, { bid, ask, bid_size: null, ask_size: null, as_of: now, closed: false });
  }
  return out;
}

async function fetchLlama(pairs) {
  const keys = [];
  for (const p of pairs) {
    if (!p.mapped) continue;
    keys.push(p.mapped.key);
    if (p.mapped.weth) keys.push(p.mapped.weth.nativeKey);
  }
  const coins = await fetchCoins(keys);
  const nowSec = Date.now() / 1000;
  const out = new Map();
  for (const p of pairs) {
    if (!p.mapped) {
      out.set(p.assets, { error: `unsupported asset: ${String(p.base)}` });
      continue;
    }
    const r = pickEntry(coins, p.mapped, nowSec);
    if (r.error) {
      out.set(p.assets, { error: r.error === "low confidence" ? `low confidence for ${String(p.base)}` : `no quote available for ${String(p.base)}` });
      continue;
    }
    const price = toDecimalString(Number(r.entry.price));
    if (price === null) {
      out.set(p.assets, { error: `invalid price for ${String(p.base)}` });
      continue;
    }
    out.set(p.assets, {
      quote: { bid: price, ask: price, bid_size: null, ask_size: null, as_of: Number(r.entry.timestamp) * 1000, closed: false },
    });
  }
  return out;
}

async function fetchAll(pairs) {
  // pairs: [{ assets, base, mapped|null, norm }] — Kraken majors first, Llama for the rest/fallback.
  const out = new Map();
  for (const p of pairs) p.norm = /^erc20:|^native:eip155:/.test(String(p.base ?? "")) ? String(p.base).toLowerCase() : String(p.base ?? "");
  const krakenPairs = pairs.filter((p) => KRAKEN_MAP[p.norm]);
  const llamaPairs = pairs.filter((p) => !KRAKEN_MAP[p.norm]);
  let kraken = new Map();
  if (krakenPairs.length) {
    const fetched = await fetchKraken(krakenPairs);
    if (fetched) {
      for (const p of krakenPairs) {
        const q = fetched.get(KRAKEN_MAP[p.norm]);
        if (q) out.set(p.assets, { quote: q });
        else llamaPairs.push(p);
      }
    } else {
      llamaPairs.push(...krakenPairs);
    }
  }
  if (llamaPairs.length) {
    const fromLlama = await fetchLlama(llamaPairs);
    for (const [k, v] of fromLlama) out.set(k, v);
  }
  return out;
}

async function quote({ assets } = {}) {
  const base = checkPair(assets);
  const mapped = llamaKey(base);
  const results = await fetchAll([{ assets, base, mapped }]);
  const r = results.get(assets);
  if (r.error) throw new Says(r.error, { kind: "refused" });
  return r.quote;
}

async function quotes({ lists } = {}) {
  const input = Array.isArray(lists) ? lists : [];
  const pairs = input.map((assets) => {
    try {
      const base = checkPair(assets);
      return { assets, base, mapped: llamaKey(base) };
    } catch (e) {
      return { assets, base: Array.isArray(assets) ? assets[0] : undefined, mapped: null, preError: e instanceof Error ? e.message : String(e) };
    }
  });
  const okPairs = pairs.filter((p) => !p.preError);
  const results = okPairs.length ? await fetchAll(okPairs) : new Map();
  const items = pairs.map((p) => {
    if (p.preError) return { assets: p.assets, error: p.preError };
    const r = results.get(p.assets);
    return r?.quote ? { assets: p.assets, quote: r.quote } : { assets: p.assets, error: r?.error ?? "no quote available" };
  });
  return { items };
}

export default thread({
  serves: {
    quote: (input) => quote(input ?? {}),
    quotes: (input) => quotes(input ?? {}),
  },
});
