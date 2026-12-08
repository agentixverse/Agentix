import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeftRight,
  ChevronDown,
  Coins,
  Receipt,
  ShieldAlert,
  Target,
  TrendingUp,
} from "lucide-react";

import {
  formatCompactPrice,
  formatCompactQty,
  formatDuration,
  formatQuoteAmount,
  isUsdLikeAsset,
  parseAtomicQty,
} from "@/modes/format";
import type { ModeOrderPanelProps } from "@/modes/types";
import type { AssetDisplayOptions } from "@/utils/asset-display";
import { cn } from "@/utils";

import {
  extractPerpFills,
  extractPerpFundingTotal,
  groupPerpTrades,
  resolvePerpNetRealized,
  type PerpFeeAmount,
  type PerpPositionLeg,
} from "./ledger";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function formatFeeList(
  feesByAsset: PerpFeeAmount[],
  fallbackQuoteFee: number | null,
  quoteAsset: string | null,
  assetDisplay?: AssetDisplayOptions,
): string | null {
  if (feesByAsset.length > 0) {
    return feesByAsset
      .map((f) => formatQuoteAmount(-f.amount, f.asset, { display: assetDisplay }))
      .join(" + ");
  }
  if (fallbackQuoteFee != null && fallbackQuoteFee > 0) {
    return formatQuoteAmount(-fallbackQuoteFee, quoteAsset, { display: assetDisplay });
  }
  return null;
}

function legMarkerLabel(leg: PerpPositionLeg): string {
  if (leg.role === "entry") return leg.side === "short" ? "Open Short" : "Open Long";
  if (leg.role === "add") return "Add";
  if (leg.orderType === "stop_loss" || leg.orderType === "stop_loss_limit") return "Stop-loss close";
  if (leg.orderType === "take_profit" || leg.orderType === "take_profit_limit") return "Take-profit close";
  if (leg.role === "partial_close") return "Partial close";
  return "Close";
}

function legMarkerTone(leg: PerpPositionLeg): string {
  if (leg.role === "entry" || leg.role === "add") {
    return leg.side === "short" ? "text-rose-400" : "text-emerald-400";
  }
  if (leg.orderType === "stop_loss" || leg.orderType === "stop_loss_limit") return "text-red-400";
  return "text-blue-400";
}

/** Isolated perpetuals order & position panel for MissionInspector. */
export function PerpIsolatedOrderPanel({
  trade,
  journalEntries,
  stopLoss,
  takeProfit,
  assetDisplay,
  defaultVenue,
}: ModeOrderPanelProps) {
  const [ordersOpen, setOrdersOpen] = useState(true);
  const restingStop = trade.actions?.find((a) => a.state === "resting");
  const fills = extractPerpFills(journalEntries, trade.trading_pair ?? null, {
    defaultVenue,
    assetDisplay,
  });
  const extraFunding = extractPerpFundingTotal(journalEntries);
  const tradeGroups = groupPerpTrades(fills, extraFunding);
  const effectiveRealized = resolvePerpNetRealized(trade, journalEntries);
  const usedUsdRealized =
    trade.realized == null &&
    trade.figures?.realized_usd != null &&
    parseAtomicQty(trade.figures.realized_usd) != null;

  const primaryQuoteAsset =
    fills[0]?.quoteAsset ??
    trade.assets?.[1] ??
    (trade.quote_asset ? String(trade.quote_asset) : null);
  const realizedQuoteAsset = usedUsdRealized ? "fiat:usd" : primaryQuoteAsset;

  const totalFeesByAssetMap = new Map<string, PerpFeeAmount>();
  for (const f of fills) {
    if (f.fee && f.fee.amount > 0) {
      const key = f.fee.asset.toLowerCase();
      const prev = totalFeesByAssetMap.get(key);
      if (prev) prev.amount += f.fee.amount;
      else totalFeesByAssetMap.set(key, { asset: f.fee.asset, amount: f.fee.amount });
    }
  }
  const totalFeesByAsset = Array.from(totalFeesByAssetMap.values());
  const totalFeesInQuote = fills.reduce((acc, f) => acc + (f.feeInQuote ?? 0), 0);
  const formattedTotalFees = formatFeeList(
    totalFeesByAsset,
    totalFeesInQuote > 0 ? totalFeesInQuote : null,
    primaryQuoteAsset,
    assetDisplay,
  );

  const totalFunding = tradeGroups.reduce<number | null>((acc, g) => {
    if (g.fundingInQuote == null) return acc;
    return (acc ?? 0) + g.fundingInQuote;
  }, null);

  const totalMargin = tradeGroups.reduce((acc, g) => acc + (g.postedMargin ?? 0), 0);
  const totalRoiPct =
    effectiveRealized != null && totalMargin > 0
      ? (effectiveRealized / totalMargin) * 100
      : null;

  return (
    <div className="p-3 space-y-2 text-xs" data-trade-mode="perp::isolated">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-muted-foreground shrink-0">
          <TrendingUp className="size-3.5 shrink-0" />
          <span>Realized</span>
        </span>
        <span
          className={cn(
            "font-mono text-[11px] font-semibold tabular-nums truncate min-w-0",
            effectiveRealized != null && effectiveRealized > 0
              ? "text-emerald-500"
              : effectiveRealized != null && effectiveRealized < 0
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        >
          {effectiveRealized != null ? (
            <>
              {formatQuoteAmount(effectiveRealized, realizedQuoteAsset, {
                signed: true,
                display: assetDisplay,
              })}
              {totalRoiPct != null && (
                <span className="ml-1 text-[10px] font-normal opacity-75">
                  ({totalRoiPct >= 0 ? "+" : ""}
                  {totalRoiPct.toFixed(2)}%)
                </span>
              )}
            </>
          ) : (
            "—"
          )}
        </span>
      </div>

      {formattedTotalFees && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted-foreground shrink-0">
            <Receipt className="size-3.5 shrink-0" />
            <span>Fees</span>
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground truncate min-w-0">
            {formattedTotalFees}
          </span>
        </div>
      )}

      {totalFunding != null && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted-foreground shrink-0">
            <Coins className="size-3.5 shrink-0" />
            <span>Funding</span>
          </span>
          <span
            className={cn(
              "font-mono text-[11px] tabular-nums truncate min-w-0",
              totalFunding > 0
                ? "text-emerald-400"
                : totalFunding < 0
                  ? "text-rose-400"
                  : "text-muted-foreground",
            )}
          >
            {formatQuoteAmount(totalFunding, primaryQuoteAsset, {
              signed: true,
              display: assetDisplay,
            })}
          </span>
        </div>
      )}

      {(trade.mission_state === "live" || trade.mission_state === "closing") && (
        <div
          className="flex items-center justify-between gap-2"
          data-testid="protection-posture-row"
        >
          <span className="flex items-center gap-2 text-muted-foreground">
            <ShieldAlert className="size-3.5 shrink-0" />
            <span>Protection</span>
          </span>
          {restingStop ? (
            <span className="font-mono text-[11px] tabular-nums text-emerald-400">
              Venue stop resting
              {stopLoss != null ? ` @ ${formatCompactPrice(stopLoss)}` : ` #${restingStop.id}`}
            </span>
          ) : stopLoss != null ? (
            <span className="font-mono text-[11px] font-medium text-red-400">
              UNPROTECTED — venue stop not resting
            </span>
          ) : (
            <span className="font-mono text-[11px] text-amber-400">
              Isolated margin · Agentix exit
            </span>
          )}
        </div>
      )}

      {(stopLoss != null || restingStop) && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted-foreground">
            <ShieldAlert className="size-3.5 shrink-0" />
            <span>Stop loss</span>
          </span>
          <span className="font-mono text-[11px] tabular-nums text-red-400">
            {stopLoss != null ? formatCompactPrice(stopLoss) : `Resting #${restingStop?.id}`}
          </span>
        </div>
      )}

      {takeProfit != null && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted-foreground">
            <Target className="size-3.5 shrink-0" />
            <span>Take profit</span>
          </span>
          <span className="font-mono text-[11px] tabular-nums text-emerald-400">
            {formatCompactPrice(takeProfit)}
          </span>
        </div>
      )}

      {/* Collapsible Isolated Positions list */}
      <div>
        <button
          type="button"
          disabled={tradeGroups.length === 0}
          onClick={() => setOrdersOpen((v) => !v)}
          aria-expanded={tradeGroups.length > 0 ? ordersOpen : undefined}
          data-testid="positions-section-toggle"
          className={cn(
            "flex w-full items-center justify-between gap-2 text-xs",
            tradeGroups.length > 0
              ? "cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
              : "cursor-default text-muted-foreground",
          )}
        >
          <span className="flex items-center gap-2">
            <ArrowLeftRight className="size-3.5 shrink-0" />
            <span>Positions</span>
          </span>
          <span className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
            <span>{tradeGroups.length}</span>
            {tradeGroups.length > 0 && (
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-150",
                  ordersOpen && "rotate-180",
                )}
              />
            )}
          </span>
        </button>

        <AnimatePresence initial={false}>
          {ordersOpen && tradeGroups.length > 0 && (
            <motion.div
              key="perp-positions-list"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              className="overflow-hidden"
            >
              <div className="mt-2 max-h-72 overflow-y-auto slick-scrollbar space-y-2 pr-0.5">
                {tradeGroups.map((g) => (
                  <div
                    key={g.key}
                    data-testid={`position-group-${g.key}`}
                    className="rounded-lg border border-border/50 bg-background/40 px-2.5 py-2"
                  >
                    {/* Headline: pair + LONG/SHORT badge + leverage + net PnL */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate font-semibold tracking-tight text-foreground" title={g.pair}>
                          {g.pair}
                        </span>
                        <span
                          className={cn(
                            "rounded px-1 py-0.5 font-mono text-[9px] font-semibold tracking-wider shrink-0",
                            g.direction === "LONG"
                              ? "bg-emerald-500/15 text-emerald-400"
                              : "bg-rose-500/15 text-rose-400",
                          )}
                        >
                          {g.direction}
                        </span>
                        {g.leverage != null && (
                          <span className="font-mono text-[10px] font-medium tabular-nums text-muted-foreground shrink-0">
                            {Number(g.leverage.toFixed(2))}×
                          </span>
                        )}
                      </div>
                      {g.netInQuote != null ? (
                        <span
                          className={cn(
                            "font-mono text-xs font-semibold tabular-nums shrink-0",
                            g.netInQuote > 0
                              ? "text-emerald-400"
                              : g.netInQuote < 0
                                ? "text-rose-400"
                                : "text-muted-foreground",
                          )}
                        >
                          {formatQuoteAmount(g.netInQuote, g.quoteAsset, {
                            signed: true,
                            display: assetDisplay,
                          })}
                        </span>
                      ) : (
                        <span className="font-mono text-xs font-medium tabular-nums text-foreground shrink-0">
                          {formatCompactQty(g.openQty > 0 ? g.openQty : g.qty)}
                        </span>
                      )}
                    </div>

                    {/* Price range, venue & isolated slot */}
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-muted-foreground">
                      <span className="truncate min-w-0">
                        {g.exitPrice != null
                          ? `${formatCompactPrice(g.entryPrice)} → ${formatCompactPrice(g.exitPrice)}`
                          : formatCompactPrice(g.entryPrice)}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {g.subaccount != null && (
                          <span className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[9px] text-muted-foreground">
                            #{g.subaccount}
                          </span>
                        )}
                        {g.venue && g.venue !== "default" && (
                          <span className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground">
                            {g.venue}
                          </span>
                        )}
                      </span>
                    </div>

                    {/* Nested leg markers */}
                    {g.legs.length > 0 && (
                      <div className="mt-1.5 pt-1.5 border-t border-border/35 space-y-1">
                        {g.legs.map((leg) => (
                          <div
                            key={leg.id}
                            className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={cn(
                                  "size-1.5 rounded-full shrink-0",
                                  leg.role === "entry" || leg.role === "add"
                                    ? leg.side === "short"
                                      ? "bg-rose-400"
                                      : "bg-emerald-400"
                                    : leg.orderType === "stop_loss" || leg.orderType === "stop_loss_limit"
                                      ? "bg-red-400"
                                      : "bg-blue-400",
                                )}
                              />
                              <span className={cn("truncate font-sans font-medium", legMarkerTone(leg))}>
                                {legMarkerLabel(leg)}
                              </span>
                            </span>
                            <span className="text-muted-foreground shrink-0">
                              {formatCompactQty(leg.qty)} @ {formatCompactPrice(leg.price)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Perp execution details grid */}
                    <div className="mt-1.5 pt-1.5 border-t border-border/40 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                      <div className="flex min-w-0 items-center justify-between gap-1">
                        <span className="shrink-0 text-muted-foreground">Open size</span>
                        <span className="truncate font-mono tabular-nums text-foreground/80">
                          {formatCompactQty(g.openQty)}
                        </span>
                      </div>
                      {g.postedMargin != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">Margin</span>
                          <span className="truncate font-mono tabular-nums text-foreground/80">
                            {formatQuoteAmount(g.postedMargin, g.quoteAsset, {
                              display: assetDisplay,
                            })}
                          </span>
                        </div>
                      )}
                      {g.realizedPnlInQuote != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">Realized</span>
                          <span
                            className={cn(
                              "truncate font-mono tabular-nums",
                              g.realizedPnlInQuote > 0
                                ? "text-emerald-400"
                                : g.realizedPnlInQuote < 0
                                  ? "text-rose-400"
                                  : "text-foreground/80",
                            )}
                          >
                            {formatQuoteAmount(g.realizedPnlInQuote, g.quoteAsset, {
                              signed: true,
                              display: assetDisplay,
                            })}
                          </span>
                        </div>
                      )}
                      {(() => {
                        const groupFeesLabel = formatFeeList(
                          g.feesByAsset,
                          g.feesInQuote,
                          g.quoteAsset,
                          assetDisplay,
                        );
                        if (!groupFeesLabel) return null;
                        const spanWide = g.feesByAsset.some(
                          (f) => !isUsdLikeAsset(f.asset, assetDisplay),
                        );
                        return (
                          <div
                            className={cn(
                              "flex min-w-0 items-center justify-between gap-1",
                              spanWide && "col-span-2",
                            )}
                          >
                            <span className="shrink-0 text-muted-foreground">Fees</span>
                            <span
                              className="truncate font-mono tabular-nums text-foreground/80"
                              title={groupFeesLabel}
                            >
                              {groupFeesLabel}
                            </span>
                          </div>
                        );
                      })()}
                      {g.fundingInQuote != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">Funding</span>
                          <span
                            className={cn(
                              "truncate font-mono tabular-nums",
                              g.fundingInQuote > 0
                                ? "text-emerald-400"
                                : g.fundingInQuote < 0
                                  ? "text-rose-400"
                                  : "text-foreground/80",
                            )}
                          >
                            {formatQuoteAmount(g.fundingInQuote, g.quoteAsset, {
                              signed: true,
                              display: assetDisplay,
                            })}
                          </span>
                        </div>
                      )}
                      {g.roiPct != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">ROI</span>
                          <span
                            className={cn(
                              "truncate font-mono tabular-nums",
                              g.roiPct > 0
                                ? "text-emerald-400"
                                : g.roiPct < 0
                                  ? "text-rose-400"
                                  : "text-foreground/80",
                            )}
                          >
                            {g.roiPct >= 0 ? "+" : ""}
                            {g.roiPct.toFixed(2)}%
                          </span>
                        </div>
                      )}
                      {g.durationMs != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">Held</span>
                          <span className="truncate font-mono tabular-nums text-foreground/80">
                            {formatDuration(g.durationMs)}
                          </span>
                        </div>
                      )}
                      {g.stopTrigger != null && (
                        <div className="flex min-w-0 items-center justify-between gap-1">
                          <span className="shrink-0 text-muted-foreground">S/L</span>
                          <span className="truncate font-mono tabular-nums text-red-400">
                            {formatCompactPrice(g.stopTrigger)}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
