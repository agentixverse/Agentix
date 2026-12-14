import { thread, publish, Says, barItem, keep, keptBars, marketRooms } from "agentix:thread";
/**
 * Paper Network: one paper account with made-up prices, for working offline and for tests. The thread serves
 * the prices; on its orbs the kit's paper venue, in this same sandbox, keeps the account and fills orders over
 * them (docs/reference/threads/paper-venue.mdx). Written against `agentix:thread` (build plan 6.2c): it serves `instruments`, `quote` and `bars`, and
 * publishes its bar and quote rooms on the clock, for the rooms somebody joined.
 */

const BASE_PRICES = { ETH: 4200, USDC: 1, WBTC: 98000, SOL: 210 };

// ── Coherent hierarchical OHLCV tape ──────────────────────────────────────────
//
// Single canonical 1m generator with exact bottom-up OHLCV aggregation across
// every supported interval (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`, `1w`) and
// `quote(assets, at)`.
//
// Design:
//   1. Every 4h boundary (240 minutes) has an O(1) deterministic log-price knot
//      from a bounded multi-octave regime function (trends, pullbacks, volatility
//      clusters — never a pure sine wave, and strictly bounded around BASE_PRICES).
//   2. Inside each 4h block (240 × 1m bars), a deterministic Brownian bridge
//      connects knot[k] to knot[k+1] so 1m bars are continuous across every block
//      boundary and realistic at intraday scales.
//   3. Every higher timeframe (`5m`..`1w`) is the EXACT OHLCV rollup of its
//      constituent `1m` bars (open = first open, high = max high, low = min low,
//      close = last close, volume = exact cent-sum of constituent volumes).
//   4. `quote(assets, at)` interpolates deterministically within the `1m` bar
//      containing `at`, clamped inside `[low, high]`, so stops judged on `1m`
//      bars and fills judged on `quote` always agree.
//
// `simulated: true` is on responses so consumers never present these as real history.

const MINUTE_MS = 60_000;
const BLOCK_MINUTES = 240; // 4h canonical block
const BLOCK_MS = BLOCK_MINUTES * MINUTE_MS;

const INTERVAL_MINUTES = {
  "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080,
};

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function hashStr(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hash32(seed, index) {
  // Split index into low/high 32-bit words so large timestamps never collide.
  const lo = index | 0;
  const hi = Math.floor(index / 4294967296) | 0;
  let h = (seed ^ Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function unitHash(seed, idx) {
  return (hash32(seed, idx) / 0xffffffff) * 2 - 1;
}

function smoothNoise(seed, x, period) {
  const pos = x / period;
  const i0 = Math.floor(pos);
  const f = pos - i0;
  const u = f * f * (3 - 2 * f);
  const v0 = unitHash(seed, i0);
  const v1 = unitHash(seed, i0 + 1);
  return v0 + (v1 - v0) * u;
}

/** O(1) deterministic log-price offset at 4h knot `k`, strictly bounded around 0. */
function knotLogPrice(pairSeed, k) {
  const raw =
    smoothNoise(pairSeed ^ 0x11111111, k, 540) * 0.24 + // ~90d macro regime
    smoothNoise(pairSeed ^ 0x22222222, k, 126) * 0.16 + // ~21d swing regime
    smoothNoise(pairSeed ^ 0x33333333, k, 30) * 0.10 +  // ~5d trend leg
    smoothNoise(pairSeed ^ 0x44444444, k, 6) * 0.055 +  // ~1d pullback/impulse
    unitHash(pairSeed ^ 0x55555555, k) * 0.025;         // 4h local move
  return 0.34 * Math.tanh(raw / 0.34);
}

/** Per-4h-block volatility regime (per-1m-bar log-return std dev). */
function blockSigma(pairSeed, k) {
  const cluster = smoothNoise(pairSeed ^ 0x66666666, k, 18); // ~3d vol clustering
  return 0.0014 + (cluster + 1) * 0.0008; // [0.0014, 0.0030]
}

function canonicalAsset(symbol) {
  return symbol === "USD" ? "USDC" : symbol;
}

function pairInfo(base, quote) {
  const b = canonicalAsset(base);
  const q = canonicalAsset(quote);
  const basePrice = BASE_PRICES[b] ?? 100;
  const quotePrice = BASE_PRICES[q] ?? 1;
  return {
    b,
    q,
    flat: b === q,
    startPrice: basePrice / quotePrice,
    seed: hashStr(`${b}/${q}/v2-1m`),
  };
}

// Bounded in-memory caches for 4h block summaries and recent full 1m blocks.
const summaryCache = new Map();
const MAX_SUMMARY_CACHE = 24_000;
const fullBlockCache = new Map();
const MAX_FULL_BLOCK_CACHE = 32;
const sharedWalk = new Float64Array(BLOCK_MINUTES + 1);

function cacheSet(map, max, key, value) {
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Generate all 240 canonical 1m bars for 4h block `k` as parallel typed arrays,
 * plus the exact 4h block summary.
 *
 * Returns `{ opens, highs, lows, closes, volCents, summary }` when `needArrays` is true,
 * or `{ open, high, low, close, volCents }` summary when `needArrays` is false.
 */
function generateBlock4h(info, k, needArrays) {
  const cacheKey = `${info.seed}:${k}`;
  if (!needArrays) {
    const cachedSummary = summaryCache.get(cacheKey);
    if (cachedSummary) return cachedSummary;
  } else {
    const cachedFull = fullBlockCache.get(cacheKey);
    if (cachedFull) return cachedFull;
  }

  if (info.flat) {
    const summary = {
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volCents: BLOCK_MINUTES * 100_000,
    };
    if (!needArrays) {
      cacheSet(summaryCache, MAX_SUMMARY_CACHE, cacheKey, summary);
      return summary;
    }
    const opens = new Float64Array(BLOCK_MINUTES).fill(1);
    const highs = new Float64Array(BLOCK_MINUTES).fill(1);
    const lows = new Float64Array(BLOCK_MINUTES).fill(1);
    const closes = new Float64Array(BLOCK_MINUTES).fill(1);
    const volCents = new Float64Array(BLOCK_MINUTES).fill(100_000);
    const full = { opens, highs, lows, closes, volCents, summary };
    cacheSet(fullBlockCache, MAX_FULL_BLOCK_CACHE, cacheKey, full);
    cacheSet(summaryCache, MAX_SUMMARY_CACHE, cacheKey, summary);
    return full;
  }

  const logOpen = knotLogPrice(info.seed, k);
  const logClose = knotLogPrice(info.seed, k + 1);
  const sigma = blockSigma(info.seed, k);
  const baseVolCents = Math.exp(8.4 + smoothNoise(info.seed ^ 0x77777777, k, 12) * 0.5) * 100;
  const INV_U32 = 1 / 0xffffffff;

  // Deterministic inlined xorshift32 PRNG seeded uniquely for (pair, 4h block).
  let s = hash32(info.seed ^ 0x9e3779b9, k) || 1;

  // Pass 1: cumulative random walk W[0..240] for the Brownian bridge (unit-variance Irwin-Hall).
  sharedWalk[0] = 0;
  let wAcc = 0;
  for (let i = 0; i < BLOCK_MINUTES; i++) {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const u1 = s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const u2 = s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const u3 = s * INV_U32;
    wAcc += (u1 + u2 + u3 - 1.5) * 2 * sigma;
    sharedWalk[i + 1] = wAcc;
  }
  const driftSlope = (logClose - logOpen - wAcc) / BLOCK_MINUTES;

  const opens = needArrays ? new Float64Array(BLOCK_MINUTES) : null;
  const highs = needArrays ? new Float64Array(BLOCK_MINUTES) : null;
  const lows = needArrays ? new Float64Array(BLOCK_MINUTES) : null;
  const closes = needArrays ? new Float64Array(BLOCK_MINUTES) : null;
  const volCents = needArrays ? new Float64Array(BLOCK_MINUTES) : null;

  const startPrice = info.startPrice;
  const wickScale = sigma * 0.85;
  let prevPrice = round6(startPrice * Math.exp(logOpen));
  const bOpen = prevPrice;
  let bHigh = -Infinity;
  let bLow = Infinity;
  let bClose = prevPrice;
  let bVolCents = 0;

  for (let i = 0; i < BLOCK_MINUTES; i++) {
    const logNext = i === BLOCK_MINUTES - 1
      ? logClose
      : logOpen + driftSlope * (i + 1) + sharedWalk[i + 1];
    const open = prevPrice;
    const close = round6(startPrice * Math.exp(logNext));
    prevPrice = close;

    // Inlined Irwin-Hall draws for upWick, downWick, and volume noise
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    let a = s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    a += s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const nUp = Math.abs((a + s * INV_U32 - 1.5) * 2);

    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    let b = s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    b += s * INV_U32;
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const nDn = Math.abs((b + s * INV_U32 - 1.5) * 2);

    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    const nVol = (s * INV_U32 - 0.5) * 0.7;

    const hiRef = open >= close ? open : close;
    const loRef = open <= close ? open : close;
    const high = round6(hiRef * (1 + nUp * wickScale + 0.0004));
    const low = round6(loRef * (1 - nDn * wickScale - 0.0004));

    const moveNorm = Math.abs(close - open) / (open * sigma + 1e-12);
    const volMult = Math.max(0.35, 1 + (moveNorm > 3 ? 3 : moveNorm) * 0.35 + nVol);
    const vCents = Math.max(100, Math.round(baseVolCents * volMult));

    if (needArrays) {
      opens[i] = open;
      highs[i] = high;
      lows[i] = low;
      closes[i] = close;
      volCents[i] = vCents;
    }

    if (high > bHigh) bHigh = high;
    if (low < bLow) bLow = low;
    bClose = close;
    bVolCents += vCents;
  }

  const summary = {
    open: bOpen,
    high: bHigh,
    low: bLow,
    close: bClose,
    volCents: bVolCents,
  };
  cacheSet(summaryCache, MAX_SUMMARY_CACHE, cacheKey, summary);

  if (!needArrays) return summary;

  const full = { opens, highs, lows, closes, volCents, summary };
  cacheSet(fullBlockCache, MAX_FULL_BLOCK_CACHE, cacheKey, full);
  return full;
}

/** Build exact OHLCV bars for any supported interval in `[from, to)` from the canonical 1m tape. */
function buildCoherentBars(base, quote, interval, from, to) {
  const stepMin = INTERVAL_MINUTES[interval];
  const stepMs = stepMin * MINUTE_MS;
  const info = pairInfo(base, quote);
  const out = [];

  const firstT = Math.ceil(from / stepMs) * stepMs;
  if (firstT >= to) return out;

  if (stepMin < BLOCK_MINUTES) {
    // Sub-4h intervals (`1m`, `5m`, `15m`, `1h`): each bar lies wholly inside one 4h block.
    let cachedK = Number.NaN;
    let block = null;

    for (let t = firstT; t < to; t += stepMs) {
      const mStart = Math.floor(t / MINUTE_MS);
      const k = Math.floor(mStart / BLOCK_MINUTES);
      if (k !== cachedK) {
        block = generateBlock4h(info, k, true);
        cachedK = k;
      }
      const off = mStart - k * BLOCK_MINUTES;
      if (stepMin === 1) {
        out.push([
          t,
          block.opens[off],
          block.highs[off],
          block.lows[off],
          block.closes[off],
          block.volCents[off] / 100,
        ]);
      } else {
        const open = block.opens[off];
        let high = block.highs[off];
        let low = block.lows[off];
        let volCents = block.volCents[off];
        for (let j = 1; j < stepMin; j++) {
          const idx = off + j;
          if (block.highs[idx] > high) high = block.highs[idx];
          if (block.lows[idx] < low) low = block.lows[idx];
          volCents += block.volCents[idx];
        }
        const close = block.closes[off + stepMin - 1];
        out.push([t, open, high, low, close, volCents / 100]);
      }
    }
    return out;
  }

  // `4h`, `1d`, `1w`: exact rollup of integer multiples of 4h blocks.
  const blocksPerBar = stepMin / BLOCK_MINUTES;
  for (let t = firstT; t < to; t += stepMs) {
    const kStart = Math.floor(t / BLOCK_MS);
    const first = generateBlock4h(info, kStart, false);
    if (blocksPerBar === 1) {
      out.push([t, first.open, first.high, first.low, first.close, first.volCents / 100]);
    } else {
      const open = first.open;
      let high = first.high;
      let low = first.low;
      let close = first.close;
      let volCents = first.volCents;
      for (let b = 1; b < blocksPerBar; b++) {
        const s = generateBlock4h(info, kStart + b, false);
        if (s.high > high) high = s.high;
        if (s.low < low) low = s.low;
        close = s.close;
        volCents += s.volCents;
      }
      out.push([t, open, high, low, close, volCents / 100]);
    }
  }
  return out;
}

/** Deterministic price at exact timestamp `at`, guaranteed inside `[low, high]` of its 1m bar. */
function coherentPriceAt(base, quote, at) {
  const info = pairInfo(base, quote);
  if (info.flat) return 1;
  const mIdx = Math.floor(at / MINUTE_MS);
  const k = Math.floor(mIdx / BLOCK_MINUTES);
  const off = mIdx - k * BLOCK_MINUTES;
  const block = generateBlock4h(info, k, true);
  const open = block.opens[off];
  const high = block.highs[off];
  const low = block.lows[off];
  const close = block.closes[off];
  const frac = (at - mIdx * MINUTE_MS) / MINUTE_MS;
  const interp = open + (close - open) * frac;
  const clamped = Math.min(high, Math.max(low, interp));
  return round6(clamped);
}

// Everything against the paper dollar. A paper venue takes any size, so its steps are the finest there are.
const INSTRUMENTS = Object.keys(BASE_PRICES)
  .filter((symbol) => symbol !== "USDC")
  .map((symbol) => ({
    assets: [`paper:${symbol.toLowerCase()}`, "paper:usdc"],
    display: `${symbol}/USDC`,
    kind: "spot",
    base: `paper:${symbol.toLowerCase()}`,
    quote: "paper:usdc", quote_decimals: 6,
    settle: "paper:usdc",
    price_asset: "paper:usdc",
    qty_asset: `paper:${symbol.toLowerCase()}`, qty_decimals: 18,
    contract_size: "1",
    contract_asset: `paper:${symbol.toLowerCase()}`,
    lot_step: "0.000000000000000001",
    min_qty: "0.000000000000000001",
    tick_size: "0.000001",
  }));

// The asset catalog (Decision 73): every coin named above, venue-custody, so no network and no logo.
// Decimals match the instruments: bases are written in 18, the paper dollar in 6.
const ASSET_NAMES = { ETH: "Ethereum", SOL: "Solana", USDC: "USD Coin", WBTC: "Wrapped Bitcoin" };
const ASSETS = Object.keys(BASE_PRICES).map((symbol) => ({
  asset: `paper:${symbol.toLowerCase()}`,
  network: null,
  symbol,
  name: ASSET_NAMES[symbol] ?? symbol,
  decimals: symbol === "USDC" ? 6 : 18,
  logo: null,
}));

const byAsset = (a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0);

/** One page of the catalog: network, exact assets, query, then after/limit. Venue-custody: any network is none. */
function assetsPage({ network, assets, query, after, limit } = {}) {
  const as_of = Date.now();
  if (network != null && String(network) !== "") return { items: [], next: null, as_of };
  let items = [...ASSETS].sort(byAsset);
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

/** One instrument for a 2-part asset list, or null when this thread has no such list. */
function instrumentOfAssets(assets) {
  if (!Array.isArray(assets) || assets.length !== 2) return null;
  const [a, b] = assets.map(String);
  return INSTRUMENTS.find((i) => i.assets[0] === a && i.assets[1] === b) ?? null;
}

// One asset in an address: a symbol, or an asset by its full name. The paper dollar and USD are worth
// a dollar, and everything else follows the canonical coherent tape.
function paperSymbol(raw) {
  const name = decodeURIComponent(raw);
  if (name === "fiat:usd") return "USD";
  if (name.includes(":") && !name.startsWith("paper:")) return null;
  const symbol = name.replace("paper:", "").toUpperCase();
  return symbol === "USD" || symbol in BASE_PRICES ? symbol : null;
}

// One number, so bid = ask. A paper venue has no book.
function quoteOf(assets, atAsked) {
  const [base, quote] = [paperSymbol(String(assets[0])), paperSymbol(String(assets[1]))];
  if (!base || !quote || assets.length !== 2) throw new Says(`No quote for ${JSON.stringify(assets)}`, { kind: "refused" });
  const at = atAsked ?? Date.now();
  const price = coherentPriceAt(base, quote, at).toFixed(12);
  return { bid: price, bid_size: null, ask: price, ask_size: null, as_of: at, simulated: true };
}

function quotesOf(input) {
  const lists = Array.isArray(input?.lists) ? input.lists : [];
  const at = input?.at;
  const items = [];
  for (const assets of lists) {
    try {
      items.push({ assets, quote: quoteOf(assets, at) });
    } catch (error) {
      items.push({ assets, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { items };
}

/** The tape between from and to, as items, before the store: canonical 1m rolled up to any interval. */
function tape(assets, interval, from, to) {
  if (!(interval in INTERVAL_MINUTES)) throw new Says(`this tape has no ${interval} bars`, { kind: "refused" });
  const stepMs = INTERVAL_MINUTES[interval] * MINUTE_MS;
  const count = Math.ceil((to - from) / stepMs);
  if (count > 500_000) throw new Says("that range is too far from the start of this tape", { kind: "refused" });
  // An asset's own name reads as its symbol, so a price source's history in USD is the same tape.
  const word = (a) => paperSymbol(String(a)) ?? String(a).toUpperCase();
  const [base, quote] = [word(assets[0]), word(assets[1])];
  const rows = count <= 0 ? [] : buildCoherentBars(base, quote, interval, from, to);
  return rows.map(([t, open, high, low, close, volume]) => barItem(t, stepMs, { open, high, low, close, volume }));
}

async function bars({ assets, interval, from, to }, env) {
  if (!(to > from)) throw new Says("from and to are required, in epoch ms, with to after from", { kind: "refused" });
  // The tape is the venue here: what it fills in isn't worth keeping, only what was published is.
  return keptBars(env.store, { source: "paper-net", assets, interval, from, to }, async (lo, hi) => tape(assets, interval, lo, hi), { keepFetched: false });
}

const market = marketRooms({
  name: "paper-net",
  bars: async (want, env) => {
    const items = await bars(want, env);
    await keep(env.store, { source: "paper-net", ...want }, items);
    return items;
  },
  quote: async ({ assets }) => quoteOf(assets),
  quoteClock: "5s",
});

export default thread({
  serves: {
    assets: (input) => assetsPage(input),
    instruments: (input) => (input && Array.isArray(input.assets) ? instrumentOfAssets(input.assets) : INSTRUMENTS),
    quote: ({ assets, at }) => quoteOf(assets, at),
    quotes: (input) => quotesOf(input),
    bars: async (input, env) => ({ items: (await bars(input, env)).map(({ time, visible_at, body }) => ({ time, ...(visible_at !== undefined ? { visible_at } : {}), body })).reverse(), simulated: true }),
  },
  onRooms: (rooms, env) => market.onRooms(rooms, env, publish),
  on: (room, body, env) => market.on(room, body, env, publish),
});
