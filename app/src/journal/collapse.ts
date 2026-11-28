import type { JournalEntry } from "@/api/types";

export type CollapsedJournalItem =
  | { kind: "single"; entry: JournalEntry }
  | { kind: "refusal-group"; id: string; entryType: string; reason: string; entries: JournalEntry[] };

const COLLAPSIBLE_TYPES = new Set([
  "refused",
  "order.refused",
  "block.failed",
  "action.refused",
  "trade.refused",
]);

function extractReason(entry: JournalEntry): string {
  const c = (entry.content ?? {}) as unknown as Record<string, unknown>;
  const raw = c.reason ?? c.error ?? c.why ?? c.message ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Collapse consecutive identical refusal/failure journal entries (e.g. `order.refused`
 * or `block.failed` with the same reason) into a single grouped item without hiding or
 * mutating the underlying journal.
 */
export function collapseConsecutiveRefusals(entries: JournalEntry[]): CollapsedJournalItem[] {
  const out: CollapsedJournalItem[] = [];
  let i = 0;
  while (i < entries.length) {
    const cur = entries[i]!;
    if (!COLLAPSIBLE_TYPES.has(cur.type)) {
      out.push({ kind: "single", entry: cur });
      i++;
      continue;
    }
    const reason = extractReason(cur);
    let j = i + 1;
    while (j < entries.length) {
      const next = entries[j]!;
      if (next.type !== cur.type || extractReason(next) !== reason) break;
      j++;
    }
    const count = j - i;
    if (count >= 2) {
      out.push({
        kind: "refusal-group",
        id: `group-${cur.id}-${entries[j - 1]!.id}`,
        entryType: cur.type,
        reason,
        entries: entries.slice(i, j),
      });
    } else {
      out.push({ kind: "single", entry: cur });
    }
    i = j;
  }
  return out;
}
