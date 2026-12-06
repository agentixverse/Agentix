import type { JournalEntry, TradeDetail } from "@/api/types";
import { formatPairFromAssets, parseAtomicQty } from "@/modes/format";
import type { AssetDisplayOptions } from "@/utils/asset-display";

const ASSET_SCHEMES = new Set(["erc20", "native", "spl", "fiat", "eip155", "solana"]);

export type SpotFeeAmount = {
  asset: string;
  amount: number;
};

export type ParsedSpotFill = {
  id: number;
  at: number | null;
  pair: string;
  venue: string;
  baseAsset: string | null;
  quoteAsset: string | null;
  side: "buy" | "sell";
  qty: number;
  price: number;
  orderType: string;
  triggerPrice: number | null;
  /** Fee in its true paid asset (e.g. `native:eip155:8453` ETH gas on Uniswap). */
  fee: SpotFeeAmount | null;
  /** Fee expressed in quote asset ONLY when paid in quote or base asset (never ETH gas labeled as USDC). */
  feeInQuote: number | null;
  pnlInQuote: number | null;
  quoteMoved: number | null;
};

export type SpotPositionLegRole = "entry" | "add" | "partial_exit" | "exit";

export type SpotPositionLeg = {
  id: number;
  at: number | null;
  side: "buy" | "sell";
  qty: number;
  price: number;
  orderType: string;
  triggerPrice: number | null;
  fee: SpotFeeAmount | null;
  feeInQuote: number | null;
  pnlInQuote: number | null;
  role: SpotPositionLegRole;
};

export type SpotTradeGroup = {
  key: string;
  pair: string;
  venue: string;
  quoteAsset: string | null;
  side: "buy" | "sell";
  qty: number;
  openQty: number;
  entryPrice: number;
  exitPrice: number | null;
  exitType: string | null;
  stopTrigger: number | null;
  grossInQuote: number | null;
  feesInQuote: number | null;
  /** Aggregated fees grouped by their true asset (e.g. ETH gas separate from USDC). */
  feesByAsset: SpotFeeAmount[];
  netInQuote: number | null;
  costInQuote: number | null;
  roiPct: number | null;
  durationMs: number | null;
  fillCount: number;
  legs: SpotPositionLeg[];
};

export type ExtractSpotFillsOptions = {
  defaultVenue?: string | null;
  assetDisplay?: AssetDisplayOptions;
};

/** Parse all spot `fill` / `order.filled` entries from a mission journal. */
export function extractSpotFills(
  entries: JournalEntry[],
  fallbackPair: string | null,
  opts?: ExtractSpotFillsOptions,
): ParsedSpotFill[] {
  const out: ParsedSpotFill[] = [];
  for (const e of entries) {
    if (e.type !== "fill" && e.type !== "order.filled") continue;
    const rawAt = (e as unknown as { at?: number }).at;
    const at =
      typeof rawAt === "number" && Number.isFinite(rawAt)
        ? rawAt
        : e.created_at
          ? Date.parse(e.created_at)
          : null;

    const c = e.content as unknown as {
      assets?: unknown;
      venue?: string;
      orb_name?: string;
      orb_id?: number | string;
      qty?: unknown;
      price?: string | number;
      side?: string;
      fee?: { amount?: string; asset?: string; decimals?: number } | null;
      pnl?: { amount?: string; asset?: string; decimals?: number } | null;
      moved?: Array<{ amount?: string; asset?: string; decimals?: number }> | null;
      trade?: {
        spot?: {
          assets?: string[];
          side?: string;
          qty?: unknown;
          type?: string;
          trigger_price?: string | number;
        };
      };
    };

    const spot = c?.trade?.spot;
    const assetsArr = Array.isArray(c?.assets)
      ? c.assets
      : Array.isArray(spot?.assets)
        ? spot.assets
        : null;
    const baseAsset = assetsArr?.[0] ? String(assetsArr[0]) : null;
    const quoteAsset = assetsArr?.[1] ? String(assetsArr[1]) : null;
    const assetNamespace =
      baseAsset?.includes(":")
        ? baseAsset.split(":")[0]
        : quoteAsset?.includes(":")
          ? quoteAsset.split(":")[0]
          : null;
    const validNamespace =
      assetNamespace && !ASSET_SCHEMES.has(assetNamespace.trim().toLowerCase())
        ? assetNamespace.trim()
        : null;
    const venue =
      (typeof c?.venue === "string" && c.venue.trim()) ||
      (typeof c?.orb_name === "string" && c.orb_name.trim()) ||
      (typeof opts?.defaultVenue === "string" && opts.defaultVenue.trim()) ||
      validNamespace ||
      (c?.orb_id != null ? `orb-${String(c.orb_id)}` : null) ||
      "default";

    const sideRaw = (spot?.side ?? c?.side ?? "buy").toLowerCase();
    const side: "buy" | "sell" = sideRaw === "sell" ? "sell" : "buy";
    const qty = parseAtomicQty(c?.qty ?? spot?.qty) ?? 0;
    const price = Number(c?.price);
    if (!Number.isFinite(price)) continue;

    const trigRaw = spot?.trigger_price;
    const triggerPrice =
      trigRaw != null && Number.isFinite(Number(trigRaw)) ? Number(trigRaw) : null;

    // Preserve fee in its true asset; ONLY derive `feeInQuote` when paid in quote or base asset.
    // On-chain gas fees (e.g. `native:eip155:8453` ETH on a WETH/USDC swap) stay in `fee`
    // so they are never mislabeled in USDC or subtracted numerically from quote-asset gross PnL.
    let fee: SpotFeeAmount | null = null;
    let feeInQuote: number | null = null;
    if (c?.fee && typeof c.fee.amount === "string") {
      const feeAmt = parseAtomicQty(c.fee);
      const feeAsset = typeof c.fee.asset === "string" && c.fee.asset.trim() ? c.fee.asset.trim() : null;
      if (feeAmt != null) {
        if (feeAsset) {
          fee = { asset: feeAsset, amount: feeAmt };
          const feeLower = feeAsset.toLowerCase();
          if (quoteAsset && feeLower === quoteAsset.toLowerCase()) {
            feeInQuote = feeAmt;
          } else if (baseAsset && feeLower === baseAsset.toLowerCase()) {
            feeInQuote = feeAmt * price;
          }
        } else {
          feeInQuote = feeAmt;
        }
      }
    }

    const pnlInQuote = c?.pnl ? parseAtomicQty(c.pnl) : null;

    let quoteMoved: number | null = null;
    if (Array.isArray(c?.moved) && quoteAsset) {
      const quoteLower = quoteAsset.toLowerCase();
      const match = c.moved.find((m) => typeof m.asset === "string" && m.asset.toLowerCase() === quoteLower);
      if (match) quoteMoved = parseAtomicQty(match);
    }

    out.push({
      id: e.id,
      at: at != null && Number.isFinite(at) ? at : null,
      pair: formatPairFromAssets(assetsArr, fallbackPair, opts?.assetDisplay),
      venue,
      baseAsset,
      quoteAsset,
      side,
      qty,
      price,
      orderType: spot?.type ?? "market",
      triggerPrice,
      fee,
      feeInQuote,
      pnlInQuote,
      quoteMoved,
    });
  }
  return out;
}

/**
 * Position grouper for spot fills keyed by `(pair + venue)`.
 * Multiple entries, adds, partial exits, and final exits on the same `(pair, venue)`
 * nest cleanly under 1 top-level position group with per-leg markers, while a different
 * pair or the same pair on a different venue forms its own top-level position group.
 */
export function groupSpotTrades(fills: ParsedSpotFill[]): SpotTradeGroup[] {
  const byKey = new Map<string, ParsedSpotFill[]>();
  for (const fill of fills) {
    const groupKey = `${fill.pair}@${fill.venue}`;
    const list = byKey.get(groupKey);
    if (list) {
      list.push(fill);
    } else {
      byKey.set(groupKey, [fill]);
    }
  }

  const groups: SpotTradeGroup[] = [];

  for (const [groupKey, groupFills] of byKey.entries()) {
    const first = groupFills[0]!;
    const primarySide = first.side;
    const dir = primarySide === "buy" ? 1 : -1;

    let entryQty = 0;
    let entryNotional = 0;
    let exitQty = 0;
    let exitNotional = 0;
    let openQty = 0;
    let costInQuote = 0;
    let feesSum = 0;
    let hasFees = false;
    const feesByAssetMap = new Map<string, SpotFeeAmount>();
    let explicitPnlSum = 0;
    let hasExplicitPnl = false;
    let quoteMovedSum = 0;
    let allHaveQuoteMoved = true;
    let lastExitType: string | null = null;
    let stopTrigger: number | null = null;
    let firstAt: number | null = first.at;
    let lastExitAt: number | null = null;
    const legs: SpotPositionLeg[] = [];

    for (const fill of groupFills) {
      if (fill.at != null && (firstAt == null || fill.at < firstAt)) {
        firstAt = fill.at;
      }
      if (fill.fee && fill.fee.amount > 0) {
        const key = fill.fee.asset.toLowerCase();
        const prev = feesByAssetMap.get(key);
        if (prev) {
          prev.amount += fill.fee.amount;
        } else {
          feesByAssetMap.set(key, { asset: fill.fee.asset, amount: fill.fee.amount });
        }
      }
      if (fill.feeInQuote != null) {
        feesSum += fill.feeInQuote;
        hasFees = true;
      }
      if (fill.pnlInQuote != null) {
        explicitPnlSum += fill.pnlInQuote;
        hasExplicitPnl = true;
      }
      if (fill.quoteMoved != null) {
        quoteMovedSum += fill.quoteMoved;
      } else {
        allHaveQuoteMoved = false;
      }
      if (fill.triggerPrice != null) {
        stopTrigger = fill.triggerPrice;
      }

      if (fill.side === primarySide) {
        const role: SpotPositionLegRole = entryQty === 0 ? "entry" : "add";
        entryQty += fill.qty;
        entryNotional += fill.price * fill.qty;
        openQty += fill.qty;
        costInQuote +=
          fill.quoteMoved != null ? Math.abs(fill.quoteMoved) : fill.price * fill.qty;
        legs.push({
          id: fill.id,
          at: fill.at,
          side: fill.side,
          qty: fill.qty,
          price: fill.price,
          orderType: fill.orderType,
          triggerPrice: fill.triggerPrice,
          fee: fill.fee,
          feeInQuote: fill.feeInQuote,
          pnlInQuote: fill.pnlInQuote,
          role,
        });
      } else {
        const remainingBefore = openQty;
        openQty = Math.max(0, openQty - fill.qty);
        // Treat dust (<1% of entry) or full close as a full exit leg
        const isFinalExit =
          openQty <= 1e-9 || (entryQty > 0 && openQty / entryQty < 0.01) || fill.qty >= remainingBefore;
        const role: SpotPositionLegRole = isFinalExit ? "exit" : "partial_exit";
        exitQty += fill.qty;
        exitNotional += fill.price * fill.qty;
        lastExitType = fill.orderType;
        if (fill.at != null && (lastExitAt == null || fill.at > lastExitAt)) {
          lastExitAt = fill.at;
        }
        legs.push({
          id: fill.id,
          at: fill.at,
          side: fill.side,
          qty: fill.qty,
          price: fill.price,
          orderType: fill.orderType,
          triggerPrice: fill.triggerPrice,
          fee: fill.fee,
          feeInQuote: fill.feeInQuote,
          pnlInQuote: fill.pnlInQuote,
          role,
        });
      }
    }

    const avgEntryPrice = entryQty > 0 ? entryNotional / entryQty : first.price;
    const avgExitPrice = exitQty > 0 ? exitNotional / exitQty : null;
    const matchedQty = Math.min(entryQty, exitQty);
    const grossInQuote =
      avgExitPrice != null && matchedQty > 0
        ? (avgExitPrice - avgEntryPrice) * matchedQty * dir
        : null;
    const feesInQuote = hasFees ? feesSum : null;

    let netInQuote: number | null = hasExplicitPnl ? explicitPnlSum : null;
    if (netInQuote == null && exitQty > 0 && allHaveQuoteMoved) {
      netInQuote = quoteMovedSum;
    }
    if (netInQuote == null && grossInQuote != null) {
      netInQuote = feesInQuote != null ? grossInQuote - feesInQuote : grossInQuote;
    }

    const roiPct =
      costInQuote > 0 && netInQuote != null ? (netInQuote / costInQuote) * 100 : null;
    const durationMs =
      firstAt != null && lastExitAt != null && lastExitAt >= firstAt
        ? lastExitAt - firstAt
        : null;

    groups.push({
      key: groupKey,
      pair: first.pair,
      venue: first.venue,
      quoteAsset: first.quoteAsset ?? groupFills.find((f) => f.quoteAsset)?.quoteAsset ?? null,
      side: primarySide,
      qty: entryQty,
      openQty,
      entryPrice: avgEntryPrice,
      exitPrice: avgExitPrice,
      exitType: lastExitType ?? first.orderType,
      stopTrigger,
      grossInQuote,
      feesInQuote,
      feesByAsset: Array.from(feesByAssetMap.values()),
      netInQuote,
      costInQuote,
      roiPct,
      durationMs,
      fillCount: groupFills.length,
      legs,
    });
  }

  return groups;
}

/**
 * Exact net realized PnL across the mission:
 * 1. Host-reported single-currency `trade.realized`
 * 2. Host-reported multi-currency USD total `trade.figures?.realized_usd` (includes gas in USD)
 * 3. Explicit journal `pnl` sum
 * 4. Net `moved` across fills (single non-zero asset, OR quote-asset net when base asset is flat
 *    and remaining non-zero asset is an on-chain gas fee).
 */
export function resolveNetRealized(
  trade: TradeDetail,
  journalEntries: JournalEntry[],
): number | null {
  if (trade.realized != null && Number.isFinite(trade.realized)) return trade.realized;
  if (trade.figures?.realized_usd) {
    const usdVal = parseAtomicQty(trade.figures.realized_usd);
    if (usdVal != null && Number.isFinite(usdVal)) return usdVal;
  }
  let pnlSum = 0;
  let hasPnl = false;
  const movedByAsset = new Map<string, number>();
  let detectedBase: string | null = trade.assets?.[0] ?? trade.base_asset ?? null;
  let detectedQuote: string | null = trade.assets?.[1] ?? trade.quote_asset ?? null;
  for (const e of journalEntries) {
    if (e.type !== "fill" && e.type !== "order.filled") continue;
    const c = e.content as unknown as {
      assets?: unknown;
      pnl?: { amount?: string; decimals?: number } | null;
      moved?: Array<{ amount?: string; asset?: string; decimals?: number }> | null;
      trade?: { spot?: { assets?: string[] } };
    };
    const assetsArr = Array.isArray(c?.assets) ? c.assets : c?.trade?.spot?.assets;
    if (!detectedBase && assetsArr?.[0]) detectedBase = String(assetsArr[0]);
    if (!detectedQuote && assetsArr?.[1]) detectedQuote = String(assetsArr[1]);
    if (c?.pnl && typeof c.pnl.amount === "string") {
      const val = parseAtomicQty(c.pnl);
      if (val != null) {
        pnlSum += val;
        hasPnl = true;
      }
    }
    if (Array.isArray(c?.moved)) {
      for (const m of c.moved) {
        if (!m || typeof m.amount !== "string" || typeof m.asset !== "string") continue;
        const val = parseAtomicQty(m);
        if (val != null) {
          const key = m.asset.toLowerCase();
          movedByAsset.set(key, (movedByAsset.get(key) ?? 0) + val);
        }
      }
    }
  }
  if (hasPnl) return pnlSum;
  const nonZero = Array.from(movedByAsset.entries()).filter(([, v]) => Math.abs(v) > 1e-9);
  if (nonZero.length === 1) return nonZero[0]![1];
  if (nonZero.length > 1 && detectedQuote) {
    const baseNet = detectedBase ? (movedByAsset.get(detectedBase.toLowerCase()) ?? 0) : 0;
    const quoteNet = movedByAsset.get(detectedQuote.toLowerCase());
    if (quoteNet !== undefined && Math.abs(baseNet) <= 1e-6) {
      return quoteNet;
    }
  }
  return null;
}
