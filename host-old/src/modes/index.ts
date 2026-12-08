// The portfolio modes Agentix trades (docs/modes/overview.mdx). What a mode is lives in its own file;
// nothing else branches on a mode's name. A mode with no entry here is refused, even with a spec.
//
// A trade is the mode's own JSON, keyed by its name: `{ spot: { assets, side, qty, … } }`, the way a
// broker keeps an order ticket whole and checks it against the product's form. The host stores it,
// sends it and never reads inside it. It asks the mode only what its own concerns need, below.
import type { Money, MoneyWire } from "@agentix/kernel";
import { z } from "zod";
import type { Instrument, Quote } from "../threads/market";
import { type AssetList, AssetsRefused, readAssets, type Shape } from "./assets";
import { perpIsolated } from "./perp-isolated";
import { spot } from "./spot";

/** What the asker wrote, so the fit refuses it off the lot or the tick instead of moving it. `held` is a qty the door
 * worked out (`"qty": "held"`, spot rule 8): it floors onto the lot step and must still reach the minimum, while the
 * prices, which the asker wrote, stay strictly on the tick. */
export type Asked = boolean | "held";
export const OrderType = z.enum(["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"]);
export type OrderType = z.infer<typeof OrderType>;

/** What every mode's trade shares: the list it trades, and how its order is placed. The rest is the mode's. */
export type Ticket = { assets: AssetList; type: OrderType; side?: string; stop_loss?: { trigger_price: string; price?: string }; take_profit?: { trigger_price: string; price?: string } };

/**
 * How an exit is placed, as asked: its type and the asker's own prices (order rule 4: getting out is an order like any
 * other). Left out, it is a sell at market. The size is what is held, given separately.
 */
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

/** A trade's size: either the base quantity, or a spend in the quote coin with the base coin and its decimals (build plan 9.4c, law B (1): `Mode` says the size explicitly, as a tagged shape every caller must handle). `moves` never returns an amount of `0` for a spend. */
export type Size = { kind: "size"; qty: MoneyWire } | { kind: "spend"; spend: MoneyWire; base: { asset: string; decimals: number } };

/** The base coin's shape of a size. A size carries it; a spend names it (stamped by `fit`). */
export const baseOf = (s: Size): { asset: string; decimals: number } => {
  if (s.kind === "size") return s.qty;
  // An unstamped spend has no base coin to read: failing here names the missing fit instead of spreading an undefined decimals into a quote.
  if (!s.base) throw new Error("the spend's base coin isn't stamped yet: fit the trade before asking for its base coin");
  return s.base;
};

/** The base-unit amount of a size. A spend's base amount isn't known until a fill, so it reads `0` (law B (1)). */
export const baseAmountOf = (s: Size): bigint => (s.kind === "size" ? BigInt(s.qty.amount) : 0n);

/** What to value a trade by: its quantity, or the spend it makes (the quote coin, valued directly). */
export const toHeld = (s: Size): MoneyWire => (s.kind === "size" ? s.qty : s.spend);
export type Mode<T extends Ticket = Ticket> = {
  name: string;
  /** What each place in one position's list means (docs/modes/assets.mdx). */
  assets: Shape;
  /** The kind of instrument it trades, as its thread's `instruments` tool says. */
  kind: Instrument["kind"];
  /** What a thread may say under `trade`, in its manifest. */
  settings: z.ZodType;
  /** What a test and a paper orb can stand behind. Empty means it can't be rehearsed. */
  simulates: readonly OrderType[];
  /** Extra tools implied whenever a thread declares this mode under `trade`. */
  impliedTools?: readonly string[];
  /** Whether live wallet trades on this mode run the legacy swap-limits admission (EVM swaps pre-migration). */
  swapAdmission?: boolean;
  /** The side names this mode speaks (for journaled side validation when `test` is null). */
  sides?: readonly string[];
  /** Whether a raw strategy-file order input is an entry, an exit, or neither (for template readiness checks). */
  orderRole?(raw: Record<string, unknown>): "entry" | "exit" | null;
  /** Its trade, checked whole. */
  trade: z.ZodType<T, unknown>;
  /** Why this trade can't open a position, or null. */
  openProblem(t: T): string | null;
  /** How much this trade adds to or takes from the position, in the units the books keep it in. */
  moves(t: T): Size;
  /** The trade on the venue's rules: lots, ticks, minimums. Throws Refused. */
  fit(t: T, i: Instrument, venue: Quote | null, as: "open" | "close" | "stop", asked?: Asked): T;
  /** The most a position this size can lose, in the asset to value it in. */
  atRisk(i: Instrument, held: MoneyWire, venue: Quote | null): Money;
  /** The trade that closes what this opened, for what is held, placed as the exit asks: at market when none is given. */
  close(open: T, held: MoneyWire, exit?: Exit): T;
  /** Why a venue's report doesn't describe this trade, beyond the list and the size, or null. */
  matches(t: T, said: { side?: string | undefined }): string | null;
  /** How a statement shows what this opened: `long` or `short`, in the statement's own words. */
  heldAs(open: T): "long" | "short";
  /** Which side of the book this trade meets, so a worse price is known. */
  meets(t: T): "ask" | "bid";
  /** The ticket its conformance checks may place: the open for order checks, legacy records and live
   * adoption of a foreign position. Independent of the test part (a mode may open live without being
   * testable); absent on modes that can open nothing (e.g. deposit). */
  sampleOpen?(assets: AssetList, qty: MoneyWire): T;
  // 6.10b: what it reads, how it fills, and what accrues while it is held, through the one code path its trades
  // settle (docs/concepts/strategies.mdx). Null says it can't be tested honestly, and goes to simulation only.
  test: TestPart<T> | null;
};

/** A mode's own test part (docs/concepts/strategies.mdx, "A test"): what it reads, how it fills,
 * and what accrues while it is held. The test engine and the paper venue refuse every mode without
 * one, and a mode that can't be tested honestly says `test: null` and goes to simulation only. */
export type TestPart<T extends Ticket = Ticket> = {
  /** What it reads: a test replays the cluster's bars at the mode's interval, and the venue reads
   * the thread's own price feeds (depth, quotes, bars, as the thread's `market_data` serves them). */
  reads: "bars";
  /** How it fills, in the venue's words: its resting-stop type, and the side of its own JSON that opens / closes. */
  fills: { stopType: OrderType; openSide: string; closeSide: string; bidirectional?: boolean };
  /** What it accrues while it is held: spot accrues nothing. Borrowed modes will say interest, perps funding. */
  accrues: null | "funding";
};

/** The guard behind every test seam (createTest, prepareBatch, the replay): a mode that has no
 * test part is refused by name, saying it goes to simulation only. Throws TradeRefused. */
export function checkTestable(mode: Mode): void {
  if (mode.test === null) throw new TradeRefused(`${mode.name} can't be tested: it has no test part, so it goes to simulation only`);
}

function modeEntry<T extends Ticket>(m: Mode<T>): [string, Mode] {
  return [m.name, m as unknown as Mode];
}

/** The modes that are built. Add a file, add it here, and mark it built on its page. */
export const MODES: Readonly<Record<string, Mode>> = Object.fromEntries([
  modeEntry(spot),
  modeEntry(perpIsolated),
]);

/** The modes with a spec and no code. Naming one says why it's refused, rather than that it doesn't exist. */
export const SPECCED = [
  "stock", "option", "outcome", "pool",
  "spot::isolated", "spot::cross",
  "perp::cross", "future::isolated", "future::cross", "option::written", "cfd",
  "pool::liquidity", "lend::supply", "lend::borrow", "stake",
] as const;
const SPECCED_SET: ReadonlySet<string> = new Set(SPECCED);

/** What every mode's settings share: how its orders are placed. Each mode adds its own. */
export type TradeSettings = { order_types: readonly OrderType[]; brackets?: boolean | undefined };
export type Trade = Readonly<Record<string, TradeSettings>>;

/** The mode that trades this kind of instrument. A kind has one today: the first with two adds `mode` to `trade`. */
export const modeOf = (kind: string) => Object.values(MODES).find((m) => m.kind === kind);


export class TradeRefused extends Error {}

/** A trade as sent, stored and journaled: one key, a mode's name, holding that mode's JSON. */
export const TradeJson = z.record(z.string(), z.unknown()).refine((t) => Object.keys(t).length === 1, "a trade names exactly one mode");
export type TradeJson = Readonly<Record<string, unknown>>;
/** A trade read through its mode: the only way any code reads one. */
export type ReadTrade = { mode: Mode; ticket: Ticket; json: TradeJson };

/** Checks a trade against its mode, and hands back the mode with it. Throws TradeRefused. */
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

/** The same mode's JSON, from a ticket it made. */
export const asJson = (mode: Mode, ticket: Ticket): TradeJson => ({ [mode.name]: ticket });

/** Why a thread can't declare this under `trade`, or null. */
export function modeProblem(name: string, settings: unknown, kinds: readonly string[]): string | null {
  const mode = MODES[name];
  if (!mode) return SPECCED_SET.has(name) ? `${name} has a spec, but isn't built` : `no such mode: ${name}`;
  if (!kinds.includes(mode.kind)) return `${name} trades ${mode.kind}, so instruments.kinds needs it`;
  const parsed = mode.settings.safeParse(settings);
  return parsed.success ? null : `${name}: ${z.prettifyError(parsed.error)}`;
}

/** Whether any mode this thread declares can place this kind of order. */
export const declaresOrder = (trade: Trade, type: OrderType) => Object.values(trade).some((s) => s.order_types.includes(type));

/** Whether a built mode among these can simulate this kind of order. */
export const simulatesOrder = (trade: Trade, type: OrderType) => Object.keys(trade).some((name) => MODES[name]?.simulates.includes(type));
