import { useState } from "react";
import { KILL_LEVELS } from "@/controls/kills";
import { ChevronDown, OctagonX, SlidersHorizontal, Square } from "lucide-react";

import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { Switch } from "@/components/atoms/switch";
import { assetSymbol, formatCompactQty } from "@/modes/format";
import type { ModeControlsProps } from "@/modes/types";
import type { AssetDisplayOptions } from "@/utils/asset-display";
import { cn } from "@/utils";

export const PERP_ISOLATED_ORDER_TYPES = [
  { id: "market", label: "Market" },
  { id: "limit", label: "Limit" },
  { id: "stop_loss", label: "Stop loss" },
  { id: "stop_loss_limit", label: "Stop-loss limit" },
  { id: "take_profit", label: "Take profit" },
  { id: "take_profit_limit", label: "Take-profit limit" },
] as const;

export type PerpIsolatedOrderType = (typeof PERP_ISOLATED_ORDER_TYPES)[number]["id"];

export type PerpIsolatedOrderDraft = {
  side: "long" | "short";
  type: PerpIsolatedOrderType;
  qty: string;
  leverage: number;
  margin?: string;
  reduce_only?: boolean;
  subaccount?: number | null;
  price?: string;
  trigger_price?: string;
};

export type PerpIsolatedOrderControlsProps = {
  value: PerpIsolatedOrderDraft;
  onChange: (next: PerpIsolatedOrderDraft) => void;
  baseAsset?: string | null;
  quoteAsset?: string | null;
  assetDisplay?: AssetDisplayOptions;
  /** Instrument max leverage (defaults to 20 when unknown). */
  maxLeverage?: number;
  /** Allowed order types from `capabilities.trade["perp::isolated"]?.order_types`. */
  supportedOrderTypes?: readonly string[];
  disabled?: boolean;
};

export function orderTypeNeedsPrice(type: PerpIsolatedOrderType): boolean {
  return type === "limit" || type === "stop_loss_limit" || type === "take_profit_limit";
}

export function orderTypeNeedsTrigger(type: PerpIsolatedOrderType): boolean {
  return (
    type === "stop_loss" ||
    type === "stop_loss_limit" ||
    type === "take_profit" ||
    type === "take_profit_limit"
  );
}

/** Plain-English summary for a `perp::isolated` order call (e.g. "Open 1.00 SOL Long · 5× isolated"). */
export function summarizePerpOrder(
  order: {
    side: "long" | "short";
    type?: string;
    qty?: string | number | null;
    leverage?: number | null;
    margin?: string | number | null;
    reduce_only?: boolean;
    subaccount?: number | null;
  },
  baseAsset?: string | null,
  quoteAsset?: string | null,
  assetDisplay?: AssetDisplayOptions,
): string {
  const sym = baseAsset ? assetSymbol(baseAsset, assetDisplay) : "contracts";
  const qtyNum = typeof order.qty === "number" ? order.qty : Number(order.qty);
  const qtyText =
    Number.isFinite(qtyNum) && qtyNum > 0
      ? formatCompactQty(qtyNum)
      : typeof order.qty === "string" && order.qty.trim()
        ? order.qty.trim()
        : "—";
  const dirLabel = order.side === "short" ? "Short" : "Long";
  const action = order.reduce_only ? "Close" : "Open";

  const parts: string[] = [`${action} ${qtyText} ${sym} ${dirLabel}`];
  if (order.reduce_only) {
    parts.push("reduce-only");
  } else if (order.leverage != null && Number.isFinite(order.leverage) && order.leverage > 0) {
    parts.push(`${Number(order.leverage.toFixed(2))}× isolated`);
  } else {
    parts.push("isolated");
  }

  if (!order.reduce_only && order.margin != null && String(order.margin).trim()) {
    const qSym = quoteAsset ? assetSymbol(quoteAsset, assetDisplay) : "USDC";
    parts.push(`margin ${String(order.margin).trim()} ${qSym}`);
  }
  if (order.subaccount != null && order.subaccount >= 1) {
    parts.push(`slot #${order.subaccount}`);
  }
  return parts.join(" · ");
}

/**
 * Interactive `perp::isolated` order form for Strategy Builder & order composers.
 * Supports Long/Short direction, order types, quantity, leverage slider/input,
 * optional isolated margin, `reduce_only`, subaccount slot (`1..8`), and price/trigger fields.
 */
export function PerpIsolatedOrderControls({
  value,
  onChange,
  baseAsset,
  quoteAsset,
  assetDisplay,
  maxLeverage = 20,
  supportedOrderTypes,
  disabled = false,
}: PerpIsolatedOrderControlsProps) {
  const clampedMaxLev = Math.max(1, Math.floor(maxLeverage));
  const allowedTypes = supportedOrderTypes?.length
    ? PERP_ISOLATED_ORDER_TYPES.filter((t) => supportedOrderTypes.includes(t.id))
    : PERP_ISOLATED_ORDER_TYPES;
  const orderTypeList = allowedTypes.length > 0 ? allowedTypes : PERP_ISOLATED_ORDER_TYPES;

  const baseSym = baseAsset ? assetSymbol(baseAsset, assetDisplay) : "BASE";
  const quoteSym = quoteAsset ? assetSymbol(quoteAsset, assetDisplay) : "USDC";
  const summary = summarizePerpOrder(value, baseAsset, quoteAsset, assetDisplay);
  const needsPrice = orderTypeNeedsPrice(value.type);
  const needsTrigger = orderTypeNeedsTrigger(value.type);

  const patch = (partial: Partial<PerpIsolatedOrderDraft>) =>
    onChange({ ...value, ...partial });

  return (
    <div className="space-y-3 text-xs" data-testid="perp-isolated-order-controls">
      {/* Plain-English order summary */}
      <div
        className="rounded-lg border border-border/60 bg-muted/35 px-2.5 py-2 font-mono text-[11px] text-foreground tabular-nums"
        data-testid="perp-order-summary"
      >
        {summary}
      </div>

      {/* Direction: Long (emerald) / Short (rose) */}
      <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Position direction">
        <button
          type="button"
          disabled={disabled}
          data-testid="perp-side-long"
          onClick={() => patch({ side: "long" })}
          className={cn(
            "flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors cursor-pointer",
            value.side === "long"
              ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-500"
              : "border-border/60 bg-background/50 text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span>Long</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid="perp-side-short"
          onClick={() => patch({ side: "short" })}
          className={cn(
            "flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors cursor-pointer",
            value.side === "short"
              ? "border-rose-500/60 bg-rose-500/15 text-rose-500"
              : "border-border/60 bg-background/50 text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="size-1.5 rounded-full bg-rose-500" />
          <span>Short</span>
        </button>
      </div>

      {/* Order type selector */}
      <div className="space-y-1">
        <label className="text-[11px] text-muted-foreground" htmlFor="perp-order-type">
          Order type
        </label>
        <select
          id="perp-order-type"
          data-testid="perp-order-type"
          disabled={disabled}
          value={value.type}
          onChange={(e) => patch({ type: e.target.value as PerpIsolatedOrderType })}
          className="flex h-8 w-full rounded-lg border border-border/60 bg-background/50 px-2.5 text-xs text-foreground outline-none focus:border-ring"
        >
          {orderTypeList.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      {/* Quantity */}
      <div className="space-y-1">
        <label className="flex items-center justify-between text-[11px] text-muted-foreground" htmlFor="perp-qty">
          <span>Quantity</span>
          <span className="font-mono text-[10px]">{baseSym}</span>
        </label>
        <Input
          id="perp-qty"
          data-testid="perp-qty"
          disabled={disabled}
          value={value.qty}
          onChange={(e) => patch({ qty: e.target.value })}
          placeholder="1.00"
          inputMode="decimal"
          className="h-8 bg-background/50 font-mono text-xs tabular-nums"
        />
      </div>

      {/* Leverage slider + input (hidden/disabled when reduce_only) */}
      {!value.reduce_only && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">Leverage (isolated)</span>
            <span className="font-mono font-semibold text-foreground tabular-nums">
              {value.leverage}× <span className="font-normal text-muted-foreground">/ {clampedMaxLev}×</span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={1}
              max={clampedMaxLev}
              step={1}
              disabled={disabled}
              value={Math.min(clampedMaxLev, Math.max(1, value.leverage))}
              onChange={(e) => patch({ leverage: Number(e.target.value) })}
              data-testid="perp-leverage-slider"
              className="h-1.5 flex-1 accent-primary cursor-pointer"
            />
            <Input
              type="number"
              min={1}
              max={clampedMaxLev}
              step={1}
              disabled={disabled}
              value={value.leverage}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n > 0) {
                  patch({ leverage: Math.min(clampedMaxLev, Math.max(1, n)) });
                }
              }}
              data-testid="perp-leverage-input"
              className="h-7 w-16 bg-background/50 font-mono text-xs tabular-nums text-right"
            />
          </div>
        </div>
      )}

      {/* Price & Trigger Price when required by order type */}
      {(needsTrigger || needsPrice) && (
        <div className="grid grid-cols-2 gap-2">
          {needsTrigger && (
            <div className={cn("space-y-1", !needsPrice && "col-span-2")}>
              <label className="text-[11px] text-muted-foreground" htmlFor="perp-trigger-price">
                Trigger price ({quoteSym})
              </label>
              <Input
                id="perp-trigger-price"
                data-testid="perp-trigger-price"
                disabled={disabled}
                value={value.trigger_price ?? ""}
                onChange={(e) => patch({ trigger_price: e.target.value })}
                placeholder="0.00"
                inputMode="decimal"
                className="h-8 bg-background/50 font-mono text-xs tabular-nums"
              />
            </div>
          )}
          {needsPrice && (
            <div className={cn("space-y-1", !needsTrigger && "col-span-2")}>
              <label className="text-[11px] text-muted-foreground" htmlFor="perp-limit-price">
                Limit price ({quoteSym})
              </label>
              <Input
                id="perp-limit-price"
                data-testid="perp-limit-price"
                disabled={disabled}
                value={value.price ?? ""}
                onChange={(e) => patch({ price: e.target.value })}
                placeholder="0.00"
                inputMode="decimal"
                className="h-8 bg-background/50 font-mono text-xs tabular-nums"
              />
            </div>
          )}
        </div>
      )}

      {/* Optional explicit isolated margin & subaccount slot */}
      <div className="grid grid-cols-2 gap-2">
        {!value.reduce_only && (
          <div className="space-y-1">
            <label className="text-[11px] text-muted-foreground" htmlFor="perp-margin">
              Margin ({quoteSym}, opt.)
            </label>
            <Input
              id="perp-margin"
              data-testid="perp-margin"
              disabled={disabled}
              value={value.margin ?? ""}
              onChange={(e) => patch({ margin: e.target.value })}
              placeholder="Auto"
              inputMode="decimal"
              className="h-8 bg-background/50 font-mono text-xs tabular-nums"
            />
          </div>
        )}
        <div className={cn("space-y-1", value.reduce_only && "col-span-2")}>
          <label className="text-[11px] text-muted-foreground" htmlFor="perp-subaccount">
            Isolated slot (1–8)
          </label>
          <select
            id="perp-subaccount"
            data-testid="perp-subaccount"
            disabled={disabled}
            value={value.subaccount ?? ""}
            onChange={(e) =>
              patch({
                subaccount: e.target.value ? Number(e.target.value) : null,
              })
            }
            className="flex h-8 w-full rounded-lg border border-border/60 bg-background/50 px-2 text-xs font-mono tabular-nums text-foreground outline-none focus:border-ring"
          >
            <option value="">Auto</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((slot) => (
              <option key={slot} value={slot}>
                Slot #{slot}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Reduce-only toggle */}
      <label className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/40 px-2.5 py-2 cursor-pointer">
        <span className="text-xs text-foreground/90">Reduce only (close position)</span>
        <Switch
          checked={Boolean(value.reduce_only)}
          disabled={disabled}
          onCheckedChange={(checked) => patch({ reduce_only: checked })}
          data-testid="perp-reduce-only"
          aria-label="Reduce only"
        />
      </label>
    </div>
  );
}

/** Live mission controls for `perp::isolated` (Close %, Tighten/Move stop, Drain). */
export function PerpIsolatedControls({
  trade,
  closePending,
  armStopPending,
  killPending,
  onClosePosition,
  onArmStop,
  onKillEntries,
}: ModeControlsProps) {
  const [part, setPart] = useState("100");
  const [triggerPrice, setTriggerPrice] = useState("");
  const [killWhy, setKillWhy] = useState("drained by you");
  const [expandedControl, setExpandedControl] = useState<"close" | "stop" | "kill" | null>(null);

  const restingStop = trade.actions?.find((a) => a.state === "resting");
  const toggleControl = (key: "close" | "stop" | "kill") =>
    setExpandedControl((cur) => (cur === key ? null : key));

  return (
    <>
      {/* Close isolated position expandable row */}
      <div>
        <button
          type="button"
          onClick={() => toggleControl("close")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-foreground/90 transition-colors hover:bg-accent/70 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Square className="size-3.5 text-muted-foreground shrink-0" />
            <span>Close position</span>
          </span>
          <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums">
            <span>{part}%</span>
            <ChevronDown
              className={cn(
                "size-3 transition-transform duration-150",
                expandedControl === "close" && "rotate-180",
              )}
            />
          </span>
        </button>
        {expandedControl === "close" && (
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-1.5">
            <Input
              value={part}
              onChange={(e) => setPart(e.target.value)}
              placeholder="%"
              inputMode="decimal"
              className="h-7 flex-1 bg-background/50 font-mono text-xs tabular-nums"
              data-testid="close-part"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 text-xs cursor-pointer"
              disabled={!(Number(part) > 0 && Number(part) <= 100) || closePending}
              data-testid="close-button"
              onClick={() => {
                onClosePosition(Number(part) / 100);
                setExpandedControl(null);
              }}
            >
              Reduce
            </Button>
          </div>
        )}
      </div>

      {/* Tighten / Move stop expandable row */}
      <div>
        <button
          type="button"
          onClick={() => toggleControl("stop")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-foreground/90 transition-colors hover:bg-accent/70 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="size-3.5 text-muted-foreground shrink-0" />
            <span>{restingStop ? "Move stop" : "Tighten stop"}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-3 text-muted-foreground transition-transform duration-150",
              expandedControl === "stop" && "rotate-180",
            )}
          />
        </button>
        {expandedControl === "stop" && (
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-1.5">
            <Input
              value={triggerPrice}
              onChange={(e) => setTriggerPrice(e.target.value)}
              placeholder="Trigger price"
              inputMode="decimal"
              className="h-7 flex-1 bg-background/50 font-mono text-xs tabular-nums"
              data-testid="stop-trigger-price"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 text-xs cursor-pointer"
              disabled={!/^\d+(\.\d+)?$/.test(triggerPrice.trim()) || armStopPending}
              data-testid="tighten-stop-button"
              onClick={() => {
                const val = triggerPrice.trim();
                if (!val) return;
                onArmStop(val);
                setTriggerPrice("");
                setExpandedControl(null);
              }}
            >
              Set
            </Button>
          </div>
        )}
      </div>

      {/* Drain (no new entries, exits run) expandable row */}
      <div>
        <button
          type="button"
          data-testid="stop-new-entries-button"
          onClick={() => toggleControl("kill")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <OctagonX className="size-3.5 shrink-0" />
            <span>{KILL_LEVELS.reduce.label}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-3 opacity-70 transition-transform duration-150",
              expandedControl === "kill" && "rotate-180",
            )}
          />
        </button>
        {expandedControl === "kill" && (
          <div className="space-y-1.5 px-2 pt-1 pb-1.5">
            <p className="text-[11px] leading-snug text-muted-foreground">
              Stops new isolated perp entries while letting reduce-only closes finish.
            </p>
            <Input
              value={killWhy}
              onChange={(e) => setKillWhy(e.target.value)}
              placeholder="Reason"
              className="h-7 bg-background/50 text-xs"
              data-testid="kill-why"
            />
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="destructive"
                className="h-7 flex-1 text-xs cursor-pointer"
                disabled={killWhy.trim().length === 0 || killPending}
                data-testid="kill-confirm"
                onClick={() => {
                  onKillEntries(killWhy.trim());
                  setExpandedControl(null);
                }}
              >
                Confirm drain
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs cursor-pointer"
                data-testid="kill-cancel"
                onClick={() => setExpandedControl(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
