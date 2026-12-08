import type { JournalEntry, TradeDetail } from "@/api/types";
import { formatPairFromAssets, parseAtomicQty } from "@/modes/format";
import type { AssetDisplayOptions } from "@/utils/asset-display";

const ASSET_SCHEMES = new Set(["erc20", "native", "spl", "fiat", "eip155", "solana"]);

export type PerpFeeAmount = {
  asset: string;
  amount: number;
};

export type ParsedPerpFill = {
  id: number;
  at: number | null;
  pair: string;
  venue: string;
  baseAsset: string | null;
  quoteAsset: string | null;
  side: "long" | "short";
  qty: number;
  price: number;
  orderType: string;
  triggerPrice: number | null;
  leverage: number | null;
  margin: number | null;
  reduceOnly: boolean;
  subaccount: number | null;
  fee: PerpFeeAmount | null;
  feeInQuote: number | null;
  pnlInQuote: number | null;
  fundingInQuote: number | null;
  quoteMoved: number | null;
};

export type PerpPositionLegRole = "entry" | "add" | "partial_close" | "close";

export type PerpPositionLeg = {
  id: number;
  at: number | null;
  side: "long" | "short";
  qty: number;
  price: number;
  orderType: string;
  triggerPrice: number | null;
  leverage: number | null;
  margin: number | null;
  reduceOnly: boolean;
  fee: PerpFeeAmount | null;
  feeInQuote: number | null;
  pnlInQuote: number | null;
  role: PerpPositionLegRole;
};

export type PerpTradeGroup = {
  key: string;
  pair: string;
  venue: string;
  quoteAsset: string | null;
  side: "long" | "short";
  direction: "LONG" | "SHORT";
  qty: number;
  openQty: number;
  entryPrice: number;
  exitPrice: number | null;
  exitType: string | null;
  stopTrigger: number | null;
  leverage: number | null;
  postedMargin: number | null;
  subaccount: number | null;
  grossInQuote: number | null;
  feesInQuote: number | null;
  feesByAsset: PerpFeeAmount[];
  fundingInQuote: number | null;
  realizedPnlInQuote: number | null;
  netInQuote: number | null;
  notionalInQuote: number | null;
  roiPct: number | null;
  durationMs: number | null;
  fillCount: number;
  legs: PerpPositionLeg[];
};

export type ExtractPerpFillsOptions = {
  defaultVenue?: string | null;
  assetDisplay?: AssetDisplayOptions;
};

/** Parse all `perp::isolated` `fill` / `order.filled` entries from a mission journal. */
export function extractPerpFills(
  entries: JournalEntry[],
  fallbackPair: string | null,
  opts?: ExtractPerpFillsOptions,
): ParsedPerpFill[] {
  const out: ParsedPerpFill[] = [];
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
      leverage?: number;
      margin?: { amount?: string; asset?: string; decimals?: number } | number | null;
      reduce_only?: boolean;
      subaccount?: number;
      fee?: { amount?: string; asset?: string; decimals?: number } | null;
      pnl?: { amount?: string; asset?: string; decimals?: number } | null;
      funding?: { amount?: string; asset?: string; decimals?: number } | number | null;
      moved?: Array<{ amount?: string; asset?: string; decimals?: number }> | null;
      trade?: {
        "perp::isolated"?: {
          assets?: string[];
          side?: string;
          qty?: unknown;
          type?: string;
          trigger_price?: string | number;
          leverage?: number;
          margin?: { amount?: string; asset?: string; decimals?: number } | number | null;
          reduce_only?: boolean;
          subaccount?: number;
        };
      };
    };

    const perp = c?.trade?.["perp::isolated"];
    const assetsArr = Array.isArray(c?.assets)
      ? c.assets
      : Array.isArray(perp?.assets)
        ? perp.assets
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

    const sideRaw = (perp?.side ?? c?.side ?? "long").toLowerCase();
    const side: "long" | "short" =
      sideRaw === "short" || sideRaw === "sell" ? "short" : "long";
    const qty = parseAtomicQty(c?.qty ?? perp?.qty) ?? 0;
    const price = Number(c?.price);
    if (!Number.isFinite(price)) continue;

    const trigRaw = perp?.trigger_price;
    const triggerPrice =
      trigRaw != null && Number.isFinite(Number(trigRaw)) ? Number(trigRaw) : null;

    const levRaw = perp?.leverage ?? c?.leverage;
    const leverage =
      typeof levRaw === "number" && Number.isFinite(levRaw) && levRaw > 0 ? levRaw : null;

    const marginRaw = perp?.margin ?? c?.margin;
    const margin = marginRaw != null ? parseAtomicQty(marginRaw) : null;

    const reduceOnly = Boolean(perp?.reduce_only ?? c?.reduce_only);
    const subRaw = perp?.subaccount ?? c?.subaccount;
    const subaccount =
      typeof subRaw === "number" && Number.isInteger(subRaw) && subRaw >= 1 ? subRaw : null;

    let fee: PerpFeeAmount | null = null;
    let feeInQuote: number | null = null;
    if (c?.fee && typeof c.fee.amount === "string") {
      const feeAmt = parseAtomicQty(c.fee);
      const feeAsset =
        typeof c.fee.asset === "string" && c.fee.asset.trim() ? c.fee.asset.trim() : null;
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
    const fundingInQuote = c?.funding != null ? parseAtomicQty(c.funding) : null;

    let quoteMoved: number | null = null;
    if (Array.isArray(c?.moved) && quoteAsset) {
      const quoteLower = quoteAsset.toLowerCase();
      const match = c.moved.find(
        (m) => typeof m.asset === "string" && m.asset.toLowerCase() === quoteLower,
      );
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
      orderType: perp?.type ?? "market",
      triggerPrice,
      leverage,
      margin,
      reduceOnly,
      subaccount,
      fee,
      feeInQuote,
      pnlInQuote,
      fundingInQuote,
      quoteMoved,
    });
  }
  return out;
}

/**
 * Extract standalone funding lines from journal entries (e.g. `type === "funding"` or
 * `content.kind === "funding"`). Returns total funding in quote asset (positive = received,
 * negative = paid), or null when no funding lines exist.
 */
export function extractPerpFundingTotal(entries: JournalEntry[]): number | null {
  let sum = 0;
  let found = false;
  for (const e of entries) {
    const c = e.content as unknown as {
      kind?: string;
      funding?: { amount?: string; decimals?: number } | number | null;
      moved?: Array<{ amount?: string; asset?: string; decimals?: number }> | null;
    };
    if (e.type === "funding" || c?.kind === "funding") {
      if (c?.funding != null) {
        const v = parseAtomicQty(c.funding);
        if (v != null) {
          sum += v;
          found = true;
          continue;
        }
      }
      if (Array.isArray(c?.moved)) {
        for (const m of c.moved) {
          const v = parseAtomicQty(m);
          if (v != null) {
            sum += v;
            found = true;
          }
        }
      }
    }
  }
  return found ? sum : null;
}

/**
 * Group `perp::isolated` fills by `(pair + venue + subaccount)`.
 * Computes open size, direction (`LONG`/`SHORT`), weighted entry price, leverage,
 * posted margin, cumulative fees, realized PnL, funding, and net result.
 */
export function groupPerpTrades(
  fills: ParsedPerpFill[],
  extraFundingInQuote?: number | null,
): PerpTradeGroup[] {
  const byKey = new Map<string, ParsedPerpFill[]>();
  for (const fill of fills) {
    const slotSuffix = fill.subaccount != null ? `#${fill.subaccount}` : "";
    const groupKey = `${fill.pair}@${fill.venue}${slotSuffix}`;
    const list = byKey.get(groupKey);
    if (list) list.push(fill);
    else byKey.set(groupKey, [fill]);
  }

  const groups: PerpTradeGroup[] = [];

  for (const [groupKey, groupFills] of byKey.entries()) {
    const first = groupFills[0]!;
    const primarySide = first.side;
    const dir = primarySide === "long" ? 1 : -1;

    let entryQty = 0;
    let entryNotional = 0;
    let exitQty = 0;
    let exitNotional = 0;
    let openQty = 0;
    let postedMarginSum = 0;
    let hasPostedMargin = false;
    let leverage: number | null = first.leverage;
    let feesSum = 0;
    let hasFees = false;
    const feesByAssetMap = new Map<string, PerpFeeAmount>();
    let explicitPnlSum = 0;
    let hasExplicitPnl = false;
    let fundingSum = 0;
    let hasFunding = false;
    let lastExitType: string | null = null;
    let stopTrigger: number | null = null;
    let firstAt: number | null = first.at;
    let lastExitAt: number | null = null;
    const legs: PerpPositionLeg[] = [];

    for (const fill of groupFills) {
      if (fill.at != null && (firstAt == null || fill.at < firstAt)) {
        firstAt = fill.at;
      }
      if (fill.leverage != null && leverage == null) {
        leverage = fill.leverage;
      }
      if (fill.fee && fill.fee.amount > 0) {
        const key = fill.fee.asset.toLowerCase();
        const prev = feesByAssetMap.get(key);
        if (prev) prev.amount += fill.fee.amount;
        else feesByAssetMap.set(key, { asset: fill.fee.asset, amount: fill.fee.amount });
      }
      if (fill.feeInQuote != null) {
        feesSum += fill.feeInQuote;
        hasFees = true;
      }
      if (fill.pnlInQuote != null) {
        explicitPnlSum += fill.pnlInQuote;
        hasExplicitPnl = true;
      }
      if (fill.fundingInQuote != null) {
        fundingSum += fill.fundingInQuote;
        hasFunding = true;
      }
      if (fill.triggerPrice != null) {
        stopTrigger = fill.triggerPrice;
      }

      const isCloseLeg = fill.reduceOnly || fill.side !== primarySide;

      if (!isCloseLeg) {
        const role: PerpPositionLegRole = entryQty === 0 ? "entry" : "add";
        entryQty += fill.qty;
        entryNotional += fill.price * fill.qty;
        openQty += fill.qty;
        if (fill.margin != null) {
          postedMarginSum += fill.margin;
          hasPostedMargin = true;
        } else if (fill.leverage != null && fill.leverage > 0) {
          postedMarginSum += (fill.price * fill.qty) / fill.leverage;
          hasPostedMargin = true;
        }
        legs.push({
          id: fill.id,
          at: fill.at,
          side: fill.side,
          qty: fill.qty,
          price: fill.price,
          orderType: fill.orderType,
          triggerPrice: fill.triggerPrice,
          leverage: fill.leverage,
          margin: fill.margin,
          reduceOnly: false,
          fee: fill.fee,
          feeInQuote: fill.feeInQuote,
          pnlInQuote: fill.pnlInQuote,
          role,
        });
      } else {
        const remainingBefore = openQty;
        openQty = Math.max(0, openQty - fill.qty);
        const isFinalClose =
          openQty <= 1e-9 ||
          (entryQty > 0 && openQty / entryQty < 0.01) ||
          fill.qty >= remainingBefore;
        const role: PerpPositionLegRole = isFinalClose ? "close" : "partial_close";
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
          leverage: fill.leverage,
          margin: fill.margin,
          reduceOnly: fill.reduceOnly,
          fee: fill.fee,
          feeInQuote: fill.feeInQuote,
          pnlInQuote: fill.pnlInQuote,
          role,
        });
      }
    }

    if (extraFundingInQuote != null && byKey.size === 1) {
      fundingSum += extraFundingInQuote;
      hasFunding = true;
    }

    const avgEntryPrice = entryQty > 0 ? entryNotional / entryQty : first.price;
    const avgExitPrice = exitQty > 0 ? exitNotional / exitQty : null;
    const matchedQty = Math.min(entryQty, exitQty);
    const grossInQuote =
      avgExitPrice != null && matchedQty > 0
        ? (avgExitPrice - avgEntryPrice) * matchedQty * dir
        : null;
    const feesInQuote = hasFees ? feesSum : null;
    const fundingInQuote = hasFunding ? fundingSum : null;
    const realizedPnlInQuote = hasExplicitPnl ? explicitPnlSum : grossInQuote;

    let netInQuote: number | null = null;
    if (hasExplicitPnl) {
      netInQuote =
        explicitPnlSum - (feesInQuote ?? 0) + (fundingInQuote ?? 0);
    } else if (grossInQuote != null) {
      netInQuote =
        grossInQuote - (feesInQuote ?? 0) + (fundingInQuote ?? 0);
    }

    const postedMargin = hasPostedMargin ? postedMarginSum : null;
    const notionalInQuote = entryNotional > 0 ? entryNotional : null;
    const roiDenominator = postedMargin && postedMargin > 0 ? postedMargin : notionalInQuote;
    const roiPct =
      roiDenominator != null && roiDenominator > 0 && netInQuote != null
        ? (netInQuote / roiDenominator) * 100
        : null;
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
      direction: primarySide === "long" ? "LONG" : "SHORT",
      qty: entryQty,
      openQty,
      entryPrice: avgEntryPrice,
      exitPrice: avgExitPrice,
      exitType: lastExitType ?? first.orderType,
      stopTrigger,
      leverage,
      postedMargin,
      subaccount: first.subaccount ?? groupFills.find((f) => f.subaccount != null)?.subaccount ?? null,
      grossInQuote,
      feesInQuote,
      feesByAsset: Array.from(feesByAssetMap.values()),
      fundingInQuote,
      realizedPnlInQuote,
      netInQuote,
      notionalInQuote,
      roiPct,
      durationMs,
      fillCount: groupFills.length,
      legs,
    });
  }

  return groups;
}

/**
 * Resolve net realized PnL for a `perp::isolated` mission:
 * 1. Host-reported `trade.realized`
 * 2. Host-reported `trade.figures?.realized_usd`
 * 3. Sum of grouped net results (realized PnL - fees + funding)
 */
export function resolvePerpNetRealized(
  trade: TradeDetail,
  journalEntries: JournalEntry[],
): number | null {
  if (trade.realized != null && Number.isFinite(trade.realized)) return trade.realized;
  if (trade.figures?.realized_usd) {
    const usdVal = parseAtomicQty(trade.figures.realized_usd);
    if (usdVal != null && Number.isFinite(usdVal)) return usdVal;
  }
  const fills = extractPerpFills(journalEntries, trade.trading_pair ?? null);
  const funding = extractPerpFundingTotal(journalEntries);
  const groups = groupPerpTrades(fills, funding);
  let sum = 0;
  let hasAny = false;
  for (const g of groups) {
    if (g.netInQuote != null) {
      sum += g.netInQuote;
      hasAny = true;
    }
  }
  return hasAny ? sum : null;
}
