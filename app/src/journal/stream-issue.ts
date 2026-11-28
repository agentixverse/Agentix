import { getToken } from '../api/token'
import type { JournalEntry } from './stream'

export type { JournalEntry };

/**
 * Listen to a sector's journal room (GET /sectors/:id/stream), keeping only
 * the entries with the given `cause` (e.g. `issue:3`). The issue's view has
 * the history; the room appends what arrives after — the same live tail the
 * mission screen reads from the same truck, filtered by cause instead of by
 * mission. Gaps fall back to the view's own poll, which is the seed here.
 */
export function streamIssueJournal(
  sectorId: number,
  issueId: number,
  onEntry: (e: JournalEntry) => void,
  options?: { onError?: () => void; onReconnect?: () => void }
): () => void {
  if (!Number.isFinite(sectorId) || sectorId <= 0 || !Number.isFinite(issueId) || issueId <= 0) {
    return () => {};
  }
  let off = false;
  let lastSeq = -1;
  let attempt = 0;
  let hasConnectedOnce = false;
  let currentAbort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cause = `issue:${issueId}`;
  const onError = options?.onError;
  const onReconnect = options?.onReconnect;

  const headers = (): Record<string, string> => {
    const token = getToken();
    const h: Record<string, string> = {};
    if (token) h.Authorization = `Bearer ${token}`;
    if (lastSeq >= 0) h["Last-Event-ID"] = String(lastSeq);
    return h;
  };

  const scheduleReconnect = () => {
    if (off) return;
    onError?.();
    const delayMs = Math.min(15_000, 1_000 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      if (!off) void connect();
    }, delayMs);
  };

  const connect = async () => {
    if (off) return;
    const abort = new AbortController();
    currentAbort = abort;
    const res = await fetch(`/sectors/${sectorId}/stream`, { headers: headers(), signal: abort.signal }).catch(() => null);
    if (off) return;
    if (!res || !res.ok || !res.body) {
      scheduleReconnect();
      return;
    }
    attempt = 0;
    if (hasConnectedOnce) {
      onReconnect?.();
    }
    hasConnectedOnce = true;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined as Uint8Array | undefined }));
      if (done) break;
      if (off) return;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop() ?? '';
      for (const part of parts) {
        const m = /^event: (.+)\ndata: ([\s\S]+)$/m.exec(part);
        if (!m) continue;
        let entry: JournalEntry;
        try {
          entry = JSON.parse(m[2]!) as JournalEntry;
        } catch {
          continue;
        }
        if (entry.cause !== cause) continue;
        if (entry.seq <= lastSeq) continue;
        lastSeq = entry.seq;
        onEntry(entry);
      }
    }
    if (!off) scheduleReconnect();
  };

  void connect();

  return () => {
    off = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    currentAbort?.abort();
    currentAbort = null;
  };
}
