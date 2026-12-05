import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeftRight,
  ChevronDown,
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
} from "@/modes/format";
import type { ModeOrderPanelProps } from "@/modes/types";
import { cn } from "@/utils";

import { extractSpotFills, groupSpotTrades, resolveNetRealized, type SpotPositionLeg } from "./ledger";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function legMarkerLabel(leg: SpotPositionLeg): string {
  if (leg.role === "entry") return "Entry";
  if (leg.role === "add") return "Add";
  if (leg.orderType === "stop_loss") return "Stop-loss exit";
  if (leg.orderType === "take_profit") return "Take-profit exit";
  if (leg.role === "partial_exit") return "Partial exit";
  return "Exit";
}

function legMarkerTone(leg: SpotPositionLeg): string {
  if (leg.role === "entry" || leg.role === "add") return "text-blue-400";
  if (leg.orderType === "stop_loss") return "text-red-400";
  return "text-emerald-400";
}

/** Spot mode order & position panel (MT5-inspired, full execution breakdown per trade group). */
export function SpotOrderPanel({
  trade,
  journalEntries,
  stopLoss,
  takeProfit,
}: ModeOrderPanelProps) {
  const [ordersOpen, setOrdersOpen] = useState(true);
  const restingStop = trade.actions?.find((a) => a.state === "resting");
  const fills = extractSpotFills(journalEntries, trade.trading_pair ?? null);
  const tradeGroups = groupSpotTrades(fills);
  const effectiveRealized = resolveNetRealized(trade, journalEntries);

  const primaryQuoteAsset =
    fills[0]?.quoteAsset ??
    (trade.quote_asset ? String(trade.quote_asset) : null);
  const totalFees = fills.reduce((acc, f) => acc + (f.feeInQuote ?? 0), 0);
  const hasFees = fills.some((f) => f.feeInQuote != null && f.feeInQuote > 0);
  const totalCost = tradeGroups.reduce((acc, g) => acc + (g.costInQuote ?? 0), 0);
  const totalRoiPct =
    effectiveRealized != null && totalCost > 0
      ? (effectiveRealized / totalCost) * 100
      : null;

  return (
    <div className="p-3 space-y-2 text-xs" data-trade-mode="spot">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-muted-foreground">
          <TrendingUp className="size-3.5 shrink-0" />
          <span>Realized</span>
        </span>
        <span
          className={cn(
            "font-mono text-[11px] font-semibold tabular-nums",
            effectiveRealized != null && effectiveRealized > 0
              ? "text-emerald-500"
              : effectiveRealized != null && effectiveRealized < 0
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        >
          {effectiveRealized != null ? (
            <>
              {formatQuoteAmount(effectiveRealized, primaryQuoteAsset, { signed: true })}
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

      {hasFees && (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted-foreground">
            <Receipt className="size-3.5 shrink-0" />
            <span>Fees</span>
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {formatQuoteAmount(-totalFees, primaryQuoteAsset)}
          </span>
        </div>
      )}

      {/* Live Protection Posture Row (Exchange Stop vs. Agentix Exit vs. Unprotected) */}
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
              Venue stop resting{stopLoss != null ? ` @ ${formatCompactPrice(stopLoss)}` : ` #${restingStop.id}`}
            </span>
          ) : stopLoss != null ? (
            <span className="font-mono text-[11px] font-medium text-red-400">
              UNPROTECTED — venue stop not resting
            </span>
          ) : (
            <span className="font-mono text-[11px] text-amber-400">
              Agentix exit · requires Agentix online
            </span>
          )}
        </div>
      )}

      {(stopLoss != null || restingStop) && (
        <div
          className="flex items-center justify-between gap-2"
          data-testid={restingStop ? "stop-resting-note" : undefined}
        >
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

      {/* Collapsible Positions list grouped by (pair + venue) */}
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
              key="positions-list"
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
                    {/* MT5 Headline */}
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate font-semibold tracking-tight text-foreground">
                          {g.pair},
                        </span>
                        <span
                          className={cn(
                            "font-medium tabular-nums shrink-0",
                            g.side === "buy" ? "text-blue-400" : "text-red-400",
                          )}
                        >
                          {g.side} {formatCompactQty(g.qty)}
                        </span>
                        {g.venue && g.venue !== "default" && (
                          <span className="rounded bg-muted/70 px-1 py-0.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground shrink-0">
                            {g.venue}
                          </span>
                        )}
                      </div>
                      {g.netInQuote != null ? (
                        <span
                          className={cn(
                            "font-mono text-xs font-semibold tabular-nums shrink-0",
                            g.netInQuote > 0
                              ? "text-blue-400"
                              : g.netInQuote < 0
                                ? "text-red-400"
                                : "text-muted-foreground",
                          )}
                        >
                          {g.netInQuote > 0 ? "+" : ""}
                          {g.netInQuote.toFixed(2)}
                        </span>
                      ) : (
                        <span className="font-mono text-xs font-medium tabular-nums text-foreground shrink-0">
                          {formatCompactPrice(g.entryPrice)}
                        </span>
                      )}
                    </div>

                    {/* Price range & exit/order type */}
                    <div className="mt-0.5 flex items-center justify-between text-[11px] font-mono tabular-nums text-muted-foreground">
                      <span>
                        {g.exitPrice != null
                          ? `${formatCompactPrice(g.entryPrice)} → ${formatCompactPrice(g.exitPrice)}`
                          : formatCompactPrice(g.entryPrice)}
                      </span>
                      {g.exitType && (
                        <span className="text-[10px] opacity-75">
                          {g.exitType.replace("_", " ")}
                        </span>
                      )}
                    </div>

                    {/* Nested leg markers (entry, add, partial exit, stop-loss exit) */}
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
                                    ? "bg-blue-400"
                                    : leg.orderType === "stop_loss"
                                      ? "bg-red-400"
                                      : "bg-emerald-400",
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

                    {/* Full MT5-style execution details */}
                    <div className="mt-1.5 pt-1.5 border-t border-border/40 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                      {g.grossInQuote != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">Gross</span>
                          <span
                            className={cn(
                              "font-mono tabular-nums",
                              g.grossInQuote > 0
                                ? "text-emerald-400"
                                : g.grossInQuote < 0
                                  ? "text-red-400"
                                  : "text-foreground/80",
                            )}
                          >
                            {formatQuoteAmount(g.grossInQuote, g.quoteAsset, { signed: true })}
                          </span>
                        </div>
                      )}
                      {g.feesInQuote != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">Fees</span>
                          <span className="font-mono tabular-nums text-foreground/80">
                            {formatQuoteAmount(-g.feesInQuote, g.quoteAsset)}
                          </span>
                        </div>
                      )}
                      {g.roiPct != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">ROI</span>
                          <span
                            className={cn(
                              "font-mono tabular-nums",
                              g.roiPct > 0
                                ? "text-emerald-400"
                                : g.roiPct < 0
                                  ? "text-red-400"
                                  : "text-foreground/80",
                            )}
                          >
                            {g.roiPct >= 0 ? "+" : ""}
                            {g.roiPct.toFixed(2)}%
                          </span>
                        </div>
                      )}
                      {g.durationMs != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">Held</span>
                          <span className="font-mono tabular-nums text-foreground/80">
                            {formatDuration(g.durationMs)}
                          </span>
                        </div>
                      )}
                      {g.costInQuote != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">Notional</span>
                          <span className="font-mono tabular-nums text-foreground/80">
                            {formatQuoteAmount(g.costInQuote, g.quoteAsset)}
                          </span>
                        </div>
                      )}
                      {g.stopTrigger != null && (
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-muted-foreground">S/L</span>
                          <span className="font-mono tabular-nums text-red-400">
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
