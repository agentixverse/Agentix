import type { Money, MoneyWire } from "@agentix/kernel";
import type { Instrument, Quote } from "@agentix/spec";
import { z } from "zod";
import { type AssetList, AssetsRefused, readAssets, type Shape } from "./assets";
import { perpIsolated } from "./perp-isolated";
import { spot } from "./spot";

export * from "./assets";
export * from "./perp-isolated";
export * from "./spot";
export * from "./triggers";

export type Asked = boolean | "held";
export const OrderType = z.enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"]);
export type OrderType = z.infer<typeof OrderType>;

export type Ticket = {
  assets: AssetList;
  type: OrderType;
  side?: string;
  stop_loss?: { trigger_price: string; price?: string };
  take_profit?: { trigger_price: string; price?: string };
};

const Bracket = z.object({ trigger_price: z.string(), price: z.string().optional() });
export const Exit = z.object({
  type: OrderType,
  price: z.string().optional(),
  trigger_price: z.string().optional(),
  time_in_force: z.string().optional(),
  stop_loss: Bracket.optional(),
  take_profit: Bracket.optional(),
});
export type Exit = z.infer<typeof Exit>;

export type Size = { kind: "size"; qty: MoneyWire } | { kind: "spend"; spend: MoneyWire; base: { asset: string; decimals: number } };

export const baseOf = (s: Size): { asset: string; decimals: number } => {
  if (s.kind === "size") return s.qty;
  if (!s.base) throw new Error("the spend's base coin isn't stamped yet: fit the trade before asking for its base coin");
  return s.base;
};

export const baseAmountOf = (s: Size): bigint => (s.kind === "size" ? BigInt(s.qty.amount) : 0n);
export const toHeld = (s: Size): MoneyWire => (s.kind === "size" ? s.qty : s.spend);

export type TestPart<T extends Ticket = Ticket> = {
  reads: "bars";
  fills: { stopType: OrderType; openSide: string; closeSide: string; bidirectional?: boolean };
  accrues: null | "funding";
};

export type Mode<T extends Ticket = Ticket> = {
  name: string;
  assets: Shape;
  kind: Instrument["kind"];
  settings: z.ZodType;
  simulates: readonly OrderType[];
  impliedTools?: readonly string[];
  sides?: readonly string[];
  orderRole?(raw: Record<string, unknown>): "entry" | "exit" | null;
  trade: z.ZodType<T, unknown>;
  openProblem(t: T): string | null;
  moves(t: T): Size;
  fit(t: T, i: Instrument, venue: Quote | null, as: "open" | "close" | "stop", asked?: Asked): T;
  atRisk(i: Instrument, held: MoneyWire, venue: Quote | null): Money;
  close(open: T, held: MoneyWire, exit?: Exit): T;
  matches(t: T, said: { side?: string | undefined }): string | null;
  heldAs(open: T): "long" | "short";
  meets(t: T): "ask" | "bid";
  sampleOpen?(assets: AssetList, qty: MoneyWire): T;
  test: TestPart<T> | null;
};

export function checkTestable(mode: Mode): void {
  if (mode.test === null) throw new TradeRefused(`${mode.name} can't be tested: it has no test part, so it goes to simulation only`);
}

function modeEntry<T extends Ticket>(m: Mode<T>): [string, Mode] {
  return [m.name, m as unknown as Mode];
}

export const MODES: Readonly<Record<string, Mode>> = Object.fromEntries([modeEntry(spot), modeEntry(perpIsolated)]);

export const SPECCED = [
  "stock", "option", "outcome", "pool",
  "spot::isolated", "spot::cross",
  "perp::cross", "future::isolated", "future::cross", "option::written", "cfd",
  "pool::liquidity", "lend::supply", "lend::borrow", "stake",
] as const;
const SPECCED_SET: ReadonlySet<string> = new Set(SPECCED);

export type TradeSettings = { order_types: readonly OrderType[]; brackets?: boolean | undefined };
export type Trade = Readonly<Record<string, TradeSettings>>;

export const modeOf = (kind: string) => Object.values(MODES).find((m) => m.kind === kind);

export class TradeRefused extends Error {}

export const TradeJson = z.record(z.string(), z.unknown()).refine((t) => Object.keys(t).length === 1, "a trade names exactly one mode");
export type TradeJson = Readonly<Record<string, unknown>>;
export type ReadTrade = { mode: Mode; ticket: Ticket; json: TradeJson };

export function readTrade(raw: unknown): ReadTrade {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TradeRefused("a trade is an object with one key: its mode");
  const keys = Object.keys(raw);
  if (keys.length !== 1) throw new TradeRefused(`a trade names exactly one mode. Got ${keys.length ? keys.join(", ") : "none"}`);
  const name = keys[0]!;
  const mode = MODES[name];
  if (!mode) throw new TradeRefused(SPECCED_SET.has(name) ? `${name} has a spec, but isn't built` : `no such mode: ${name}`);
  const parsed = mode.trade.safeParse((raw as Record<string, unknown>)[name]);
  if (!parsed.success) throw new TradeRefused(`${name}: ${z.prettifyError(parsed.error)}`);
  try {
    readAssets(mode.name, mode.assets, parsed.data.assets);
  } catch (error) {
    if (error instanceof AssetsRefused) throw new TradeRefused(error.message);
    throw error;
  }
  return { mode, ticket: parsed.data, json: { [name]: parsed.data } };
}

export const asJson = (mode: Mode, ticket: Ticket): TradeJson => ({ [mode.name]: ticket });

export function modeProblem(name: string, settings: unknown, kinds: readonly string[]): string | null {
  const mode = MODES[name];
  if (!mode) return SPECCED_SET.has(name) ? `${name} has a spec, but isn't built` : `no such mode: ${name}`;
  if (!kinds.includes(mode.kind)) return `${name} trades ${mode.kind}, so instruments.kinds needs it`;
  const parsed = mode.settings.safeParse(settings);
  return parsed.success ? null : `${name}: ${z.prettifyError(parsed.error)}`;
}

export const declaresOrder = (trade: Trade, type: OrderType) => Object.values(trade).some((s) => s.order_types.includes(type));
export const simulatesOrder = (trade: Trade, type: OrderType) => Object.keys(trade).some((name) => MODES[name]?.simulates.includes(type));
