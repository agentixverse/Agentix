/**
 * Phoenix Eternal isolated perpetual futures thread on Solana.
 */
if (typeof (globalThis as { isSecureContext?: boolean }).isSecureContext === "undefined") {
  (globalThis as { isSecureContext?: boolean }).isSecureContext = true;
}

import { Says, publish, publishError, record, recorded, solana, thread, barItem, barList, keptBars, keep, msOf } from "agentix:thread";
import { address, type Instruction } from "@solana/kit";
import {
  baseLots,
  buildCancelAllIx,
  buildCancelConditionalOrderIx,
  buildCreateConditionalOrdersAccountIx,
  buildPlaceLimitOrderIx,
  buildPlaceMarketOrderIx,
  buildPlacePositionConditionalOrderIx,
  buildPlacePostOnlyOrderIx,
  buildReallocTraderIx,
  buildRegisterTraderIx,
  buildSignAndSendOnly,
  buildSyncParentToChildIx,
  buildTransferCollateralChildToParentIx,
  buildTransferCollateralIx,
  computeAvgPriceString,
  Direction,
  estimateNotionalQuoteLots,
  getPhoenixConditionalOrdersAddress,
  loadExchangeCatalog,
  MAX_ISOLATED_SUBACCOUNTS,
  OrderFlags,
  orderPriceUsdToTicksWithMarketParams,
  PHOENIX_PROGRAM_ID,
  quoteLots,
  readOrderbook,
  readTraderAccounts,
  rpcGetAccountBytes,
  rpcGetSignatureStatus,
  rpcGetSignaturesForAddress,
  rpcGetTransaction,
  SelfTradeBehavior,
  Side,
  SOLANA_MAINNET,
  StopLossOrderKind,
  ticks,
  ticksToPriceString,
  waitForSignatureConfirmation,
  type AssetItem,
  type Authority,
  type ExchangeCatalog,
  type MarketInfo,
  type PhoenixProgramAddress,
  type SolanaWalletClient,
  type Trader,
} from "./phoenix";
import {
  clientOrderIdToHex,
  extractExecutionFromTransaction,
  type ExecutionSummary,
  type SolanaJsonTransaction,
} from "./events";
import {
  fetchVenueBars,
  fetchVenueMark,
  newestFirstToolItems,
  PHOENIX_API_BASE,
  PHOENIX_FUNDING_PATH,
  PHOENIX_MARKETS_PATH,
  type BarItem,
} from "./bars";

interface ThreadEnv {
  wallet?: unknown;
  store?: unknown;
  storage?: unknown;
}

interface StoredOrder {
  actionId: string;
  status: "claimed" | "sent" | "settled";
  signature: string | null;
  clientOrderIdHex: string;
  subaccountIndex: number;
  childAddress: string;
  assets: [string, string];
  assetId: number;
  side: "long" | "short";
  reduceOnly: boolean;
  requestedLots: string;
  parentCollateralBefore: string;
  childCollateralBefore: string;
  childBaseBefore: string;
  childVirtualQuoteBefore?: string;
  createdAt: number;
  report: Record<string, unknown> | null;
  orderType?: "market" | "limit" | "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit";
  priceTicks?: string;
  triggerTicks?: string;
  kind?: "resting" | "conditional";
}

interface OrderBookState {
  orders: Record<string, StoredOrder>;
  burned: Record<string, boolean>;
}

const emptyState = (): OrderBookState => ({ orders: {}, burned: {} });

let lastAsOf = 0;
function monotonicNow(): number {
  const now = Date.now();
  lastAsOf = now > lastAsOf ? now : lastAsOf + 1;
  return lastAsOf;
}

function isWalletUnavailableError(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  const msg = String(err?.message ?? e ?? "");
  return (
    err?.code === 4100 ||
    err?.cause?.code === 4100 ||
    /4100|unauthorized|not approved|wallet binding|no wallet|not connected/i.test(msg)
  );
}

function getWalletClient(env: ThreadEnv | undefined): SolanaWalletClient {
  if (!env?.wallet) {
    throw new Says("Phoenix wallet binding is not available", { kind: "unauthorized" });
  }
  return solana(env.wallet, SOLANA_MAINNET) as SolanaWalletClient;
}

async function getCatalogOrFallback(env: ThreadEnv | undefined, forceRefresh = false): Promise<ExchangeCatalog> {
  if (!env?.wallet) {
    return loadExchangeCatalog(null);
  }
  try {
    const provider = getWalletClient(env);
    return await loadExchangeCatalog(provider, forceRefresh);
  } catch (e) {
    if (isWalletUnavailableError(e)) {
      return loadExchangeCatalog(null);
    }
    return loadExchangeCatalog(null);
  }
}

async function getLiveCatalog(env: ThreadEnv | undefined, forceRefresh = false): Promise<{
  provider: SolanaWalletClient;
  catalog: ExchangeCatalog;
}> {
  const provider = getWalletClient(env);
  try {
    const catalog = await loadExchangeCatalog(provider, forceRefresh);
    return { provider, catalog };
  } catch (e) {
    if (isWalletUnavailableError(e)) {
      throw new Says("Phoenix wallet binding is not available", { kind: "unauthorized" });
    }
    throw new Says(`Phoenix RPC unavailable: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

async function connectOrbAddress(provider: SolanaWalletClient): Promise<Authority> {
  try {
    const accounts = await provider.connect();
    const pubkey = accounts?.[0]?.address ?? provider.address;
    if (!pubkey) {
      throw new Says("No Solana wallet account connected for this orb", { kind: "unauthorized" });
    }
    return address(pubkey) as Authority;
  } catch (e) {
    if (e instanceof Says) throw e;
    if (isWalletUnavailableError(e)) {
      throw new Says("Phoenix wallet binding is not available", { kind: "unauthorized" });
    }
    throw new Says(`Failed to connect Solana wallet: ${e instanceof Error ? e.message : String(e)}`, {
      kind: "unauthorized",
    });
  }
}

function findMarket(catalog: ExchangeCatalog, rawAssets: unknown): MarketInfo {
  if (!Array.isArray(rawAssets) || rawAssets.length !== 2) {
    throw new Says("Expected a 2-asset perp pair [tracked, settle]", { kind: "refused" });
  }
  const tracked = String(rawAssets[0]);
  const settle = String(rawAssets[1]);
  const market = catalog.byTrackedAsset.get(tracked);
  if (!market || market.settleAsset !== settle) {
    throw new Says(`Unknown Phoenix perpetual market: ${tracked} / ${settle}`, { kind: "refused" });
  }
  return market;
}

function findPosition(trader: Trader | null, assetId: number) {
  if (!trader) return null;
  const target = BigInt(assetId);
  for (const entry of trader.positions.entries) {
    if (entry.key === target) return entry.value;
  }
  return null;
}

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function actionIdToClientOrderId(actionId: string): bigint {
  let h = 14695981039346656037n;
  for (let i = 0; i < actionId.length; i++) {
    h ^= BigInt(actionId.charCodeAt(i));
    h = (h * 1099511628211n) & 0xffffffffffffffffn;
  }
  return h === 0n ? 1n : h;
}

// ── Tool: assets ─────────────────────────────────────────────────────────────

async function assets(
  input: { assets?: string[]; query?: string; limit?: number; cursor?: string } | undefined,
  env: ThreadEnv | undefined,
) {
  const catalog = await getCatalogOrFallback(env);
  const all: AssetItem[] = [catalog.settleAssetItem, ...catalog.markets.map((m) => m.assetItem)];

  let filtered = all;
  if (Array.isArray(input?.assets) && input.assets.length > 0) {
    const wanted = new Set(input.assets.map(String));
    filtered = filtered.filter((item) => wanted.has(item.asset));
  }
  if (typeof input?.query === "string" && input.query.trim()) {
    const q = input.query.trim().toLowerCase();
    filtered = filtered.filter(
      (item) =>
        item.symbol.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.asset.toLowerCase().includes(q),
    );
  }

  const offset = input?.cursor ? Math.max(0, Number.parseInt(input.cursor, 10) || 0) : 0;
  const limit = input?.limit ? Math.max(1, Math.min(200, Number(input.limit))) : 100;
  const page = filtered.slice(offset, offset + limit);
  const next = offset + limit < filtered.length ? String(offset + limit) : null;

  return {
    items: page,
    next,
    as_of: monotonicNow(),
  };
}

// ── Tool: instruments ────────────────────────────────────────────────────────

async function instruments(input: { assets?: unknown } | undefined, env: ThreadEnv | undefined) {
  const catalog = await getCatalogOrFallback(env);
  if (input && input.assets !== undefined) {
    const market = findMarket(catalog, input.assets);
    return market.instrument;
  }
  return catalog.markets.map((m) => m.instrument);
}

// ── Tool: quote & quotes ─────────────────────────────────────────────────────

async function quote(input: { assets?: unknown } | undefined, env: ThreadEnv | undefined) {
  const { provider, catalog } = await getLiveCatalog(env);
  const market = findMarket(catalog, input?.assets);
  const book = await readOrderbook(provider, market);
  return {
    bid: book.bestBid,
    ask: book.bestAsk,
    bid_size: book.bestBidSize,
    ask_size: book.bestAskSize,
    as_of: monotonicNow(),
    closed: false,
  };
}

async function quotes(input: { lists?: unknown[] } | undefined, env: ThreadEnv | undefined) {
  const lists = Array.isArray(input?.lists) ? input.lists : [];
  // Fail fast with unauthorized if wallet is not bound
  await getLiveCatalog(env);
  const items = [];
  for (const list of lists) {
    try {
      const q = await quote({ assets: list }, env);
      items.push({ assets: list, quote: q });
    } catch (e) {
      items.push({ assets: list, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { items };
}

// ── Tool: depth ──────────────────────────────────────────────────────────────

async function depth(input: { assets?: unknown; levels?: number } | undefined, env: ThreadEnv | undefined) {
  const { provider, catalog } = await getLiveCatalog(env);
  const market = findMarket(catalog, input?.assets);
  const book = await readOrderbook(provider, market);
  const maxLevels = input?.levels ? Math.max(1, Math.min(100, Number(input.levels))) : 20;
  return {
    bids: book.bids.slice(0, maxLevels),
    asks: book.asks.slice(0, maxLevels),
    as_of: monotonicNow(),
  };
}

// ── Tool: statement ──────────────────────────────────────────────────────────

async function statement(_input: unknown, env: ThreadEnv | undefined) {
  const { provider, catalog } = await getLiveCatalog(env);
  const orbAddress = await connectOrbAddress(provider);

  const indices = Array.from({ length: MAX_ISOLATED_SUBACCOUNTS + 1 }, (_, i) => i);
  const accounts = await readTraderAccounts(provider, orbAddress, indices);

  let totalCollateral = 0n;
  const positions: Array<Record<string, unknown>> = [];

  for (const acc of accounts) {
    if (!acc.trader) continue;
    const collateral = BigInt(acc.trader.state.quoteLotCollateral);
    totalCollateral += collateral;

    if (acc.subaccountIndex === 0) continue;

    for (const entry of acc.trader.positions.entries) {
      const basePos = BigInt(entry.value.baseLotPosition);
      if (basePos === 0n) continue;
      const market = catalog.byAssetId.get(Number(entry.key));
      if (!market) continue;

      const absBase = absBigInt(basePos);
      const absVirtualQuote = absBigInt(BigInt(entry.value.virtualQuoteLotPosition));
      const entryPrice = computeAvgPriceString(
        absVirtualQuote,
        absBase,
        market.baseLotDecimals,
        market.quoteDecimals,
      );

      const posObj: Record<string, unknown> = {
        assets: [market.trackedAsset, market.settleAsset],
        side: basePos > 0n ? "long" : "short",
        qty: {
          amount: absBase.toString(),
          asset: market.trackedAsset,
          decimals: Math.max(0, market.baseLotDecimals),
        },
        position_id: String(acc.subaccountIndex),
        entry_price: entryPrice,
        margin: {
          amount: collateral.toString(),
          asset: market.settleAsset,
          decimals: market.quoteDecimals,
        },
      };

      if (collateral > 0n && absVirtualQuote > 0n) {
        const lev = Number(absVirtualQuote) / Number(collateral);
        if (Number.isFinite(lev) && lev > 0) {
          posObj.leverage = Math.round(lev * 100) / 100;
        }
      }

      // Perp enrichment (existing fields untouched): uPnL, liquidation price, funding.
      const isLong = basePos > 0n;
      if (market.finalizedMarkPriceTicks > 0n) {
        const upnl = computeUnrealizedPnlQuoteLots({
          isLong,
          absBaseLots: absBase,
          absVirtualQuoteLots: absVirtualQuote,
          markPriceTicks: market.finalizedMarkPriceTicks,
          tickSize: market.tickSize,
        });
        posObj.unrealized_pnl = { amount: upnl.toString(), asset: market.settleAsset, decimals: market.quoteDecimals };
        const qtyUnits = Number(absBase) / 10 ** Math.max(0, market.baseLotDecimals);
        const marginUsd = Number(collateral) / 10 ** market.quoteDecimals;
        const liq = computeLiquidationPriceString({
          isLong,
          entryPrice,
          qtyUnits,
          marginUsd,
          maintenanceBps: market.riskFactors.maintenanceBps,
        });
        if (liq !== null) posObj.liquidation_price = liq;
      }
      const fundingLots = BigInt(entry.value.accumulatedFundingForActivePosition ?? 0n);
      posObj.unsettled_funding = { amount: fundingLots.toString(), asset: market.settleAsset, decimals: market.quoteDecimals };

      positions.push(posObj);
    }
  }

  return {
    as_of: monotonicNow(),
    address: String(orbAddress),
    balances: [
      {
        amount: totalCollateral.toString(),
        asset: catalog.settleAsset,
        decimals: catalog.quoteDecimals,
      },
    ],
    positions,
    fees: {
      maker_bps: 0.5,
      taker_bps: 3.5,
      fee_in: "quote",
    },
  };
}

// ── Execution report & crash-safe recovery helpers ───────────────────────────

export function isPreSendRefusal(e: unknown): boolean {
  const err = e as { code?: number; cause?: { code?: number }; message?: string } | null;
  const code = err?.code ?? err?.cause?.code;
  // Explicit RPC/transport/internal error (-32603) may occur after broadcast; never drop the claim.
  if (code === -32603) return false;
  if (code === 4100) return true;
  if (e instanceof Says && (e.kind === "refused" || e.kind === "unauthorized")) return true;
  if (isWalletUnavailableError(e)) return true;
  const msg = String(err?.message ?? e ?? "");
  if (/econnrefused|connection refused|timed out|timeout|network error|fetch failed/i.test(msg)) {
    return false;
  }
  return /simulation failed|freeze|rejected by user|user rejected|insufficient funds|blockhash not found/i.test(
    msg,
  );
}

function restingReport(order: Pick<StoredOrder, "actionId" | "assets" | "side">): Record<string, unknown> {
  return {
    action_id: order.actionId,
    state: "resting",
    assets: order.assets,
    side: order.side,
    simulated: false,
    at: monotonicNow(),
  };
}

function computeImmutableRealizedPnl(order: StoredOrder, exec: ExecutionSummary): bigint {
  // Primary source: immutable on-chain `PnL` events (disc 37) filtered strictly to our child Trader PDA
  // and market assetId (never summing counterparty maker PnL events emitted in the same transaction).
  const ownPnlEvents = exec.pnlEvents.filter(
    (ev) => ev.traderAccount === order.childAddress && ev.assetId === order.assetId,
  );
  if (ownPnlEvents.length > 0) {
    let sum = 0n;
    for (const ev of ownPnlEvents) {
      sum += ev.realizedPnlQuoteLots;
    }
    return sum;
  }

  // Deterministic fallback if no PnL event was present (e.g. legacy synthetic fixtures): derive from
  // immutable claim-time cost basis (childBaseBefore, childVirtualQuoteBefore) + confirmed fill lots.
  if (order.reduceOnly && exec.baseLotsFilled > 0n && order.childVirtualQuoteBefore !== undefined) {
    const baseBefore = BigInt(order.childBaseBefore);
    const vQuoteBefore = BigInt(order.childVirtualQuoteBefore);
    const deltaBase = order.side === "long" ? exec.baseLotsFilled : -exec.baseLotsFilled;
    const fillVQuote = order.side === "long" ? -exec.quoteLotsFilled : exec.quoteLotsFilled;
    if (baseBefore !== 0n && ((baseBefore > 0n && deltaBase < 0n) || (baseBefore < 0n && deltaBase > 0n))) {
      const absBase = absBigInt(baseBefore);
      const absDelta = absBigInt(deltaBase);
      const baseToClose = absDelta > absBase ? -baseBefore : deltaBase;
      const quoteToClose = (fillVQuote * baseToClose) / deltaBase;
      const quoteToEnter = (vQuoteBefore * baseToClose) / baseBefore;
      let pnl = quoteToClose - quoteToEnter;
      if (baseBefore + baseToClose === 0n) {
        pnl += vQuoteBefore + quoteToEnter;
      }
      return pnl;
    }
  }

  return 0n;
}

export function buildExecutionReport(
  order: StoredOrder,
  market: MarketInfo,
  exec: ExecutionSummary,
): Record<string, unknown> {
  const baseLotDecimals = Math.max(0, market.baseLotDecimals);
  if (exec.txErr !== null) {
    return {
      action_id: order.actionId,
      state: "rejected",
      assets: order.assets,
      side: order.side,
      filled: {
        amount: "0",
        asset: market.trackedAsset,
        decimals: baseLotDecimals,
      },
      moved: [],
      simulated: false,
      at: monotonicNow(),
    };
  }

  const feeQuoteLots = exec.feeInQuoteLots;

  if (exec.baseLotsFilled === 0n) {
    const zeroMoved =
      feeQuoteLots > 0n
        ? [
            {
              amount: (-feeQuoteLots).toString(),
              asset: market.settleAsset,
              decimals: market.quoteDecimals,
            },
          ]
        : [];
    return {
      action_id: order.actionId,
      state: "cancelled",
      assets: order.assets,
      side: order.side,
      filled: {
        amount: "0",
        asset: market.trackedAsset,
        decimals: baseLotDecimals,
      },
      moved: zeroMoved,
      simulated: false,
      at: monotonicNow(),
    };
  }

  const avgPrice = computeAvgPriceString(
    exec.quoteLotsFilled,
    exec.baseLotsFilled,
    market.baseLotDecimals,
    market.quoteDecimals,
  );
  const realizedPnlQuoteLots = computeImmutableRealizedPnl(order, exec);
  const netCollateralDelta = realizedPnlQuoteLots - feeQuoteLots;
  const moved =
    netCollateralDelta !== 0n
      ? [
          {
            amount: netCollateralDelta.toString(),
            asset: market.settleAsset,
            decimals: market.quoteDecimals,
          },
        ]
      : [];

  return {
    action_id: order.actionId,
    state: "filled",
    assets: order.assets,
    side: order.side,
    filled: {
      amount: exec.baseLotsFilled.toString(),
      asset: market.trackedAsset,
      decimals: baseLotDecimals,
    },
    price: avgPrice,
    ...(feeQuoteLots > 0n
      ? {
          fee: {
            amount: feeQuoteLots.toString(),
            asset: market.settleAsset,
            decimals: market.quoteDecimals,
          },
        }
      : {}),
    ...(order.reduceOnly
      ? {
          pnl: {
            amount: realizedPnlQuoteLots.toString(),
            asset: market.settleAsset,
            decimals: market.quoteDecimals,
          },
        }
      : {}),
    moved,
    simulated: false,
    at: monotonicNow(),
  };
}

async function findSignatureByClientOrderId(
  provider: SolanaWalletClient,
  childAddress: string,
  clientOrderIdHex: string,
): Promise<{ signature: string; tx: SolanaJsonTransaction } | null> {
  const sigs = await rpcGetSignaturesForAddress(provider, childAddress, 15);
  const programId = String(PHOENIX_PROGRAM_ID);
  for (const item of sigs) {
    const rawTx = (await rpcGetTransaction(provider, item.signature, 1)) as SolanaJsonTransaction | null;
    if (!rawTx) continue;
    const exec = extractExecutionFromTransaction(rawTx, programId);
    if (exec.matchedClientOrderIds.includes(clientOrderIdHex)) {
      return { signature: item.signature, tx: rawTx };
    }
  }
  return null;
}

export async function recoverOrder(
  provider: SolanaWalletClient,
  catalog: ExchangeCatalog,
  orbAddress: Authority,
  order: StoredOrder,
  env: ThreadEnv | undefined,
  opts: { waitForConfirm: boolean },
): Promise<Record<string, unknown>> {
  if (order.report) return order.report;

  let sig = order.signature;
  let prefetchedTx: SolanaJsonTransaction | null = null;

  if (!sig) {
    const found = await findSignatureByClientOrderId(provider, order.childAddress, order.clientOrderIdHex);
    if (!found) {
      return restingReport(order);
    }
    sig = found.signature;
    prefetchedTx = found.tx;
    if (env?.storage) {
      await record(
        env.storage,
        (cur: OrderBookState) => {
          const prev = cur.orders[order.actionId] ?? order;
          return {
            ...cur,
            orders: {
              ...cur.orders,
              [order.actionId]: { ...prev, status: "sent", signature: sig },
            },
          };
        },
        emptyState(),
      );
    }
  }

  if (opts.waitForConfirm) {
    if (!prefetchedTx) {
      const conf = await waitForSignatureConfirmation(provider, sig);
      if (!conf.confirmed) {
        return restingReport(order);
      }
    }
  } else if (!prefetchedTx) {
    const st = await rpcGetSignatureStatus(provider, sig);
    const isDone =
      st !== null &&
      ((st.err !== null && st.err !== undefined) ||
        st.confirmationStatus === "confirmed" ||
        st.confirmationStatus === "finalized");
    if (!isDone) {
      return restingReport(order);
    }
  }

  const tx = prefetchedTx ?? ((await rpcGetTransaction(provider, sig)) as SolanaJsonTransaction | null);
  if (!tx) {
    return restingReport(order);
  }

  const exec = extractExecutionFromTransaction(tx, String(PHOENIX_PROGRAM_ID));
  const market = catalog.byAssetId.get(order.assetId) ?? findMarket(catalog, order.assets);
  const report = buildExecutionReport(order, market, exec);

  if (env?.storage) {
    await record(
      env.storage,
      (cur: OrderBookState) => {
        const prev = cur.orders[order.actionId] ?? order;
        return {
          ...cur,
          orders: {
            ...cur.orders,
            [order.actionId]: { ...prev, status: "settled", signature: sig, report },
          },
        };
      },
      emptyState(),
    );
  }

  return report;
}

// ── Public API helpers (no wallet needed) ────────────────────────────────────

async function fetchJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new Says(`Phoenix public API can't be reached: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const msg = body && typeof body === "object" && "error" in (body as Record<string, unknown>)
      ? String((body as Record<string, unknown>).error)
      : `Phoenix public API said ${res.status}`;
    throw new Says(msg, { kind: "venue_down" });
  }
  return body;
}

interface PublicMarket {
  symbol: string;
  fundingIntervalSeconds?: number;
  leverageTiers?: Array<{ maxLeverage?: number; maxSizeBaseLots?: number | string }>;
  riskFactors?: { maintenanceBps?: number; cancelOrderBps?: number; backstopBps?: number; upnlBps?: number };
}

async function fetchPublicMarkets(): Promise<PublicMarket[]> {
  const body = await fetchJson(`${PHOENIX_API_BASE}${PHOENIX_MARKETS_PATH}`);
  return Array.isArray(body) ? (body as PublicMarket[]) : [];
}

interface FundingPoint { timestamp: number; fundingRate: string; markPrice?: string }

async function fetchPublicFunding(): Promise<Map<string, FundingPoint[]>> {
  const body = (await fetchJson(`${PHOENIX_API_BASE}${PHOENIX_FUNDING_PATH}`)) as { series?: Array<{ symbol?: string; points?: FundingPoint[] }> };
  const out = new Map<string, FundingPoint[]>();
  for (const s of body?.series ?? []) {
    if (typeof s?.symbol === "string" && Array.isArray(s?.points)) out.set(s.symbol, s.points);
  }
  return out;
}

function tickerOf(assets: [string, string]): string {
  // `phoenix:SOL` -> `SOL`.
  const tracked = String(assets[0] ?? "");
  const idx = tracked.lastIndexOf(":");
  return (idx >= 0 ? tracked.slice(idx + 1) : tracked).toUpperCase();
}

function cleanPriceString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return /^\d+(\.\d{1,18})?$/.test(t) ? t : null;
}

function cleanRateString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return /^-?\d+(\.\d{1,18})?$/.test(v.trim()) ? v.trim() : null;
}

// ── Tool: bars ────────────────────────────────────────────────────────────────

const VENUE_STREAM = "phoenix";

async function venueBars(assets: [string, string], interval: string, from: number, to: number): Promise<BarItem[]> {
  const ticker = tickerOf(assets);
  try {
    return await fetchVenueBars((url: string) => fetchJson(url), ticker, interval, from, to);
  } catch (e) {
    if (e instanceof Says) throw e;
    throw new Says(`Phoenix bars failed: ${e instanceof Error ? e.message : String(e)}`, { kind: "venue_down" });
  }
}

async function barsTool(input: { assets?: unknown; interval?: unknown; from?: unknown; to?: unknown; limit?: unknown } | undefined, env: ThreadEnv | undefined) {
  if (!Array.isArray(input?.assets) || input.assets.length !== 2) {
    throw new Says("Expected a 2-asset perp pair [tracked, settle]", { kind: "refused" });
  }
  const assets = input.assets as [string, string];
  const interval = typeof input?.interval === "string" ? input.interval : "";
  const from = Number(input?.from);
  const to = Number(input?.to);
  if (!interval || !Number.isFinite(msOf(interval)) || !(from < to)) {
    throw new Says("interval, from and to are required", { kind: "refused" });
  }
  const oldestFirst = await keptBars(env?.store, { source: VENUE_STREAM, assets, interval, from, to }, (lo, hi) => venueBars(assets, interval, lo, hi));
  const limit = input?.limit !== undefined ? Number(input.limit) : undefined;
  return newestFirstToolItems(oldestFirst as unknown as BarItem[], limit);
}

// ── Tool: mark ────────────────────────────────────────────────────────────────

async function markTool(input: { assets?: unknown; at?: unknown } | undefined, env: ThreadEnv | undefined) {
  if (!Array.isArray(input?.assets) || input.assets.length !== 2) {
    throw new Says("Expected a 2-asset perp pair [tracked, settle]", { kind: "refused" });
  }
  const assets = input.assets as [string, string];
  const at = input?.at !== undefined ? Number(input.at) : undefined;
  if (env?.wallet) {
    try {
      const catalog = await getCatalogOrFallback(env);
      const market = findMarket(catalog, assets);
      // The fallback catalog (no live RPC) carries zero ticks: distrust it and
      // fall through to the public fallback, which is live.
      if (market.finalizedMarkPriceTicks <= 0n) throw new Error("no live on-chain mark");
      const mark = ticksToPriceString(market.finalizedMarkPriceTicks, market.tickSize, Math.max(0, market.baseLotDecimals), market.quoteDecimals);
      const index = market.lastKnownIndexPriceTicks != null && market.lastKnownIndexPriceTicks > 0n
        ? ticksToPriceString(market.lastKnownIndexPriceTicks, market.tickSize, Math.max(0, market.baseLotDecimals), market.quoteDecimals)
        : null;
      const parsed = cleanPriceString(mark);
      if (!parsed || Number(parsed) <= 0) throw new Error("bad on-chain mark");
      return { mark: parsed, index, as_of: monotonicNow() };
    } catch (e) {
      if (e instanceof Says) throw e;
      // Fall through to public fallback below.
    }
  }
  const ticker = tickerOf(assets);
  const [markets, funding] = await Promise.all([fetchPublicMarkets(), fetchPublicFunding()]);
  const pm = markets.find((m) => m.symbol === ticker);
  if (!pm) throw new Says(`Unknown Phoenix perpetual market: ${ticker}`, { kind: "refused" });
  // Freshest mark: the latest closed 1m candle's markClose (as_of = its close).
  if (at === undefined) {
    const fresh = await fetchVenueMark((url: string) => fetchJson(url), ticker).catch(() => null);
    if (fresh) return { mark: fresh.mark, index: null, as_of: fresh.as_of };
  }
  const points = funding.get(ticker) ?? [];
  const inRange = at !== undefined ? points.filter((p) => p.timestamp * 1000 <= at) : points;
  const latest = [...inRange].sort((a, b) => b.timestamp - a.timestamp)[0];
  const mark = cleanPriceString(latest?.markPrice);
  if (!mark || !latest) throw new Says(`No mark price for ${ticker} yet`, { kind: "venue_down" });
  return { mark, index: null, as_of: latest.timestamp * 1000 };
}

// ── Tool: funding ─────────────────────────────────────────────────────────────

async function fundingTool(input: { assets?: unknown; from?: unknown; to?: unknown } | undefined, env: ThreadEnv | undefined) {
  if (!Array.isArray(input?.assets) || input.assets.length !== 2) {
    throw new Says("Expected a 2-asset perp pair [tracked, settle]", { kind: "refused" });
  }
  const assets = input.assets as [string, string];
  const ticker = tickerOf(assets);
  const from = input?.from !== undefined ? Number(input.from) : undefined;
  const to = input?.to !== undefined ? Number(input.to) : undefined;
  const [markets, funding] = await Promise.all([fetchPublicMarkets(), fetchPublicFunding()]);
  const pm = markets.find((m) => m.symbol === ticker);
  if (!pm) throw new Says(`Unknown Phoenix perpetual market: ${ticker}`, { kind: "refused" });
  // Rule 1 (funding.mdx): positive rate = longs pay shorts. Venue rate passes through as-is.
  const intervalSeconds = typeof pm.fundingIntervalSeconds === "number" && pm.fundingIntervalSeconds > 0 ? pm.fundingIntervalSeconds : 3600;
  const intervalMs = intervalSeconds * 1000;
  const points = [...(funding.get(ticker) ?? [])].sort((a, b) => a.timestamp - b.timestamp);
  const past: Array<{ rate: string; at: number }> = [];
  for (const p of points) {
    const rate = cleanRateString(p.fundingRate);
    if (!rate) continue;
    const atMs = p.timestamp * 1000; // venue timestamps are Unix SECONDS -> ms
    if (from !== undefined && atMs < from) continue;
    if (to !== undefined && atMs >= to) continue;
    past.push({ rate, at: atMs });
  }
  const last = points[points.length - 1];
  const lastRate = cleanRateString(last?.fundingRate) ?? "0";
  const nextAt = last ? last.timestamp * 1000 + intervalMs : null;
  return { next: { rate: lastRate, at: nextAt, interval_ms: intervalMs }, past };
}

// ── Tool: margin ──────────────────────────────────────────────────────────────

function marginFromMarket(market: MarketInfo, assets: [string, string]) {
  // tool.margin.output base_lots branch: additionalProperties:false -> only these keys.
  const maintenanceBps = market.riskFactors.maintenanceBps;
  return {
    unit: "base_lots",
    base_lot_decimals: Math.max(0, market.baseLotDecimals),
    quote_decimals: market.quoteDecimals,
    risk_factors: { maintenance_bps: maintenanceBps, cancel_bps: market.riskFactors.cancelBps, backstop_bps: market.riskFactors.backstopBps, upnl_discount_bps: market.riskFactors.upnlBps },
    tiers: market.leverageTiers.map((t) => ({ up_to_base_lots: t.upperBoundSize.toString(), max_leverage: t.maxLeverage, maintenance_rate: maintenanceBps / 10000 })),
  };
}

async function marginTool(input: { assets?: unknown } | undefined, env: ThreadEnv | undefined) {
  if (!Array.isArray(input?.assets) || input.assets.length !== 2) {
    throw new Says("Expected a 2-asset perp pair [tracked, settle]", { kind: "refused" });
  }
  const assets = input.assets as [string, string];
  if (env?.wallet) {
    try {
      const catalog = await getCatalogOrFallback(env);
      return marginFromMarket(findMarket(catalog, assets), assets);
    } catch (e) {
      if (e instanceof Says) throw e;
    }
  }
  const ticker = tickerOf(assets);
  const markets = await fetchPublicMarkets();
  const pm = markets.find((m) => m.symbol === ticker);
  if (!pm) throw new Says(`Unknown Phoenix perpetual market: ${ticker}`, { kind: "refused" });
  const maintenanceBps = typeof pm.riskFactors?.maintenanceBps === "number" ? pm.riskFactors.maintenanceBps : 5000;
  const cancelBps = typeof pm.riskFactors?.cancelOrderBps === "number" ? pm.riskFactors.cancelOrderBps : 7500;
  const backstopBps = typeof pm.riskFactors?.backstopBps === "number" ? pm.riskFactors.backstopBps : 2000;
  const upnlBps = typeof pm.riskFactors?.upnlBps === "number" ? pm.riskFactors.upnlBps : 10000;
  const tiers = (pm.leverageTiers ?? []).map((t) => ({ up_to_base_lots: String(t.maxSizeBaseLots ?? "0"), max_leverage: Number(t.maxLeverage ?? 0), maintenance_rate: maintenanceBps / 10000 }));
  return { unit: "base_lots", base_lot_decimals: 2, quote_decimals: 6, risk_factors: { maintenance_bps: maintenanceBps, cancel_bps: cancelBps, backstop_bps: backstopBps, upnl_discount_bps: upnlBps }, tiers };
}

// ── Statement enrichment helpers ────────────────────────────────────────────

export function computeUnrealizedPnlQuoteLots(params: {
  isLong: boolean;
  absBaseLots: bigint;
  absVirtualQuoteLots: bigint;
  markPriceTicks: bigint;
  tickSize: bigint;
}): bigint {
  // Mark value in quote lots = absBase * markTicks * tickSize; entry value = absVirtualQuote.
  const markValue = params.absBaseLots * params.markPriceTicks * params.tickSize;
  const pnl = markValue - params.absVirtualQuoteLots;
  return params.isLong ? pnl : -pnl;
}

export function computeLiquidationPriceString(params: {
  isLong: boolean;
  entryPrice: string;
  qtyUnits: number;
  marginUsd: number;
  maintenanceBps: number;
}): string | null {
  const entry = Number(params.entryPrice);
  if (!Number.isFinite(entry) || !(params.qtyUnits > 0)) return null;
  const rate = params.maintenanceBps / 10000;
  if (!(rate >= 0 && rate < 1)) return null;
  // contracts/overview: long (entry*qty - margin) / (qty*(1-rate)), short (entry*qty + margin) / (qty*(1+rate)).
  const liq = params.isLong
    ? (entry * params.qtyUnits - params.marginUsd) / (params.qtyUnits * (1 - rate))
    : (entry * params.qtyUnits + params.marginUsd) / (params.qtyUnits * (1 + rate));
  if (!Number.isFinite(liq) || liq <= 0) return null;
  const s = liq.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return /^\d+(\.\d+)?$/.test(s) ? s : null;
}

// ── Limit / conditional order packet builders (exported for unit tests) ──────

export function priceToLimitTicks(price: string, market: MarketInfo, side: "long" | "short"): bigint {
  try {
    return orderPriceUsdToTicksWithMarketParams(price, { tickSize: market.tickSize, baseLotsDecimals: Math.max(0, market.baseLotDecimals) }, side === "long" ? Side.Bid : Side.Ask);
  } catch (e) {
    throw new Says(`Bad price ${price}: ${e instanceof Error ? e.message : String(e)}`, { kind: "refused" });
  }
}

export function limitPacketFor(params: { side: "long" | "short"; priceTicks: bigint; qtyLots: bigint; clientOrderId: bigint; reduceOnly: boolean; postOnly: boolean }) {
  const side = params.side === "long" ? Side.Bid : Side.Ask;
  const flags = params.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None;
  if (params.postOnly) {
    return { postOnly: true as const, packet: { side, priceInTicks: ticks(params.priceTicks), numBaseLots: baseLots(params.qtyLots), clientOrderId: params.clientOrderId, slide: false, lastValidSlot: null, orderFlags: flags, cancelExisting: false } };
  }
  return { postOnly: false as const, packet: { side, priceInTicks: ticks(params.priceTicks), numBaseLots: baseLots(params.qtyLots), selfTradeBehavior: SelfTradeBehavior.Abort, matchLimit: null, clientOrderId: params.clientOrderId, lastValidSlot: null, orderFlags: flags, cancelExisting: false } };
}

export function conditionalTriggerFor(params: { orderType: string; side: "long" | "short"; triggerTicks: bigint; executionTicks: bigint }) {
  const tradeSide = params.side === "long" ? Side.Ask : Side.Bid;
  const isLoss = params.orderType === "stop_loss" || params.orderType === "stop_loss_limit";
  const direction = params.side === "long" ? (isLoss ? Direction.LessThan : Direction.GreaterThan) : (isLoss ? Direction.GreaterThan : Direction.LessThan);
  const orderKind = params.orderType === "stop_loss_limit" || params.orderType === "take_profit_limit" ? StopLossOrderKind.Limit : StopLossOrderKind.IOC;
  return { triggerDirection: direction, tradeSide, orderKind, triggerPrice: ticks(params.triggerTicks), executionPrice: ticks(params.executionTicks) };
}

// ── Tool: trade ──────────────────────────────────────────────────────────────

interface PerpIsolatedInput {
  assets: [string, string];
  side: "long" | "short";
  qty: { amount: string; asset: string; decimals: number };
  type?: string;
  leverage?: number;
  margin?: { amount: string; asset: string; decimals: number };
  reduce_only?: boolean;
  subaccount?: number;
  price?: string;
  trigger_price?: string;
  post_only?: boolean;
}

const VALID_ORDER_TYPES = new Set(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]);

async function claimAndExecuteOrder(
  provider: SolanaWalletClient,
  catalog: ExchangeCatalog,
  orbAddress: Authority,
  claimRecord: StoredOrder,
  ixs: Instruction[],
  computeUnitLimit: number,
  env: ThreadEnv | undefined,
): Promise<Record<string, unknown>> {
  const actionId = claimRecord.actionId;

  // Atomically claim BEFORE signing/sending
  if (env?.storage) {
    const claimed = (await record(
      env.storage,
      (cur: OrderBookState) => {
        if (cur.burned[actionId]) {
          throw new Says(`action ${actionId} was cancelled`, { kind: "refused" });
        }
        if (cur.orders[actionId]) {
          return { skip: true, value: { existing: cur.orders[actionId] } };
        }
        return {
          next: { ...cur, orders: { ...cur.orders, [actionId]: claimRecord } },
          value: { existing: null },
        };
      },
      emptyState(),
    )) as { existing: StoredOrder | null };

    if (claimed.existing) {
      if (claimed.existing.report) return claimed.existing.report;
      return recoverOrder(provider, catalog, orbAddress, claimed.existing, env, { waitForConfirm: true });
    }
  }

  let sig: string;
  try {
    sig = await buildSignAndSendOnly(provider, orbAddress, ixs, computeUnitLimit);
  } catch (e) {
    if (isPreSendRefusal(e) && env?.storage) {
      await record(
        env.storage,
        (cur: OrderBookState) => {
          const { [actionId]: _, ...rest } = cur.orders;
          return { ...cur, orders: rest };
        },
        emptyState(),
      );
    }
    throw e;
  }

  const sentRecord: StoredOrder = { ...claimRecord, status: "sent", signature: sig };
  if (env?.storage) {
    await record(
      env.storage,
      (cur: OrderBookState) => {
        const prev = cur.orders[actionId] ?? claimRecord;
        return {
          ...cur,
          orders: { ...cur.orders, [actionId]: { ...prev, status: "sent", signature: sig } },
        };
      },
      emptyState(),
    );
  }

  return recoverOrder(provider, catalog, orbAddress, sentRecord, env, { waitForConfirm: true });
}

interface NonMarketOrderParams {
  provider: SolanaWalletClient;
  catalog: ExchangeCatalog;
  orbAddress: Authority;
  market: MarketInfo;
  perp: PerpIsolatedInput;
  orderType: string;
  qtyLots: bigint;
  book: { bestBidTicks: bigint | null; bestAskTicks: bigint | null };
  phoenixAddrs: { phoenixProgram: PhoenixProgramAddress; logAuthority: ExchangeCatalog["logAuthorityAddr"]; globalConfiguration: ExchangeCatalog["globalConfigAddr"] };
  clientOrderId: bigint;
  clientOrderIdHex: string;
  actionId: string;
  env: ThreadEnv | undefined;
}

// Limit + conditional (TP/SL) placement. Market open/close paths above are untouched.
// Conditional orders use PlacePositionConditionalOrder with the trader's conditional-orders account.
async function placeNonMarketOrder(p: NonMarketOrderParams): Promise<Record<string, unknown>> {
  const { provider, catalog, orbAddress, market, perp, orderType, qtyLots, phoenixAddrs, clientOrderId, clientOrderIdHex, actionId, env } = p;
  const isConditional = orderType !== "limit";
  const isClose = perp.reduce_only === true;

  const indices =
    perp.subaccount !== undefined
      ? [0, perp.subaccount]
      : Array.from({ length: MAX_ISOLATED_SUBACCOUNTS + 1 }, (_, i) => i);
  const beforeAccounts = await readTraderAccounts(provider, orbAddress, indices);
  const parentBeforeAcc = beforeAccounts[0]!;
  if (!parentBeforeAcc.trader) {
    throw new Says("Phoenix parent trader account is not initialized", { kind: "refused" });
  }

  // Resolve the child trader account (close) or open target (open).
  let childBeforeAcc: { subaccountIndex: number; address: unknown; trader: Trader | null };
  let childBaseBefore = 0n;
  let childVirtualQuoteBefore = 0n;
  let closeLots = qtyLots;
  let marginToTransfer: bigint | null = null;

  const expectedSign = perp.side === "short" ? 1n : -1n; // closing a long uses side="short"
  if (isClose) {
    const found = beforeAccounts
      .slice(1)
      .find((acc) => {
        const pos = findPosition(acc.trader, market.assetId);
        if (!pos) return false;
        const base = BigInt(pos.baseLotPosition);
        return (expectedSign > 0n && base > 0n) || (expectedSign < 0n && base < 0n);
      });
    if (!found || !found.trader) {
      throw new Says(`No open isolated ${market.ticker} position found to close`, { kind: "refused" });
    }
    childBeforeAcc = found as typeof childBeforeAcc;
    const pos = findPosition(found.trader, market.assetId)!;
    childBaseBefore = BigInt(pos.baseLotPosition);
    childVirtualQuoteBefore = BigInt(pos.virtualQuoteLotPosition);
    closeLots = qtyLots > absBigInt(childBaseBefore) ? absBigInt(childBaseBefore) : qtyLots;
  } else {
    const childIdx = perp.subaccount ?? 1;
    const acc = beforeAccounts.find((a) => a.subaccountIndex === childIdx) ?? beforeAccounts[1]!;
    childBeforeAcc = acc as typeof childBeforeAcc;
    const posBefore = findPosition(acc.trader, market.assetId);
    childBaseBefore = posBefore ? BigInt(posBefore.baseLotPosition) : 0n;
    childVirtualQuoteBefore = posBefore ? BigInt(posBefore.virtualQuoteLotPosition) : 0n;
    const parentCollateral = BigInt(parentBeforeAcc.trader.state.quoteLotCollateral);
    if (perp.margin) {
      marginToTransfer = BigInt(perp.margin.amount);
    } else {
      const refTicks = perp.side === "long" ? (p.book.bestAskTicks ?? market.finalizedMarkPriceTicks) : (p.book.bestBidTicks ?? market.finalizedMarkPriceTicks);
      if (!refTicks || refTicks <= 0n) {
        throw new Says(`No orderbook liquidity for ${market.ticker}`, { kind: "refused" });
      }
      const leverage = BigInt(Math.max(1, Math.min(market.maxLeverage, Math.round(perp.leverage ?? 5))));
      const notional = estimateNotionalQuoteLots(qtyLots, refTicks, market.tickSize);
      const baseMargin = (notional + leverage - 1n) / leverage;
      const buffer = (baseMargin * 2n) / 100n + 100_000n;
      marginToTransfer = baseMargin + buffer;
      if (marginToTransfer > parentCollateral) marginToTransfer = parentCollateral;
    }
    if (marginToTransfer <= 0n || marginToTransfer > parentCollateral) {
      throw new Says("Insufficient parent collateral for isolated margin", { kind: "refused" });
    }
  }

  const ixs: Instruction[] = [];
  if (!childBeforeAcc.trader) {
    const childIdx = childBeforeAcc.subaccountIndex;
    ixs.push(
      buildRegisterTraderIx({
        ...phoenixAddrs,
        payer: orbAddress,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address as never,
        maxPositions: 1n,
        traderPdaIndex: 0,
        traderSubaccountIndex: childIdx,
      }) as Instruction,
      buildSyncParentToChildIx({
        ...phoenixAddrs,
        traderWallet: orbAddress,
        parentTraderAccount: parentBeforeAcc.address,
        childTraderAccount: childBeforeAcc.address as never,
        globalTraderIndex: catalog.globalTraderIndex,
      }) as Instruction,
      buildReallocTraderIx({
        ...phoenixAddrs,
        payer: orbAddress,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address as never,
      }) as Instruction,
    );
  }
  if (marginToTransfer !== null) {
    ixs.push(
      buildTransferCollateralIx({
        ...phoenixAddrs,
        trader: orbAddress,
        srcTraderAccount: parentBeforeAcc.address,
        dstTraderAccount: childBeforeAcc.address as never,
        perpAssetMap: catalog.perpAssetMapAddr,
        globalTraderIndex: catalog.globalTraderIndex,
        activeTraderBuffer: catalog.activeTraderBuffer,
        amount: marginToTransfer,
      }) as Instruction,
    );
  }

  if (!isConditional) {
    const priceTicks = priceToLimitTicks(String(perp.price), market, perp.side);
    const { postOnly, packet } = limitPacketFor({
      side: perp.side,
      priceTicks,
      qtyLots: closeLots,
      clientOrderId,
      reduceOnly: isClose,
      postOnly: perp.post_only === true,
    });
    if (postOnly) {
      ixs.push(buildPlacePostOnlyOrderIx({
        ...phoenixAddrs,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address as never,
        perpAssetMap: catalog.perpAssetMapAddr,
        orderbook: market.orderbook,
        splineCollection: market.splineCollection,
        activeTraderBuffer: catalog.activeTraderBuffer,
        globalTraderIndex: catalog.globalTraderIndex,
        orderPacket: packet as never,
      }) as Instruction);
    } else {
      ixs.push(buildPlaceLimitOrderIx({
        ...phoenixAddrs,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address as never,
        perpAssetMap: catalog.perpAssetMapAddr,
        orderbook: market.orderbook,
        splineCollection: market.splineCollection,
        activeTraderBuffer: catalog.activeTraderBuffer,
        globalTraderIndex: catalog.globalTraderIndex,
        orderPacket: packet as never,
      }) as Instruction);
    }
    const claimRecord: StoredOrder = {
      actionId,
      status: "claimed",
      signature: null,
      clientOrderIdHex,
      subaccountIndex: childBeforeAcc.subaccountIndex,
      childAddress: String(childBeforeAcc.address),
      assets: perp.assets,
      assetId: market.assetId,
      side: perp.side,
      reduceOnly: isClose,
      requestedLots: closeLots.toString(),
      parentCollateralBefore: BigInt(parentBeforeAcc.trader.state.quoteLotCollateral).toString(),
      childCollateralBefore: BigInt(childBeforeAcc.trader?.state.quoteLotCollateral ?? 0n).toString(),
      childBaseBefore: childBaseBefore.toString(),
      childVirtualQuoteBefore: childVirtualQuoteBefore.toString(),
      createdAt: monotonicNow(),
      report: null,
      orderType: "limit",
      priceTicks: priceTicks.toString(),
      kind: "resting",
    };
    return claimAndExecuteOrder(provider, catalog, orbAddress, claimRecord, ixs, 400_000, env);
  }

  // Conditional: CreateConditionalOrdersAccount (if missing) + PlacePositionConditionalOrder.
  const traderConditionalOrders = (await getPhoenixConditionalOrdersAddress({
    traderAccount: childBeforeAcc.address as never,
    phoenixProgramAddress: PHOENIX_PROGRAM_ID as PhoenixProgramAddress,
  })) as unknown as string;
  const condBytes = await rpcGetAccountBytes(provider, traderConditionalOrders);
  if (!condBytes) {
    ixs.push(buildCreateConditionalOrdersAccountIx({
      ...phoenixAddrs,
      payer: orbAddress,
      traderWallet: orbAddress,
      traderAccount: childBeforeAcc.address as never,
      traderConditionalOrders: traderConditionalOrders as never,
      capacity: 24,
    }) as Instruction);
  }
  const triggerTicks = priceToLimitTicks(String(perp.trigger_price), market, perp.side);
  const executionTicks = typeof perp.price === "string" ? priceToLimitTicks(String(perp.price), market, perp.side) : triggerTicks;
  const trigger = conditionalTriggerFor({ orderType, side: perp.side, triggerTicks, executionTicks });
  ixs.push(buildPlacePositionConditionalOrderIx({
    ...phoenixAddrs,
    payer: orbAddress,
    traderAccount: childBeforeAcc.address as never,
    perpAssetMap: catalog.perpAssetMapAddr,
    globalTraderIndex: catalog.globalTraderIndex,
    activeTraderBuffer: catalog.activeTraderBuffer,
    orderbook: market.orderbook,
    splineCollection: market.splineCollection,
    traderWallet: orbAddress,
    traderConditionalOrders: traderConditionalOrders as never,
    assetId: market.assetId,
    greaterTriggerOrder: trigger.triggerDirection === Direction.GreaterThan ? { ...trigger } as never : null,
    lessTriggerOrder: trigger.triggerDirection === Direction.LessThan ? { ...trigger } as never : null,
    sizeBaseLots: baseLots(closeLots) as never,
    sizePercent: null,
  }) as Instruction);
  const claimRecord: StoredOrder = {
    actionId,
    status: "claimed",
    signature: null,
    clientOrderIdHex,
    subaccountIndex: childBeforeAcc.subaccountIndex,
    childAddress: String(childBeforeAcc.address),
    assets: perp.assets,
    assetId: market.assetId,
    side: perp.side,
    reduceOnly: isClose,
    requestedLots: closeLots.toString(),
    parentCollateralBefore: BigInt(parentBeforeAcc.trader.state.quoteLotCollateral).toString(),
    childCollateralBefore: BigInt(childBeforeAcc.trader?.state.quoteLotCollateral ?? 0n).toString(),
    childBaseBefore: childBaseBefore.toString(),
    childVirtualQuoteBefore: childVirtualQuoteBefore.toString(),
    createdAt: monotonicNow(),
    report: null,
    orderType: orderType as StoredOrder["orderType"],
    triggerTicks: triggerTicks.toString(),
    priceTicks: executionTicks.toString(),
    kind: "conditional",
  };
  return claimAndExecuteOrder(provider, catalog, orbAddress, claimRecord, ixs, 400_000, env);
}

async function trade(called: Record<string, unknown>, env: ThreadEnv | undefined) {
  const perp = called?.["perp::isolated"] as PerpIsolatedInput | undefined;
  if (!perp) {
    throw new Says("Phoenix only supports perp::isolated trades", { kind: "refused" });
  }
  const actionId = String(called.action_id ?? "");
  if (!actionId) {
    throw new Says("missing action_id", { kind: "refused" });
  }
  const orderType = perp.type ?? "market";
  if (!VALID_ORDER_TYPES.has(orderType)) {
    throw new Says(`Phoenix does not support order type ${orderType}`, { kind: "refused" });
  }
  if (orderType === "limit" && typeof perp.price !== "string") {
    throw new Says("limit orders require a price", { kind: "refused" });
  }
  if ((orderType === "stop_loss_limit" || orderType === "take_profit_limit") && typeof perp.price !== "string") {
    throw new Says(`${orderType} orders require a price`, { kind: "refused" });
  }
  if (orderType.startsWith("stop_loss") || orderType.startsWith("take_profit")) {
    if (typeof perp.trigger_price !== "string") {
      throw new Says(`${orderType} orders require a trigger_price`, { kind: "refused" });
    }
  }
  if (perp.subaccount !== undefined) {
    if (
      typeof perp.subaccount !== "number" ||
      !Number.isInteger(perp.subaccount) ||
      perp.subaccount < 1 ||
      perp.subaccount > MAX_ISOLATED_SUBACCOUNTS
    ) {
      throw new Says(
        `Phoenix supports isolated subaccounts 1..${MAX_ISOLATED_SUBACCOUNTS}, got ${perp.subaccount}`,
        { kind: "refused" },
      );
    }
  }

  // Fast idempotency / recovery check before doing extra orderbook reads
  if (env?.storage) {
    const cur = (await recorded(env.storage, emptyState())) as OrderBookState;
    if (cur.burned[actionId]) {
      throw new Says(`action ${actionId} was cancelled`, { kind: "refused" });
    }
    const existing = cur.orders[actionId];
    if (existing) {
      if (existing.report) return existing.report;
      const { provider, catalog } = await getLiveCatalog(env);
      const orbAddress = await connectOrbAddress(provider);
      return recoverOrder(provider, catalog, orbAddress, existing, env, { waitForConfirm: true });
    }
  }

  const { provider, catalog } = await getLiveCatalog(env);
  const orbAddress = await connectOrbAddress(provider);
  const market = findMarket(catalog, perp.assets);
  const qtyLots = BigInt(perp.qty.amount);
  if (qtyLots <= 0n) {
    throw new Says("Order quantity must be positive", { kind: "refused" });
  }

  const book = await readOrderbook(provider, market);
  const phoenixAddrs = {
    phoenixProgram: PHOENIX_PROGRAM_ID as PhoenixProgramAddress,
    logAuthority: catalog.logAuthorityAddr,
    globalConfiguration: catalog.globalConfigAddr,
  };
  const clientOrderId = actionIdToClientOrderId(actionId);
  const clientOrderIdHex = clientOrderIdToHex(clientOrderId);

  if (orderType !== "market") {
    return placeNonMarketOrder({
      provider,
      catalog,
      orbAddress,
      market,
      perp,
      orderType,
      qtyLots,
      book,
      phoenixAddrs,
      clientOrderId,
      clientOrderIdHex,
      actionId,
      env,
    });
  }

  if (perp.reduce_only) {
    // ── CLOSE PATH ─────────────────────────────────────────────────────────
    const indices =
      perp.subaccount !== undefined
        ? [0, perp.subaccount]
        : Array.from({ length: MAX_ISOLATED_SUBACCOUNTS + 1 }, (_, i) => i);
    const beforeAccounts = await readTraderAccounts(provider, orbAddress, indices);
    const parentBeforeAcc = beforeAccounts[0]!;
    if (!parentBeforeAcc.trader) {
      throw new Says("Phoenix parent trader account is not initialized", { kind: "refused" });
    }

    const expectedSign = perp.side === "short" ? 1n : -1n; // closing a long uses side="short"
    const childBeforeAcc = beforeAccounts
      .slice(1)
      .find((acc) => {
        const pos = findPosition(acc.trader, market.assetId);
        if (!pos) return false;
        const base = BigInt(pos.baseLotPosition);
        return (expectedSign > 0n && base > 0n) || (expectedSign < 0n && base < 0n);
      });

    if (!childBeforeAcc || !childBeforeAcc.trader) {
      throw new Says(`No open isolated ${market.ticker} position found to close`, { kind: "refused" });
    }

    const childPosBefore = findPosition(childBeforeAcc.trader, market.assetId)!;
    const baseBefore = BigInt(childPosBefore.baseLotPosition);
    const absPosBefore = absBigInt(baseBefore);
    const closeLots = qtyLots > absPosBefore ? absPosBefore : qtyLots;
    const isFullClose = closeLots >= absPosBefore;

    const orderSide = perp.side === "short" ? Side.Ask : Side.Bid;
    const refTicks =
      orderSide === Side.Ask
        ? (book.bestBidTicks ?? market.finalizedMarkPriceTicks)
        : (book.bestAskTicks ?? market.finalizedMarkPriceTicks);
    if (!refTicks || refTicks <= 0n) {
      throw new Says(`No orderbook liquidity for ${market.ticker}`, { kind: "refused" });
    }
    // 10% slippage protection for market close
    const limitTicks =
      orderSide === Side.Ask
        ? ticks(refTicks > 10n ? (refTicks * 90n) / 100n : 1n)
        : ticks((refTicks * 110n) / 100n + 1n);

    const closeIx = buildPlaceMarketOrderIx({
      ...phoenixAddrs,
      trader: orbAddress,
      traderAccount: childBeforeAcc.address,
      perpAssetMap: catalog.perpAssetMapAddr,
      orderbook: market.orderbook,
      splineCollection: market.splineCollection,
      globalTraderIndex: catalog.globalTraderIndex,
      activeTraderBuffer: catalog.activeTraderBuffer,
      orderPacket: {
        side: orderSide,
        priceInTicks: limitTicks,
        numBaseLots: baseLots(closeLots),
        numQuoteLots: null,
        minBaseLotsToFill: baseLots(1n),
        minQuoteLotsToFill: quoteLots(0n),
        selfTradeBehavior: SelfTradeBehavior.Abort,
        matchLimit: null,
        clientOrderId,
        lastValidSlot: null,
        orderFlags: OrderFlags.ReduceOnly,
        cancelExisting: false,
      },
    }) as Instruction;

    const ixs: Instruction[] = [closeIx];
    if (isFullClose) {
      const sweepIx = buildTransferCollateralChildToParentIx({
        ...phoenixAddrs,
        trader: orbAddress,
        childTraderAccount: childBeforeAcc.address,
        parentTraderAccount: parentBeforeAcc.address,
        perpAssetMap: catalog.perpAssetMapAddr,
        globalTraderIndex: catalog.globalTraderIndex,
        activeTraderBuffer: catalog.activeTraderBuffer,
      }) as Instruction;
      ixs.push(sweepIx);
    }

    const claimRecord: StoredOrder = {
      actionId,
      status: "claimed",
      signature: null,
      clientOrderIdHex,
      subaccountIndex: childBeforeAcc.subaccountIndex,
      childAddress: String(childBeforeAcc.address),
      assets: perp.assets,
      assetId: market.assetId,
      side: perp.side,
      reduceOnly: true,
      requestedLots: closeLots.toString(),
      parentCollateralBefore: BigInt(parentBeforeAcc.trader.state.quoteLotCollateral).toString(),
      childCollateralBefore: BigInt(childBeforeAcc.trader.state.quoteLotCollateral).toString(),
      childBaseBefore: baseBefore.toString(),
      childVirtualQuoteBefore: BigInt(childPosBefore.virtualQuoteLotPosition).toString(),
      createdAt: monotonicNow(),
      report: null,
    };

    return claimAndExecuteOrder(provider, catalog, orbAddress, claimRecord, ixs, 400_000, env);
  }

  // ── OPEN PATH ──────────────────────────────────────────────────────────────
  const childIdx = perp.subaccount ?? 1;
  const beforeAccounts = await readTraderAccounts(provider, orbAddress, [0, childIdx]);
  const parentBeforeAcc = beforeAccounts[0]!;
  const childBeforeAcc = beforeAccounts[1]!;

  if (!parentBeforeAcc.trader) {
    throw new Says("Phoenix parent trader account is not initialized", { kind: "refused" });
  }

  const orderSide = perp.side === "long" ? Side.Bid : Side.Ask;
  const refTicks =
    orderSide === Side.Bid
      ? (book.bestAskTicks ?? market.finalizedMarkPriceTicks)
      : (book.bestBidTicks ?? market.finalizedMarkPriceTicks);
  if (!refTicks || refTicks <= 0n) {
    throw new Says(`No orderbook liquidity for ${market.ticker}`, { kind: "refused" });
  }

  const limitTicks =
    orderSide === Side.Bid
      ? ticks((refTicks * 110n) / 100n + 1n)
      : ticks(refTicks > 10n ? (refTicks * 90n) / 100n : 1n);

  const parentCollateral = BigInt(parentBeforeAcc.trader.state.quoteLotCollateral);
  let marginToTransfer: bigint;
  if (perp.margin) {
    marginToTransfer = BigInt(perp.margin.amount);
  } else {
    const leverage = BigInt(Math.max(1, Math.min(market.maxLeverage, Math.round(perp.leverage ?? 5))));
    const notional = estimateNotionalQuoteLots(qtyLots, refTicks, market.tickSize);
    const baseMargin = (notional + leverage - 1n) / leverage;
    const buffer = (baseMargin * 2n) / 100n + 100_000n;
    marginToTransfer = baseMargin + buffer;
    if (marginToTransfer > parentCollateral) {
      marginToTransfer = parentCollateral;
    }
  }

  if (marginToTransfer <= 0n || marginToTransfer > parentCollateral) {
    throw new Says("Insufficient parent collateral for isolated margin", { kind: "refused" });
  }

  const ixs: Instruction[] = [];
  if (!childBeforeAcc.trader) {
    ixs.push(
      buildRegisterTraderIx({
        ...phoenixAddrs,
        payer: orbAddress,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address,
        maxPositions: 1n,
        traderPdaIndex: 0,
        traderSubaccountIndex: childIdx,
      }) as Instruction,
      buildSyncParentToChildIx({
        ...phoenixAddrs,
        traderWallet: orbAddress,
        parentTraderAccount: parentBeforeAcc.address,
        childTraderAccount: childBeforeAcc.address,
        globalTraderIndex: catalog.globalTraderIndex,
      }) as Instruction,
      buildReallocTraderIx({
        ...phoenixAddrs,
        payer: orbAddress,
        trader: orbAddress,
        traderAccount: childBeforeAcc.address,
      }) as Instruction,
    );
  }

  ixs.push(
    buildTransferCollateralIx({
      ...phoenixAddrs,
      trader: orbAddress,
      srcTraderAccount: parentBeforeAcc.address,
      dstTraderAccount: childBeforeAcc.address,
      perpAssetMap: catalog.perpAssetMapAddr,
      globalTraderIndex: catalog.globalTraderIndex,
      activeTraderBuffer: catalog.activeTraderBuffer,
      amount: marginToTransfer,
    }) as Instruction,
    buildPlaceMarketOrderIx({
      ...phoenixAddrs,
      trader: orbAddress,
      traderAccount: childBeforeAcc.address,
      perpAssetMap: catalog.perpAssetMapAddr,
      orderbook: market.orderbook,
      splineCollection: market.splineCollection,
      globalTraderIndex: catalog.globalTraderIndex,
      activeTraderBuffer: catalog.activeTraderBuffer,
      orderPacket: {
        side: orderSide,
        priceInTicks: limitTicks,
        numBaseLots: baseLots(qtyLots),
        numQuoteLots: null,
        minBaseLotsToFill: baseLots(1n),
        minQuoteLotsToFill: quoteLots(0n),
        selfTradeBehavior: SelfTradeBehavior.Abort,
        matchLimit: null,
        clientOrderId,
        lastValidSlot: null,
        orderFlags: OrderFlags.None,
        cancelExisting: false,
      },
    }) as Instruction,
  );

  const posBefore = findPosition(childBeforeAcc.trader, market.assetId);
  const baseBefore = posBefore ? BigInt(posBefore.baseLotPosition) : 0n;

  const claimRecord: StoredOrder = {
    actionId,
    status: "claimed",
    signature: null,
    clientOrderIdHex,
    subaccountIndex: childIdx,
    childAddress: String(childBeforeAcc.address),
    assets: perp.assets,
    assetId: market.assetId,
    side: perp.side,
    reduceOnly: false,
    requestedLots: qtyLots.toString(),
    parentCollateralBefore: BigInt(parentBeforeAcc.trader.state.quoteLotCollateral).toString(),
    childCollateralBefore: BigInt(childBeforeAcc.trader?.state.quoteLotCollateral ?? 0n).toString(),
    childBaseBefore: baseBefore.toString(),
    childVirtualQuoteBefore: BigInt(posBefore?.virtualQuoteLotPosition ?? 0n).toString(),
    createdAt: monotonicNow(),
    report: null,
  };

  return claimAndExecuteOrder(provider, catalog, orbAddress, claimRecord, ixs, 600_000, env);
}

// ── Tool: status ─────────────────────────────────────────────────────────────

async function status(input: { action_id?: string } | undefined, env: ThreadEnv | undefined) {
  const actionId = String(input?.action_id ?? "");
  let existing: StoredOrder | undefined;
  if (env?.storage) {
    const cur = (await recorded(env.storage, emptyState())) as OrderBookState;
    existing = cur.orders[actionId];
    if (existing?.report) return existing.report;
  }
  if (!env?.wallet) {
    throw new Says("Phoenix wallet binding is not available", { kind: "unauthorized" });
  }
  if (!existing) {
    return {
      action_id: actionId,
      state: "not_found",
      simulated: false,
      at: monotonicNow(),
    };
  }
  const { provider, catalog } = await getLiveCatalog(env);
  const orbAddress = await connectOrbAddress(provider);
  return recoverOrder(provider, catalog, orbAddress, existing, env, { waitForConfirm: false });
}

// Cancel a resting/conditional order on-chain, then record its cancelled report.
async function cancelRestingOrder(
  provider: SolanaWalletClient,
  catalog: ExchangeCatalog,
  orbAddress: Authority,
  existing: StoredOrder,
  env: ThreadEnv | undefined,
): Promise<Record<string, unknown>> {
  const market = catalog.byAssetId.get(existing.assetId) ?? findMarket(catalog, existing.assets);
  const accounts = await readTraderAccounts(provider, orbAddress, [existing.subaccountIndex]);
  const child = accounts[0]!;
  const phoenixAddrs = {
    phoenixProgram: PHOENIX_PROGRAM_ID as PhoenixProgramAddress,
    logAuthority: catalog.logAuthorityAddr,
    globalConfiguration: catalog.globalConfigAddr,
  };
  const ixs: Instruction[] = [];
  ixs.push(buildCancelAllIx({
    ...phoenixAddrs,
    traderWallet: orbAddress,
    traderAccount: child.address as never,
    perpAssetMap: catalog.perpAssetMapAddr,
    globalTraderIndex: catalog.globalTraderIndex,
    activeTraderBuffer: catalog.activeTraderBuffer,
    orderbook: market.orderbook,
    splineCollection: market.splineCollection,
  }) as Instruction);
  if (existing.kind === "conditional" && child.trader) {
    const condAddr = (await getPhoenixConditionalOrdersAddress({
      traderAccount: child.address as never,
      phoenixProgramAddress: PHOENIX_PROGRAM_ID as PhoenixProgramAddress,
    })) as unknown as string;
    for (const idx of child.trader.occupiedConditionalOrderIndices) {
      ixs.push(buildCancelConditionalOrderIx({
        ...phoenixAddrs,
        traderAccount: child.address as never,
        traderWallet: orbAddress,
        orderbook: market.orderbook,
        traderConditionalOrders: condAddr as never,
        conditionalOrderIndex: idx,
        disableFirst: true,
        disableSecond: true,
      }) as Instruction);
    }
  }
  await buildSignAndSendOnly(provider, orbAddress, ixs, 400_000);
  const report: Record<string, unknown> = {
    action_id: existing.actionId,
    state: "cancelled",
    assets: existing.assets,
    side: existing.side,
    simulated: false,
    at: monotonicNow(),
  };
  if (env?.storage) {
    await record(
      env.storage,
      (cur: OrderBookState) => {
        const prev = cur.orders[existing.actionId] ?? existing;
        return {
          ...cur,
          orders: { ...cur.orders, [existing.actionId]: { ...prev, status: "settled", report } },
        };
      },
      emptyState(),
    );
  }
  return report;
}

// ── Tool: cancel ─────────────────────────────────────────────────────────────

async function cancel(
  called: { target?: string; action_id?: string } | undefined,
  env: ThreadEnv | undefined,
) {
  const target = String(called?.target ?? called?.action_id ?? "");
  if (env?.storage) {
    const existing = (await record(
      env.storage,
      (cur: OrderBookState) => {
        if (cur.orders[target]) {
          return { skip: true, value: cur.orders[target] };
        }
        return {
          next: { ...cur, burned: { ...cur.burned, [target]: true } },
          value: null,
        };
      },
      emptyState(),
    )) as StoredOrder | null;
    if (existing) {
      if (existing.report) return existing.report;
      if (env?.wallet) {
        const { provider, catalog } = await getLiveCatalog(env);
        const orbAddress = await connectOrbAddress(provider);
        // Resting limit/conditional orders: cancel on-chain (CancelAll + conditional cancels).
        if (existing.kind === "resting" || existing.kind === "conditional") {
          return cancelRestingOrder(provider, catalog, orbAddress, existing, env);
        }
        return recoverOrder(provider, catalog, orbAddress, existing, env, { waitForConfirm: false });
      }
      return restingReport(existing);
    }
  }
  if (!env?.wallet) {
    throw new Says("Phoenix wallet binding is not available", { kind: "unauthorized" });
  }
  return {
    action_id: called?.action_id ?? target,
    state: "cancelled",
    simulated: false,
    at: monotonicNow(),
  };
}

interface WatchedRoom {
  name?: string;
  last?: number;
}

let watchedRooms: WatchedRoom[] = [];
let clockBusy = false;
const STATEMENT_ROOM = "statement.phoenix";

function parsePairFromQuoteRoom(roomName: string): [string, string] | null {
  const m = roomName.match(/^market\.phoenix\.(.+?)\.quote$/);
  if (!m) return null;
  const parts = m[1]!.split("-");
  if (parts.length !== 2) return null;
  try {
    return [decodeURIComponent(parts[0]!), decodeURIComponent(parts[1]!)];
  } catch {
    return [parts[0]!, parts[1]!];
  }
}

async function runClockTick(env: ThreadEnv | undefined) {
  if (clockBusy) return;
  clockBusy = true;
  try {
    try {
      const st = await statement({}, env);
      publish(STATEMENT_ROOM, [st], { time: st.as_of });
    } catch (e) {
      if (e instanceof Says && e.kind) publishError(STATEMENT_ROOM, e);
    }

    for (const r of watchedRooms) {
      const name = r?.name ?? "";
      if (!name.startsWith("market.phoenix.") || !name.endsWith(".quote")) continue;
      const pair = parsePairFromQuoteRoom(name);
      if (!pair) continue;
      try {
        const q = await quote({ assets: pair }, env);
        publish(name, [q], { time: q.as_of });
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(name, e);
      }
    }
  } finally {
    clockBusy = false;
  }
}

// Bar rooms `market.phoenix.<assetsWord>.bar.<interval>`: on clock.1m, publish recent
// closed bars for every watched bar room (only rooms present in watchedRooms publish).
function parseBarRoom(roomName: string): { assets: [string, string]; interval: string } | null {
  const m = roomName.match(/^market\.phoenix\.(.+)\.bar\.([0-9]+[smhdw])$/);
  if (!m) return null;
  const parts = m[1]!.split("-");
  if (parts.length !== 2) return null;
  try {
    return { assets: [decodeURIComponent(parts[0]!), decodeURIComponent(parts[1]!)], interval: m[2]! };
  } catch {
    return { assets: [parts[0]!, parts[1]!], interval: m[2]! };
  }
}

async function runBarTick(env: ThreadEnv | undefined) {
  if (barTickBusy) return;
  barTickBusy = true;
  try {
    for (const r of watchedRooms) {
      const name = r?.name ?? "";
      const parsed = parseBarRoom(name);
      if (!parsed) continue;
      const interval = parsed.interval;
      const last = typeof r?.last === "number" && r.last > 0 ? r.last : 30;
      const step = msOf(interval);
      if (!Number.isFinite(step) || step <= 0) continue;
      try {
        const now = Date.now();
        // keptBars clamps to closed bars; the room's `last` newest are published.
        const list = (await keptBars(
          env?.store,
          { source: VENUE_STREAM, assets: parsed.assets, interval, from: now - last * step, to: now },
          (lo, hi) => venueBars(parsed.assets, interval, lo, hi),
        )) as unknown as BarItem[];
        if (env?.store && list.length) await keep(env.store, { source: VENUE_STREAM, assets: parsed.assets, interval }, list);
        if (list.length) publish(name, ...barList(list as never, last));
      } catch (e) {
        if (e instanceof Says && e.kind) publishError(name, e);
      }
    }
  } finally {
    barTickBusy = false;
  }
}
let barTickBusy = false;

export default thread({
  serves: {
    assets: (input: { assets?: string[]; query?: string; limit?: number; cursor?: string }, env: ThreadEnv) =>
      assets(input ?? {}, env),
    instruments: (input: { assets?: unknown }, env: ThreadEnv) => instruments(input ?? {}, env),
    quote: (input: { assets?: unknown }, env: ThreadEnv) => quote(input ?? {}, env),
    quotes: (input: { lists?: unknown[] }, env: ThreadEnv) => quotes(input ?? {}, env),
    depth: (input: { assets?: unknown; levels?: number }, env: ThreadEnv) => depth(input ?? {}, env),
    bars: (input: { assets?: unknown; interval?: unknown; from?: unknown; to?: unknown; limit?: unknown }, env: ThreadEnv) =>
      barsTool(input ?? {}, env),
    mark: (input: { assets?: unknown; at?: unknown }, env: ThreadEnv) => markTool(input ?? {}, env),
    funding: (input: { assets?: unknown; from?: unknown; to?: unknown }, env: ThreadEnv) => fundingTool(input ?? {}, env),
    margin: (input: { assets?: unknown }, env: ThreadEnv) => marginTool(input ?? {}, env),
    statement: (input: unknown, env: ThreadEnv) => statement(input, env),
    trade: (input: Record<string, unknown>, env: ThreadEnv) => trade(input ?? {}, env),
    status: (input: { action_id?: string }, env: ThreadEnv) => status(input ?? {}, env),
    cancel: (input: { target?: string; action_id?: string }, env: ThreadEnv) => cancel(input ?? {}, env),
  },
  onRooms(rooms: WatchedRoom[]) {
    watchedRooms = Array.isArray(rooms) ? rooms : [];
  },
  on(room: string, _body: unknown, env: ThreadEnv) {
    if (room === "clock.5s") {
      void runClockTick(env).catch((e) => {
        console.error(`phoenix clock.5s failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    } else if (room === "clock.1m") {
      void runBarTick(env).catch((e) => {
        console.error(`phoenix clock.1m failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
  },
});
