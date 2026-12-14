/**
 * Exact decimal string arithmetic (zero float rounding).
 * Spec: docs/reference/threads/capabilities/market-data.mdx
 */
export const DECIMAL_RE = /^\d+(\.\d+)?$/;

export const places = (d: string): number => (d.split(".")[1] ?? "").length;

export const scaled = (d: string, to: number): bigint => {
  const [whole, fraction = ""] = d.split(".");
  return BigInt(whole + fraction.padEnd(to, "0"));
};

/** Multiplies a whole-unit integer amount by a decimal string, preserving every digit. */
export function times(amount: bigint, decimals: number, by: string): { amount: bigint; decimals: number } {
  const p = places(by);
  return { amount: amount * scaled(by, p), decimals: decimals + p };
}

/** Converts a number or string (including scientific notation) into a plain decimal string. */
export function decimalText(v: number | string): string {
  const t = typeof v === "string" ? v : String(v);
  if (!/[eE]/.test(t)) return t;
  const [mant, exp] = t.split(/[eE]/) as [string, string];
  const e = Number(exp);
  const neg = mant.startsWith("-");
  const m = neg ? mant.slice(1) : mant;
  const parts = m.split(".");
  const whole = parts[0] as string;
  const frac = parts[1] ?? "";
  const digits = whole + frac;
  const point = whole.length + e;
  if (point <= 0) return (neg ? "-" : "") + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return (neg ? "-" : "") + digits + "0".repeat(point - digits.length);
  return (neg ? "-" : "") + digits.slice(0, point) + "." + digits.slice(point);
}
