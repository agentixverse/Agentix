/**
 * HSK Chain market data: slot0() BigInt price math and Blockscout Swap log OHLCV aggregation.
 * Constants verified in context/reports/12.3-r1-hsk-research.md and 12.3-r6-hsk-blockscout-bars.md.
 */

export const CHAIN_ID = 177;
export const CHAIN_HEX = "0xb1";
export const CHAIN_CAIP2 = `eip155:${CHAIN_ID}`;
export const RPC_URL = "https://mainnet.hsk.xyz";
export const BLOCKSCOUT_ORIGIN = "https://hsk.blockscout.com";

export const POOL_WHSK_USDT = "0x4ff515761864e7838b0adb8b5b2b8b7a068905dc";
export const WHSK = "0xB210D2120d57b758EE163cFfb43e73728c471Cf1";
export const USDT = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";

export const ASSET_WHSK = `erc20:eip155:177:${WHSK}`;
export const ASSET_USDT = `erc20:eip155:177:${USDT}`;
export const ASSET_HSK = "native:eip155:177";

export const SWAP_TOPIC0 = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
export const SLOT0_SELECTOR = "0x3850c7bd";
export const BALANCE_OF_SELECTOR = "0x70a08231";

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const Q192 = 1n << 192n;
const PRICE_DECIMALS = 8n;
const PRICE_SCALE = 10n ** PRICE_DECIMALS;
// token0 = WHSK (18d), token1 = USDT (6d) => decimal adjustment is 10^(18 - 6) = 10^12
const DECIMAL_ADJUST = 10n ** 12n;

export function stepMsOf(interval) {
  const unit = UNITS[interval?.slice(-1)];
  const count = Number(interval?.slice(0, -1));
  if (!unit || !Number.isFinite(count) || count <= 0) return null;
  return count * unit;
}

/**
 * Exact BigInt HSK/USDT price from Uniswap v3 sqrtPriceX96:
 *   price = (sqrtPriceX96^2 * 10^12) / 2^192
 * Returns a fixed-8 decimal string (e.g. "0.08039363") and numeric value.
 */
export function priceFromSqrtPriceX96(sqrtPriceX96) {
  const s = typeof sqrtPriceX96 === "bigint" ? sqrtPriceX96 : BigInt(sqrtPriceX96);
  if (s <= 0n) return { text: "0.00000000", value: 0 };
  const scaled = (s * s * DECIMAL_ADJUST * PRICE_SCALE + Q192 / 2n) / Q192;
  const whole = scaled / PRICE_SCALE;
  const frac = (scaled % PRICE_SCALE).toString().padStart(Number(PRICE_DECIMALS), "0");
  const text = `${whole}.${frac}`;
  return { text, value: Number(text) };
}

/** Decodes sqrtPriceX96 (first 32-byte word) from slot0() eth_call hex result. */
export function decodeSlot0SqrtPriceX96(hex) {
  if (typeof hex !== "string" || !hex.startsWith("0x") || hex.length < 66) {
    throw new Error("Invalid slot0() response");
  }
  return BigInt("0x" + hex.slice(2, 66));
}

function readSigned256(hexWord) {
  const v = BigInt("0x" + hexWord);
  return v >= 1n << 255n ? v - (1n << 256n) : v;
}

function absBigInt(v) {
  return v < 0n ? -v : v;
}

function formatUnits(value, decimals) {
  const d = BigInt(decimals);
  const scale = 10n ** d;
  const v = absBigInt(value);
  const whole = v / scale;
  const frac = (v % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function parseSwapLog(log) {
  const topics = Array.isArray(log?.topics) ? log.topics : [];
  if (String(topics[0] ?? "").toLowerCase() !== SWAP_TOPIC0) return null;

  const ts = Date.parse(log?.block_timestamp);
  if (!Number.isFinite(ts)) return null;

  let amount0 = 0n;
  let amount1 = 0n;
  let sqrtPriceX96 = 0n;

  const params = log?.decoded?.parameters;
  if (Array.isArray(params) && params.length > 0) {
    for (const p of params) {
      if (p?.name === "amount0") amount0 = BigInt(p.value);
      else if (p?.name === "amount1") amount1 = BigInt(p.value);
      else if (p?.name === "sqrtPriceX96") sqrtPriceX96 = BigInt(p.value);
    }
  } else if (typeof log?.data === "string" && log.data.startsWith("0x") && log.data.length >= 2 + 64 * 3) {
    const raw = log.data.slice(2);
    amount0 = readSigned256(raw.slice(0, 64));
    amount1 = readSigned256(raw.slice(64, 128));
    sqrtPriceX96 = BigInt("0x" + raw.slice(128, 192));
  } else {
    return null;
  }

  if (sqrtPriceX96 <= 0n) return null;

  return {
    time: ts,
    blockNumber: Number(log.block_number ?? 0),
    index: Number(log.index ?? 0),
    amount0,
    amount1,
    sqrtPriceX96,
  };
}

/**
 * Pure OHLCV bar aggregator from Blockscout Swap logs.
 * Rules (`docs/reference/threads/tools/bars.mdx`):
 * - Group ALL swaps into full candles FIRST so candle volume/close are never truncated by `from`/`to`.
 * - Rule 2: Only closed bars (`bucketTime + stepMs <= now`) are returned; an in-progress bar is excluded.
 * - Rule 6: `[from, to)` applies strictly to each candle's OPEN time (`from <= bucketTime < to`).
 * - Emits non-empty closed buckets only (no forward-fill), sorted newest-first, with `visible_at`.
 */
export function aggregateSwapLogsToBars(logs, { interval, from, to, now = Date.now() }) {
  const stepMs = stepMsOf(interval);
  if (!stepMs) throw new Error(`Unsupported interval: ${interval}`);

  const swaps = [];
  for (const log of logs ?? []) {
    const parsed = parseSwapLog(log);
    if (!parsed) continue;
    swaps.push(parsed);
  }

  swaps.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index || a.time - b.time);

  const buckets = new Map();
  for (const s of swaps) {
    const bucketTime = Math.floor(s.time / stepMs) * stepMs;
    const { text: pText, value: pVal } = priceFromSqrtPriceX96(s.sqrtPriceX96);
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, {
        time: bucketTime,
        open: pText,
        high: pText,
        highVal: pVal,
        low: pText,
        lowVal: pVal,
        close: pText,
        volBase: absBigInt(s.amount0),
        volQuote: absBigInt(s.amount1),
      });
    } else {
      if (pVal > existing.highVal) {
        existing.highVal = pVal;
        existing.high = pText;
      }
      if (pVal < existing.lowVal) {
        existing.lowVal = pVal;
        existing.low = pText;
      }
      existing.close = pText;
      existing.volBase += absBigInt(s.amount0);
      existing.volQuote += absBigInt(s.amount1);
    }
  }

  const items = [...buckets.values()]
    .filter((b) => {
      // bars.mdx rule 2: only closed bars (close time <= now).
      if (b.time + stepMs > now) return false;
      // bars.mdx rule 6: [from, to) applies to the bar's open time.
      if (typeof from === "number" && b.time < from) return false;
      if (typeof to === "number" && b.time >= to) return false;
      return true;
    })
    .sort((a, b) => b.time - a.time)
    .map((b) => ({
      time: b.time,
      visible_at: b.time + stepMs,
      // tool.bars.output: plain numbers; volume is in the base (WHSK).
      body: {
        open: Number(b.open),
        high: Number(b.high),
        low: Number(b.low),
        close: Number(b.close),
        volume: Number(formatUnits(b.volBase, 18)),
      },
    }));

  return { items, simulated: false };
}

export async function rpcRequest(env, method, params) {
  if (env?.wallet && typeof env.wallet.request === "function") {
    return env.wallet.request({ scope: CHAIN_CAIP2, request: { method, params } });
  }
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`HSK RPC returned ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message ?? "HSK RPC error");
  return json.result;
}

// The pool price is public: read it from the public node (agx.json `hosts`), so a quote never needs a wallet.
export async function readPoolPrice(_env) {
  const hex = await rpcRequest(null, "eth_call", [{ to: POOL_WHSK_USDT, data: SLOT0_SELECTOR }, "latest"]);
  const sqrtPriceX96 = decodeSlot0SqrtPriceX96(hex);
  return priceFromSqrtPriceX96(sqrtPriceX96);
}

/** All pages of one read share this budget, under the host's 8 s answer limit, so a slow Blockscout is reported, not waited out. */
export const BLOCKSCOUT_DEADLINE_MS = 6000;

export async function fetchBlockscoutSwapLogs({
  from,
  stepMs,
  maxPages = 10,
  fetchImpl = fetch,
  deadlineMs = BLOCKSCOUT_DEADLINE_MS,
  now = Date.now,
} = {}) {
  const collected = [];
  let nextParams = null;
  const deadline = now() + deadlineMs;
  // Expand the paging cutoff down to the open time of `from`'s candle so no swap inside
  // the earliest candidate candle is dropped before bucketing.
  const fetchFloor =
    typeof from === "number"
      ? typeof stepMs === "number" && stepMs > 0
        ? Math.floor(from / stepMs) * stepMs
        : from
      : undefined;

  for (let page = 0; page < maxPages; page++) {
    const url = new URL(`${BLOCKSCOUT_ORIGIN}/api/v2/addresses/${POOL_WHSK_USDT}/logs`);
    if (nextParams) {
      for (const [k, v] of Object.entries(nextParams)) {
        url.searchParams.set(k, String(v));
      }
    }
    const left = deadline - now();
    if (left <= 0) throw new Error(`Blockscout didn't answer ${page} pages within ${deadlineMs} ms`);
    let res;
    let body;
    try {
      res = await fetchImpl(url.toString(), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(left) });
      if (!res.ok) throw new Error(`Blockscout returned ${res.status}`);
      body = await res.json();
    } catch (e) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") {
        throw new Error(`Blockscout didn't answer within ${deadlineMs} ms`);
      }
      throw e;
    }
    const items = Array.isArray(body?.items) ? body.items : [];
    if (items.length === 0) break;
    collected.push(...items);

    const oldestTs = Date.parse(items[items.length - 1]?.block_timestamp);
    if (typeof fetchFloor === "number" && Number.isFinite(oldestTs) && oldestTs < fetchFloor) break;
    if (!body?.next_page_params) break;
    nextParams = body.next_page_params;
  }

  return collected;
}
