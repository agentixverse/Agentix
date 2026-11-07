// The portfolio modes Agentix trades (docs/modes/overview.mdx). What a mode is lives in its own file;
// nothing else branches on a mode's name. A mode with no entry here is refused, even with a spec.
import type { Money, MoneyWire } from "@agentix/kernel";
import { z } from "zod";
import type { Instrument, Quote } from "../threads/market";
import { type AssetList, readAssets, type Shape } from "./assets";
import { spot } from "./spot";

export const OrderType = z.enum(["market", "limit", "stop"]);
export type OrderType = z.infer<typeof OrderType>;

export type Mode = {
  name: string;
  /** What each place in one position's list means (docs/modes/assets.mdx). */
  assets: Shape;
  /** The kind of pair it trades, as `instruments://` says. */
  kind: Instrument["kind"];
  /** What a thread may say under `trade`, in its manifest. */
  settings: z.ZodType;
  /** The sides that open a position. A close is always the opposite. */
  opens: readonly ("buy" | "sell")[];
  /** What a test and a paper orb can stand behind. Empty means it can't be rehearsed. */
  simulates: readonly OrderType[];
  /** The most this trade can lose, in the asset to value it in. */
  atRisk(i: Instrument, qty: MoneyWire, venue: Quote | null): Money;
};

/** The modes that are built. Add a file, add it here, and mark it built on its page. */
export const MODES: Readonly<Record<string, Mode>> = { [spot.name]: spot };

/** The modes with a spec and no code. Naming one says why it's refused, rather than that it doesn't exist. */
export const SPECCED = [
  "stock", "option", "outcome", "pool",
  "spot::isolated", "spot::cross",
  "perp::isolated", "perp::cross", "future::isolated", "future::cross", "option::written", "cfd",
  "pool::liquidity", "lend::supply", "lend::borrow", "stake",
] as const;

/** What every mode's settings share: how its orders are placed. Each mode adds its own. */
export type TradeSettings = { order_types: readonly OrderType[]; brackets?: boolean | undefined };
export type Trade = Readonly<Record<string, TradeSettings>>;

/** The mode that trades this kind of pair. A kind has one today: the first with two adds `mode` to `trade`. */
export const modeOf = (kind: string) => Object.values(MODES).find((m) => m.kind === kind);

/** A list checked against the mode that trades this kind, with its places named. */
export function assetsFor(kind: string, list: AssetList) {
  const mode = modeOf(kind);
  if (!mode) throw new Error(`no mode trades ${kind}`);
  return readAssets(mode.name, mode.assets, list);
}

/** Why a thread can't declare this under `trade`, or null. */
export function modeProblem(name: string, settings: unknown, kinds: readonly string[]): string | null {
  const mode = MODES[name];
  if (!mode) return (SPECCED as readonly string[]).includes(name) ? `${name} has a spec, but isn't built` : `no such mode: ${name}`;
  if (!kinds.includes(mode.kind)) return `${name} trades ${mode.kind}, so instruments.kinds needs it`;
  const parsed = mode.settings.safeParse(settings);
  return parsed.success ? null : `${name}: ${z.prettifyError(parsed.error)}`;
}

/** Whether any mode this thread declares can place this kind of order. */
export const declaresOrder = (trade: Trade, type: OrderType) => Object.values(trade).some((s) => s.order_types.includes(type));

/** Whether a built mode among these can simulate this kind of order. */
export const simulatesOrder = (trade: Trade, type: OrderType) => Object.keys(trade).some((name) => MODES[name]?.simulates.includes(type));

/** Whether a mode among these opens on this side. */
export const opensOn = (trade: Trade, side: "buy" | "sell") => Object.keys(trade).some((name) => MODES[name]?.opens.includes(side));
