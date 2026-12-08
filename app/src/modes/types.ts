import type { ComponentType } from "react";

import type { JournalEntry, TradeDetail } from "@/api/types";
import type { AssetDisplayOptions } from "@/utils/asset-display";

/**
 * The 6 instrument / trading modes defined in `@agentix/spec` (`Instrument.kind`).
 * Every trade fill and order payload is discriminated by one of these keys.
 */
export const SPEC_TRADE_MODES = [
  "spot",
  "perp::isolated",
  "perp",
  "future",
  "option",
  "pool",
  "outcome",
] as const;

export type TradeMode = (typeof SPEC_TRADE_MODES)[number];

export type ModeOrderPanelProps = {
  mode: TradeMode;
  trade: TradeDetail;
  journalEntries: JournalEntry[];
  stopLoss?: number | null;
  takeProfit?: number | null;
  assetDisplay?: AssetDisplayOptions;
  defaultVenue?: string | null;
};

export type ModeControlsProps = {
  mode: TradeMode;
  trade: TradeDetail;
  closePending: boolean;
  armStopPending: boolean;
  killPending: boolean;
  onClosePosition: (partFraction: number) => void;
  onArmStop: (triggerPrice: string) => void;
  onKillEntries: (why: string) => void;
};

/**
 * One self-contained UI module per spec trading mode.
 * Adding a new mode (e.g. `perp`, `future`, `option`) means adding one folder
 * under `app/src/modes/<mode>/` and registering it in `registry.ts` — zero edits
 * to `MissionInspector` or the mission route.
 */
export type ModeModule = {
  mode: TradeMode;
  label: string;
  OrderPanel: ComponentType<ModeOrderPanelProps>;
  Controls: ComponentType<ModeControlsProps>;
};
