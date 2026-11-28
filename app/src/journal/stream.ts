import { getToken } from '../api/token'

export type JournalEntry = {
  id: number;
  sector_id: number;
  mission_id: number | null;
  seq: number;
  type: string;
  at: number;
  visible_at: number;
  by: { kind: string; id?: string };
  cause: string | null;
  content: Record<string, unknown> & {
    realized?: { amount: string; asset: string; decimals: number }[] | null;
    by?: string;
    text?: string;
    kind?: string;
    answer?: string;
  };
};

/**
 * Read one sector's journal as SSE, filtered to one mission. Returns an off
 * function. A gap in seq refetches from the last seq held (journal rule 10) —
 * the refetch covers the event that started it, so nothing is dropped. `sinceSeq`
 * is the newest seq the reader already holds (from the first read); the refetch
 * then only fills what the stream missed, never the seed.
 */
export function streamMissionJournal(
  sectorId: number,
  missionId: number,
  onEntry: (e: JournalEntry) => void,
  options?: { sinceSeq?: number; onError?: () => void }
): () => void {
  let off = false;
  let lastSeq = options?.sinceSeq ?? -1;
  let lastSectorSeq = -1;
  const onError = options?.onError;

  const headers = (): Record<string, string> => {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /** Read the journal from the last seq held, and land what the stream missed. */
  const refill = async () => {
    const after = lastSeq;
    const list = (await fetch(`/missions/${missionId}/journal?after=${after}&limit=500`, { headers: headers() })
      .then((r) => r.json())
      .catch(() => [])) as JournalEntry[] | unknown;
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (off) return;
      if (!e || typeof e.seq !== 'number' || e.seq <= lastSeq) continue;
      if (e.mission_id !== missionId) continue;
      lastSeq = e.seq;
      onEntry(e);
    }
  };

  void (async () => {
    const res = await fetch(`/sectors/${sectorId}/stream`, { headers: headers() });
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
        const m = /(?:^|\n)event: ([^\n]+)\ndata: ([\s\S]+)$/.exec(part);
        if (!m) continue;
        let entry: JournalEntry;
        try {
          entry = JSON.parse(m[2]!) as JournalEntry;
        } catch {
          continue;
        }
        // seq is sector-wide, not per-mission: only detect true stream gaps against lastSectorSeq.
        const sawGap = lastSectorSeq >= 0 && typeof entry.seq === 'number' && entry.seq > lastSectorSeq + 1;
        if (typeof entry.seq === 'number' && entry.seq > lastSectorSeq) {
          lastSectorSeq = entry.seq;
        }
        if (sawGap) {
          await refill();
        }
        if (entry.mission_id !== missionId) continue;
        if (entry.seq <= lastSeq) continue;
        lastSeq = entry.seq;
        onEntry(entry);
      }
    }
    if (!off) onError?.();
  })().catch(() => (off ? undefined : onError?.()));

  return () => {
    off = true;
  };
}
