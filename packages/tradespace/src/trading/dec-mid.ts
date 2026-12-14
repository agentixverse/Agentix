/**
 * Exact midpoint of two decimal strings using scaled BigInt arithmetic.
 */
export function decMid(a: string, b: string): string | null {
  const parse = (t: string): [bigint, number] | null => {
    const parts = t.trim().split(".");
    if (parts.length > 2 || !/^[0-9]+$/.test(parts[0] ?? "") || (parts[1] !== undefined && !/^[0-9]*$/.test(parts[1]))) return null;
    const frac = parts[1] ?? "";
    return [BigInt(parts[0] + frac), frac.length];
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  const scale = Math.max(x[1], y[1]);
  const sum = x[0] * 10n ** BigInt(scale - x[1]) + y[0] * 10n ** BigInt(scale - y[1]);
  const q = sum * 5n;
  const text = q.toString();
  const padded = text.padStart(scale + 2, "0");
  const whole = padded.slice(0, padded.length - scale - 1);
  const frac = padded.slice(padded.length - scale - 1).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
