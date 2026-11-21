/**
 * Money, formatted so a real number never renders as zero.
 *
 * ── THE BUG THIS EXISTS TO PREVENT ────────────────────────────────────────
 * The project's FIRST genuinely earned P&L figure — a closed round trip,
 * −0.000284 USDC realized — rendered on the dashboard as:
 *
 *     -$0.00
 *
 * `Intl.NumberFormat` with `maximumFractionDigits: 2` rounds anything under a
 * cent to zero, and then prints the sign of the original. So the number was
 * simultaneously destroyed and decorated with a minus: indistinguishable from
 * "nothing happened", except for a stray negative on a zero.
 *
 * That is the same negative-zero artifact the vs-inflation card had in R8
 * ("-0.0% behind inflation"), and the opposite resolution applies. There, the
 * value could not support the verdict, so the verdict was widened to "level".
 * Here the value is REAL and the FORMAT is throwing it away — so the format
 * gives way, not the number.
 *
 * Rule: below the normal display precision, show enough digits to be non-zero.
 * A dust P&L reads as dust rather than as nothing, and it still reads as
 * roughly zero to anyone scanning.
 */
export function formatCurrency(value: number, currency = "USD"): string {
  const format = (digits: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: Math.min(digits, 2),
      maximumFractionDigits: digits,
    }).format(value);

  if (value === 0) return format(2);

  /*
    Widen precision until the value survives rounding.

    The first version of this tested the PRINTED STRING against `/^-?\$0…/` —
    which is dollar-specific, so the moment the currency preference shipped and
    someone picked EUR, `-€0.0003` printed as `-€0.00` again. The `-$0.00` bug
    reintroduced by its own fix, in a different symbol, one round later.

    Testing the NUMBER instead is symbol-agnostic by construction: a value
    survives `digits` decimals when it is at least half of the last place.
    Capped at six — past that the figure is noise, and the cap is itself
    information.
  */
  for (const digits of [2, 4, 6]) {
    if (Math.abs(value) >= 0.5 / 10 ** digits) return format(digits);
  }
  // Smaller than we will print: say so rather than print a signed zero.
  return `≈ ${format(0).replace(/[\d.,]+/, "0")}`;
}
