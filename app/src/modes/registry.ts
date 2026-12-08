import type { JournalEntry, TradeDetail } from "@/api/types";

import { GenericModeControls, GenericModeOrderPanel } from "./fallback";
import { PerpIsolatedControls } from "./perp-isolated/controls";
import { PerpIsolatedOrderPanel } from "./perp-isolated/order-panel";
import { SpotControls } from "./spot/controls";
import { SpotOrderPanel } from "./spot/order-panel";
import { SPEC_TRADE_MODES, type ModeModule, type TradeMode } from "./types";

/**
 * Exhaustive spec-driven UI registry for all spec trading modes.
 * TypeScript enforces that every spec mode has both an `OrderPanel` and `Controls`.
 */
export const MODE_REGISTRY: Record<TradeMode, ModeModule> = {
  spot: {
    mode: "spot",
    label: "Spot",
    OrderPanel: SpotOrderPanel,
    Controls: SpotControls,
  },
  "perp::isolated": {
    mode: "perp::isolated",
    label: "Perp (Isolated)",
    OrderPanel: PerpIsolatedOrderPanel,
    Controls: PerpIsolatedControls,
  },
  perp: {
    mode: "perp",
    label: "Perp",
    OrderPanel: GenericModeOrderPanel,
    Controls: GenericModeControls,
  },
  future: {
    mode: "future",
    label: "Future",
    OrderPanel: GenericModeOrderPanel,
    Controls: GenericModeControls,
  },
  option: {
    mode: "option",
    label: "Option",
    OrderPanel: GenericModeOrderPanel,
    Controls: GenericModeControls,
  },
  pool: {
    mode: "pool",
    label: "Pool",
    OrderPanel: GenericModeOrderPanel,
    Controls: GenericModeControls,
  },
  outcome: {
    mode: "outcome",
    label: "Outcome",
    OrderPanel: GenericModeOrderPanel,
    Controls: GenericModeControls,
  },
};

/**
 * Detect the spec trading mode from the mission's trade payload or fills.
 * Defaults to `"spot"` when no explicit mode discriminator is present yet.
 */
export function detectTradeMode(
  trade: TradeDetail,
  journalEntries: JournalEntry[],
): TradeMode {
  const rawMode = (trade as TradeDetail & { mode?: string }).mode;
  if (rawMode && (SPEC_TRADE_MODES as readonly string[]).includes(rawMode)) {
    return rawMode as TradeMode;
  }
  for (const e of journalEntries) {
    if (e.type !== "fill" && e.type !== "order.filled") continue;
    const c = e.content as unknown as { trade?: Record<string, unknown> };
    if (c?.trade && typeof c.trade === "object") {
      for (const m of SPEC_TRADE_MODES) {
        if (m in c.trade) return m;
      }
    }
  }
  return "spot";
}

export function getModeModule(
  trade: TradeDetail,
  journalEntries: JournalEntry[],
): ModeModule {
  return MODE_REGISTRY[detectTradeMode(trade, journalEntries)];
}
