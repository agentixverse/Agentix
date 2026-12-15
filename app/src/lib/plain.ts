// Plain-language helpers: turn strategy files, fields and journal rows into words a newcomer reads.
import type { AgentixStrategyFile, EditableField, JournalEntry, SignalNodeData, VisualGraph } from "../types";

const HOUR_MS = 3_600_000;

export function strategyTitle(strategy: Pick<AgentixStrategyFile, "name"> | null | undefined): string {
  if (!strategy) return "New strategy";
  return strategy.name
    .split("-")
    .filter(Boolean)
    .map((w) => (w.length <= 3 && /^[a-z]+$/.test(w) && !["dip", "the", "and"].includes(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
}

export function signalOf(graph: VisualGraph | null | undefined): SignalNodeData | undefined {
  return graph?.nodes.find((n) => n.kind === "signal")?.data as SignalNodeData | undefined;
}

export function baseSymbolOf(graph: VisualGraph | null | undefined): string {
  const label = signalOf(graph)?.pairLabel;
  return label?.includes("/") ? label.split("/")[0]!.trim() || "the asset" : "the asset";
}

/** Fields stored in milliseconds are shown in hours; fractional percentages (max <= 1) are shown in whole %. */
export function displayField(field: EditableField): { value: number | string; unit: string; step: number; min?: number; max?: number } {
  if (field.unit === "ms" && typeof field.value === "number") {
    return {
      value: Math.round((field.value / HOUR_MS) * 10) / 10,
      unit: "h",
      step: 1,
      min: field.min !== undefined ? Math.max(1, Math.round(field.min / HOUR_MS)) : 1,
      max: field.max !== undefined ? Math.round(field.max / HOUR_MS) : undefined,
    };
  }
  if (field.unit === "%" && typeof field.value === "number" && field.max !== undefined && field.max <= 1) {
    return {
      value: Math.round(field.value * 10_000) / 100,
      unit: "%",
      step: 0.5,
      min: field.min !== undefined ? Math.round(field.min * 10_000) / 100 : 0.5,
      max: Math.round(field.max * 10_000) / 100,
    };
  }
  return { value: field.value, unit: unitLabel(field.unit), step: field.step ?? 1, min: field.min, max: field.max };
}

export function toStoredValue(field: EditableField, shown: number): number {
  if (field.unit === "ms") return Math.round(shown * HOUR_MS);
  if (field.unit === "%" && field.max !== undefined && field.max <= 1) return Math.round(shown * 100) / 10_000;
  return field.type === "integer" ? Math.round(shown) : shown;
}

function unitLabel(unit?: string): string {
  if (!unit) return "";
  if (unit === "USD") return "$";
  if (unit === "bars") return "candles";
  return unit;
}

export function formatFieldValue(field: EditableField): string {
  const d = displayField(field);
  if (d.unit === "$") return `$${Number(d.value).toLocaleString("en-US")}`;
  if (d.unit === "%") return `${d.value}%`;
  if (d.unit === "h") return `${d.value}h`;
  return d.unit ? `${d.value} ${d.unit}` : String(d.value);
}

/** Friendly words for the labels the strategy compiler emits. */
export function fieldLabel(field: EditableField): string {
  const map: Record<string, string> = {
    order_usd: "Amount",
    stop_loss_pct: "Stop-loss",
    take_profit_pct: "Take profit",
    max_hold_ms: "Sell after",
  };
  return map[field.inputKey] ?? field.label;
}

export function intervalWords(interval?: string): string {
  switch (interval) {
    case "1m":
      return "1-minute candles";
    case "5m":
      return "5-minute candles";
    case "15m":
      return "15-minute candles";
    case "1h":
      return "hourly candles";
    case "4h":
      return "4-hour candles";
    case "1d":
      return "daily candles";
    default:
      return interval ? `${interval} candles` : "candles";
  }
}

const spaced = (id: string) => id.replace(/[_.-]+/g, " ").trim();

/** The journal in plain words. Unknown entries keep the host's own summary. */
const dollars = (units: string) => `$${(Number(units) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** A door refusal in plain words: USD amounts arrive as whole units of 1e-8 USD and read back as dollars. */
// Entries written before 2026-12-15 carry raw 1e-8 units; the engine now writes dollars itself, so this only reads old ones.
export function plainReason(reason: string): string {
  return reason
    .replace(/(\d+) fiat:usd/g, (_, n: string) => dollars(n))
    .replace(/\b(limit of|floor of|costs) (\d+)(?! (open missions|trades))/g, (_, w: string, n: string) => `${w} ${dollars(n)}`)
    .replace(/, priced 1% above$/, "");
}

export function journalSentence(entry: JournalEntry): string {
  const d = (entry.detail ?? {}) as Record<string, unknown>;
  if (entry.type === "blocked") return `Order refused: ${plainReason(String(d.reason ?? "a guardrail said no"))}`;
  if (entry.type === "policy.changed") return `${(d.scope as { kind?: string } | undefined)?.kind === "orb" ? "Orb" : "Sector"} limits changed`;
  if (entry.type === "block.moved" && typeof d.to === "string") {
    const block = typeof d.block === "string" ? d.block : String(d.id ?? "");
    const what = block === "root" ? "The strategy" : `Step “${spaced(block)}”`;
    if (d.to === "listening") return `${what} is watching prices`;
    return `${what}: ${spaced(String(d.from ?? "?"))} → ${spaced(d.to)}`;
  }
  if (entry.type === "chat" && entry.by === "Offline summary" && typeof d.text === "string") return d.text;
  if (entry.type === "chat" && typeof d.text === "string") return `${entry.isDirections ? "Strategy instructions" : entry.by_kind === "user" ? "You" : entry.by ?? "Agent"}: ${d.text}`;
  if (entry.type === "reconcile.baseline") return "Orb balances checked";
  if (entry.summary) return entry.summary;
  const words = entry.type.replace(/[._]/g, " ");
  return words[0]!.toUpperCase() + words.slice(1);
}

export function symbolOf(asset: string | undefined): string {
  if (!asset) return "";
  return (asset.split(":").pop() ?? asset).toUpperCase();
}

export function checkEveryWords(explore: AgentixStrategyFile["explore"]): string {
  if (!explore) return "When prices change";
  if (explore === "once") return "Once";
  const every = explore.every;
  const m = /^(\d+)([smhd])$/.exec(every);
  if (!m) return `Every ${every}`;
  const n = Number(m[1]);
  const unit = { s: "second", m: "minute", h: "hour", d: "day" }[m[2] as "s" | "m" | "h" | "d"];
  return n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
}

/**
 * A strategy check refusal in plain words. File-shape problems (code `file.schema`) arrive as raw schema text
 * ("length must be >=1", "'' does not match pattern …"); this names the field instead. Anything else keeps the
 * host's own reason.
 */
export function plainProblem(r: { pointer?: string; code?: string; reason: string }): string {
  const parts = (r.pointer ?? "").split("/").filter(Boolean);
  const last = parts.at(-1) ?? "";
  const parent = parts.at(-2) ?? "";
  const field =
    parent === "values" ? `the formula for ${last}` : ({ directions: "the description", if: "the condition", tool: "the tool", on: "what to watch", as: "the reply's name", title: "the name" } as Record<string, string>)[last] ?? last;
  if (r.code !== "file.schema") return r.reason;
  if (/length must be >=\s*1/.test(r.reason)) return `${field} is empty`;
  if (/minimum 1 items/.test(r.reason)) return last === "then" ? "needs at least one step under Then" : "needs at least one step inside";
  if (/does not match pattern/.test(r.reason)) {
    if (last === "tool") return "the tool is empty or misnamed; it looks like main.trade";
    if (last === "on") return "what to watch must be a room name, like bars";
    if (last === "id") return "its id must start with a letter and use only a-z, 0-9, _ or -";
    return `${field} isn't in the right form`;
  }
  return r.reason;
}
