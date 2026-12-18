// Propstream Arena Server: domain types and exact integer math.
// Virtual USD and prices are bigints at 1e18 ("e18"); CKB is bigint shannons (1 CKB = 1e8 shannons).
// Both cross JSON and SQLite as decimal strings, never as floats.

export const E18 = 10n ** 18n;
export const SHANNONS_PER_CKB = 10n ** 8n;

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** A decimal string to a bigint at `places` decimals. Refuses more decimals than it can hold. */
export function toFixed(text: string, places: number): bigint {
  if (!DECIMAL.test(text)) throw new Error(`${text} isn't a decimal number`);
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = (negative ? text.slice(1) : text).split(".");
  if (fraction.length > places) throw new Error(`${text} has more than ${places} decimals`);
  const value = BigInt(whole + fraction.padEnd(places, "0"));
  return negative ? -value : value;
}

/** A bigint at `places` decimals to its shortest decimal string. */
export function fromFixed(value: bigint, places: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places);
  const fraction = digits.slice(digits.length - places).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export const e18 = (text: string) => toFixed(text, 18);
export const fromE18 = (value: bigint) => fromFixed(value, 18);
export const ckbToShannons = (text: string) => toFixed(text, 8);
export const shannonsToCkb = (value: bigint) => fromFixed(value, 8);

/** a × b, both e18. Rounds toward zero. */
export const mul = (a: bigint, b: bigint) => (a * b) / E18;
/** a ÷ b, both e18. Rounds toward zero. */
export const div = (a: bigint, b: bigint) => (a * E18) / b;
/** a × bps / 10 000. */
export const bps = (a: bigint, points: number) => (a * BigInt(points)) / 10_000n;

export type Side = "long" | "short";
export type Phase = "cool_off" | "active" | "settling" | "settled" | "cancelled" | "voided";

export type RoundConfig = {
  /** CKB each player pays to enter, in shannons. */
  buy_in_shannons: bigint;
  /** Virtual USD each entry starts with, e18. */
  starting_balance: bigint;
  cool_off_ms: number;
  active_ms: number;
  /** An invoice expires this long before cool-off ends, so no payment lands after the cutoff by design. */
  invoice_safety_margin_ms: number;
  min_players: number;
  /** The most the arena's node spends on routing fees for one claim, in shannons (on top of what is owed). */
  max_fee_shannons: bigint;
  min_trades_to_qualify: number;
  fee_bps: number;
  slippage_bps: number;
  /** Funding per interval, e18 (0.0001 = 0.01%). Longs pay it when positive, shorts when negative. */
  funding_rate: bigint;
  funding_interval_ms: number;
  maintenance_rate: bigint;
  max_leverage: number;
  max_stale_ms: number;
  void_outage_ms: number;
  /** The pairs this arena trades, by CoinGecko id (any id CoinGecko prices in USD). */
  pairs: readonly string[];
};

export const DEFAULT_CONFIG: RoundConfig = {
  buy_in_shannons: ckbToShannons("100"),
  starting_balance: e18("10000"),
  cool_off_ms: 5 * 60_000,
  active_ms: 30 * 60_000,
  invoice_safety_margin_ms: 30_000,
  min_players: 2,
  max_fee_shannons: ckbToShannons("1"),
  min_trades_to_qualify: 1,
  fee_bps: 5,
  slippage_bps: 5,
  funding_rate: e18("0.0001"),
  funding_interval_ms: 60 * 60_000,
  maintenance_rate: e18("0.005"),
  max_leverage: 50,
  max_stale_ms: 30_000,
  void_outage_ms: 5 * 60_000,
  pairs: ["solana", "bitcoin", "ethereum"],
};

export type Tick = { pair: string; price: bigint; at: number };

/** A refusal the API returns as `{ status: "rejected", reason }`. */
export class Rejected extends Error {
  constructor(readonly reason: string, message?: string) {
    super(message ?? reason);
  }
}
