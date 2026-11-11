import { Says, assetsFrom, sameAssets, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
const SAYS = {"name": "paper-dex", "bars": true, "quotes": true};
/**
 * Paper DEX: made-up prices, for working offline and for tests. It serves market data only: the
 * paper venue fills orders over these prices (docs/reference/threads/paper-venue.mdx#simulated-threads).
 *
 */

const BASE_PRICES = { ETH: 4200, USDC: 1, WBTC: 98000, SOL: 210 };

/** Deterministic pseudo-price: base * (1 + 3% sine wave over ~1h period). */
function paperPrice(symbol, at = Date.now()) {
  const base = BASE_PRICES[symbol.toUpperCase()] ?? 100;
  const wave = Math.sin(at / 573_000) * 0.03;
  return +(base * (1 + wave)).toFixed(6);
}

// ── OHLC tape ────────────────────────────────────────────────────────────────
//
// Serves `market://{base}/{quote}/ohlc?bars=N&interval=X` per the Agentix Threads
// Specification: `{base, quote, interval, bars: [[ts, o, h, l, c, v], ...]}`.
//
// NOT the sine wave `paperPrice` uses. A pure sinusoid is degenerate as a tape — an
// EMA-cross probe fires at the same phase every cycle and posts a near-perfect hit rate
// that is an artefact of the generator, not a property of the probe. This is a seeded
// regime-switching random walk (the probe-harness idiom): synthetic, deterministic for a
// given pair+interval+bars, and shaped enough that crosses actually happen.
//
// `simulated: true` is on the response because a consumer must never present these bars
// as market history.

const TAPE_EPOCH = Date.UTC(2026, 0, 1);
const INTERVAL_MINUTES = {
  "1m": 1, "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080,
};

/** xorshift32 — a deterministic PRNG so a given seed always yields the same tape. */
function seededRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0xffffffff;
  };
}

function seedFor(base, quote, interval) {
  const text = `${base}/${quote}/${interval}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Box-Muller from two uniforms — normal draws without importing anything. */
function normal(rand) {
  const u = Math.max(rand(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

function buildOhlc(base, quote, interval, bars) {
  const stepMinutes = INTERVAL_MINUTES[interval] ?? 60;
  const rand = seededRandom(seedFor(base, quote, interval));

  // Base prices, NOT `paperPrice`: that one is modulated by `Date.now()`, so anchoring the
  // tape to it made the whole series drift between calls and two measurements of the same
  // probe were not comparable. Caught by a determinism check, which is why it is written
  // down here.
  const basePrice = BASE_PRICES[base] ?? 100;
  const quotePrice = BASE_PRICES[quote] ?? 1;
  const startPrice = basePrice / quotePrice;

  // Anchored to a fixed epoch, not to now(): a tape that slides with the wall clock makes
  // two measurements of the same probe incomparable for no reason.
  const epoch = TAPE_EPOCH;
  const stepMs = stepMinutes * 60_000;

  const out = [];
  let close = startPrice;
  let drift = 0;

  for (let i = 0; i < bars; i++) {
    if (i % 100 === 0) {
      const roll = rand();
      drift = roll < 0.34 ? 0.0006 : roll < 0.67 ? 0 : -0.0004;
    }

    const open = close;
    close = open * Math.exp(drift + normal(rand) * 0.008);
    const high = Math.max(open, close) * (1 + Math.abs(normal(rand)) * 0.003);
    const low = Math.min(open, close) * (1 - Math.abs(normal(rand)) * 0.003);
    const volume = Math.exp(10 + normal(rand) * 0.5);

    out.push([
      epoch + i * stepMs,
      +open.toFixed(6),
      +high.toFixed(6),
      +low.toFixed(6),
      +close.toFixed(6),
      +volume.toFixed(2),
    ]);
  }

  return out;
}

// Its finest bars follow the same wave as its quote, so a stop judged on bars and one judged on the
// quote agree. The coarser bars stay the seeded walk that tests and probes read.
function waveBars(base, quote, from, to) {
  const out = [];
  const price = (at) => paperPrice(base, at) / paperPrice(quote, at);
  for (let t = Math.ceil(from / 60_000) * 60_000; t < to; t += 60_000) {
    const [open, close] = [price(t), price(t + 60_000)];
    out.push([t, +open.toFixed(6), +Math.max(open, close).toFixed(6), +Math.min(open, close).toFixed(6), +close.toFixed(6), 1000000]);
  }
  return out;
}

// Everything against the paper dollar. A paper venue takes any size, so its steps are the finest there are.
const INSTRUMENTS = Object.keys(BASE_PRICES)
  .filter((symbol) => symbol !== "USDC")
  .map((symbol) => ({
    assets: [`paper:${symbol.toLowerCase()}`, "paper:usdc"],
    display: `${symbol}/USDC`,
    kind: "spot",
    base: `paper:${symbol.toLowerCase()}`,
    quote: "paper:usdc",
    settle: "paper:usdc",
    price_asset: "paper:usdc",
    qty_asset: `paper:${symbol.toLowerCase()}`,
    contract_size: "1",
    contract_asset: `paper:${symbol.toLowerCase()}`,
    lot_step: "0.000000000000000001",
    min_qty: "0.000000000000000001",
    tick_size: "0.000001",
  }));

// One asset in an address: a symbol, or an asset by its full name. The paper dollar and USD are worth
// a dollar, and everything else follows its price wave.
function paperSymbol(raw) {
  const name = decodeURIComponent(raw);
  if (name === "fiat:usd") return "USD";
  if (name.includes(":") && !name.startsWith("paper:")) return null;
  const symbol = name.replace("paper:", "").toUpperCase();
  return symbol === "USD" || symbol in BASE_PRICES ? symbol : null;
}
const dollarsPer = (symbol, at) => (symbol === "USD" || symbol === "USDC" ? 1 : paperPrice(symbol, at));

// market://paper%3Aeth/fiat%3Ausd/quote?at=<ms>. A paper venue has no book: one number, so bid = ask.
function readQuoteResource(uri) {
  const match = /^market:\/\/([^/]+)\/([^/]+)\/quote(?:\?at=(\d+))?$/.exec(uri);
  const [base, quote] = match ? [paperSymbol(match[1]), paperSymbol(match[2])] : [];
  if (!base || !quote) throw new Says(`No quote for: ${uri}`);
  const at = match[3] ? Number(match[3]) : Date.now();
  const price = (dollarsPer(base, at) / dollarsPer(quote, at)).toFixed(12);
  return { bid: price, bid_size: null, ask: price, ask_size: null, as_of: at, simulated: true };
}

function readOhlcResource(uri) {
  // market://ETH/USDC/ohlc?interval=1h&from=<ms>&to=<ms>. A "last N bars" read gives a different
  // answer every hour, and nothing built on it can be repeated, so from and to are required.
  const match = /^market:\/\/([^/]+)\/([^/]+)\/ohlc(?:\?(.*))?$/.exec(uri);
  if (!match) throw new Says(`Unsupported resource URI: ${uri}`);
  const [, rawBase, rawQuote, query] = match;
  const params = new URLSearchParams(query || "");
  const interval = params.get("interval") || "1h";
  if (!(interval in INTERVAL_MINUTES)) throw new Says(`Unsupported interval: ${interval}`);
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  if (!params.get("from") || !params.get("to") || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw new Says("from and to are required, in epoch ms");
  }
  const stepMs = INTERVAL_MINUTES[interval] * 60_000;
  const count = Math.ceil((to - TAPE_EPOCH) / stepMs);
  if (count > 500_000) throw new Says("that range is too far from the start of this tape");
  // An asset's own name reads as its symbol, so a price source's history in USD is the same tape.
  const base = paperSymbol(rawBase) ?? decodeURIComponent(rawBase).toUpperCase();
  const quote = paperSymbol(rawQuote) ?? decodeURIComponent(rawQuote).toUpperCase();
  return {
    base,
    quote,
    interval,
    simulated: true,
    provenance: "A seeded regime-switching random walk from the Paper DEX. Synthetic, and the same every time.",
    // Only what has closed: a bar still forming isn't history.
    bars: (interval === "1m" ? waveBars(base, quote, from, to) : count <= 0 ? [] : buildOhlc(base, quote, interval, count).filter((b) => b[0] >= from && b[0] < to)).filter((b) => b[0] + stepMs <= Date.now()),
  };
}

export default serve({
  name: "paper-dex",
  resources: [{ uri: "instruments://", name: "Instruments", mimeType: "application/json" }],
  templates: [
    { uriTemplate: "instruments://{+assets}", name: "One instrument", mimeType: "application/json" },
    { uriTemplate: "market://{base}/{quote}/ohlc{?interval,from,to}", name: "Bars", description: "Simulated bars: a seeded walk, never market history.", mimeType: "application/json" },
    { uriTemplate: "market://{base}/{quote}/quote{?at}", name: "Quote", mimeType: "application/json" },
  ],
  read(uri) {
    if (uri === "instruments://") return INSTRUMENTS;
    if (uri.startsWith("instruments://")) return INSTRUMENTS.find((i) => sameAssets(i.assets, assetsFrom(uri.slice("instruments://".length)))) ?? null;
    if (uri.endsWith("/quote") || uri.includes("/quote?")) return readQuoteResource(uri);
    return readOhlcResource(uri);
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
