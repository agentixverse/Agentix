import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Money } from "@agentix/kernel";
import { DECIMAL, type Quote } from "../threads/market";
import { CLOSE_PRICE_FALLBACK_MAX_AGE_MS, NoValue, valueInUsd, type CachedQuote } from "./valuation";

export const NATIVE_ASSET_ADDRESS = "0x0000000000000000000000000000000000000000";
export const DEFAULT_CHAIN_SLIPPAGE = 0.01;
export const DEFAULT_CHAIN_EXPIRY_MS = 120_000;
export const DEFAULT_HSK_GAS_RESERVE = 10n ** 18n; // 1 HSK (18 decimals)

export const ChainSwapLimitsSchema = z.object({
  chain: z.string(),
  account: z.string(),
  recipient: z.string(),
  in_asset: z.string(),
  max_in: z.string(),
  out_asset: z.string(),
  min_out: z.string(),
  expiry: z.number(),
  /** Which side is exact: `in` spends exactly `max_in` (the default); `out`, a buy sized in the coin bought, gets exactly `min_out`. */
  exact: z.enum(["in", "out"]).optional(),
});
export type ChainSwapLimits = z.infer<typeof ChainSwapLimitsSchema>;

const PRICE_PLACES = 18;
const SLIPPAGE_SCALE = 1_000_000n;

function parseQuoteMid(quote: Quote, label: string): bigint {
  if (quote.bid === null || quote.ask === null) throw new NoValue(`${label} has only one side`);
  for (const side of [quote.bid, quote.ask]) {
    if (!DECIMAL.test(side)) throw new NoValue(`${label} isn't a valid price: ${side}`);
  }
  const toScaled = (d: string) => {
    const [w, f = ""] = d.split(".");
    return BigInt(w + f.padEnd(PRICE_PLACES, "0").slice(0, PRICE_PLACES));
  };
  const bid = toScaled(quote.bid);
  const ask = toScaled(quote.ask);
  if (bid === 0n || ask === 0n) throw new NoValue(`${label} is zero`);
  if (bid > ask) throw new NoValue(`${label} is crossed: ${quote.bid} over ${quote.ask}`);
  return (bid + ask) / 2n;
}

/**
 * Resolves a coin identifier to its exact on-chain asset address (H20):
 * native HSK is `0x0000000000000000000000000000000000000000`, while WHSK and other ERC-20s
 * keep their token contract address.
 */
export function resolveChainAssetAddress(asset: string, nativeAsset?: string): string {
  const trimmed = asset.trim();
  if (
    trimmed.toLowerCase() === NATIVE_ASSET_ADDRESS ||
    trimmed.toLowerCase() === "native" ||
    // The one spelling for a chain's own coin (docs/reference/threads/assets.mdx), as hsk-chain names HSK.
    trimmed.toLowerCase().startsWith("native:") ||
    trimmed.toLowerCase().endsWith(":native") ||
    trimmed.toLowerCase().includes("slip44:") ||
    (nativeAsset !== undefined && trimmed === nativeAsset)
  ) {
    return NATIVE_ASSET_ADDRESS;
  }
  const addrMatch = trimmed.match(/(0x[a-fA-F0-9]{40})$/);
  if (addrMatch) return addrMatch[1]!;
  return trimmed;
}

export interface ComputeChainSwapLimitsInput {
  chain: string;
  account: string;
  recipient: string;
  inAsset: string;
  inDecimals: number;
  /** Whole units of `inAsset` (required when `sizing` is `"spend"` or omitted). */
  inAmount: bigint;
  inQuote: Quote;
  outAsset: string;
  outDecimals: number;
  outQuote: Quote;
  /**
   * `"spend"` (default): caller specifies exact `inAmount` (spend buy or sell close); `min_out` is derived from quotes minus slippage.
   * `"base_qty"`: caller specifies exact desired `outAmount` (base-quantity buy); `min_out = outAmount` and `max_in` is derived from quotes plus slippage.
   */
  sizing?: "spend" | "base_qty";
  /** Whole units of `outAsset` when `sizing === "base_qty"`. */
  outAmount?: bigint;
  slippage?: number;
  nowMs?: number;
  expiryMs?: number;
  nativeAsset?: string;
}

function ceilDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n || num <= 0n) return 0n;
  return (num + den - 1n) / den;
}

/**
 * Computes chain swap limits strictly from the door's price source quotes (never a thread's quote),
 * applying configurable slippage (default 1%, Decision 63).
 */
export function computeChainSwapLimits(input: ComputeChainSwapLimitsInput): ChainSwapLimits {
  const slippage = input.slippage ?? DEFAULT_CHAIN_SLIPPAGE;
  if (!Number.isFinite(slippage) || slippage < 0 || slippage >= 1) {
    throw new RangeError(`invalid slippage: ${slippage}`);
  }
  const inMid = parseQuoteMid(input.inQuote, input.inAsset);
  const outMid = parseQuoteMid(input.outQuote, input.outAsset);
  const slipDelta = BigInt(Math.round(slippage * Number(SLIPPAGE_SCALE)));

  let maxIn: bigint;
  let minOut: bigint;

  if (input.sizing === "base_qty") {
    const desiredOut = input.outAmount ?? input.inAmount;
    // expectedIn = ceil(desiredOut * outMid * 10^inDecimals / (inMid * 10^outDecimals))
    const num = desiredOut * outMid * 10n ** BigInt(input.inDecimals);
    const den = inMid * 10n ** BigInt(input.outDecimals);
    const expectedIn = ceilDiv(num, den);
    maxIn = ceilDiv(expectedIn * (SLIPPAGE_SCALE + slipDelta), SLIPPAGE_SCALE);
    minOut = desiredOut < 0n ? 0n : desiredOut;
  } else {
    // expectedOut = inAmount * inMid * 10^outDecimals / (outMid * 10^inDecimals)
    const numerator = input.inAmount * inMid * 10n ** BigInt(input.outDecimals);
    const denominator = outMid * 10n ** BigInt(input.inDecimals);
    const expectedOut = denominator > 0n ? numerator / denominator : 0n;
    const slipFactor = SLIPPAGE_SCALE - slipDelta;
    maxIn = input.inAmount;
    minOut = (expectedOut * slipFactor) / SLIPPAGE_SCALE;
  }

  const nowMs = input.nowMs ?? Date.now();
  const expiryMs = input.expiryMs ?? DEFAULT_CHAIN_EXPIRY_MS;
  const expiry = Math.floor((nowMs + expiryMs) / 1000);

  return {
    chain: input.chain,
    account: input.account,
    recipient: input.recipient,
    in_asset: resolveChainAssetAddress(input.inAsset, input.nativeAsset),
    max_in: (maxIn < 0n ? 0n : maxIn).toString(),
    out_asset: resolveChainAssetAddress(input.outAsset, input.nativeAsset),
    min_out: (minOut < 0n ? 0n : minOut).toString(),
    expiry,
    exact: input.sizing === "base_qty" ? "out" : "in",
  };
}

export interface EvaluateChainAdmissionInput {
  kind: "entry" | "close";
  chain: string;
  account: string;
  recipient: string;
  inAsset: string;
  inDecimals: number;
  inAmount: bigint;
  outAsset: string;
  outDecimals: number;
  sizing?: "spend" | "base_qty";
  outAmount?: bigint;
  slippage?: number;
  autoApproveUsd?: bigint | null;
  nowMs?: number;
  expiryMs?: number;
  maxLiveAgeMs?: number;
  closeFallbackMaxAgeMs?: number;
  nativeAsset?: string;
  getLiveQuote: (asset: string) => Promise<{ quote: Quote; source: string } | null>;
  getLastKnownQuote: (asset: string, maxAgeMs: number, nowMs: number) => CachedQuote | null;
}

export type ChainAdmissionResult =
  | {
      allowed: true;
      blocked: false;
      needsYou: boolean;
      reason?: "over_auto_approve_limit" | "no_auto_approve_limit" | "unpriced_token";
      unpricedAssets?: string[];
      limits: ChainSwapLimits | null;
      usdSize: bigint | null;
      usedFallback: boolean;
      slippage: number;
      retryFlatten: false;
    }
  | {
      allowed: false;
      blocked: true;
      needsYou: false;
      unpricedAssets: string[];
      issueReason: string;
      limits: null;
      usdSize: null;
      usedFallback: false;
      slippage: number;
      retryFlatten: true;
    };

/**
 * Evaluates chain swap admission (Decisions 62, 63, 64; H6, H13, H17, H18):
 * - Entries need human approval BEFORE `sent` (`needsYou: true`) when USD size exceeds
 *   `autoApproveUsd` OR any token in the swap has no current price.
 * - Closes / `flatten` sells NEVER wait for size. They compute `min_out` from:
 *   1. live door price source at normal slippage;
 *   2. if unavailable now, door's last price within 15 minutes at DOUBLE the slippage;
 *   3. if neither exists, block the close (`blocked: true, retryFlatten: true`) with an issue reason naming the coin.
 */
export async function evaluateChainAdmission(input: EvaluateChainAdmissionInput): Promise<ChainAdmissionResult> {
  const baseSlippage = input.slippage ?? DEFAULT_CHAIN_SLIPPAGE;
  const nowMs = input.nowMs ?? Date.now();
  const maxLiveAgeMs = input.maxLiveAgeMs ?? 60_000;
  const fallbackMaxAgeMs = input.closeFallbackMaxAgeMs ?? CLOSE_PRICE_FALLBACK_MAX_AGE_MS;

  const tryLive = async (asset: string): Promise<{ quote: Quote; source: string } | null> => {
    try {
      const q = await input.getLiveQuote(asset);
      if (!q) return null;
      // Validate freshness & shape via parseQuoteMid
      parseQuoteMid(q.quote, asset);
      if (!q.quote.closed && nowMs - q.quote.as_of > maxLiveAgeMs) return null;
      return q;
    } catch {
      return null;
    }
  };

  if (input.kind === "entry") {
    const [inLive, outLive] = await Promise.all([tryLive(input.inAsset), tryLive(input.outAsset)]);
    const missing: string[] = [];
    if (!inLive) missing.push(input.inAsset);
    if (!outLive) missing.push(input.outAsset);
    if (missing.length > 0) {
      return {
        allowed: true,
        blocked: false,
        needsYou: true,
        reason: "unpriced_token",
        unpricedAssets: missing,
        limits: null,
        usdSize: null,
        usedFallback: false,
        slippage: baseSlippage,
        retryFlatten: false,
      };
    }

    const isBaseQty = input.sizing === "base_qty";
    const desiredOut = input.outAmount ?? input.inAmount;
    const usdSize = isBaseQty
      ? valueInUsd(Money.of(desiredOut, input.outAsset, input.outDecimals), outLive!.quote, {
          at: nowMs,
          maxAgeMs: maxLiveAgeMs,
          source: outLive!.source,
        }).usd.amount
      : valueInUsd(Money.of(input.inAmount, input.inAsset, input.inDecimals), inLive!.quote, {
          at: nowMs,
          maxAgeMs: maxLiveAgeMs,
          source: inLive!.source,
        }).usd.amount;

    const limits = computeChainSwapLimits({
      chain: input.chain,
      account: input.account,
      recipient: input.recipient,
      inAsset: input.inAsset,
      inDecimals: input.inDecimals,
      inAmount: input.inAmount,
      inQuote: inLive!.quote,
      outAsset: input.outAsset,
      outDecimals: input.outDecimals,
      outQuote: outLive!.quote,
      sizing: input.sizing,
      outAmount: input.outAmount,
      slippage: baseSlippage,
      nowMs,
      expiryMs: input.expiryMs,
      nativeAsset: input.nativeAsset,
    });

    // policy.schema.json:118 — "Unset, everything comes to you."
    const noAutoLimit = input.autoApproveUsd === undefined || input.autoApproveUsd === null;
    const overLimit = !noAutoLimit && usdSize > input.autoApproveUsd!;
    const needsYou = noAutoLimit || overLimit;
    const reason = noAutoLimit
      ? ("no_auto_approve_limit" as const)
      : overLimit
        ? ("over_auto_approve_limit" as const)
        : undefined;
    return {
      allowed: true,
      blocked: false,
      needsYou,
      ...(reason ? { reason } : {}),
      limits,
      usdSize,
      usedFallback: false,
      slippage: baseSlippage,
      retryFlatten: false,
    };
  }

  // kind === "close": NEVER waits for size.
  const [inLive, outLive] = await Promise.all([tryLive(input.inAsset), tryLive(input.outAsset)]);
  let usedFallback = false;

  let inResolved = inLive;
  if (!inResolved) {
    const fb = input.getLastKnownQuote(input.inAsset, fallbackMaxAgeMs, nowMs);
    if (fb) {
      inResolved = { quote: fb.quote, source: fb.source };
      usedFallback = true;
    }
  }

  let outResolved = outLive;
  if (!outResolved) {
    const fb = input.getLastKnownQuote(input.outAsset, fallbackMaxAgeMs, nowMs);
    if (fb) {
      outResolved = { quote: fb.quote, source: fb.source };
      usedFallback = true;
    }
  }

  const missing: string[] = [];
  if (!inResolved) missing.push(input.inAsset);
  if (!outResolved) missing.push(input.outAsset);
  if (missing.length > 0) {
    return {
      allowed: false,
      blocked: true,
      needsYou: false,
      unpricedAssets: missing,
      issueReason: `Cannot close position: no price available for ${missing.join(", ")} (live or within 15 minutes).`,
      limits: null,
      usdSize: null,
      usedFallback: false,
      slippage: baseSlippage,
      retryFlatten: true,
    };
  }

  const effectiveSlippage = usedFallback ? baseSlippage * 2 : baseSlippage;
  const limits = computeChainSwapLimits({
    chain: input.chain,
    account: input.account,
    recipient: input.recipient,
    inAsset: input.inAsset,
    inDecimals: input.inDecimals,
    inAmount: input.inAmount,
    inQuote: inResolved!.quote,
    outAsset: input.outAsset,
    outDecimals: input.outDecimals,
    outQuote: outResolved!.quote,
    slippage: effectiveSlippage,
    nowMs,
    expiryMs: input.expiryMs,
    nativeAsset: input.nativeAsset,
  });

  return {
    allowed: true,
    blocked: false,
    needsYou: false,
    limits,
    usdSize: null,
    usedFallback,
    slippage: effectiveSlippage,
    retryFlatten: false,
  };
}

/**
 * Subtracts the orb's native gas reserve from a `"held"` sellable balance, never going negative (H7).
 */
export function applyGasReserve(heldAmount: bigint, gasReserve: bigint): bigint {
  if (heldAmount <= 0n) return 0n;
  if (gasReserve <= 0n) return heldAmount;
  const remaining = heldAmount - gasReserve;
  return remaining > 0n ? remaining : 0n;
}

export interface OrbWalletAccount {
  address: string;
  family: string;
  gas_reserve: string | null;
}

const OrbWalletAccountSchema = z.object({
  address: z.string(),
  family: z.string(),
  gas_reserve: z.string().nullable(),
});

const ManifestSignChainsSchema = z.object({
  capabilities: z
    .object({
      sign: z
        .object({
          chains: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * Resolves an orb's primary CAIP-2 chain from its attached network thread manifest (`capabilities.sign.chains[0]`).
 * Falls back to HSK Mainnet (`eip155:177`) rather than lexicographically sorting `chains` (which picked testnet `eip155:133`).
 */
export function resolveOrbChain(db: Database, orbId: number): string {
  try {
    const threadRow = db
      .query<{ manifest: string }, [number]>(
        `SELECT r.manifest FROM orbs o
         JOIN instances i ON i.id = o.instance_id
         JOIN thread_registry r ON r.hash = i.release_hash
         WHERE o.id = ? AND i.state = 'attached'
         LIMIT 1`,
      )
      .get(orbId);
    if (threadRow) {
      const parsed = ManifestSignChainsSchema.safeParse(JSON.parse(threadRow.manifest));
      const firstChain = parsed.success ? parsed.data.capabilities?.sign?.chains?.[0] : undefined;
      if (firstChain && /^(eip155|solana):.+/.test(firstChain)) {
        return firstChain;
      }
    }
    const mainnet = db
      .query<{ caip2: string }, []>("SELECT caip2 FROM chains WHERE caip2 = 'eip155:177' LIMIT 1")
      .get();
    if (mainnet) return mainnet.caip2;
    const anyChain = db
      .query<{ caip2: string }, []>("SELECT caip2 FROM chains ORDER BY caip2 DESC LIMIT 1")
      .get();
    if (anyChain) return anyChain.caip2;
  } catch {
    // Fall back to mainnet if table absent in synthetic test DB.
  }
  return "eip155:177";
}

/** Extracts the CAIP-2 network from a chain asset identifier (`native:eip155:177`, `erc20:eip155:177:0x...`, etc.). */
export function networkFromAsset(asset: string): string | null {
  const m = /^(?:native|erc20|spl):((?:eip155|solana):[^:]+)/i.exec(asset.trim());
  return m ? m[1]! : null;
}

/** Extracts the CAIP-2 network from an instrument's asset list. */
export function networkFromAssets(assets: readonly unknown[]): string | null {
  for (const a of assets) {
    if (typeof a === "string") {
      const net = networkFromAsset(a);
      if (net) return net;
    }
  }
  return null;
}

/** Safely reads an orb's active address row for a network's chain type (unique index guarantees <= 1 row). */
export function orbWalletAccountOf(db: Database, orbId: number, network?: string): OrbWalletAccount | null {
  try {
    const net = network ?? resolveOrbChain(db, orbId);
    const chainType = net.split(":")[0] ?? "eip155";
    const r = db
      .query(
        `SELECT oa.address, oa.chain_type AS family, an.gas_reserve
         FROM orb_addresses oa
         LEFT JOIN address_networks an ON an.address_id = oa.id AND an.network = ?
         WHERE oa.orb_id = ? AND oa.chain_type = ? AND oa.released_at IS NULL`,
      )
      .get(net, orbId, chainType);
    const parsed = OrbWalletAccountSchema.safeParse(r);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Parses a gas reserve string into native base units (wei for EVM 18-decimal coins).
 * Accepts:
 * - Decimal human strings like `"0.5"`, `"1.25"`, `"0.05 HSK"` -> scaled by `10^decimals`
 * - Short human integer strings like `"1"`, `"2"` (length <= 9) -> scaled by `10^decimals`
 * - Whole-unit wei strings like `"1000000000000000000"` (length >= 10) -> used directly as wei
 */
export function parseGasReserveWei(raw: string | null | undefined, decimals = 18): bigint {
  if (!raw) return 0n;
  const cleaned = raw.trim().replace(/\s+[A-Za-z][A-Za-z0-9._-]*$/, "").trim();
  if (!cleaned) return 0n;
  if (/^\d+\.\d+$/.test(cleaned)) {
    const [whole, frac = ""] = cleaned.split(".");
    const padded = frac.padEnd(decimals, "0").slice(0, decimals);
    const scaled = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(padded || "0");
    return scaled > 0n ? scaled : 0n;
  }
  if (/^\d+$/.test(cleaned)) {
    const n = BigInt(cleaned);
    if (n <= 0n) return 0n;
    // Short integers (e.g. "1" or "2" from OrbCreateModal) are human coin units, not 1 wei.
    if (cleaned.length <= 9) {
      return n * 10n ** BigInt(decimals);
    }
    return n;
  }
  return 0n;
}

/** Returns the orb's configured native gas reserve for `network` in whole units (0n if not a chain orb or unset). */
export function orbGasReserveOf(db: Database, orbId: number, networkOrDecimals?: string | number, decimals?: number): bigint {
  const network = typeof networkOrDecimals === "string" ? networkOrDecimals : undefined;
  const acct = orbWalletAccountOf(db, orbId, network);
  let netDecimals = 18;
  const targetNet = network ?? resolveOrbChain(db, orbId);
  try {
    const row = db
      .query<{ native_decimals: number }, [string]>(
        "SELECT native_decimals FROM chains WHERE caip2 = ?",
      )
      .get(targetNet);
    if (row && typeof row.native_decimals === "number") netDecimals = row.native_decimals;
  } catch {
    // Column may not exist in older synthetic fixtures.
  }
  const dec = typeof networkOrDecimals === "number" ? networkOrDecimals : (decimals ?? netDecimals);
  return parseGasReserveWei(acct?.gas_reserve, dec);
}

const LimitsRowSchema = z.object({ limits: z.string().nullable() });

/** Safely reads persisted `ChainSwapLimits` from `actions.limits`, returning null if absent or unmigrated. */
export function readActionLimits(db: Database, actionId: string): ChainSwapLimits | null {
  try {
    const r = LimitsRowSchema.safeParse(db.query("SELECT limits FROM actions WHERE id = ?").get(actionId));
    if (!r.success || !r.data.limits) return null;
    const parsed = ChainSwapLimitsSchema.safeParse(JSON.parse(r.data.limits));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export { persistActionLimits } from "./trading";
