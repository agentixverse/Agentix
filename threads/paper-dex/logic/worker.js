import { thread, publish, Says } from "agentix:thread";
import { barItem, keep, keptBars, marketRooms, msOf } from "./market.js";
/**
 * Paper DEX: made-up prices, for working offline and for tests. It serves market data only: the
 * paper venue fills orders over these prices (docs/reference/threads/paper-venue.mdx#simulated-threads).
 * Written against `agentix:thread` (build plan 6.2c): it serves `instruments`, `quote` and `bars`, and
 * publishes its bar and quote rooms on the clock, for the rooms somebody joined.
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
// Serves `bars` for an interval and range, as items of the bar room.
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
// quote agree, with deterministic intrabar wicks (~0.15%-0.35%) so 1m ATR and stops have realistic scale.
function waveBars(base, quote, from, to) {
  const out = [];
  const price = (at) => dollarsPer(base, at) / dollarsPer(quote, at);
  const baseSeed = seedFor(base, quote, "1m-wick");
  for (let t = Math.ceil(from / 60_000) * 60_000; t < to; t += 60_000) {
    const [open, close] = [price(t), price(t + 60_000)];
    const rand = seededRandom(baseSeed ^ ((t / 60_000) | 0));
    const upWick = 0.0012 + rand() * 0.0022;
    const downWick = 0.0012 + rand() * 0.0022;
    const high = Math.max(open, close) * (1 + upWick);
    const low = Math.min(open, close) * (1 - downWick);
    out.push([t, +open.toFixed(6), +high.toFixed(6), +low.toFixed(6), +close.toFixed(6), 1000000]);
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

// One number, so bid = ask. A paper venue has no book.
function quoteOf(assets, atAsked) {
  const [base, quote] = [paperSymbol(String(assets[0])), paperSymbol(String(assets[1]))];
  if (!base || !quote || assets.length !== 2) throw new Says(`No quote for ${JSON.stringify(assets)}`, { kind: "refused" });
  const at = atAsked ?? Date.now();
  const price = (dollarsPer(base, at) / dollarsPer(quote, at)).toFixed(12);
  return { bid: price, bid_size: null, ask: price, ask_size: null, as_of: at, simulated: true };
}

/** The tape between from and to, as items, before the store: the 1m wave, or the seeded walk. */
function tape(assets, interval, from, to) {
  if (!(interval in INTERVAL_MINUTES)) throw new Says(`this tape has no ${interval} bars`, { kind: "refused" });
  const stepMs = INTERVAL_MINUTES[interval] * 60_000;
  // 1m draws from `from`, so the cap is on the range asked; the others walk from the epoch, so they count from it.
  const count = Math.ceil((interval === "1m" ? to - from : to - TAPE_EPOCH) / stepMs);
  if (count > 500_000) throw new Says("that range is too far from the start of this tape", { kind: "refused" });
  // An asset's own name reads as its symbol, so a price source's history in USD is the same tape.
  const word = (a) => paperSymbol(String(a)) ?? String(a).toUpperCase();
  const [base, quote] = [word(assets[0]), word(assets[1])];
  const rows = interval === "1m" ? waveBars(base, quote, from, to) : count <= 0 ? [] : buildOhlc(base, quote, interval, count).filter((b) => b[0] >= from && b[0] < to);
  return rows.map(([t, open, high, low, close, volume]) => barItem(t, stepMs, { open, high, low, close, volume }));
}

async function bars({ assets, interval, from, to }, env) {
  if (!(to > from)) throw new Says("from and to are required, in epoch ms, with to after from", { kind: "refused" });
  // The tape is the venue here: what it fills in isn't worth keeping, only what was published is.
  return keptBars(env.store, { assets, interval, from, to }, async (lo, hi) => tape(assets, interval, lo, hi), { keepFetched: false });
}

const market = marketRooms({
  name: "paper-dex",
  bars: async (want, env) => {
    const items = await bars(want, env);
    await keep(env.store, want, items);
    return items;
  },
  quote: async ({ assets }) => quoteOf(assets),
  quoteClock: "5s",
});

export default thread({
  serves: {
    instruments: () => INSTRUMENTS,
    quote: ({ assets, at }) => quoteOf(assets, at),
    bars: async (input, env) => ({ items: (await bars(input, env)).map(({ time, visible_at, body }) => ({ time, ...(visible_at !== undefined ? { visible_at } : {}), body })).reverse(), simulated: true }),
  },
  onRooms: (rooms) => market.onRooms(rooms),
  on: (room, body, env) => market.on(room, body, env, publish),
});
