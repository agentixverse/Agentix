import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import {
  CandlestickChart,
  ChevronDown,
  Clock,
  GitCommitHorizontal,
  Terminal,
  Wallet,
} from "lucide-react";

import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { useOrbBalances, useOrbs } from "@/api/hooks/use-orbs";
import type { JournalEntry, TradeDetail } from "@/api/types";
import { Skeleton } from "@/components/atoms/skeleton";
import { Switch } from "@/components/atoms/switch";
import { assetSymbol, formatCompactPrice, formatCompactQty, formatQuoteAmount, isUsdLikeAsset, parseAtomicQty } from "@/modes/format";
import { getModeModule } from "@/modes/registry";
import type { TradeMode } from "@/modes/types";
import type { Orb } from "@/types/orb";
import { cn } from "@/utils";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

function formatShortTime(d: Date | null): string {
  if (!d) return "—";
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function strategyLabel(trade: TradeDetail): string {
  const ext = trade as TradeDetail & { strategy_name?: string | null; deployment_id?: number | null };
  return (
    trade.folder_name ??
    ext.strategy_name ??
    (trade.strategy_folder_id != null
      ? `Strategy #${trade.strategy_folder_id}`
      : ext.deployment_id != null
        ? `Deployment #${ext.deployment_id}`
        : "—")
  );
}

function isMarginMode(mode: TradeMode): boolean {
  return mode === "perp::isolated" || mode === "perp" || mode === "future" || mode === "option";
}

function resolveMissionOrbIds(trade: TradeDetail, journalEntries: JournalEntry[]): number[] {
  const ids = new Set<number>();
  const ext = trade as TradeDetail & { orb_id?: number | null; orb_ids?: number[] };
  if (typeof ext.orb_id === "number" && Number.isFinite(ext.orb_id)) {
    ids.add(ext.orb_id);
  }
  if (Array.isArray(ext.orb_ids)) {
    for (const id of ext.orb_ids) {
      if (typeof id === "number" && Number.isFinite(id)) ids.add(id);
    }
  }
  for (const e of journalEntries) {
    const c = e.content as unknown as { orb_id?: number };
    if (typeof c?.orb_id === "number" && Number.isFinite(c.orb_id)) {
      ids.add(c.orb_id);
    }
  }
  return Array.from(ids);
}

/**
 * Compact live account block for a single orb attached to the mission.
 * Displays mode-appropriate keys:
 * - Spot: Balance / Cash / In orders + readable holdings
 * - Margin / Perp / Future / Option: Balance / Equity / Margin / Free margin / Margin Level (%)
 */
function OrbAccountBlock({
  orb,
  mode,
  restingOrderCount,
}: {
  orb: Orb;
  mode: TradeMode;
  restingOrderCount: number;
}) {
  const balancesState = useOrbBalances(orb.id);
  const statement = balancesState.status === "ready" ? balancesState.data : null;
  const orbDisplay = useAssetDisplayOptions(
    orb.network,
    (statement?.balances ?? []).map((b) => b.asset),
  );

  let totalUsd = 0;
  let cashUsd = 0;
  let hasUsdPricing = false;
  let primaryQuoteAsset: string | null = null;

  if (statement) {
    for (const b of statement.balances) {
      const qty = parseAtomicQty({ amount: b.amount, decimals: b.decimals }) ?? 0;
      const usdLike = isUsdLikeAsset(b.asset, orbDisplay);
      if (b.usd) {
        const usdVal = parseAtomicQty(b.usd) ?? 0;
        totalUsd += usdVal;
        hasUsdPricing = true;
        if (usdLike) {
          cashUsd += usdVal;
          primaryQuoteAsset ??= b.asset;
        }
      } else if (usdLike) {
        totalUsd += qty;
        cashUsd += qty;
        hasUsdPricing = true;
        primaryQuoteAsset ??= b.asset;
      }
    }
  }

  // Spot wallets hold idle native gas (ETH/SOL) and spot tokens that are NOT resting in orders.
  // Never compute `inOrders = total - cash`, which falsely labels ETH gas as "In orders".
  const marginMode = isMarginMode(mode);
  const inOrdersUsd = marginMode ? Math.max(0, totalUsd - cashUsd) : 0;

  // For margin/perp/MT5 orbs, derive Equity / Margin / Free margin / Margin Level (%) from statement
  const balanceVal = hasUsdPricing ? totalUsd : null;
  const equityVal = hasUsdPricing ? totalUsd : null;
  const marginVal = hasUsdPricing ? inOrdersUsd : null;
  const freeMarginVal =
    equityVal != null && marginVal != null ? Math.max(0, equityVal - marginVal) : null;
  const marginLevelPct =
    equityVal != null && marginVal != null && marginVal > 0
      ? (equityVal / marginVal) * 100
      : null;

  const nonZeroBalances = (statement?.balances ?? []).filter((b) => {
    const qty = parseAtomicQty({ amount: b.amount, decimals: b.decimals }) ?? 0;
    return qty > 1e-12;
  });

  return (
    <div
      className="rounded-lg border border-border/50 bg-background/40 px-2.5 py-2 space-y-1.5"
      data-testid={`orb-account-block-${orb.id}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 min-w-0">
          <Wallet className="size-3 text-muted-foreground shrink-0" />
          <span className="truncate font-medium text-foreground">{orb.name}</span>
        </span>
        <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground shrink-0">
          {orb.network}
        </span>
      </div>

      {balancesState.status === "loading" ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5" aria-label="Loading account">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-4/5" />
        </div>
      ) : marginMode ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
          <div className="flex min-w-0 items-center justify-between gap-1">
            <span className="shrink-0 text-muted-foreground">Balance</span>
            <span className="truncate font-mono tabular-nums text-foreground">
              {balanceVal != null ? formatQuoteAmount(balanceVal, primaryQuoteAsset, { display: orbDisplay }) : "—"}
            </span>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-1">
            <span className="shrink-0 text-muted-foreground">Equity</span>
            <span className="truncate font-mono tabular-nums text-foreground">
              {equityVal != null ? formatQuoteAmount(equityVal, primaryQuoteAsset, { display: orbDisplay }) : "—"}
            </span>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-1">
            <span className="shrink-0 text-muted-foreground">Margin</span>
            <span className="truncate font-mono tabular-nums text-foreground/85">
              {marginVal != null ? formatQuoteAmount(marginVal, primaryQuoteAsset, { display: orbDisplay }) : "—"}
            </span>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-1">
            <span className="shrink-0 text-muted-foreground">Free margin</span>
            <span className="truncate font-mono tabular-nums text-foreground/85">
              {freeMarginVal != null ? formatQuoteAmount(freeMarginVal, primaryQuoteAsset, { display: orbDisplay }) : "—"}
            </span>
          </div>
            <div className="col-span-2 flex items-center justify-between gap-1 pt-0.5 border-t border-border/30">
              <span className="text-muted-foreground">Margin Level</span>
              <span
                className={cn(
                  "font-mono tabular-nums font-medium",
                  marginLevelPct != null && marginLevelPct < 150
                    ? "text-amber-400"
                    : "text-foreground/90",
                )}
              >
                {marginLevelPct != null ? `${marginLevelPct.toFixed(1)}%` : "—"}
              </span>
            </div>
            {(statement?.positions?.length ?? 0) > 0 && (
              <div className="col-span-2 space-y-1 pt-1 border-t border-border/30">
                {statement!.positions!.map((pos, idx) => {
                  const sym = assetSymbol(pos.qty.asset, orbDisplay);
                  const qtyNum = parseAtomicQty(pos.qty);
                  const isLong = pos.side.toLowerCase() === "long";
                  const entryNum = pos.entry_price != null ? Number(pos.entry_price) : null;
                  const liqNum = pos.liquidation_price != null ? Number(pos.liquidation_price) : null;
                  const marginNum = pos.margin ? parseAtomicQty(pos.margin) : null;
                  const upnlNum = pos.unrealized_pnl ? parseAtomicQty(pos.unrealized_pnl) : null;
                  const fundingNum = pos.unsettled_funding ? parseAtomicQty(pos.unsettled_funding) : null;
                  return (
                    <div
                      key={pos.position_id ?? idx}
                      className="rounded border border-border/40 bg-background/50 px-1.5 py-1 space-y-0.5 font-mono tabular-nums"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="flex items-center gap-1 min-w-0">
                          <span className="truncate font-semibold text-foreground">{sym}</span>
                          <span
                            className={cn(
                              "rounded px-1 py-0.2 text-[8px] font-semibold uppercase",
                              isLong ? "bg-emerald-500/15 text-emerald-400" : "bg-rose-500/15 text-rose-400",
                            )}
                          >
                            {pos.side.toUpperCase()}
                          </span>
                          {pos.leverage != null && (
                            <span className="text-[9px] text-muted-foreground">
                              {Number(pos.leverage.toFixed(2))}×
                            </span>
                          )}
                          {pos.position_id && (
                            <span className="text-[9px] text-muted-foreground">#{pos.position_id}</span>
                          )}
                        </span>
                        <span className="text-foreground shrink-0">
                          {qtyNum != null ? formatCompactQty(qtyNum) : "—"}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[9px] text-muted-foreground">
                        {entryNum != null && Number.isFinite(entryNum) && (
                          <span>Entry {formatCompactPrice(entryNum)}</span>
                        )}
                        {marginNum != null && (
                          <span>Mgn {formatQuoteAmount(marginNum, pos.margin?.asset, { display: orbDisplay })}</span>
                        )}
                        {liqNum != null && Number.isFinite(liqNum) && (
                          <span className="text-amber-400">Liq {formatCompactPrice(liqNum)}</span>
                        )}
                        {upnlNum != null && (
                          <span className={upnlNum > 0 ? "text-emerald-400" : upnlNum < 0 ? "text-rose-400" : ""}>
                            uPnL {formatQuoteAmount(upnlNum, pos.unrealized_pnl?.asset, { signed: true, display: orbDisplay })}
                          </span>
                        )}
                        {fundingNum != null && (
                          <span className={fundingNum > 0 ? "text-emerald-400" : fundingNum < 0 ? "text-rose-400" : ""}>
                            Fund {formatQuoteAmount(fundingNum, pos.unsettled_funding?.asset, { signed: true, display: orbDisplay })}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
      ) : (
        <div className="space-y-1 text-[10px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Balance</span>
            <span className="font-mono tabular-nums font-medium text-foreground">
              {balanceVal != null ? formatQuoteAmount(balanceVal, "fiat:usd", { display: orbDisplay }) : "—"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Cash</span>
            <span className="font-mono tabular-nums text-foreground/85">
              {hasUsdPricing ? formatQuoteAmount(cashUsd, "fiat:usd", { display: orbDisplay }) : "—"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">In orders</span>
            <span className="font-mono tabular-nums text-foreground/85">
              {restingOrderCount > 0 ? `${restingOrderCount} resting` : "$0.00"}
            </span>
          </div>
          {nonZeroBalances.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-1 border-t border-border/30">
              {nonZeroBalances.slice(0, 4).map((b) => {
                const qty = parseAtomicQty({ amount: b.amount, decimals: b.decimals });
                return (
                  <span
                    key={b.asset}
                    className="max-w-full truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground/80"
                    title={b.asset}
                  >
                    {qty != null ? qty.toFixed(qty >= 1 ? 2 : 4) : "0"} {assetSymbol(b.asset, orbDisplay)}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Mode-agnostic floating glass right inspector shell:
 * 1. Mission metadata (`Market`, `Strategy`, `Opened`)
 * 2. Mode-dispatched live controls (`modeModule.Controls`) + `Tool reads` toggle
 * 3. Live per-orb account section (one compact block per orb attached to the mission)
 * 4. Mode-dispatched order/position panel (`modeModule.OrderPanel`)
 */
export function MissionInspector({
  trade,
  isLive,
  createdDate,
  stopLoss,
  takeProfit,
  journalEntries,
  assetDisplay,
  hiddenToolReadCount,
  showToolReads,
  onToggleToolReads,
  closePending,
  armStopPending,
  killPending,
  onClosePosition,
  onArmStop,
  onKillEntries,
}: {
  trade: TradeDetail;
  isLive: boolean;
  createdDate: Date | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  journalEntries: JournalEntry[];
  assetDisplay?: AssetDisplayOptions;
  hiddenToolReadCount: number;
  showToolReads: boolean;
  onToggleToolReads: (show: boolean) => void;
  closePending: boolean;
  armStopPending: boolean;
  killPending: boolean;
  onClosePosition: (partFraction: number) => void;
  onArmStop: (triggerPrice: string) => void;
  onKillEntries: (why: string) => void;
}) {
  const [accountsOpen, setAccountsOpen] = useState(true);
  const modeModule = getModeModule(trade, journalEntries);
  const { Controls, OrderPanel } = modeModule;
  const hasControlsSection = isLive || hiddenToolReadCount > 0;
  const orbsState = useOrbs(trade.sector_id);
  const sectorOrbs = orbsState.status === "ready" ? orbsState.data : [];
  const missionOrbIds = resolveMissionOrbIds(trade, journalEntries);
  const attachedOrbs =
    missionOrbIds.length > 0
      ? sectorOrbs.filter((o) => missionOrbIds.includes(o.id))
      : sectorOrbs.slice(0, 2);

  // Fallback metadata resolution if caller didn't supply `assetDisplay`
  const fallbackDisplay = useAssetDisplayOptions(
    assetDisplay ? [] : attachedOrbs.map((o) => o.network),
    assetDisplay
      ? []
      : [...(trade.assets ?? []), trade.trading_pair, trade.base_asset, trade.quote_asset],
  );
  const effectiveAssetDisplay = assetDisplay ?? fallbackDisplay;
  const marketLabel = formatPairDisplay(
    trade.assets?.length ? trade.assets : trade.trading_pair,
    { ...effectiveAssetDisplay, showNetwork: true },
  );
  const defaultVenue = attachedOrbs[0]?.network ?? null;
  const restingOrderCount = (trade.actions ?? []).filter((a) => a.state === "resting").length;

  return (
    <motion.div
      initial={{ opacity: 0, width: 0 }}
      animate={{ opacity: 1, width: 292 }}
      exit={{ opacity: 0, width: 0 }}
      transition={{ duration: 0.18, ease: EASE_OUT }}
      className="sticky top-14 self-start shrink-0 overflow-hidden"
    >
      <div className="w-[292px] pr-4 pb-3 pl-1">
        <aside
          className="max-h-[calc(100dvh-4.5rem)] overflow-y-auto slick-scrollbar rounded-2xl border border-border/70 bg-card/75 shadow-lg backdrop-blur-xl divide-y divide-border/50"
          data-testid="mission-inspector"
        >
          {/* Section 1: Mission metadata — [Icon] [Name] [Data] */}
          <div className="p-3 space-y-2 text-xs">
            {marketLabel && (
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-muted-foreground shrink-0">
                  <CandlestickChart className="size-3.5 shrink-0" />
                  <span>Market</span>
                </span>
                <span
                  className="truncate font-mono text-[11px] font-medium text-foreground min-w-0"
                  title={marketLabel}
                >
                  {marketLabel}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-muted-foreground shrink-0">
                <GitCommitHorizontal className="size-3.5 shrink-0" />
                <span>Strategy</span>
              </span>
              {(() => {
                const ext = trade as TradeDetail & { strategy_name?: string | null; deployment_id?: number | null };
                const label = strategyLabel(trade);
                const targetKey =
                  trade.folder_name ??
                  ext.strategy_name ??
                  (trade.strategy_folder_id != null ? String(trade.strategy_folder_id) : null);
                if (!targetKey) {
                  return (
                    <span className="truncate font-mono text-[11px] text-foreground/90">
                      {label}
                    </span>
                  );
                }
                return (
                  <Link
                    to="/observatory/strategies/$id"
                    params={{ id: targetKey }}
                    search={{
                      mode: "live",
                      ...(ext.deployment_id != null ? { deployment: ext.deployment_id } : {}),
                      mission: trade.id,
                    }}
                    className="truncate font-mono text-[11px] text-foreground/90 transition-colors hover:text-primary hover:underline underline-offset-2"
                    title={`Open ${label} strategy`}
                  >
                    {label}
                  </Link>
                );
              })()}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-muted-foreground">
                <Clock className="size-3.5 shrink-0" />
                <span>Opened</span>
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatShortTime(createdDate)}
              </span>
            </div>
          </div>

          {/* Section 2: Mode-dispatched Controls & View toggle */}
          {hasControlsSection && (
            <div className="p-1.5 space-y-0.5 text-xs">
              {isLive && (
                <Controls
                  mode={modeModule.mode}
                  trade={trade}
                  closePending={closePending}
                  armStopPending={armStopPending}
                  killPending={killPending}
                  onClosePosition={onClosePosition}
                  onArmStop={onArmStop}
                  onKillEntries={onKillEntries}
                />
              )}

              {hiddenToolReadCount > 0 && (
                <label className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-foreground/90 transition-colors hover:bg-accent/70 cursor-pointer">
                  <span className="flex items-center gap-2">
                    <Terminal className="size-3.5 text-muted-foreground shrink-0" />
                    <span>Tool reads</span>
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      ({hiddenToolReadCount})
                    </span>
                  </span>
                  <Switch
                    checked={showToolReads}
                    onCheckedChange={onToggleToolReads}
                    aria-label="Show internal tool reads"
                    data-testid="toggle-tool-reads"
                  />
                </label>
              )}
            </div>
          )}

          {/* Section 3: Collapsible live per-orb account section (right above Positions) */}
          {attachedOrbs.length > 0 && (
            <div className="p-3 text-xs" data-testid="mission-orb-accounts">
              <button
                type="button"
                onClick={() => setAccountsOpen((v) => !v)}
                aria-expanded={accountsOpen}
                className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Wallet className="size-3.5 shrink-0" />
                  <span>Account{attachedOrbs.length > 1 ? "s" : ""}</span>
                </span>
                <span className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
                  <span>{attachedOrbs.length}</span>
                  <ChevronDown
                    className={cn(
                      "size-3 transition-transform duration-150",
                      accountsOpen && "rotate-180",
                    )}
                  />
                </span>
              </button>

              <AnimatePresence initial={false}>
                {accountsOpen && (
                  <motion.div
                    key="orb-accounts-list"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16, ease: EASE_OUT }}
                    className="overflow-hidden"
                  >
                    <div className="mt-2 space-y-2">
                      {attachedOrbs.map((orb) => (
                        <OrbAccountBlock
                          key={orb.id}
                          orb={orb}
                          mode={modeModule.mode}
                          restingOrderCount={restingOrderCount}
                        />
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* Section 4 (Bottom — growing): Mode-dispatched Positions panel */}
          <OrderPanel
            mode={modeModule.mode}
            trade={trade}
            journalEntries={journalEntries}
            stopLoss={stopLoss}
            takeProfit={takeProfit}
            assetDisplay={effectiveAssetDisplay}
            defaultVenue={defaultVenue}
          />
        </aside>
      </div>
    </motion.div>
  );
}
