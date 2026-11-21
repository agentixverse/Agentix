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
  options?: { onError?: () => void }
): () => void {
  let off = false;
  let lastSeq = -1;
  const cause = `issue:${issueId}`;
  const onError = options?.onError;

  const headers = (): Record<string, string> => {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
  const abort = new AbortController();

  void (async () => {
    const res = await fetch(`/sectors/${sectorId}/stream`, { headers: headers(), signal: abort.signal }).catch(() => null);
    if (!res) {
      if (!off) onError?.();
      return;
    }
    if (!res.body) {
      onError?.();
      return;
    }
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
    if (!off) onError?.();
  })().catch(() => (off ? undefined : onError?.()));

  return () => {
    off = true;
    abort.abort();
  };
}
