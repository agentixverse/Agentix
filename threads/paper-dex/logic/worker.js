/**
 * Paper DEX: a simulated venue, behind the same interfaces as a real one.
 *
 *   POST /mcp   tools `trade` and `cancel`, and resources `status://action/{id}`,
 *               `market://{base}/{quote}/ohlc` and `market://{base}/{quote}/quote`
 *
 * It never acts twice for one action id, and answering "not found" burns the id. Prices are
 * deterministic, and nothing touches real money. Its book lives in the thread's private storage,
 * which is this venue's own truth and never Agentix's.
 */

const CACHED_ASSETS = [
  { symbol: "ETH", name: "Paper Ether", address: "0x0000000000000000000000000000000000000001", chain: "paper" },
  { symbol: "USDC", name: "Paper USD Coin", address: "0x0000000000000000000000000000000000000002", chain: "paper" },
  { symbol: "WBTC", name: "Paper Wrapped BTC", address: "0x0000000000000000000000000000000000000003", chain: "paper" },
  { symbol: "SOL", name: "Paper Solana", address: "0x0000000000000000000000000000000000000004", chain: "paper" },
];

const BASE_PRICES = { ETH: 4200, USDC: 1, WBTC: 98000, SOL: 210 };

/** Deterministic pseudo-price: base * (1 + 3% sine wave over ~1h period). */
function paperPrice(symbol, at = Date.now()) {
  const base = BASE_PRICES[symbol.toUpperCase()] ?? 100;
  const wave = Math.sin(at / 573_000) * 0.03;
  return +(base * (1 + wave)).toFixed(6);
}

// Private storage, through the binding the host gave this sandbox. It carries no ids: the host
// already knows which thread and orb this is.
const VERSION = Symbol("version");

async function readStorage(env) {
  const { data, version } = await env.storage.read();
  data[VERSION] = version;
  return data;
}

async function writeStorage(env, blob) {
  if (!(await env.storage.write(blob, blob[VERSION]))) throw new StorageConflict();
}

class StorageConflict extends Error {}

// Each trade reads, changes and writes the book. If another trade wrote first, its version is
// stale: start over from a fresh read, which also re-runs the check for a repeated fill_ref.
async function retryOnConflict(work) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof StorageConflict) || attempt >= 50) throw error;
      await new Promise((r) => setTimeout(r, Math.random() * 10 * (attempt + 1)));
    }
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function rpcResult(id, result) {
  return json({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message) {
  return json({ jsonrpc: "2.0", id, error: { code, message } });
}

function toolText(id, payload, isError = false) {
  return rpcResult(id, {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError,
  });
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

const RESOURCES = [
  {
    uri: "market://{base}/{quote}/ohlc",
    name: "OHLC Data",
    description:
      "Deterministic simulated OHLC bars for a paper trading pair. Synthetic data: seeded regime-switching walk, never market history.",
    mimeType: "application/json",
  },
];

// Every pair against the paper dollar. A paper venue takes any size, so its steps are the finest there are.
const INSTRUMENTS = Object.keys(BASE_PRICES)
  .filter((symbol) => symbol !== "USDC")
  .map((symbol) => ({
    pair: `${symbol}/USDC`,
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
    shortable: true,
  }));

// One name in a pair: a symbol, or an asset by its full name. The paper dollar and USD are worth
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
function readQuoteResource(id, uri) {
  const match = /^market:\/\/([^/]+)\/([^/]+)\/quote(?:\?at=(\d+))?$/.exec(uri);
  const [base, quote] = match ? [paperSymbol(match[1]), paperSymbol(match[2])] : [];
  if (!base || !quote) return rpcError(id, -32602, `No quote for: ${uri}`);
  const at = match[3] ? Number(match[3]) : Date.now();
  const price = (dollarsPer(base, at) / dollarsPer(quote, at)).toFixed(12);
  return rpcResult(id, { bid: price, bid_size: null, ask: price, ask_size: null, as_of: at, simulated: true });
}

function readOhlcResource(id, uri) {
  // market://ETH/USDC/ohlc?interval=1h&from=<ms>&to=<ms>. A "last N bars" read gives a different
  // answer every hour, and nothing built on it can be repeated, so from and to are required.
  const match = /^market:\/\/([^/]+)\/([^/]+)\/ohlc(?:\?(.*))?$/.exec(uri);
  if (!match) return rpcError(id, -32602, `Unsupported resource URI: ${uri}`);
  const [, rawBase, rawQuote, query] = match;
  const params = new URLSearchParams(query || "");
  const interval = params.get("interval") || "1h";
  if (!(interval in INTERVAL_MINUTES)) return rpcError(id, -32602, `Unsupported interval: ${interval}`);
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  if (!params.get("from") || !params.get("to") || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return rpcError(id, -32602, "from and to are required, in epoch ms");
  }
  const stepMs = INTERVAL_MINUTES[interval] * 60_000;
  const count = Math.ceil((to - TAPE_EPOCH) / stepMs);
  if (count > 500_000) return rpcError(id, -32602, "that range is too far from the start of this tape");
  const base = decodeURIComponent(rawBase).toUpperCase();
  const quote = decodeURIComponent(rawQuote).toUpperCase();
  return rpcResult(id, {
    base,
    quote,
    interval,
    simulated: true,
    provenance: "A seeded regime-switching random walk from the Paper DEX. Synthetic, and the same every time.",
    bars: count <= 0 ? [] : buildOhlc(base, quote, interval, count).filter((b) => b[0] >= from && b[0] < to),
  });
}

const FEE_BPS = 10n;

// Quantities are whole base units in strings, and money is worked out in BigInt, so nothing
// rounds and a large trade can't turn into "1.05e+21". Quote amounts have 6 decimals.
const priceE6 = (price) => BigInt(Math.round(price * 1e6));
const inQuote = (amount, decimals, e6) => (amount * e6) / 10n ** BigInt(decimals);

function emptyReport(actionId, qty) {
  return { action_id: actionId, state: "rejected", filled: { ...qty, amount: "0" } };
}

function execute(blob, args, now) {
  const { action_id, effect, pair, side, qty } = args;
  const [base, quote = "USDC"] = pair.split("/");
  const price = paperPrice(base) / paperPrice(quote);
  blob.positions ??= {};
  blob.cost ??= {};

  const amount = BigInt(qty.amount);
  const signed = side === "buy" ? amount : -amount;
  const before = BigInt(blob.positions[pair] ?? "0");
  const report = {
    action_id,
    state: "filled",
    filled: qty,
    price: price.toFixed(6),
    at: now,
    simulated: true,
    fee: { amount: String((inQuote(amount, qty.decimals, priceE6(price)) * FEE_BPS) / 10_000n), asset: `paper:${quote.toLowerCase()}`, decimals: 6 },
  };

  if (effect !== "open" && before !== 0n) {
    // A close: this venue grades its own trade, against its average entry.
    const entry = BigInt(blob.cost[pair] ?? priceE6(price));
    const direction = before > 0n ? 1n : -1n;
    report.pnl = { amount: String((inQuote(amount, qty.decimals, priceE6(price) - entry)) * direction), asset: `paper:${quote.toLowerCase()}`, decimals: 6 };
  } else if (effect === "open") {
    blob.cost[pair] = String(priceE6(price));
  }

  // What this did to the orb's balances, so its network thread and reconciliation can follow.
  const notional = inQuote(amount, qty.decimals, priceE6(price));
  const fee = BigInt(report.fee.amount);
  const quoteMove = side === "buy" ? -notional - fee : notional - fee;
  report.moved = [
    { amount: String(signed), asset: qty.asset, decimals: qty.decimals },
    { amount: String(quoteMove), asset: report.fee.asset, decimals: 6 },
  ];

  blob.positions[pair] = String(before + signed);
  return report;
}

async function tradeTool(id, args, env) {
  const blob = await readStorage(env);
  blob.actions ??= {};
  blob.burned ??= {};
  const { action_id } = args;
  if (typeof action_id !== "string" || !action_id) return rpcError(id, -32602, "action_id is required");

  // The same id never acts twice: it gets back what it got the first time.
  if (blob.actions[action_id]) return rpcResult(id, blob.actions[action_id]);
  if (blob.burned[action_id]) return rpcResult(id, { ...emptyReport(action_id, args.qty), reason: "this id was already answered as not found" });

  let report;
  if (args.effect === "stop") {
    report = { action_id, state: "resting", filled: { ...args.qty, amount: "0" }, at: Date.now(), simulated: true };
    blob.resting ??= {};
    blob.resting[action_id] = args;
  } else {
    report = execute(blob, args, Date.now());
  }
  blob.actions[action_id] = report;
  await writeStorage(env, blob);
  return rpcResult(id, report);
}

async function cancelTool(id, args, env) {
  const blob = await readStorage(env);
  blob.actions ??= {};
  blob.burned ??= {};
  blob.resting ??= {};
  const { action_id, target } = args;
  if (blob.actions[action_id]) return rpcResult(id, blob.actions[action_id]);
  // A cancel fills nothing, so it reports no fill at all.
  const report = { action_id, state: "filled", at: Date.now(), simulated: true };
  if (blob.resting[target]) {
    blob.actions[target] = { ...blob.actions[target], state: "cancelled", at: Date.now() };
    delete blob.resting[target];
  } else if (!blob.actions[target]) {
    // Not here yet. Burn it, so it can't arrive and rest after this.
    blob.burned[target] = true;
  }
  blob.actions[action_id] = report;
  await writeStorage(env, blob);
  return rpcResult(id, report);
}

// "What happened to action X?". Resting stops are checked against the price here.
async function readStatus(id, actionId, env) {
  const blob = await readStorage(env);
  blob.actions ??= {};
  blob.burned ??= {};
  blob.resting ??= {};
  const known = blob.actions[actionId];
  if (!known) {
    if (!blob.burned[actionId]) {
      blob.burned[actionId] = true; // "not found" is final: the id can never act now
      await writeStorage(env, blob);
    }
    return rpcResult(id, { action_id: actionId, state: "not_found" });
  }
  const stop = blob.resting[actionId];
  if (stop) {
    const [base, quote = "USDC"] = stop.pair.split("/");
    const price = paperPrice(base) / paperPrice(quote);
    const hit = stop.side === "sell" ? price <= Number(stop.trigger_price) : price >= Number(stop.trigger_price);
    if (hit) {
      const report = execute(blob, stop, Date.now());
      blob.actions[actionId] = report;
      delete blob.resting[actionId];
      await writeStorage(env, blob);
      return rpcResult(id, report);
    }
  }
  return rpcResult(id, known);
}

const RESOURCE_LIST = [...RESOURCES, { uri: "market://{base}/{quote}/quote", name: "Quote" }, { uri: "instruments://", name: "Instruments" }, { uri: "status://action/{id}", name: "Action status" }];

async function handleMcp(request, env) {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  const { method, id, params } = await request.json();
  if (id === undefined || id === null) return new Response(null, { status: 202 });

  return retryOnConflict(async () => {
    switch (method) {
      case "ping":
        return rpcResult(id, {});
      case "resources/list":
        return rpcResult(id, { resources: RESOURCE_LIST });
      case "resources/read": {
        const uri = String(params?.uri || "");
        if (uri.startsWith("status://action/")) return readStatus(id, uri.slice("status://action/".length), env);
        if (uri === "instruments://") return rpcResult(id, INSTRUMENTS);
        if (uri.startsWith("instruments://")) return rpcResult(id, INSTRUMENTS.find((i) => i.pair === decodeURIComponent(uri.slice("instruments://".length))) ?? null);
        if (uri.endsWith("/quote") || uri.includes("/quote?")) return readQuoteResource(id, uri);
        return readOhlcResource(id, uri);
      }
      case "tools/call":
        if (params?.name === "trade") return tradeTool(id, params.arguments ?? {}, env);
        if (params?.name === "cancel") return cancelTool(id, params.arguments ?? {}, env);
        return rpcError(id, -32602, `paper-dex has no tool ${params?.name}`);
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  });
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/mcp") return handleMcp(request, env);
    return new Response("Not Found", { status: 404 });
  },
};
