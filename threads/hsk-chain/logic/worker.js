/**
 * HSK Chain spot trading thread (HashKey Chain mainnet, eip155:177) via HSKSwap.
 * Built against `agentix:thread` with `evm(env.wallet)` (build plan 12.3g).
 */
import { thread, publish, publishError, Says, evm } from "agentix:thread";
import {
  ASSET_HSK,
  ASSET_USDT,
  ASSET_WHSK,
  BALANCE_OF_SELECTOR,
  CHAIN_CAIP2,
  CHAIN_HEX,
  USDT,
  WHSK,
  aggregateSwapLogsToBars,
  fetchBlockscoutSwapLogs,
  readPoolPrice,
  rpcRequest,
  stepMsOf,
} from "./market.js";
import {
  ZERO_ADDRESS,
  buildSwapCalls,
  decodeReceiptFill,
  mapCallsStatus,
  parseTradeLimits,
} from "./hskswap.js";

const ORDER_STORE_KEY = "hsk-chain:orders:v1";

function encodeBalanceOf(address) {
  return BALANCE_OF_SELECTOR + address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function hexToWholeString(hex) {
  return BigInt(hex && hex !== "0x" ? hex : "0x0").toString();
}

function assetMetaForAddress(addr) {
  const lower = String(addr ?? "").toLowerCase();
  if (lower === ZERO_ADDRESS) return { assetId: ASSET_HSK, tokenAddr: ZERO_ADDRESS, decimals: 18 };
  if (lower === WHSK.toLowerCase()) return { assetId: ASSET_WHSK, tokenAddr: WHSK, decimals: 18 };
  if (lower === USDT.toLowerCase()) return { assetId: ASSET_USDT, tokenAddr: USDT, decimals: 6 };
  return { assetId: `erc20:eip155:177:${addr}`, tokenAddr: addr, decimals: 18 };
}

async function readOrders(env) {
  if (!env?.store) return { orders: {}, burned: {} };
  const raw = await env.store.get(ORDER_STORE_KEY);
  if (!raw) return { orders: {}, burned: {} };
  try {
    const parsed = JSON.parse(raw);
    return { orders: parsed.orders ?? {}, burned: parsed.burned ?? {} };
  } catch {
    return { orders: {}, burned: {} };
  }
}

async function saveOrders(env, state) {
  if (!env?.store) return;
  await env.store.put(ORDER_STORE_KEY, JSON.stringify(state));
}

function instruments() {
  return [
    {
      assets: [ASSET_WHSK, ASSET_USDT],
      display: "HSK/USDT",
      kind: "spot",
      base: ASSET_WHSK,
      quote: ASSET_USDT,
      quote_decimals: 6,
      settle: ASSET_USDT,
      price_asset: ASSET_USDT,
      qty_asset: ASSET_WHSK,
      qty_decimals: 18,
      contract_size: "1",
      contract_asset: ASSET_WHSK,
      lot_step: "0.000000000000000001",
      min_qty: "0.000000000000000001",
      tick_size: "0.000001",
      min_notional: "1",
    },
  ];
}

async function quote(_input, env) {
  try {
    const { text } = await readPoolPrice(env);
    // tool.quote.output: the quote alone; the asset list goes only in a `quotes` item.
    return {
      bid: text,
      ask: text,
      bid_size: null,
      ask_size: null,
      as_of: Date.now(),
      closed: false,
    };
  } catch (e) {
    throw new Says(`HSK can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

async function quotes({ lists }, env) {
  const items = [];
  for (const assets of Array.isArray(lists) ? lists : []) {
    try {
      const q = await quote({ assets }, env);
      items.push({ assets, quote: q });
    } catch (e) {
      items.push({ assets, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { items };
}

async function bars({ interval = "1h", from, to }, _env, opts = {}) {
  const stepMs = stepMsOf(interval);
  if (!stepMs) {
    throw new Says(`Unsupported interval: ${interval}`, { kind: "refused" });
  }
  try {
    const logs = await fetchBlockscoutSwapLogs({
      from,
      stepMs,
      maxPages: opts.maxPages ?? 10,
      fetchImpl: opts.fetchImpl ?? fetch,
    });
    return aggregateSwapLogsToBars(logs, { interval, from, to, now: opts.now ?? Date.now() });
  } catch (e) {
    throw new Says(`HSK Blockscout can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

/**
 * Schema-compliant `tool.statement.output.schema.json`:
 * Each balance has `{ asset, amount: "<whole integer string>", decimals }`.
 */
async function statement(_input, env) {
  if (!env?.wallet) {
    throw new Says("HSK wallet binding is not available", { kind: "unauthorized" });
  }
  const provider = evm(env.wallet, CHAIN_CAIP2);
  try {
    const accounts = await provider.request({ method: "eth_accounts", params: [] });
    const address = Array.isArray(accounts) ? accounts[0] : null;
    if (!address) throw new Says("No wallet account connected for this orb", { kind: "unauthorized" });

    const [hskHex, whskHex, usdtHex] = await Promise.all([
      rpcRequest(env, "eth_getBalance", [address, "latest"]),
      rpcRequest(env, "eth_call", [{ to: WHSK, data: encodeBalanceOf(address) }, "latest"]),
      rpcRequest(env, "eth_call", [{ to: USDT, data: encodeBalanceOf(address) }, "latest"]),
    ]);

    return {
      as_of: Date.now(),
      balances: [
        { asset: ASSET_HSK, amount: hexToWholeString(hskHex), decimals: 18 },
        { asset: ASSET_WHSK, amount: hexToWholeString(whskHex), decimals: 18 },
        { asset: ASSET_USDT, amount: hexToWholeString(usdtHex), decimals: 6 },
      ],
    };
  } catch (e) {
    if (e instanceof Says) throw e;
    throw new Says(`HSK can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

function buildTradeReportFromStatus(actionId, rec, statusRes) {
  const mapped = mapCallsStatus(statusRes);
  const now = Date.now();
  if (mapped.state === "filled") {
    const fill = decodeReceiptFill({
      receipts: mapped.receipts,
      orbAddress: rec.orbAddress,
      side: rec.side,
      inAssetId: rec.inAssetId,
      inTokenAddr: rec.inTokenAddr,
      inDecimals: rec.inDecimals,
      outAssetId: rec.outAssetId,
      outTokenAddr: rec.outTokenAddr,
      outDecimals: rec.outDecimals,
      feeAssetId: ASSET_HSK,
    });
    return {
      action_id: actionId,
      state: "filled",
      filled: fill.filled,
      price: fill.price,
      ...(fill.fee ? { fee: fill.fee } : {}),
      moved: fill.moved,
      side: rec.side,
      assets: rec.assets,
      simulated: false,
      at: now,
    };
  }
  if (mapped.state === "rejected") {
    return {
      action_id: actionId,
      state: "rejected",
      reason: mapped.reason ?? "swap rejected",
      side: rec.side,
      assets: rec.assets,
      simulated: false,
      at: now,
    };
  }
  return {
    action_id: actionId,
    state: "resting",
    side: rec.side,
    assets: rec.assets,
    simulated: false,
    at: now,
  };
}

async function trade(called, env) {
  if (!called?.spot) {
    throw new Says("hsk-chain only supports spot trades", { kind: "refused" });
  }
  const actionId = called.action_id;
  const state = await readOrders(env);
  if (state.burned[actionId]) {
    throw new Says(`action ${actionId} was cancelled before sending`, { kind: "refused" });
  }
  if (state.orders[actionId]) {
    return state.orders[actionId].report;
  }
  if (!env?.wallet) {
    throw new Says("HSK wallet binding is not available", { kind: "unauthorized" });
  }

  const provider = evm(env.wallet, CHAIN_CAIP2);
  const accounts = await provider.request({ method: "eth_accounts", params: [] });
  const orbAddress = Array.isArray(accounts) ? accounts[0] : null;
  if (!orbAddress) throw new Says("No wallet account connected for this orb", { kind: "unauthorized" });

  const spot = called.spot;
  const { amountIn, minOut, expiry, inAsset: limitInAsset, outAsset: limitOutAsset, exact } = parseTradeLimits(
    called.limits,
    Says,
  );
  const side = spot.side;
  const assets = Array.isArray(spot.assets) ? spot.assets : [ASSET_WHSK, ASSET_USDT];

  // Prefer the door's exact limits.in_asset / limits.out_asset (H20: ZERO_ADDRESS = native HSK vs WHSK).
  const defaultIn = side === "buy" ? USDT : assets[0] === ASSET_HSK ? ZERO_ADDRESS : WHSK;
  const defaultOut = side === "buy" ? (assets[0] === ASSET_HSK ? ZERO_ADDRESS : WHSK) : USDT;
  const inTokenAddr = limitInAsset ?? defaultIn;
  const outTokenAddr = limitOutAsset ?? defaultOut;

  const calls = buildSwapCalls({
    inAsset: inTokenAddr,
    outAsset: outTokenAddr,
    amountIn,
    minOut,
    expiry,
    orbAddress,
    exact,
  });

  const sent = await provider.request({
    method: "wallet_sendCalls",
    params: [{ version: "2.0.0", chainId: CHAIN_HEX, from: orbAddress, calls }],
  });
  const batchId = typeof sent === "string" ? sent : sent?.id;

  const inMeta = assetMetaForAddress(inTokenAddr);
  const outMeta = assetMetaForAddress(outTokenAddr);
  const rec = {
    batch_id: batchId,
    orbAddress,
    side,
    assets,
    inAssetId: inMeta.assetId,
    inTokenAddr: inMeta.tokenAddr,
    inDecimals: inMeta.decimals,
    outAssetId: outMeta.assetId,
    outTokenAddr: outMeta.tokenAddr,
    outDecimals: outMeta.decimals,
    amountIn: amountIn.toString(),
    minOut: minOut.toString(),
    report: null,
  };
  // The batch is out: keep its record before anything else can fail, so `status` can always find it.
  state.orders[actionId] = rec;
  await saveOrders(env, state);

  let statusRes = { status: 100, receipts: [] };
  if (batchId) {
    try {
      const check = await provider.request({
        method: "wallet_getCallsStatus",
        params: [batchId],
      });
      if (check && typeof check === "object") statusRes = check;
    } catch {
      // Keep resting if status check is temporarily unavailable; status() will poll.
    }
  }

  let report;
  try {
    report = buildTradeReportFromStatus(actionId, rec, statusRes);
  } catch {
    // Settled but its receipt can't be read yet: still resting, and `status` asks again.
    report = { action_id: actionId, state: "resting", side: rec.side, assets: rec.assets, simulated: false, at: Date.now() };
  }
  rec.report = report;
  await saveOrders(env, state);
  return report;
}

async function cancel(called, env) {
  const target = called?.target ?? called?.action_id;
  const state = await readOrders(env);
  if (!state.orders[target]) {
    state.burned[target] = true;
    await saveOrders(env, state);
    return { action_id: called?.action_id ?? target, state: "cancelled", simulated: false, at: Date.now() };
  }
  return state.orders[target].report ?? { action_id: called?.action_id ?? target, state: "resting", simulated: false, at: Date.now() };
}

async function status({ action_id }, env) {
  const state = await readOrders(env);
  const rec = state.orders[action_id];
  if (!rec) {
    return { action_id, state: "not_found", simulated: false, at: Date.now() };
  }
  if (!env?.wallet) {
    throw new Says("HSK wallet binding is not available", { kind: "unauthorized" });
  }
  const provider = evm(env.wallet, CHAIN_CAIP2);
  try {
    const res = await provider.request({
      method: "wallet_getCallsStatus",
      params: [rec.batch_id],
    });
    const report = buildTradeReportFromStatus(action_id, rec, res);
    rec.report = report;
    await saveOrders(env, state);
    return report;
  } catch (e) {
    throw new Says(`HSK can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

let watchedRooms = [];
// Tracks the open time of the newest closed bar ACTUALLY published per room (never advanced on empty polls,
// so late-indexed swaps are published once they appear instead of being permanently dropped!).
const lastPublishedBarTime = new Map();
const joinedBarRooms = new Set();
const STATEMENT_ROOM = "statement.hsk-chain.{orb}";

/**
 * Pure bar-room publisher step (exported for deterministic unit testing).
 * - Preserves quiet minutes (no synthetic flat bars).
 * - Never advances `lastPublishedBarTime` on an empty poll, so a late-indexed swap is published once it arrives.
 * - Searches across recent swap history (not just `last` minutes) so joining a sparse pool returns up to `last` real closed bars.
 */
export async function pollBarRoom({ room, now = Date.now(), fetchLogs, emit }) {
  const name = room?.name ?? "";
  const interval = name.match(/\.bar\.([0-9]+[mhdw])$/)?.[1];
  const step = interval ? stepMsOf(interval) : null;
  if (!step) return false;

  const last = Math.max(1, Number(room?.last) || 1);
  const logs = await fetchLogs({ stepMs: step, maxPages: 10 });
  const out = aggregateSwapLogsToBars(logs, { interval, now });

  const joinedBefore = joinedBarRooms.has(name);
  const prevPublished = lastPublishedBarTime.get(name) ?? -1;

  if (!out.items.length) {
    // Mark joined without advancing prevPublished so the first closed bar that arrives publishes.
    joinedBarRooms.add(name);
    return false;
  }

  const newestTime = out.items[0].time;
  if (!joinedBefore || newestTime > prevPublished) {
    joinedBarRooms.add(name);
    lastPublishedBarTime.set(name, newestTime);
    const list = out.items.slice(0, last).map((b) => ({ time: b.time, ...b.body }));
    emit(name, list, { time: newestTime, visible_at: newestTime + step });
    return true;
  }
  return false;
}

export function resetBarRoomState() {
  lastPublishedBarTime.clear();
  joinedBarRooms.clear();
}

export { statement, trade, status, bars };

export default thread({
  serves: {
    instruments: () => instruments(),
    quote: (input, env) => quote(input ?? {}, env),
    quotes: (input, env) => quotes(input ?? {}, env),
    bars: (input, env) => bars(input ?? {}, env),
    statement: (input, env) => statement(input, env),
    trade: (input, env) => trade(input, env),
    cancel: (input, env) => cancel(input, env),
    status: (input, env) => status(input ?? {}, env),
  },
  onRooms(rooms) {
    watchedRooms = Array.isArray(rooms) ? rooms : [];
  },
  // On each 5s clock: the orb's statement (when wallet is bound); a quote to each joined quote room;
  // and in each joined bar room, closed bars newest-first without dropping late-indexed swaps.
  async on(room, _body, env) {
    if (room !== "clock.5s") return;
    if (env?.wallet) {
      try {
        const st = await statement({}, env);
        publish(STATEMENT_ROOM, [st], { time: st.as_of });
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(STATEMENT_ROOM, e);
      }
    }
    const now = Date.now();
    for (const r of watchedRooms) {
      const name = r?.name ?? "";
      if (!name.startsWith("market.")) continue;
      try {
        if (name.endsWith(".quote")) {
          const q = await quote({}, env);
          publish(name, [q], { time: q.as_of });
          continue;
        }
        await pollBarRoom({
          room: r,
          now,
          fetchLogs: ({ stepMs, maxPages }) => fetchBlockscoutSwapLogs({ stepMs, maxPages }),
          emit: (roomName, list, meta) => publish(roomName, list, meta),
        });
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(name, e);
      }
    }
  },
});
