/**
 * Uniswap v3 spot trading thread across Base (eip155:8453) and Arbitrum One (eip155:42161).
 */
import { thread, publish, publishError, Says, evm, record, recorded, keep, barList, msOf } from "agentix:thread";
import { getAddress } from "viem";
import { CHAINS, SUPPORTED_CHAINS, eip3085ParamsOf, isSupportedChain, parseAssetId, type SupportedChain } from "./chains";
import { CORE_ASSETS, loadAssetCatalog, queryAssets, type AssetItem, type StoreLike } from "./tokens";
import {
  buildSwapCalls,
  decodeReceiptFill,
  discoverRoutes,
  mapCallsStatus,
  parseTradeLimits,
  quoteBestRoute,
  quoteBestRouteExactOut,
  readTokenDecimals,
} from "./router";
import { fetchCmcQuote, fetchUniswapBars, fetchUniswapKeptBars, stepMsOf } from "./bars";
import { buildStatement } from "./statement";

interface OrderRecord {
  actionId: string;
  chain: SupportedChain;
  request_id: string;
  batch_id: string | null;
  orbAddress: string;
  side: "buy" | "sell";
  assets: [string, string];
  inAssetId: string;
  inTokenAddr: string;
  inDecimals: number;
  outAssetId: string;
  outTokenAddr: string;
  outDecimals: number;
  report: Record<string, unknown> | null;
}

interface OrderBook {
  orders: Record<string, OrderRecord>;
  burned: Record<string, boolean>;
}

export interface ThreadEnv {
  wallet?: unknown;
  store?: StoreLike;
  storage?: unknown;
  // NON-STANDARD / DEMO-ONLY (Step 12.10): read-only AGENTIX_THREAD_UNISWAP_* env vars injected by host-old.
  THREAD_ENV?: Record<string, string>;
}

const emptyOrders = (): OrderBook => ({ orders: {}, burned: {} });
const inFlight = new Set<string>();

function isUnknownBatchError(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  return err?.code === 5730 || err?.cause?.code === 5730 || /5730|Unknown batch id/i.test(String(err?.message ?? ""));
}

function isUnauthorizedChainError(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  return err?.code === 4100 || err?.cause?.code === 4100 || /4100|not approved|unauthorized/i.test(String(err?.message ?? ""));
}

function isUserApprovalPendingError(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  return err?.code === 4001 || err?.cause?.code === 4001 || /4001|waiting for the owner/i.test(String(err?.message ?? ""));
}

async function proposeChainToWallet(
  chain: SupportedChain,
  env: ThreadEnv | undefined,
): Promise<"approved" | "proposed"> {
  if (!env?.wallet) {
    throw new Says("Uniswap wallet binding is not available", { kind: "unauthorized" });
  }
  const provider = evm(env.wallet, chain);
  try {
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [eip3085ParamsOf(chain)],
    });
    return "approved";
  } catch (e) {
    if (isUserApprovalPendingError(e)) {
      return "proposed";
    }
    throw new Says(`Failed to request ${CHAINS[chain].name}: ${e instanceof Error ? e.message : String(e)}`, {
      kind: "refused",
    });
  }
}

async function addNetworkTool(input: { network?: unknown } | undefined, env: ThreadEnv | undefined) {
  const raw = typeof input?.network === "string" ? input.network.trim() : "";
  if (!isSupportedChain(raw)) {
    throw new Says(`Uniswap only supports Base (eip155:8453) and Arbitrum One (eip155:42161), not "${raw}"`, {
      kind: "refused",
    });
  }
  const status = await proposeChainToWallet(raw, env);
  return { network: raw, status };
}

function makeSpotInstrument(
  baseAsset: string,
  baseSymbol: string,
  baseDecimals: number,
  quoteAsset: string,
  quoteSymbol: string,
  quoteDecimals: number,
) {
  const baseStep = baseDecimals > 0 ? `0.${"0".repeat(Math.min(17, baseDecimals - 1))}1` : "1";
  const quoteStep = quoteDecimals > 0 ? `0.${"0".repeat(Math.min(17, quoteDecimals - 1))}1` : "1";
  return {
    assets: [baseAsset, quoteAsset],
    display: `${baseSymbol}/${quoteSymbol}`,
    kind: "spot" as const,
    base: baseAsset,
    quote: quoteAsset,
    quote_decimals: quoteDecimals,
    settle: quoteAsset,
    price_asset: quoteAsset,
    qty_asset: baseAsset,
    qty_decimals: baseDecimals,
    contract_size: "1",
    contract_asset: baseAsset,
    lot_step: baseStep,
    min_qty: baseStep,
    tick_size: quoteStep,
    min_notional: "1",
  };
}

const CORE_BY_ID = new Map<string, AssetItem>(CORE_ASSETS.map((item) => [item.asset, item]));

async function resolveAssetMeta(
  ids: readonly string[],
  env: ThreadEnv | undefined,
): Promise<Map<string, AssetItem>> {
  const out = new Map<string, AssetItem>();
  let needCatalog = false;
  for (const id of ids) {
    const core = CORE_BY_ID.get(id);
    if (core) out.set(id, core);
    else needCatalog = true;
  }
  if (needCatalog) {
    const catalog = await loadAssetCatalog(env);
    for (const item of catalog.items) {
      if (ids.includes(item.asset)) out.set(item.asset, item);
    }
  }
  return out;
}

async function instruments(input: { assets?: unknown } | undefined, env: ThreadEnv | undefined) {
  if (input && input.assets !== undefined) {
    if (!Array.isArray(input.assets) || input.assets.length !== 2) return null;
    const [rawBase, rawQuote] = input.assets.map(String);
    const pBase = parseAssetId(rawBase!);
    const pQuote = parseAssetId(rawQuote!);
    if (!pBase || !pQuote || pBase.chain !== pQuote.chain) return null;
    if (pBase.wrappedAddress.toLowerCase() === pQuote.wrappedAddress.toLowerCase()) return null;

    const byId = await resolveAssetMeta([rawBase!, rawQuote!], env);
    const baseInfo = byId.get(rawBase!);
    const quoteInfo = byId.get(rawQuote!);

    if (env?.wallet) {
      const provider = evm(env.wallet, pBase.chain);
      try {
        const routes = await discoverRoutes(provider, pBase.chain, pBase.wrappedAddress, pQuote.wrappedAddress);
        if (routes.length === 0) return null;
        const baseDec = baseInfo?.decimals ?? (pBase.kind === "native" ? 18 : await readTokenDecimals(provider, pBase.address));
        const quoteDec = quoteInfo?.decimals ?? (pQuote.kind === "native" ? 18 : await readTokenDecimals(provider, pQuote.address));
        return makeSpotInstrument(
          rawBase!,
          baseInfo?.symbol ?? (pBase.kind === "native" ? "ETH" : pBase.address.slice(0, 8)),
          baseDec,
          rawQuote!,
          quoteInfo?.symbol ?? (pQuote.kind === "native" ? "ETH" : pQuote.address.slice(0, 8)),
          quoteDec,
        );
      } catch {
        return null;
      }
    }

    if (!baseInfo || !quoteInfo) return null;
    return makeSpotInstrument(
      baseInfo.asset,
      baseInfo.symbol,
      baseInfo.decimals,
      quoteInfo.asset,
      quoteInfo.symbol,
      quoteInfo.decimals,
    );
  }

  const flagship: ReturnType<typeof makeSpotInstrument>[] = [];
  for (const chain of SUPPORTED_CHAINS) {
    const cfg = CHAINS[chain];
    const ethAsset = `native:${chain}`;
    const wethAsset = `erc20:${chain}:${cfg.weth9}`;
    const usdcAsset = `erc20:${chain}:${cfg.usdc}`;
    flagship.push(makeSpotInstrument(wethAsset, "WETH", 18, usdcAsset, "USDC", 6));
    flagship.push(makeSpotInstrument(ethAsset, "ETH", 18, usdcAsset, "USDC", 6));
  }
  return flagship;
}

export async function quote(
  input: { assets?: unknown; size?: { amount?: string; decimals?: number } } | undefined,
  env: ThreadEnv | undefined,
) {
  const pair = Array.isArray(input?.assets) && input.assets.length === 2 ? (input.assets.map(String) as [string, string]) : null;
  if (!pair) {
    throw new Says("quote requires a 2-asset spot pair", { kind: "refused" });
  }
  const pBase = parseAssetId(pair[0]);
  const pQuote = parseAssetId(pair[1]);
  if (!pBase || !pQuote || pBase.chain !== pQuote.chain) {
    throw new Says("quote pair must be two assets on the same supported chain", { kind: "refused" });
  }

  const hasSize = input?.size !== undefined && input.size !== null;
  const rawSizeAmount = hasSize && input?.size?.amount !== undefined ? String(input.size.amount).trim() : "";
  let sizedAmountIn: bigint | null = null;
  if (hasSize) {
    if (!rawSizeAmount || !/^\d+$/.test(rawSizeAmount)) {
      throw new Says("quote size.amount must be a positive integer", { kind: "refused" });
    }
    sizedAmountIn = BigInt(rawSizeAmount);
    if (sizedAmountIn <= 0n) {
      throw new Says("quote size.amount must be a positive integer", { kind: "refused" });
    }
  }

  const byId = await resolveAssetMeta(pair, env);
  const baseDec = byId.get(pair[0])?.decimals ?? 18;
  const quoteDec = byId.get(pair[1])?.decimals ?? 6;

  if (sizedAmountIn !== null) {
    if (!env?.wallet) {
      throw new Says("sized quote unavailable", { kind: "venue_down" });
    }
    const provider = evm(env.wallet, pBase.chain);
    try {
      const routes = await discoverRoutes(provider, pBase.chain, pBase.wrappedAddress, pQuote.wrappedAddress);
      if (routes.length === 0) {
        throw new Says("sized quote unavailable", { kind: "venue_down" });
      }
      const best = await quoteBestRoute(provider, pBase.chain, routes, sizedAmountIn);
      if (!best || best.amountOut <= 0n) {
        throw new Says("sized quote unavailable", { kind: "venue_down" });
      }
      const inHuman = Number(sizedAmountIn) / 10 ** baseDec;
      const outHuman = Number(best.amountOut) / 10 ** quoteDec;
      const px = (outHuman / inHuman).toFixed(Math.min(8, quoteDec));
      return { bid: px, ask: px, bid_size: null, ask_size: null, as_of: Date.now(), closed: false };
    } catch (e) {
      if (e instanceof Says && e.message === "sized quote unavailable") throw e;
      throw new Says("sized quote unavailable", { kind: "venue_down" });
    }
  }

  if (env?.wallet) {
    const provider = evm(env.wallet, pBase.chain);
    try {
      const routes = await discoverRoutes(provider, pBase.chain, pBase.wrappedAddress, pQuote.wrappedAddress);
      const amountIn = 10n ** BigInt(Math.max(0, baseDec - 2));
      const best = await quoteBestRoute(provider, pBase.chain, routes, amountIn);
      if (best && best.amountOut > 0n) {
        const inHuman = Number(amountIn) / 10 ** baseDec;
        const outHuman = Number(best.amountOut) / 10 ** quoteDec;
        const px = (outHuman / inHuman).toFixed(Math.min(8, quoteDec));
        return { bid: px, ask: px, bid_size: null, ask_size: null, as_of: Date.now(), closed: false };
      }
    } catch {
      // fall through to CoinMarketCap spot quote for unsized requests
    }
  }

  const q = await fetchCmcQuote(pair, null, env?.store, env?.THREAD_ENV?.COINMARKETCAP_API_KEY);
  return { bid: q.price, ask: q.price, bid_size: null, ask_size: null, as_of: q.as_of, closed: false };
}

async function quotes(input: { lists?: unknown[] } | undefined, env: ThreadEnv | undefined) {
  const items = [];
  for (const list of Array.isArray(input?.lists) ? input.lists : []) {
    try {
      const q = await quote({ assets: list }, env);
      items.push({ assets: list, quote: q });
    } catch (e) {
      items.push({ assets: list, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { items };
}

export async function bars(
  input: { assets?: unknown; interval?: string; from?: number; to?: number } | undefined,
  env: ThreadEnv | undefined,
) {
  const pair = Array.isArray(input?.assets) && input.assets.length === 2 ? input.assets.map(String) : null;
  const pBase = pair ? parseAssetId(pair[0]!) : null;
  const provider = env?.wallet && pBase ? evm(env.wallet, pBase.chain) : null;
  return fetchUniswapBars(input ?? {}, provider, env?.store, env?.THREAD_ENV?.COINMARKETCAP_API_KEY);
}

async function statement(_input: unknown, env: ThreadEnv | undefined) {
  if (!env?.wallet) {
    throw new Says("Uniswap wallet binding is not available", { kind: "unauthorized" });
  }
  const extraAssets: Array<{ asset: string; decimals: number }> = [];
  if (env.storage) {
    try {
      const book = (await recorded(env.storage, emptyOrders())) as OrderBook;
      for (const r of Object.values(book.orders)) {
        extraAssets.push(
          { asset: r.inAssetId, decimals: r.inDecimals },
          { asset: r.outAssetId, decimals: r.outDecimals },
        );
      }
    } catch {
      // ignore if storage is unavailable
    }
  }
  return buildStatement(env, extraAssets);
}

function buildTradeReportFromStatus(actionId: string, rec: OrderRecord, statusRes: unknown) {
  const mapped = mapCallsStatus(statusRes);
  const now = Date.now();
  if (mapped.state === "filled") {
    const fill = decodeReceiptFill({
      chain: rec.chain,
      receipts: mapped.receipts,
      orbAddress: rec.orbAddress,
      side: rec.side,
      inAssetId: rec.inAssetId,
      inTokenAddr: rec.inTokenAddr,
      inDecimals: rec.inDecimals,
      outAssetId: rec.outAssetId,
      outTokenAddr: rec.outTokenAddr,
      outDecimals: rec.outDecimals,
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

async function trade(called: Record<string, unknown>, env: ThreadEnv | undefined) {
  if (!called?.spot) {
    throw new Says("uniswap only supports spot trades", { kind: "refused" });
  }
  if (!env?.wallet) {
    throw new Says("Uniswap wallet binding is not available", { kind: "unauthorized" });
  }
  const actionId = String(called.action_id ?? "");
  if (!actionId) throw new Says("missing action_id", { kind: "refused" });

  const spot = called.spot as {
    assets?: unknown[];
    side?: "buy" | "sell";
  };
  if (!Array.isArray(spot.assets) || spot.assets.length !== 2) {
    throw new Says("trade requires spot.assets pair", { kind: "refused" });
  }
  const [baseAssetId, quoteAssetId] = spot.assets.map(String) as [string, string];
  const pBase = parseAssetId(baseAssetId);
  const pQuote = parseAssetId(quoteAssetId);
  if (!pBase || !pQuote || pBase.chain !== pQuote.chain) {
    throw new Says("trade assets must be on the same supported chain", { kind: "refused" });
  }

  let limits;
  try {
    limits = parseTradeLimits(called.limits as Record<string, unknown> | undefined, pBase.chain);
  } catch (e) {
    throw new Says(e instanceof Error ? e.message : String(e), { kind: "refused" });
  }

  const side: "buy" | "sell" = spot.side === "sell" ? "sell" : "buy";
  const inParsed = side === "buy" ? pQuote : pBase;
  const outParsed = side === "buy" ? pBase : pQuote;
  const inAssetId = side === "buy" ? quoteAssetId : baseAssetId;
  const outAssetId = side === "buy" ? baseAssetId : quoteAssetId;

  const provider = evm(env.wallet, pBase.chain);
  let accounts: string[];
  try {
    accounts = (await provider.request({ method: "eth_accounts", params: [] })) as string[];
  } catch (e) {
    if (isUnauthorizedChainError(e)) {
      await proposeChainToWallet(pBase.chain, env).catch(() => {});
      throw new Says(
        `${CHAINS[pBase.chain].name} is not enabled on this orb yet — approve the network request to trade on it.`,
        { kind: "unauthorized" },
      );
    }
    throw e;
  }
  const orbAddress = accounts?.[0] ? getAddress(accounts[0]) : null;
  if (!orbAddress) throw new Says("No wallet account connected for this orb", { kind: "unauthorized" });

  const routes = await discoverRoutes(provider, pBase.chain, inParsed.wrappedAddress, outParsed.wrappedAddress);
  let chosenRoute = routes[0];
  if (limits.exact === "out") {
    const bestOut = await quoteBestRouteExactOut(provider, pBase.chain, routes, limits.minOut);
    if (bestOut) chosenRoute = bestOut.route;
    else {
      const fallback = await quoteBestRoute(provider, pBase.chain, routes, limits.maxIn);
      if (fallback) chosenRoute = fallback.route;
    }
  } else {
    const bestIn = await quoteBestRoute(provider, pBase.chain, routes, limits.maxIn);
    if (bestIn) chosenRoute = bestIn.route;
  }
  if (!chosenRoute) {
    throw new Says(`No Uniswap v3 liquidity route on ${CHAINS[pBase.chain].name}`, { kind: "refused" });
  }

  const byId = await resolveAssetMeta([inAssetId, outAssetId], env);
  const inDecimals = byId.get(inAssetId)?.decimals ?? (inParsed.kind === "native" ? 18 : await readTokenDecimals(provider, inParsed.address));
  const outDecimals = byId.get(outAssetId)?.decimals ?? (outParsed.kind === "native" ? 18 : await readTokenDecimals(provider, outParsed.address));

  const calls = buildSwapCalls({
    chain: pBase.chain,
    orbAddress,
    route: chosenRoute,
    exact: limits.exact,
    nativeIn: inParsed.kind === "native",
    nativeOut: outParsed.kind === "native",
    amountInMax: limits.maxIn,
    amountOutMin: limits.minOut,
    deadline: BigInt(limits.expiry),
  });

  const requestId = `agx:${actionId}:1`;
  const rec: OrderRecord = {
    actionId,
    chain: pBase.chain,
    request_id: requestId,
    batch_id: null,
    orbAddress,
    side,
    assets: [baseAssetId, quoteAssetId],
    inAssetId,
    inTokenAddr: inParsed.address,
    inDecimals,
    outAssetId,
    outTokenAddr: outParsed.address,
    outDecimals,
    report: null,
  };

  // Atomically check burned/existing and claim in env.storage BEFORE wallet_sendCalls.
  const claimed = (await record(
    env.storage,
    (cur: OrderBook) => {
      if (cur.burned[actionId]) {
        throw new Says(`action ${actionId} was cancelled before sending`, { kind: "refused" });
      }
      if (cur.orders[actionId]) {
        return { skip: true, value: { existing: cur.orders[actionId] } };
      }
      return {
        next: { ...cur, orders: { ...cur.orders, [actionId]: rec } },
        value: { existing: null },
      };
    },
    emptyOrders(),
  )) as { existing: OrderRecord | null };

  if (claimed.existing) {
    if (claimed.existing.report) return claimed.existing.report;
    return status({ action_id: actionId }, env);
  }

  let batchId: string;
  inFlight.add(actionId);
  try {
    const sent = (await provider.request({
      method: "wallet_sendCalls",
      params: [{ version: "2.0.0", id: requestId, chainId: CHAINS[pBase.chain].chainHex, from: orbAddress, calls }],
    })) as { id?: string } | string;
    batchId = (typeof sent === "string" ? sent : sent?.id) ?? requestId;
  } finally {
    inFlight.delete(actionId);
  }

  await record(
    env.storage,
    (cur: OrderBook) => {
      const prev = cur.orders[actionId] ?? rec;
      return { ...cur, orders: { ...cur.orders, [actionId]: { ...prev, batch_id: batchId } } };
    },
    emptyOrders(),
  );

  let statusRes: unknown = { status: 100, receipts: [] };
  if (batchId) {
    try {
      const check = await provider.request({ method: "wallet_getCallsStatus", params: [batchId] });
      if (check && typeof check === "object") statusRes = check;
    } catch {
      // Keep resting if status check is temporarily unavailable
    }
  }

  let report: Record<string, unknown>;
  try {
    report = buildTradeReportFromStatus(actionId, { ...rec, batch_id: batchId }, statusRes);
  } catch {
    report = { action_id: actionId, state: "resting", side: rec.side, assets: rec.assets, simulated: false, at: Date.now() };
  }

  await record(
    env.storage,
    (cur: OrderBook) => {
      const prev = cur.orders[actionId] ?? { ...rec, batch_id: batchId };
      return { ...cur, orders: { ...cur.orders, [actionId]: { ...prev, batch_id: batchId, report } } };
    },
    emptyOrders(),
  );
  return report;
}

async function cancel(called: { target?: string; action_id?: string } | undefined, env: ThreadEnv | undefined) {
  const target = String(called?.target ?? called?.action_id ?? "");
  const existing = (await record(
    env?.storage,
    (cur: OrderBook) => {
      if (cur.orders[target]) {
        return { skip: true, value: cur.orders[target] };
      }
      return {
        next: { ...cur, burned: { ...cur.burned, [target]: true } },
        value: null,
      };
    },
    emptyOrders(),
  )) as OrderRecord | null;
  if (existing) {
    return existing.report ?? { action_id: called?.action_id ?? target, state: "resting", simulated: false, at: Date.now() };
  }
  return { action_id: called?.action_id ?? target, state: "cancelled", simulated: false, at: Date.now() };
}

async function status(input: { action_id?: string } | undefined, env: ThreadEnv | undefined) {
  const action_id = String(input?.action_id ?? "");
  let rec: OrderRecord | undefined = ((await recorded(env?.storage, emptyOrders())) as OrderBook).orders[action_id];
  if (!rec) {
    rec = (await record(
      env?.storage,
      (cur: OrderBook) => {
        if (cur.orders[action_id]) {
          return { skip: true, value: cur.orders[action_id] };
        }
        return {
          next: { ...cur, burned: { ...cur.burned, [action_id]: true } },
          value: null,
        };
      },
      emptyOrders(),
    )) as OrderRecord | undefined;
    if (!rec) {
      return { action_id, state: "not_found", simulated: false, at: Date.now() };
    }
  }
  if (inFlight.has(action_id)) {
    return { action_id, state: "resting", side: rec.side, assets: rec.assets, simulated: false, at: Date.now() };
  }
  if (!env?.wallet) {
    throw new Says("Uniswap wallet binding is not available", { kind: "unauthorized" });
  }
  const provider = evm(env.wallet, rec.chain);
  const lookupId = rec.batch_id ?? rec.request_id;
  try {
    const res = await provider.request({ method: "wallet_getCallsStatus", params: [lookupId] });
    const report = buildTradeReportFromStatus(action_id, rec, res);
    await record(
      env.storage,
      (cur: OrderBook) => {
        const prev = cur.orders[action_id] ?? rec;
        return {
          ...cur,
          orders: { ...cur.orders, [action_id]: { ...prev, batch_id: prev.batch_id ?? lookupId, report } },
        };
      },
      emptyOrders(),
    );
    return report;
  } catch (e) {
    if (isUnknownBatchError(e) && !inFlight.has(action_id)) {
      await record(
        env.storage,
        (cur: OrderBook) => {
          const { [action_id]: _, ...orders } = cur.orders;
          return { ...cur, orders, burned: { ...cur.burned, [action_id]: true } };
        },
        emptyOrders(),
      );
      return { action_id, state: "not_found", simulated: false, at: Date.now() };
    }
    throw new Says(`Uniswap can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

interface WatchedRoom {
  name?: string;
  last?: number;
}

let watchedRooms: WatchedRoom[] = [];
const lastPublishedBarTime = new Map<string, number>();
const joinedBarRooms = new Set<string>();
const STATEMENT_ROOM = "statement.uniswap";
const BAR_CLOCK_ROOMS = new Set(["clock.1m", "clock.5m", "clock.15m", "clock.1h", "clock.4h", "clock.1d"]);
let clockBusy = false;
let barClockBusy = false;

export function setWatchedRooms(rooms: WatchedRoom[]) {
  watchedRooms = Array.isArray(rooms) ? rooms : [];
  lastPublishedBarTime.clear();
  joinedBarRooms.clear();
}

function parsePairFromRoom(roomName: string): [string, string] | null {
  const m = roomName.match(/^market\.uniswap\.(.+?)\.(?:quote|bar\.[0-9]+[mhdw])$/);
  if (!m) return null;
  const parts = m[1]!.split("-");
  if (parts.length !== 2) return null;
  try {
    return [decodeURIComponent(parts[0]!), decodeURIComponent(parts[1]!)];
  } catch {
    return [parts[0]!, parts[1]!];
  }
}

export async function runClockTick(env: ThreadEnv | undefined) {
  if (clockBusy) return;
  clockBusy = true;
  try {
    // 1. Broadcast statement.uniswap (or publishError if wallet unavailable)
    try {
      const st = await statement({}, env);
      publish(STATEMENT_ROOM, [st], { time: st.as_of });
    } catch (e) {
      if (e instanceof Says && e.kind) publishError(STATEMENT_ROOM, e);
    }

    // 2. Poll watched market.uniswap.*.quote rooms (bars are polled on clock.1m via runBarTick)
    for (const r of watchedRooms) {
      const name = r?.name ?? "";
      if (!name.startsWith("market.uniswap.") || !name.endsWith(".quote")) continue;
      const pair = parsePairFromRoom(name);
      if (!pair) continue;
      try {
        const q = await quote({ assets: pair }, env);
        publish(name, [q], { time: q.as_of });
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(name, e);
      }
    }

    // 3. Poll resting orders in env.storage and publish settled reports as [report]
    if (env?.wallet && env?.storage) {
      const book = (await recorded(env.storage, emptyOrders())) as OrderBook;
      for (const rec of Object.values(book.orders)) {
        const curState = (rec.report as { state?: string } | null)?.state;
        if (curState === "filled" || curState === "rejected" || inFlight.has(rec.actionId)) continue;
        inFlight.add(rec.actionId);
        try {
          const provider = evm(env.wallet, rec.chain);
          const lookupId = rec.batch_id ?? rec.request_id;
          const statusRes = await provider.request({ method: "wallet_getCallsStatus", params: [lookupId] });
          const report = buildTradeReportFromStatus(rec.actionId, rec, statusRes);
          if (report.state !== "resting") {
            await record(
              env.storage,
              (b: OrderBook) => {
                const prev = b.orders[rec.actionId] ?? rec;
                return { ...b, orders: { ...b.orders, [rec.actionId]: { ...prev, report } } };
              },
              emptyOrders(),
            );
            publish("orders.uniswap.report", [report], { time: report.at });
          }
        } catch (e) {
          if (e instanceof Says && e.kind) publishError("orders.uniswap.report", e);
        } finally {
          inFlight.delete(rec.actionId);
        }
      }
    }
  } finally {
    clockBusy = false;
  }
}

export async function runBarTick(env: ThreadEnv | undefined, clockInterval?: string) {
  if (barClockBusy) return;
  barClockBusy = true;
  try {
    const now = Date.now();
    for (const r of watchedRooms) {
      const name = r?.name ?? "";
      if (!name.startsWith("market.uniswap.")) continue;
      const interval = name.match(/\.bar\.([0-9]+[mhdw])$/)?.[1];
      if (!interval) continue;
      if (clockInterval && clockInterval !== "1m" && interval !== clockInterval) continue;
      const pair = parsePairFromRoom(name);
      if (!pair) continue;
      const step = stepMsOf(interval) ?? msOf(interval);
      if (!Number.isFinite(step) || step <= 0) continue;
      const last = Math.max(1, Number(r?.last) || 1);
      const pBase = parseAssetId(pair[0]);
      const provider = env?.wallet && pBase ? evm(env.wallet, pBase.chain) : null;
      try {
        const oldestFirst = await fetchUniswapKeptBars(
          { assets: pair, interval, from: now - last * step, to: now },
          provider,
          env?.store,
          env?.THREAD_ENV?.COINMARKETCAP_API_KEY,
          now,
        );
        if (env?.store && oldestFirst.length) {
          await keep(env.store, { source: "uniswap", assets: pair, interval }, oldestFirst);
        }
        const joinedBefore = joinedBarRooms.has(name);
        const prevPublished = lastPublishedBarTime.get(name) ?? -1;
        if (!oldestFirst.length) {
          joinedBarRooms.add(name);
          continue;
        }
        const newestTime = oldestFirst[oldestFirst.length - 1]!.time;
        if (!joinedBefore || newestTime > prevPublished) {
          joinedBarRooms.add(name);
          lastPublishedBarTime.set(name, newestTime);
          publish(name, ...barList(oldestFirst, last));
        }
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(name, e);
      }
    }
  } finally {
    barClockBusy = false;
  }
}

export default thread({
  serves: {
    assets: (input: Record<string, unknown>, env: ThreadEnv) => queryAssets(input ?? {}, env),
    instruments: (input: { assets?: unknown }, env: ThreadEnv) => instruments(input ?? {}, env),
    quote: (input: { assets?: unknown; size?: { amount?: string; decimals?: number } }, env: ThreadEnv) => quote(input ?? {}, env),
    quotes: (input: { lists?: unknown[] }, env: ThreadEnv) => quotes(input ?? {}, env),
    bars: (input: { assets?: unknown; interval?: string; from?: number; to?: number }, env: ThreadEnv) => bars(input ?? {}, env),
    statement: (input: unknown, env: ThreadEnv) => statement(input, env),
    trade: (input: Record<string, unknown>, env: ThreadEnv) => trade(input ?? {}, env),
    status: (input: { action_id?: string }, env: ThreadEnv) => status(input ?? {}, env),
    cancel: (input: { target?: string; action_id?: string }, env: ThreadEnv) => cancel(input ?? {}, env),
    add_network: (input: { network?: unknown }, env: ThreadEnv) => addNetworkTool(input ?? {}, env),
  },
  onRooms(rooms: WatchedRoom[]) {
    watchedRooms = Array.isArray(rooms) ? rooms : [];
  },
  on(room: string, _body: unknown, env: ThreadEnv) {
    if (room === "clock.5s") {
      void runClockTick(env).catch((e) => {
        console.error(`uniswap clock.5s failed: ${e instanceof Error ? e.message : String(e)}`);
      });
      return;
    }
    if (BAR_CLOCK_ROOMS.has(room)) {
      const interval = room.slice("clock.".length);
      void runBarTick(env, interval).catch((e) => {
        console.error(`uniswap ${room} failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
  },
});
