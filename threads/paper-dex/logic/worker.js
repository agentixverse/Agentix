/**
 * Paper DEX — dex thread provider (self-contained workerd module).
 *
 * Serves the thread wire contract:
 *   GET  /initialize  → { cached_assets } for the host's asset cache
 *   POST /mcp         → minimal MCP streamable-HTTP endpoint with three tools:
 *                       get_paper_price      — read-only, reaches the agent
 *                       execute_paper_trade  — opens/increases; host door only
 *                       close_paper_position — THE CLOSE-OUT; host door only
 *
 * Prices are deterministic (sine wave over time around a per-symbol base) so
 * behavior is reproducible. Trades are recorded via env.storage (isolated
 * scope, whole-blob get/set semantics provided by the host binding).
 *
 * R19 — WHY THERE IS NO `record_pnl` HERE ANY MORE. This venue used to expose a counter tool
 * the host called after a closing trade. Two calls meant a window in which a position was
 * closed and ungraded, and the host carried retries, a `counted` flag, an `uncounted_fill`
 * degradation and a boot pass to manage it. Worse, a callable counter is a pen: it reached the
 * agent's own toolset in the R18 transcripts, and an agent that can write `pnl_entries` can
 * author its own grade into the book the host aggregates.
 *
 * Closing now settles and grades in ONE storage write, inside `close_paper_position`. The window
 * is gone rather than guarded, and there is no counter surface for anything to reach.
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
  const res = await env.HOST.fetch("http://host/storage");
  if (!res.ok) throw new Error(`storage read failed: ${res.status}`);
  const blob = await res.json();
  blob[VERSION] = res.headers.get("etag");
  return blob;
}

async function writeStorage(env, blob) {
  const res = await env.HOST.fetch("http://host/storage", {
    method: "PUT",
    headers: { "if-match": blob[VERSION] },
    body: JSON.stringify(blob),
  });
  if (res.status === 412) throw new StorageConflict();
  if (!res.ok) throw new Error(`storage write failed: ${res.status}`);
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
  const epoch = Date.UTC(2026, 0, 1);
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

function readOhlcResource(id, uri) {
  // market://ETH/USDC/ohlc?bars=1500&interval=1h
  const match = /^market:\/\/([^/]+)\/([^/]+)\/ohlc(?:\?(.*))?$/.exec(uri);
  if (!match) return rpcError(id, -32602, `Unsupported resource URI: ${uri}`);

  const [, rawBase, rawQuote, query] = match;
  const params = new URLSearchParams(query || "");
  const interval = params.get("interval") || "1h";

  if (!(interval in INTERVAL_MINUTES)) {
    return rpcError(id, -32602, `Unsupported interval: ${interval}`);
  }

  const bars = Math.min(Math.max(Number(params.get("bars") || 90), 1), 5000);
  const base = decodeURIComponent(rawBase).toUpperCase();
  const quote = decodeURIComponent(rawQuote).toUpperCase();

  const payload = {
    base,
    quote,
    interval,
    simulated: true,
    provenance:
      "Seeded regime-switching random walk generated by the Paper DEX thread. Synthetic, deterministic per (pair, interval); NOT market data.",
    bars: buildOhlc(base, quote, interval, bars),
  };

  return rpcResult(id, {
    contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload) }],
  });
}

const TOOLS = [
  {
    name: "get_paper_price",
    description:
      "Get the current simulated price for a trading pair on the Paper DEX (deterministic, paper trading only). Example pair: ETH/USDC.",
    inputSchema: {
      type: "object",
      properties: {
        pair: { type: "string", description: "Trading pair, e.g. ETH/USDC" },
      },
      required: ["pair"],
    },
  },
  {
    name: "execute_paper_trade",
    description:
      "Execute a simulated trade on the Paper DEX. Records the fill to thread storage and returns the fill details. No real funds move. Idempotent on fill_ref: replaying a fill_ref returns the original receipt rather than trading twice.",
    inputSchema: {
      type: "object",
      properties: {
        fill_ref: {
          type: "string",
          description:
            "Host-minted identifier for this fill. Supplied by the host, never by the agent. Replays with the same fill_ref return the original receipt.",
        },
        pair: { type: "string", description: "Trading pair, e.g. ETH/USDC" },
        side: { type: "string", enum: ["buy", "sell"], description: "Trade direction" },
        amount: { type: "number", description: "Base-asset amount to trade" },
      },
      required: ["fill_ref", "pair", "side", "amount"],
    },
  },
  {
    name: "close_paper_position",
    description:
      "THE CLOSE-OUT. Executes the closing trade AND writes this venue's P&L for the round trip, in one atomic storage write. Replaces the old two-call execute-then-record_pnl protocol: there is no window in which a position is closed but ungraded, so there is nothing to retry and nothing to reconcile. Idempotent on fill_ref: replaying returns the original receipt and grade rather than closing twice or double-counting. The host supplies scope (which fill, whose sector/orb, which pair, what the door decided the effect was); this venue authors the number from its own book.",
    inputSchema: {
      type: "object",
      properties: {
        fill_ref: {
          type: "string",
          description:
            "Host-minted identifier for this closing fill. Supplied by the host, never by the agent.",
        },
        pair: { type: "string", description: "Trading pair, e.g. ETH/USDC" },
        side: {
          type: "string",
          enum: ["buy", "sell"],
          description:
            "Direction of the CLOSING trade — sell to close a long, buy to close a short. Not inferred: a short position closes with a buy, and guessing that from the word 'close' is the sell-proxy bug in a new hat.",
        },
        amount: { type: "number", description: "Base-asset amount being closed" },
        position_effect: {
          type: "string",
          enum: ["reduce", "close", "reverse"],
          description:
            "What this fill does to the position, as the host's door decided it. Recorded alongside the grade so the two books can be compared; a disagreement stays visible rather than being averaged away.",
        },
        sector_id: { type: "number" },
        orb_id: { type: "number" },
      },
      required: ["fill_ref", "pair", "side", "amount", "sector_id", "orb_id"],
    },
  },
];

/**
 * The venue's own accounting: FIFO-match this closing sell against the buys that preceded it in
 * this venue's book, and return what those round-trips actually earned.
 *
 * The host does NOT pass an amount in. If it did, the counter would be a mirror — the host
 * grading itself and writing the answer into someone else's ledger, which reconciles with
 * nothing. The point of the split is that two independent parties arrive at the same number.
 */
function realizedForClosingFill(trades, fillRef) {
  const closing = trades.find((trade) => trade && trade.fill_ref === fillRef);
  if (!closing || closing.side !== "sell") return null;

  const [, quote = "USDC"] = String(closing.pair || "").split("/");
  const priorSamePair = trades.filter(
    (trade) => trade && trade.pair === closing.pair && trade.executed_at <= closing.executed_at
  );

  // Walk the book forward, consuming buy lots with sells. The last consumption is this fill's.
  const lots = [];
  let realized = null;

  for (const trade of priorSamePair) {
    if (trade.side === "buy") {
      lots.push({ amount: trade.amount, price: trade.price });
      continue;
    }

    let remaining = trade.amount;
    let earned = 0;
    let matched = 0;

    while (remaining > 1e-12 && lots.length > 0) {
      const lot = lots[0];
      const take = Math.min(lot.amount, remaining);
      earned += take * (trade.price - lot.price);
      matched += take;
      lot.amount -= take;
      remaining -= take;
      if (lot.amount <= 1e-12) lots.shift();
    }

    if (trade.fill_ref === fillRef) {
      // An unmatched sell (no prior buy in this venue's book) earns nothing this venue can
      // vouch for. `null`, not `0`: zero is a claim, absence is the truth.
      realized = matched > 1e-12 ? +earned.toFixed(6) : null;
    }
  }

  return realized === null ? null : { amount: realized, quote_asset: quote };
}

async function callTool(id, name, args, env) {
  if (name === "get_paper_price") {
    const pair = String(args.pair || "ETH/USDC");
    const [base, quote = "USDC"] = pair.split("/");
    const price = paperPrice(base) / paperPrice(quote);
    return toolText(id, {
      pair: `${base.toUpperCase()}/${quote.toUpperCase()}`,
      price: +price.toFixed(6),
      at: new Date().toISOString(),
      simulated: true,
    });
  }

  if (name === "execute_paper_trade") {
    // fill_ref is the HOST's identifier for this fill, minted before the call. It is what
    // makes the timeout branch resolvable: if the host never sees the response it cannot know
    // whether the trade happened, and without an idempotency key its only options are to
    // double-trade or to abandon a position it may actually hold. With one, retry is free and
    // the boot pass can ask "did fill_ref 412 ever execute?" and get a real answer.
    const fillRef = String(args.fill_ref || "");
    if (!fillRef) {
      return toolText(id, { error: "fill_ref is required" }, true);
    }

    const pair = String(args.pair || "ETH/USDC");
    const side = args.side === "sell" ? "sell" : "buy";
    const amount = Number(args.amount) || 0;
    if (amount <= 0) {
      return toolText(id, { error: "amount must be > 0" }, true);
    }

    let blob;
    try {
      blob = (await readStorage(env)) || {};
    } catch (error) {
      // Storage is unreadable, so this venue cannot tell a first attempt from a replay.
      // Trading blind here is how one network hiccup becomes two positions.
      return toolText(
        id,
        { error: `storage unavailable, refusing to execute: ${String(error)}` },
        true
      );
    }

    const trades = blob.trades || [];
    const existing = trades.find((trade) => trade && trade.fill_ref === fillRef);
    if (existing) {
      // The receipt, not a new trade. `replayed` lets the host log the difference; the
      // economics it reads are identical either way.
      return toolText(id, { ...existing, replayed: true });
    }

    const [base, quote = "USDC"] = pair.split("/");
    const price = paperPrice(base) / paperPrice(quote);
    const fill = {
      fill_ref: fillRef,
      pair: `${base.toUpperCase()}/${quote.toUpperCase()}`,
      side,
      amount,
      price: +price.toFixed(6),
      notional: +(amount * price).toFixed(6),
      executed_at: new Date().toISOString(),
      simulated: true,
    };

    try {
      blob.trades = [...trades, fill];
      await writeStorage(env, blob);
      fill.recorded = true;
    } catch (error) {
      if (error instanceof StorageConflict) throw error;
      fill.recorded = false;
      fill.storage_error = String(error);
    }

    return toolText(id, fill);
  }

  if (name === "close_paper_position") {
    /**
     * THE CLOSE-OUT — one call, one storage write, both books.
     *
     * WHAT THIS REPLACES. Until R19 closing was two calls: `execute_paper_trade` to move the
     * money, then `record_pnl` to grade it. Everything awkward about the money path lived in the
     * gap between them — the host retried the second call, reported whether it `counted`,
     * degraded the measure to `uncounted_fill` when it never landed, and ran a boot pass to
     * re-call it later. Every one of those mechanisms managed a window that did not need to
     * exist.
     *
     * Here the trade and its grade go into the SAME `storage.set`. There is no moment in which
     * this venue's book holds a closing trade with no number against it, so there is nothing to
     * retry and nothing to reconcile after the fact.
     *
     * IDEMPOTENT ON fill_ref, FOR BOTH HALVES. A lost response is the normal failure, not the
     * exotic one: the host cannot tell "never arrived" from "arrived, reply lost". Replaying
     * returns the original receipt AND the original grade, so a retry can never close twice or
     * count twice. Double-counting is the worse failure of the two — an absent number is visible
     * to the host's completeness join, a doubled one looks exactly like a good day.
     */
    const fillRef = String(args.fill_ref || "");
    if (!fillRef) {
      return toolText(id, { error: "fill_ref is required" }, true);
    }

    const pair = String(args.pair || "ETH/USDC");
    // NOT inferred from the word "close". A long closes with a sell and a short closes with a
    // buy; deciding that here from the operation's name would be the sell-proxy bug rebuilt on
    // the venue side. The host's door knows the position and says which way to trade.
    const side = args.side === "buy" ? "buy" : "sell";
    const amount = Number(args.amount) || 0;
    if (amount <= 0) {
      return toolText(id, { error: "amount must be > 0" }, true);
    }

    let blob;
    try {
      blob = (await readStorage(env)) || {};
    } catch (error) {
      // Unreadable storage means this venue cannot tell a first attempt from a replay. Closing
      // blind is how one network hiccup becomes a position closed twice.
      return toolText(
        id,
        { error: `storage unavailable, refusing to close: ${String(error)}` },
        true
      );
    }

    const trades = blob.trades || [];
    const entries = blob.pnl_entries || [];

    const existingTrade = trades.find((trade) => trade && trade.fill_ref === fillRef);
    if (existingTrade) {
      const existingEntry = entries.find((row) => row && row.fill_ref === fillRef) || null;
      return toolText(id, {
        ...existingTrade,
        replayed: true,
        pnl: existingEntry,
        graded: existingEntry !== null,
      });
    }

    const [base, quote = "USDC"] = pair.split("/");
    const price = paperPrice(base) / paperPrice(quote);
    const closingTrade = {
      fill_ref: fillRef,
      pair: `${base.toUpperCase()}/${quote.toUpperCase()}`,
      side,
      amount,
      price: +price.toFixed(6),
      notional: +(amount * price).toFixed(6),
      executed_at: new Date().toISOString(),
      simulated: true,
      closing: true,
    };

    // Grade against the book AS IT WILL BE — the closing trade included. The FIFO walk needs to
    // see this fill to match it against the lots it consumes.
    const bookAfter = [...trades, closingTrade];
    const graded = realizedForClosingFill(bookAfter, fillRef);

    /**
     * `null` is a real answer and it is recorded as one. An unmatched close (nothing in this
     * venue's book for it to have closed) earned nothing this venue can vouch for, and writing
     * `0` would claim a flat round trip that never happened. The entry still goes in, so the
     * host's completeness join sees a graded fill whose amount is honestly absent — which is a
     * different and more useful fact than a missing row.
     */
    const entry = {
      amount: graded === null ? null : graded.amount,
      quote_asset: graded === null ? quote.toUpperCase() : graded.quote_asset,
      unmatched: graded === null,
      // Recorded, not used to compute: the FIFO walk already matched this fill's exact quantity,
      // so a partial close grades a partial result naturally. Keeping the host's classification
      // beside the number means the two books can be compared and a disagreement stays visible.
      position_effect: args.position_effect ? String(args.position_effect) : null,
      quantity: amount,
      kind: "realized",
      sector_id: Number(args.sector_id),
      orb_id: Number(args.orb_id),
      pair: closingTrade.pair,
      fill_ref: fillRef,
      // Venue time, not host time: reconciling two clocks is easier than reconciling a number to
      // a moment it did not happen at.
      occurred_at: new Date().toISOString(),
    };

    try {
      // ONE WRITE. Both books move together or neither does — that is the whole point of the
      // operation, and splitting this into two `set` calls would rebuild the window R19 closed.
      blob.trades = bookAfter;
      blob.pnl_entries = [...entries, entry];
      await writeStorage(env, blob);
    } catch (error) {
      if (error instanceof StorageConflict) throw error;
      // Neither book was written. Reported as a failure so the host leaves its fill pending and
      // can retry against the same fill_ref — rather than recording a close that this venue has
      // no memory of.
      return toolText(
        id,
        { fill_ref: fillRef, closed: false, error: `close not recorded: ${String(error)}` },
        true
      );
    }

    return toolText(id, { ...closingTrade, closed: true, graded: true, pnl: entry });
  }

  return rpcError(id, -32602, `Unknown tool: ${name}`);
}

async function handleMcp(request, env) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const message = await request.json();
  const { method, id, params } = message;

  // Notifications carry no id and expect 202.
  if (id === undefined || id === null) {
    return new Response(null, { status: 202 });
  }

  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: "2025-03-26",
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false, subscribe: false },
        },
        serverInfo: { name: "paper-dex", version: "0.2.0" },
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call":
      return retryOnConflict(() => callTool(id, params?.name, params?.arguments || {}, env));
    case "resources/list":
      return rpcResult(id, { resources: RESOURCES });
    case "resources/read":
      return readOhlcResource(id, String(params?.uri || ""));
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/initialize") {
      return json({ cached_assets: CACHED_ASSETS });
    }
    if (url.pathname === "/mcp") {
      return handleMcp(request, env);
    }
    return new Response("Not Found", { status: 404 });
  },
};
