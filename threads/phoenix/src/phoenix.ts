import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { decodeGlobalConfiguration } from "@/accounts/GlobalConfiguration";
import { decodeOrderbook } from "@/accounts/Orderbook";
import { decodePerpAssetMap } from "@/accounts/PerpAssetMap";
import { decodeTrader, type Trader } from "@/accounts/Trader";
import {
  getPhoenixActiveTraderBufferAddress,
  getPhoenixConditionalOrdersAddress,
  getPhoenixGlobalConfigurationAddress,
  getPhoenixGlobalTraderIndexAddress,
  getPhoenixLogAuthorityAddress,
  getPhoenixSplineCollectionAddress,
  getPhoenixTraderAddress,
} from "@/pdas";
import {
  type ActiveTraderBufferAddressArray,
  type Authority,
  type GlobalConfigurationAddress,
  type GlobalTraderIndexAddressArray,
  type LogAuthorityAddress,
  type MarketAddress,
  type PerpAssetMapAddress,
  type PhoenixProgramAddress,
  type SplineCollectionAddress,
  type TraderAddress,
} from "@/primitives/_addressTypes";
import { baseLots, quoteLots, ticks } from "@/primitives/_numberTypes";
import { OrderFlags, SelfTradeBehavior } from "@/primitives/OrderPacket";
import { Side } from "@/primitives/Side";
import { Direction } from "@/primitives/StopLoss";
import { StopLossOrderKind } from "@/primitives/StopLoss";
import { buildCancelConditionalOrderIx } from "@/core/ixBuilders/CancelConditionalOrder";
import { buildCancelAllIx } from "@/core/ixBuilders/CancelAll";
import { buildCreateConditionalOrdersAccountIx } from "@/core/ixBuilders/CreateConditionalOrdersAccount";
import { buildPlaceLimitOrderIx } from "@/core/ixBuilders/PlaceLimitOrder";
import { buildPlaceMarketOrderIx } from "@/core/ixBuilders/PlaceMarketOrder";
import { getPhoenixInstructionAddresses, SYSTEM_PROGRAM_ADDRESS } from "@/core/constants";
import { getPlacePositionConditionalOrderEncoder } from "@/core/ixBuilders/PlacePositionConditionalOrder/codec";
import {
  generateArenaAccounts,
  generateReadonlyAccount,
  generateReadonlySignerAccount,
  generateWritableAccount,
  generateWritableSignerAccount,
} from "@/core/utils/accountMeta";
import { buildPlacePostOnlyOrderIx } from "@/core/ixBuilders/PlacePostOnlyOrder";
import { buildReallocTraderIx } from "@/core/ixBuilders/ReallocTrader";
import { buildRegisterTraderIx } from "@/core/ixBuilders/RegisterTrader";
import { buildSyncParentToChildIx } from "@/core/ixBuilders/SyncParentToChild";
import { buildTransferCollateralIx } from "@/core/ixBuilders/TransferCollateral";
import { buildTransferCollateralChildToParentIx } from "@/core/ixBuilders/TransferCollateralChildToParent";
import {
  FEE_MICRO_MULTIPLIER,
  orderPriceUsdToTicksWithMarketParams,
  pow10,
  QUOTE_LOTS_PER_USD,
} from "@/units";

export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const PHOENIX_PROGRAM_ID = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih") as PhoenixProgramAddress;
export const COMPUTE_BUDGET_PROGRAM = address("ComputeBudget111111111111111111111111111111");
export const MAX_ISOLATED_SUBACCOUNTS = 8;

export interface SolanaWalletClient {
  address: string;
  connect(): Promise<Array<{ address?: string }>>;
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  signAndSendTransactions(transactions: unknown[], config?: unknown): Promise<unknown[]>;
  signTransactions(transactions: unknown[], config?: unknown): Promise<unknown[]>;
}

export interface AssetItem {
  asset: string;
  network: string | null;
  symbol: string;
  name: string;
  decimals: number;
  logo: string | null;
}

export interface PerpInstrument {
  assets: [string, string];
  display: string;
  kind: "perp";
  base: string;
  quote: string;
  quote_decimals: number;
  settle: string;
  price_asset: string;
  qty_asset: string;
  qty_decimals: number;
  contract_size: "1";
  contract_asset: string;
  lot_step: string;
  min_qty: string;
  tick_size: string;
  max_leverage: number;
}

export interface LeverageTierInfo {
  upperBoundSize: bigint;
  maxLeverage: number;
}

export interface RiskFactorInfo {
  maintenanceBps: number;
  cancelBps: number;
  backstopBps: number;
  upnlBps: number;
}

export interface MarketInfo {
  assetId: number;
  ticker: string;
  trackedAsset: string;
  settleAsset: string;
  quoteMint: string;
  quoteDecimals: number;
  baseLotDecimals: number;
  tickSize: bigint;
  orderbook: MarketAddress;
  splineCollection: SplineCollectionAddress;
  maxLeverage: number;
  finalizedMarkPriceTicks: bigint;
  lastKnownIndexPriceTicks: bigint | null;
  fundingIntervalSeconds: number;
  leverageTiers: LeverageTierInfo[];
  riskFactors: RiskFactorInfo;
  assetItem: AssetItem;
  instrument: PerpInstrument;
}

export interface ExchangeCatalog {
  asOf: number;
  live: boolean;
  globalConfigAddr: GlobalConfigurationAddress;
  perpAssetMapAddr: PerpAssetMapAddress;
  logAuthorityAddr: LogAuthorityAddress;
  globalTraderIndex: GlobalTraderIndexAddressArray;
  activeTraderBuffer: ActiveTraderBufferAddressArray;
  quoteMint: string;
  quoteDecimals: number;
  settleAsset: string;
  settleAssetItem: AssetItem;
  markets: MarketInfo[];
  byTrackedAsset: Map<string, MarketInfo>;
  byAssetId: Map<number, MarketInfo>;
}

export interface DecodedBook {
  bids: Array<[string, string]>;
  asks: Array<[string, string]>;
  bestBid: string | null;
  bestAsk: string | null;
  bestBidSize: string | null;
  bestAskSize: string | null;
  bestBidTicks: bigint | null;
  bestAskTicks: bigint | null;
  takerFeeMicro: number;
  makerFeeMicro: number;
}

/**
 * Instruction mirror of rise's `buildPlacePositionConditionalOrderIx` (ix.ts):
 * identical validation + account order + data encoding. Written locally so the
 * bundle never pulls `@/primitives` -> zod (`new Function` + json-schema URLs
 * trip the agx build scan). Data is encoded with the same codec, deep-imported.
 */
export interface PlacePositionConditionalOrderParams {
  phoenixProgramAddress?: Address;
  logAuthorityAddress?: Address;
  globalConfigurationAddress?: Address;
  payer: Address;
  traderAccount: Address;
  perpAssetMap: Address;
  globalTraderIndex: Address[];
  activeTraderBuffer: Address[];
  orderbook: Address;
  splineCollection: Address;
  traderWallet: Address;
  traderConditionalOrders: Address;
  assetId: number;
  greaterTriggerOrder: { triggerDirection: unknown; tradeSide: unknown; orderKind: unknown; triggerPrice: unknown; executionPrice: unknown } | null;
  lessTriggerOrder: { triggerDirection: unknown; tradeSide: unknown; orderKind: unknown; triggerPrice: unknown; executionPrice: unknown } | null;
  sizeBaseLots: unknown;
  sizePercent: number | null;
}

export function buildPlacePositionConditionalOrderIx(params: PlacePositionConditionalOrderParams): Instruction {
  if (!params.payer) throw new Error("Payer is required");
  if (!params.traderAccount) throw new Error("Trader account is required");
  if (!params.perpAssetMap) throw new Error("Perp asset map is required");
  if (!params.orderbook) throw new Error("Orderbook is required");
  if (!params.splineCollection) throw new Error("Spline collection is required");
  if (!params.traderWallet) throw new Error("Trader wallet is required");
  if (!params.traderConditionalOrders) throw new Error("Trader conditional orders account is required");
  if (!params.globalTraderIndex || params.globalTraderIndex.length === 0) throw new Error("Global trader index array is required");
  if (!params.activeTraderBuffer || params.activeTraderBuffer.length === 0) throw new Error("Active trader buffer array is required");
  if (!Number.isInteger(params.assetId) || params.assetId < 0 || params.assetId > 0xffffffff) throw new Error("Asset id must be a u32");
  if (!params.greaterTriggerOrder && !params.lessTriggerOrder) throw new Error("At least one trigger direction is required");
  if (params.greaterTriggerOrder && (params.greaterTriggerOrder as { triggerDirection?: unknown }).triggerDirection !== Direction.GreaterThan) throw new Error("Greater trigger must use Direction.GreaterThan");
  if (params.lessTriggerOrder && (params.lessTriggerOrder as { triggerDirection?: unknown }).triggerDirection !== Direction.LessThan) throw new Error("Less trigger must use Direction.LessThan");
  if (params.sizeBaseLots === null || params.sizeBaseLots === undefined) {
    if (params.sizePercent === null || params.sizePercent === undefined) throw new Error("Either sizeBaseLots or sizePercent is required");
  } else if (params.sizePercent !== null && params.sizePercent !== undefined) {
    throw new Error("sizeBaseLots and sizePercent cannot both be set");
  }
  if (params.sizePercent !== null && params.sizePercent !== undefined && (!Number.isInteger(params.sizePercent) || params.sizePercent <= 0 || params.sizePercent > 100)) {
    throw new Error("sizePercent must be an integer in 1..=100");
  }

  const { programAddress, logAuthorityAddress, globalConfigurationAddress } = getPhoenixInstructionAddresses(params as never);

  const accounts = [
    generateReadonlyAccount(programAddress),
    generateReadonlyAccount(logAuthorityAddress),
    generateReadonlyAccount(globalConfigurationAddress),
    generateWritableSignerAccount(params.payer),
    generateWritableAccount(params.traderAccount),
    generateWritableAccount(params.perpAssetMap),
    ...generateArenaAccounts(params.globalTraderIndex as never),
    ...generateArenaAccounts(params.activeTraderBuffer as never),
    generateWritableAccount(params.orderbook),
    generateWritableAccount(params.splineCollection),
    generateReadonlySignerAccount(params.traderWallet),
    generateWritableAccount(params.traderConditionalOrders),
    generateReadonlyAccount(SYSTEM_PROGRAM_ADDRESS),
  ];

  return {
    programAddress,
    accounts,
    data: getPlacePositionConditionalOrderEncoder().encode({
      assetId: params.assetId,
      greaterTriggerOrder: params.greaterTriggerOrder,
      lessTriggerOrder: params.lessTriggerOrder,
      sizeBaseLots: params.sizeBaseLots,
      sizePercent: params.sizePercent,
    } as never),
  } as unknown as Instruction;
}

export {
  baseLots,
  buildCancelAllIx,
  buildCancelConditionalOrderIx,
  buildCreateConditionalOrdersAccountIx,
  buildPlaceLimitOrderIx,
  buildPlaceMarketOrderIx,
  buildPlacePostOnlyOrderIx,
  buildReallocTraderIx,
  buildRegisterTraderIx,
  buildSyncParentToChildIx,
  buildTransferCollateralChildToParentIx,
  buildTransferCollateralIx,
  decodeTrader,
  Direction,
  FEE_MICRO_MULTIPLIER,
  getPhoenixConditionalOrdersAddress,
  getPhoenixTraderAddress,
  OrderFlags,
  orderPriceUsdToTicksWithMarketParams,
  quoteLots,
  SelfTradeBehavior,
  Side,
  StopLossOrderKind,
  ticks,
};
export type { Authority, PhoenixProgramAddress, Trader, TraderAddress };

// ── Pure Uint8Array / BigInt helpers (no Node Buffer) ────────────────────────

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function formatScaled(value: bigint, decimals: number): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  if (decimals <= 0) {
    return `${neg ? "-" : ""}${abs.toString()}`;
  }
  const str = abs.toString().padStart(decimals + 1, "0");
  const whole = str.slice(0, str.length - decimals);
  const frac = str.slice(str.length - decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${frac ? `${whole}.${frac}` : whole}`;
}

export function ticksToPriceString(
  priceTicks: bigint,
  tickSize: bigint,
  baseLotDecimals: number,
  quoteDecimals: number,
): string {
  if (baseLotDecimals >= 0) {
    const scaledQuoteLots = priceTicks * tickSize * pow10(baseLotDecimals);
    return formatScaled(scaledQuoteLots, quoteDecimals);
  }
  const scaledQuoteLots = priceTicks * tickSize;
  return formatScaled(scaledQuoteLots, quoteDecimals + Math.abs(baseLotDecimals));
}

export function tickSizeToDecimalString(
  tickSize: bigint,
  baseLotDecimals: number,
  quoteDecimals: number,
): string {
  return ticksToPriceString(1n, tickSize, baseLotDecimals, quoteDecimals);
}

export function lotStepString(baseLotDecimals: number): string {
  return formatScaled(1n, Math.max(0, baseLotDecimals));
}

export function computeAvgPriceString(
  notionalQuoteLots: bigint,
  absBaseLots: bigint,
  baseLotDecimals: number,
  quoteDecimals: number,
): string {
  if (absBaseLots <= 0n) return "0";
  // price = (notionalQuoteLots / 10^quoteDecimals) / (absBaseLots / 10^baseLotDecimals)
  //       = (notionalQuoteLots * 10^baseLotDecimals) / (absBaseLots * 10^quoteDecimals)
  const scale = pow10(quoteDecimals);
  const num = notionalQuoteLots * pow10(Math.max(0, baseLotDecimals));
  const scaled = (num * scale + absBaseLots / 2n) / (absBaseLots * scale);
  return formatScaled(scaled, quoteDecimals);
}

export function createComputeUnitLimitIx(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2; // SetComputeUnitLimit
  new DataView(data.buffer).setUint32(1, units >>> 0, true);
  return {
    programAddress: COMPUTE_BUDGET_PROGRAM,
    accounts: [],
    data,
  };
}

// ── RPC helpers via env.wallet ───────────────────────────────────────────────

function extractRpcValue<T>(res: unknown): T {
  if (res && typeof res === "object" && "value" in (res as Record<string, unknown>)) {
    return (res as { value: T }).value;
  }
  return res as T;
}

function decodeAccountData(account: unknown): Uint8Array | null {
  if (!account || typeof account !== "object") return null;
  const data = (account as { data?: unknown }).data;
  if (Array.isArray(data) && typeof data[0] === "string") {
    return base64ToBytes(data[0]);
  }
  if (typeof data === "string") {
    return base64ToBytes(data);
  }
  return null;
}

export async function rpcGetAccountBytes(
  provider: SolanaWalletClient,
  accountAddress: string,
  dataSlice?: { offset: number; length: number },
): Promise<Uint8Array | null> {
  const opts: Record<string, unknown> = { encoding: "base64", commitment: "confirmed" };
  if (dataSlice) opts.dataSlice = dataSlice;
  const res = await provider.request({
    method: "getAccountInfo",
    params: [accountAddress, opts],
  });
  return decodeAccountData(extractRpcValue(res));
}

export async function rpcGetMultipleAccountBytes(
  provider: SolanaWalletClient,
  addresses: string[],
): Promise<Array<Uint8Array | null>> {
  if (addresses.length === 0) return [];
  const res = await provider.request({
    method: "getMultipleAccounts",
    params: [addresses, { encoding: "base64", commitment: "confirmed" }],
  });
  const list = extractRpcValue<unknown[]>(res);
  if (!Array.isArray(list)) return addresses.map(() => null);
  return list.map(decodeAccountData);
}

export async function rpcGetLatestBlockhash(
  provider: SolanaWalletClient,
): Promise<{ blockhash: Blockhash; lastValidBlockHeight: bigint }> {
  const res = await provider.request({
    method: "getLatestBlockhash",
    params: [{ commitment: "confirmed" }],
  });
  const val = extractRpcValue<{ blockhash: string; lastValidBlockHeight: number | string | bigint }>(res);
  if (!val?.blockhash) {
    throw new Error("getLatestBlockhash returned no blockhash");
  }
  return {
    blockhash: val.blockhash as Blockhash,
    lastValidBlockHeight: BigInt(val.lastValidBlockHeight ?? 0),
  };
}

export async function rpcGetSignatureStatus(
  provider: SolanaWalletClient,
  signature: string,
): Promise<{ confirmationStatus?: string; err?: unknown } | null> {
  const res = await provider.request({
    method: "getSignatureStatuses",
    params: [[signature], { searchTransactionHistory: true }],
  });
  const list = extractRpcValue<Array<{ confirmationStatus?: string; err?: unknown } | null>>(res);
  return Array.isArray(list) ? (list[0] ?? null) : null;
}

export async function waitForSignatureConfirmation(
  provider: SolanaWalletClient,
  signature: string,
  timeoutMs = 15_000,
): Promise<{ confirmed: boolean; err: unknown }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await rpcGetSignatureStatus(provider, signature);
    if (st) {
      if (st.err !== null && st.err !== undefined) {
        return { confirmed: true, err: st.err };
      }
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") {
        return { confirmed: true, err: null };
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { confirmed: false, err: null };
}

export async function rpcGetTransaction(
  provider: SolanaWalletClient,
  signature: string,
  maxAttempts = 5,
): Promise<unknown | null> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await provider.request({
      method: "getTransaction",
      params: [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }],
    });
    if (res && typeof res === "object") {
      return res;
    }
    if (attempt + 1 < maxAttempts) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return null;
}

export async function rpcGetSignaturesForAddress(
  provider: SolanaWalletClient,
  accountAddress: string,
  limit = 15,
): Promise<Array<{ signature: string; err?: unknown }>> {
  const res = await provider.request({
    method: "getSignaturesForAddress",
    params: [accountAddress, { limit, commitment: "confirmed" }],
  });
  const list = extractRpcValue<Array<{ signature?: string; err?: unknown }>>(res);
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is { signature: string; err?: unknown } => typeof item?.signature === "string")
    .map((item) => ({ signature: item.signature, err: item.err ?? null }));
}

export async function confirmSignature(
  provider: SolanaWalletClient,
  signature: string,
  timeoutMs = 15_000,
): Promise<void> {
  const res = await waitForSignatureConfirmation(provider, signature, timeoutMs);
  if (!res.confirmed) {
    throw new Error(`Timed out waiting for confirmation of ${signature}`);
  }
  if (res.err) {
    throw new Error(`Transaction ${signature} failed on-chain: ${JSON.stringify(res.err)}`);
  }
}

export async function buildSignAndSendOnly(
  provider: SolanaWalletClient,
  feePayer: Address,
  instructions: Instruction[],
  computeUnitLimit = 400_000,
): Promise<string> {
  const lifetime = await rpcGetLatestBlockhash(provider);
  const allIxs = [createComputeUnitLimitIx(computeUnitLimit), ...instructions];
  const baseMsg = createTransactionMessage({ version: 0 });
  const withPayer = setTransactionMessageFeePayer(feePayer, baseMsg);
  const withLifetime = setTransactionMessageLifetimeUsingBlockhash(lifetime, withPayer);
  const fullMsg = appendTransactionMessageInstructions(allIxs, withLifetime);
  const compiled = compileTransaction(fullMsg);
  const sigs = await provider.signAndSendTransactions([compiled]);
  const sig = typeof sigs[0] === "string" ? sigs[0] : String((sigs[0] as { signature?: string })?.signature ?? "");
  if (!sig) {
    throw new Error("signAndSendTransactions returned no signature");
  }
  return sig;
}

export async function buildSignAndSend(
  provider: SolanaWalletClient,
  feePayer: Address,
  instructions: Instruction[],
  computeUnitLimit = 400_000,
): Promise<string> {
  const sig = await buildSignAndSendOnly(provider, feePayer, instructions, computeUnitLimit);
  await confirmSignature(provider, sig);
  return sig;
}

// ── Static fallback catalog (for walletless `agx test`) ──────────────────────

function buildFallbackCatalog(): ExchangeCatalog {
  const settleAsset = `spl:${SOLANA_MAINNET}:${MAINNET_USDC_MINT}`;
  const trackedAsset = "phoenix:SOL";
  const settleAssetItem: AssetItem = {
    asset: settleAsset,
    network: SOLANA_MAINNET,
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    logo: null,
  };
  const solAssetItem: AssetItem = {
    asset: trackedAsset,
    network: null,
    symbol: "SOL",
    name: "SOL Perpetual",
    decimals: 2,
    logo: null,
  };
  const solInstrument: PerpInstrument = {
    assets: [trackedAsset, settleAsset],
    display: "SOL/USDC:USDC",
    kind: "perp",
    base: trackedAsset,
    quote: settleAsset,
    quote_decimals: 6,
    settle: settleAsset,
    price_asset: settleAsset,
    qty_asset: trackedAsset,
    qty_decimals: 2,
    contract_size: "1",
    contract_asset: trackedAsset,
    lot_step: "0.01",
    min_qty: "0.01",
    tick_size: "0.01",
    max_leverage: 25,
  };
  const solMarket: MarketInfo = {
    assetId: 0,
    ticker: "SOL",
    trackedAsset,
    settleAsset,
    quoteMint: MAINNET_USDC_MINT,
    quoteDecimals: 6,
    baseLotDecimals: 2,
    tickSize: 100n,
    orderbook: "11111111111111111111111111111111" as MarketAddress,
    splineCollection: "11111111111111111111111111111111" as SplineCollectionAddress,
    maxLeverage: 25,
    finalizedMarkPriceTicks: 0n,
    lastKnownIndexPriceTicks: null,
    fundingIntervalSeconds: 3600,
    leverageTiers: [{ upperBoundSize: 32164684n, maxLeverage: 25 }],
    riskFactors: { maintenanceBps: 5000, cancelBps: 7500, backstopBps: 2000, upnlBps: 10000 },
    assetItem: solAssetItem,
    instrument: solInstrument,
  };
  return {
    asOf: Date.now(),
    live: false,
    globalConfigAddr: "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ" as GlobalConfigurationAddress,
    perpAssetMapAddr: "11111111111111111111111111111111" as PerpAssetMapAddress,
    logAuthorityAddr: "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS" as LogAuthorityAddress,
    globalTraderIndex: [] as unknown as GlobalTraderIndexAddressArray,
    activeTraderBuffer: [] as unknown as ActiveTraderBufferAddressArray,
    quoteMint: MAINNET_USDC_MINT,
    quoteDecimals: 6,
    settleAsset,
    settleAssetItem,
    markets: [solMarket],
    byTrackedAsset: new Map([[trackedAsset, solMarket]]),
    byAssetId: new Map([[0, solMarket]]),
  };
}

let cachedCatalog: ExchangeCatalog | null = null;
const CATALOG_TTL_MS = 10_000;

export async function loadExchangeCatalog(
  provider: SolanaWalletClient | null,
  forceRefresh = false,
): Promise<ExchangeCatalog> {
  if (!provider) {
    return buildFallbackCatalog();
  }
  if (!forceRefresh && cachedCatalog && cachedCatalog.live && Date.now() - cachedCatalog.asOf < CATALOG_TTL_MS) {
    return cachedCatalog;
  }

  const [globalConfigAddr, logAuthorityAddr, gti0, atb0] = await Promise.all([
    getPhoenixGlobalConfigurationAddress(PHOENIX_PROGRAM_ID),
    getPhoenixLogAuthorityAddress(PHOENIX_PROGRAM_ID),
    getPhoenixGlobalTraderIndexAddress(0, PHOENIX_PROGRAM_ID),
    getPhoenixActiveTraderBufferAddress(0, PHOENIX_PROGRAM_ID),
  ]);

  const globalBytes = await rpcGetAccountBytes(provider, globalConfigAddr);
  if (!globalBytes) {
    throw new Error("Phoenix GlobalConfiguration account not found on RPC");
  }
  const globalCfg = decodeGlobalConfiguration(globalBytes);
  const perpAssetMapBytes = await rpcGetAccountBytes(provider, globalCfg.perpAssetMapKey);
  if (!perpAssetMapBytes) {
    throw new Error("Phoenix PerpAssetMap account not found on RPC");
  }
  const perpMap = decodePerpAssetMap(perpAssetMapBytes);

  const quoteMint = String(globalCfg.canonicalTokenMintKey);
  const quoteDecimals = globalCfg.quoteDecimals || 6;
  const settleAsset = `spl:${SOLANA_MAINNET}:${quoteMint}`;
  const settleAssetItem: AssetItem = {
    asset: settleAsset,
    network: SOLANA_MAINNET,
    symbol: "USDC",
    name: "USD Coin",
    decimals: quoteDecimals,
    logo: null,
  };

  const markets: MarketInfo[] = [];
  const byTrackedAsset = new Map<string, MarketInfo>();
  const byAssetId = new Map<number, MarketInfo>();

  for (const entry of perpMap.metadata.entries) {
    const rawTicker = String(entry.key ?? "").replace(/\0/g, "").trim();
    if (!rawTicker) continue;
    const ticker = rawTicker.toUpperCase();
    const meta = entry.value;
    const sp = meta.staticMarketParams;
    const baseLotDecimals = sp.baseLotDecimals;
    const tickSize = sp.tickSize;
    const tier0MaxLev = Number(meta.riskParams.leverageTiers[0]?.maxLeverage ?? 0n);
    const maxLeverage = tier0MaxLev > 0 ? tier0MaxLev : 25;
    const splineCollection = await getPhoenixSplineCollectionAddress(sp.marketAccount, PHOENIX_PROGRAM_ID);

    const trackedAsset = `phoenix:${ticker}`;
    const lotStep = lotStepString(baseLotDecimals);
    const tickStr = tickSizeToDecimalString(tickSize, baseLotDecimals, quoteDecimals);

    const assetItem: AssetItem = {
      asset: trackedAsset,
      network: null,
      symbol: ticker,
      name: `${ticker} Perpetual`,
      decimals: Math.max(0, baseLotDecimals),
      logo: null,
    };

    const instrument: PerpInstrument = {
      assets: [trackedAsset, settleAsset],
      display: `${ticker}/USDC:USDC`,
      kind: "perp",
      base: trackedAsset,
      quote: settleAsset,
      quote_decimals: quoteDecimals,
      settle: settleAsset,
      price_asset: settleAsset,
      qty_asset: trackedAsset,
      qty_decimals: Math.max(0, baseLotDecimals),
      contract_size: "1",
      contract_asset: trackedAsset,
      lot_step: lotStep,
      min_qty: lotStep,
      tick_size: tickStr,
      max_leverage: maxLeverage,
    };

    // RiskFactors[0]=maintenance, [1]=backstop, [2]=highRisk (bps). upnlRiskFactor is raw bps.
    const riskFactors = {
      maintenanceBps: Number(meta.riskParams.riskFactors[0] ?? 5000),
      cancelBps: Number(meta.riskParams.cancelOrderRiskFactor),
      backstopBps: Number(meta.riskParams.riskFactors[1] ?? 2000),
      upnlBps: Number(meta.riskParams.upnlRiskFactor),
    };
    const info: MarketInfo = {
      assetId: sp.assetId,
      ticker,
      trackedAsset,
      settleAsset,
      quoteMint,
      quoteDecimals,
      baseLotDecimals,
      tickSize,
      orderbook: sp.marketAccount,
      splineCollection,
      maxLeverage,
      finalizedMarkPriceTicks: meta.finalizedMarkPrice,
      lastKnownIndexPriceTicks: meta.lastKnownIndexPrice != null ? BigInt(meta.lastKnownIndexPrice) : null,
      fundingIntervalSeconds: Number(meta.fundingAccumulator.fundingIntervalSeconds ?? 3600n),
      leverageTiers: meta.riskParams.leverageTiers.map((t) => ({ upperBoundSize: BigInt(t.upperBoundSize), maxLeverage: Number(t.maxLeverage) })),
      riskFactors,
      assetItem,
      instrument,
    };
    markets.push(info);
    byTrackedAsset.set(trackedAsset, info);
    byAssetId.set(sp.assetId, info);
  }

  const catalog: ExchangeCatalog = {
    asOf: Date.now(),
    live: true,
    globalConfigAddr,
    perpAssetMapAddr: globalCfg.perpAssetMapKey,
    logAuthorityAddr,
    globalTraderIndex: [gti0] as unknown as GlobalTraderIndexAddressArray,
    activeTraderBuffer: [atb0] as unknown as ActiveTraderBufferAddressArray,
    quoteMint,
    quoteDecimals,
    settleAsset,
    settleAssetItem,
    markets,
    byTrackedAsset,
    byAssetId,
  };
  cachedCatalog = catalog;
  return catalog;
}

// ── Orderbook decoding ───────────────────────────────────────────────────────

export async function readOrderbook(
  provider: SolanaWalletClient,
  market: MarketInfo,
): Promise<DecodedBook> {
  const bytes = await rpcGetAccountBytes(provider, market.orderbook);
  if (!bytes) {
    throw new Error(`Orderbook account ${market.orderbook} not found`);
  }
  const ob = decodeOrderbook(bytes);
  const bidLevels = new Map<bigint, bigint>();
  for (const entry of ob.bids) {
    const rem = BigInt(entry.order.numBaseLotsRemaining);
    if (rem <= 0n) continue;
    const px = BigInt(entry.orderId.priceInTicks);
    bidLevels.set(px, (bidLevels.get(px) ?? 0n) + rem);
  }
  const askLevels = new Map<bigint, bigint>();
  for (const entry of ob.asks) {
    const rem = BigInt(entry.order.numBaseLotsRemaining);
    if (rem <= 0n) continue;
    const px = BigInt(entry.orderId.priceInTicks);
    askLevels.set(px, (askLevels.get(px) ?? 0n) + rem);
  }

  const sortedBids = [...bidLevels.entries()].sort((a, b) => (a[0] > b[0] ? -1 : a[0] < b[0] ? 1 : 0));
  const sortedAsks = [...askLevels.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const bids: Array<[string, string]> = sortedBids.map(([px, qty]) => [
    ticksToPriceString(px, market.tickSize, market.baseLotDecimals, market.quoteDecimals),
    formatScaled(qty, Math.max(0, market.baseLotDecimals)),
  ]);
  const asks: Array<[string, string]> = sortedAsks.map(([px, qty]) => [
    ticksToPriceString(px, market.tickSize, market.baseLotDecimals, market.quoteDecimals),
    formatScaled(qty, Math.max(0, market.baseLotDecimals)),
  ]);

  return {
    bids,
    asks,
    bestBid: bids[0]?.[0] ?? null,
    bestAsk: asks[0]?.[0] ?? null,
    bestBidSize: bids[0]?.[1] ?? null,
    bestAskSize: asks[0]?.[1] ?? null,
    bestBidTicks: sortedBids[0]?.[0] ?? null,
    bestAskTicks: sortedAsks[0]?.[0] ?? null,
    takerFeeMicro: ob.header.defaultTakerFeeMicro,
    makerFeeMicro: ob.header.defaultMakerFeeMicro,
  };
}

// ── Trader account reading ───────────────────────────────────────────────────

export async function readTraderAccounts(
  provider: SolanaWalletClient,
  orbAddress: Authority,
  subaccountIndices: number[],
): Promise<Array<{ subaccountIndex: number; address: TraderAddress; trader: Trader | null }>> {
  const addrs = await Promise.all(
    subaccountIndices.map((idx) => getPhoenixTraderAddress(orbAddress, 0, idx, PHOENIX_PROGRAM_ID)),
  );
  const rawList = await rpcGetMultipleAccountBytes(provider, addrs);
  return subaccountIndices.map((idx, i) => ({
    subaccountIndex: idx,
    address: addrs[i]!,
    trader: rawList[i] ? decodeTrader(rawList[i]!) : null,
  }));
}

export function estimateNotionalQuoteLots(
  baseLotsQty: bigint,
  priceTicks: bigint,
  tickSize: bigint,
): bigint {
  // Each baseLot at priceTicks costs (priceTicks * tickSize) quoteLots.
  return baseLotsQty * priceTicks * tickSize;
}

export function quoteLotsPerUsd(): bigint {
  return QUOTE_LOTS_PER_USD;
}
