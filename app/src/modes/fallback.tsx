import { useState } from "react";
import { KILL_LEVELS } from "@/controls/kills";
import { ArrowLeftRight, ChevronDown, OctagonX, TrendingUp } from "lucide-react";

import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import { formatQuoteAmount } from "@/modes/format";
import { resolveNetRealized } from "@/modes/spot/ledger";
import type { ModeControlsProps, ModeOrderPanelProps } from "@/modes/types";
import { cn } from "@/utils";

/**
 * Fallback order panel for non-spot spec modes (`perp`, `future`, `option`, `pool`, `outcome`)
 * until dedicated mode modules (leverage/liq, strike/expiry, LP range) land.
 */
export function GenericModeOrderPanel({
  mode,
  trade,
  journalEntries,
}: ModeOrderPanelProps) {
  const effectiveRealized = resolveNetRealized(trade, journalEntries);
  const fillCount = journalEntries.filter(
    (e) => e.type === "fill" || e.type === "order.filled",
  ).length;

  return (
    <div className="p-3 space-y-2 text-xs" data-trade-mode={mode}>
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
          {effectiveRealized != null
            ? formatQuoteAmount(effectiveRealized, trade.quote_asset, { signed: true })
            : "—"}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-muted-foreground">
          <ArrowLeftRight className="size-3.5 shrink-0" />
          <span className="capitalize">{mode} orders</span>
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {fillCount}
        </span>
      </div>
    </div>
  );
}

/**
 * Mode-safe fallback controls: exposes only the universal mission-level reduce halt
 * without assuming spot-only stop-trigger or % close mechanics.
 */
export function GenericModeControls({
  killPending,
  onKillEntries,
}: ModeControlsProps) {
  const [open, setOpen] = useState(false);
  const [killWhy, setKillWhy] = useState("drained by you");

  return (
    <div>
      <button
        type="button"
        data-testid="stop-new-entries-button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <OctagonX className="size-3.5 shrink-0" />
          <span>{KILL_LEVELS.reduce.label}</span>
        </span>
        <ChevronDown
          className={cn(
            "size-3 opacity-70 transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="space-y-1.5 px-2 pt-1 pb-1.5">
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
                setOpen(false);
              }}
            >
              Confirm
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs cursor-pointer"
              data-testid="kill-cancel"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
