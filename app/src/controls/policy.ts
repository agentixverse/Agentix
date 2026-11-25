// The policy screen's functions (9.3 C2): the field lists per layer, the
// offline line, and the PUT body. Mirror of the host's SectorPolicy /
// OrbPolicy (host-old/src/trading/door.ts:24-47) — the app can't import them,
// so the keys live here, mirrored; the tests below pin both layers' fields.
export type Layer = "tradespace" | "sector" | "orb";

export type PolicyThreshold = {
  id: string;
  code: string;
  effect: "reduce" | "flatten";
};

export type PolicyField = {
  key: string;
  label: string;
  kind: "usd" | "count" | "modes";
  /** Every field is door-checked while Agentix runs (policy.mdx rule 1). */
  mark: string;
};

const ONLY_RUNNING = "(only while Agentix runs)";

// Sector layer (door.ts:33-48): the USD caps and counts. `thresholds` is not
// a field — its CEL code is carried through untouched by buildPolicyBody.
export const POLICY_FIELDS: Record<Layer, PolicyField[]> = {
  tradespace: [
    { key: "max_at_risk_usd", label: "Max at risk (USD)", kind: "usd", mark: ONLY_RUNNING },
  ],
  sector: [
    { key: "max_open_missions", label: "Max open missions", kind: "count", mark: ONLY_RUNNING },
    { key: "max_trades_per_run", label: "Max trades per run", kind: "count", mark: ONLY_RUNNING },
    { key: "max_trades_per_day", label: "Max trades per day", kind: "count", mark: ONLY_RUNNING },
    { key: "max_out_per_day", label: "Max out per day (USD)", kind: "usd", mark: ONLY_RUNNING },
    { key: "reserve_floor_usd", label: "Reserve floor (USD)", kind: "usd", mark: ONLY_RUNNING },
    { key: "modes", label: "Modes", kind: "modes", mark: ONLY_RUNNING },
    { key: "auto_approve_usd", label: "Auto-approve (USD)", kind: "usd", mark: ONLY_RUNNING },
    { key: "dust_usd", label: "Dust (USD)", kind: "usd", mark: ONLY_RUNNING },
  ],
  orb: [
    { key: "max_per_trade", label: "Max per trade (USD)", kind: "usd", mark: ONLY_RUNNING },
    { key: "max_position", label: "Max position (USD)", kind: "usd", mark: ONLY_RUNNING },
    { key: "max_trades_per_day", label: "Max trades per day", kind: "count", mark: ONLY_RUNNING },
    { key: "max_out_per_day", label: "Max out per day (USD)", kind: "usd", mark: ONLY_RUNNING },
  ],
};

// The offline line (plan Q7), in the rule's words (spot/overview.mdx:68
// rule 5: "A resting order is held by the venue, not by Agentix. It fires
// while Agentix is off, and its action is `resting` until it fills or is
// cancelled.").
export const OFFLINE_SENTENCE =
  "Limits are checked while Agentix runs. A stop resting at the venue holds while Agentix is off.";

export const USD_DECIMALS = 8;

/** Convert 1e-8 atomic USD string (e.g. "50000000000") to human dollars ("500", "500.25"). */
export function atomicToDollars(atomic: string): string {
  const s = atomic.trim();
  if (!/^-?\d+$/.test(s)) return s;
  const neg = s.startsWith("-");
  const digits = neg ? s.slice(1) : s;
  const padded = digits.padStart(USD_DECIMALS + 1, "0");
  const whole = padded.slice(0, padded.length - USD_DECIMALS).replace(/^0+(?=\d)/, "") || "0";
  const frac = padded.slice(padded.length - USD_DECIMALS).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Convert human dollar input (e.g. "500", "$500.25", "1,000") to 1e-8 atomic USD string. */
export function dollarsToAtomic(dollars: string): string {
  const cleaned = dollars.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return cleaned;
  const neg = cleaned.startsWith("-");
  const unsigned = neg ? cleaned.slice(1) : cleaned;
  const [whole = "0", frac = ""] = unsigned.split(".");
  const paddedFrac = (frac + "0".repeat(USD_DECIMALS)).slice(0, USD_DECIMALS);
  const combined = `${whole.replace(/^0+(?=\d)/, "") || "0"}${paddedFrac}`.replace(/^0+(?=\d)/, "") || "0";
  return `${neg && combined !== "0" ? "-" : ""}${combined}`;
}

/**
 * The value a field's input shows: the loaded policy's number as text, a USD
 * limit's amount in human dollars, a modes list comma-joined, missing as "".
 */
export function fieldText(policy: Record<string, unknown>, key: string): string {
  const value = policy[key];
  if (value === undefined || value === null) return "";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.join(",");
  if (typeof value === "object") {
    const obj = value as { asset?: unknown; amount?: unknown };
    const amt = obj.amount;
    if (amt === undefined || amt === null) return "";
    if (obj.asset === "fiat:usd") return atomicToDollars(String(amt));
    return String(amt);
  }
  return String(value);
}

/**
 * The PUT body: the loaded policy plus the edit, never a partial object
 * (plan §5). A cleared field drops out — the host refuses an empty amount
 * (`Limit.amount` is a 1e-8 atomic USD string), so clearing means removing the key.
 * Counts go back as numbers and USD limits convert human dollars to 1e-8 atomic
 * Limit objects (door.ts:23-46); carried keys (thresholds, assets) pass through untouched.
 */
export function buildPolicyBody(
  loaded: Record<string, unknown>,
  edits: Record<string, string>,
  fields: PolicyField[],
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...(loaded as Record<string, unknown>) };
  for (const [key, raw] of Object.entries(edits)) {
    const value = raw.trim();
    if (value === "") {
      delete body[key];
      continue;
    }
    const field = fields.find((f) => f.key === key);
    if (field?.kind === "usd") body[key] = { asset: "fiat:usd", amount: dollarsToAtomic(value) };
    else if (field?.kind === "count") body[key] = Number(value);
    else if (field?.kind === "modes") body[key] = value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
    else body[key] = value;
  }
  return body;
}

/** Reads the thresholds list from a loaded policy object. */
export function policyThresholds(policy: Record<string, unknown>): PolicyThreshold[] {
  const raw = policy.thresholds;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
    .map((t) => ({
      id: String(t.id ?? ""),
      code: String(t.code ?? ""),
      effect: t.effect === "flatten" ? "flatten" : "reduce",
    }));
}

/** Builds the PUT /tradespace/policy body from max_at_risk_usd + thresholds. */
export function buildTradespacePolicyBody(
  loaded: Record<string, unknown>,
  maxAtRiskUsd: string,
  thresholds: PolicyThreshold[],
): Record<string, unknown> {
  const body = buildPolicyBody(loaded, { max_at_risk_usd: maxAtRiskUsd }, POLICY_FIELDS.tradespace);
  const cleaned = thresholds
    .map((t) => ({ id: t.id.trim(), code: t.code.trim(), effect: t.effect }))
    .filter((t) => t.id.length > 0 || t.code.length > 0);
  if (cleaned.length > 0) body.thresholds = cleaned;
  else delete body.thresholds;
  return body;
}
