/**
 * Display formatting, driven by the user's saved preferences.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 * R12 deleted the currency/language/timezone controls because they persisted
 * correctly and NOTHING read them — "a saved preference that changes nothing
 * looks exactly like a working one". The operator ruled them back in on the
 * basis that the right fix is to build the consumer. This is that consumer,
 * and currency goes first because it is the one whose formatter now exists
 * (`formatCurrency`, R17).
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ──────────────────────────────────────
 * It does not convert. Reading `currency: "EUR"` renders amounts with a euro
 * symbol; it does NOT multiply by an exchange rate, because no rate source
 * exists. A converted-looking number without a rate would be the most
 * expensive lie this codebase could tell — worse than `-$0.00`, which merely
 * hid a value. So this is a DISPLAY currency in the literal sense, and the
 * Settings copy says so.
 *
 * Language, timezone, date and number format have no consumer yet and are
 * still covered by the saved-not-applied banner. When each gets one, it comes
 * out of the banner individually — a banner that overstates in either
 * direction is the same bug it exists to prevent.
 */

import { useProfile } from "@/api/hooks/use-profile";
import { formatCurrency } from "@/utils/currency";

/** The currencies the Settings picker offers. */
const SUPPORTED = ["USD", "EUR", "GBP", "JPY", "CAD"] as const;
export type SupportedCurrency = (typeof SUPPORTED)[number];

const isSupported = (value: unknown): value is SupportedCurrency =>
  typeof value === "string" && (SUPPORTED as readonly string[]).includes(value);

export function useFormat() {
  const profile = useProfile();

  /*
    Falls back to USD while loading or on failure rather than blocking. A
    dashboard that renders nothing because a PREFERENCE could not be read
    would be a worse failure than a dashboard rendering in the default
    currency — and the profile's own error state is already surfaced on the
    Settings page, which is where it can be acted on.
  */
  const preferred =
    profile.status === "ready" && isSupported(profile.data.settings?.currency)
      ? profile.data.settings.currency
      : "USD";

  return {
    currency: (value: number) => formatCurrency(value, preferred),
    /** For axis ticks, where space is scarce and precision is not the point. */
    currencyCompact: (value: number) =>
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: preferred,
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value),
    currencyCode: preferred,
  };
}
