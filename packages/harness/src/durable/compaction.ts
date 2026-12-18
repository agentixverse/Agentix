import type { EntryDraft, EntryRecord } from "./types";

interface ParsedAssistantContent {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args?: unknown }>;
}

interface ParsedToolResultContent {
  toolCallId?: string;
  toolName?: string;
  output?: string;
}

/** Rough token estimate (~4 chars per token) for prefix compaction cut selection. */
export function estimateEntryTokens(entry: EntryRecord): number {
  return Math.max(1, Math.ceil(entry.contentJson.length / 4));
}

export function estimateContextTokens(entries: readonly EntryRecord[]): number {
  let total = 0;
  for (const entry of entries) {
    total += estimateEntryTokens(entry);
  }
  return total;
}

function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function extractToolCallIds(entry: EntryRecord): Set<string> {
  const parsed = parseJsonObject(entry.contentJson) as ParsedAssistantContent;
  const ids = new Set<string>();
  if (Array.isArray(parsed.toolCalls)) {
    for (const call of parsed.toolCalls) {
      if (call && typeof call.id === "string") {
        ids.add(call.id);
      }
    }
  }
  return ids;
}

function extractToolResultCallId(entry: EntryRecord): string | undefined {
  const parsed = parseJsonObject(entry.contentJson) as ParsedToolResultContent;
  return typeof parsed.toolCallId === "string" ? parsed.toolCallId : undefined;
}

function isCandidateCut(entries: readonly EntryRecord[], index: number): boolean {
  const entry = entries[index];
  if (!entry) return false;
  if (entry.kind === "assistant") return true;
  if (entry.kind !== "user") return false;

  // Never split a user entry from an outstanding tool-result of the preceding assistant's calls.
  let precedingCalls = new Set<string>();
  for (let before = index - 1; before >= 0; before--) {
    const prev = entries[before];
    if (prev && prev.kind === "assistant") {
      precedingCalls = extractToolCallIds(prev);
      break;
    }
  }
  if (precedingCalls.size === 0) return true;

  for (let after = index + 1; after < entries.length; after++) {
    const next = entries[after];
    if (!next) continue;
    if (next.kind === "assistant") return true;
    if (next.kind === "tool-result") {
      const callId = extractToolResultCallId(next);
      if (callId !== undefined && precedingCalls.has(callId)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Select the index in `entries` of the first entry to keep after compaction, or `undefined`
 * if nothing can be compacted.
 *
 * Guarantees:
 * - Never starts on a `tool-result` entry.
 * - Never splits an assistant's tool calls from their corresponding `tool-result` entries.
 * - Never cuts at a `user` entry if a `tool-result` for the preceding assistant still follows it.
 */
export function selectCut(
  entries: readonly EntryRecord[],
  keepRecentTokens: number,
  headEntryId?: number | null,
): number | undefined {
  if (entries.length === 0) return undefined;
  const start = headEntryId !== undefined && headEntryId !== null ? 1 : 0;
  const candidates: number[] = [];
  for (let index = start; index < entries.length; index++) {
    if (isCandidateCut(entries, index)) {
      candidates.push(index);
    }
  }

  let kept = 0;
  let cut: number | undefined;
  for (let index = entries.length - 1; index >= start; index--) {
    const entry = entries[index];
    if (entry) kept += estimateEntryTokens(entry);
    if (kept < keepRecentTokens) continue;
    cut = candidates.find((candidate) => candidate >= index) ?? candidates.at(-1);
    break;
  }

  if (cut === undefined) return undefined;
  // Require at least one entry before `cut` to actually compact.
  return cut > start ? cut : undefined;
}

/**
 * Reject stale head markers: a proposed compaction head targeting an entry older than
 * the conversation's current head would resurrect already-compacted history.
 */
export function isStaleHead(
  currentHeadEntryId: number | null | undefined,
  proposedHeadEntryId: number,
): boolean {
  return currentHeadEntryId !== null && currentHeadEntryId !== undefined && proposedHeadEntryId < currentHeadEntryId;
}

export function createSummaryEntry(
  conversationId: string,
  firstKeptEntryId: number,
  summaryText: string,
  now: number,
  meta?: Record<string, unknown>,
): EntryDraft {
  return {
    conversationId,
    kind: "compaction",
    role: "user",
    contentJson: JSON.stringify({
      text: `[Conversation summary]\n${summaryText}`,
      ...(meta ? { meta } : {}),
    }),
    headEntryId: firstKeptEntryId,
    createdAt: now,
  };
}

/**
 * Find the newest `compaction` or `reset` head marker entry in `entries`, if any.
 */
export function findLatestHeadMarker(entries: readonly EntryRecord[]): EntryRecord | undefined {
  let latest: EntryRecord | undefined;
  for (const entry of entries) {
    if (entry.kind === "compaction" || entry.kind === "reset") {
      if (latest === undefined || entry.id > latest.id) {
        latest = entry;
      }
    }
  }
  return latest;
}

/**
 * Derive the active context entries in model order, matching pi-durable's `deriveContext` / `selectActive`:
 * - Find the newest `kind === "compaction"` or `kind === "reset"` entry `H` (if any).
 * - Effective kept floor is `H?.headEntryId ?? headEntryId ?? 0`.
 * - Return `[...(H ? [H] : []), ...entries.filter(...)]`, excluding older compaction/reset entries
 *   and excluding `system` entries with `id <= H.id` so `planSystemEntry` emits a fresh baseline
 *   immediately after compaction.
 */
export function deriveActiveContext(
  entries: readonly EntryRecord[],
  headEntryId?: number | null,
): EntryRecord[] {
  const head = findLatestHeadMarker(entries);
  const floor = head?.headEntryId ?? headEntryId ?? 0;
  const kept = entries.filter((entry) => {
    if (entry.id < floor) return false;
    if (entry.kind === "compaction" || entry.kind === "reset") return false;
    if (head !== undefined && entry.kind === "system" && entry.id <= head.id) return false;
    return true;
  });
  return head !== undefined ? [head, ...kept] : kept;
}
