// Event-driven waiters for Tier 2 and Tier 3 tests (testing rule 3).
// - Tier 3 journal entries: `openSectorStream` (SSE `GET /sectors/:id/stream` through `: connected`,
//   with `/journal?after=<seq>` catch-up and `AbortController` cleanup in `close()`).
// - Tier 2 journal/room events: `waitForRoom` / `waitForJournalRoom` (via `rooms.watch` / `joinJournal`,
//   never overwriting `onAppended` when `relayJournal` owns `journal.ts:66`).
// - Non-journaled row transitions (orb `connected`, studio test `done`/`failed`/`cancelled`): `waitUntil`.
import type { Database } from "bun:sqlite";
import type { Rooms } from "../../src/infrastructure/rooms";
import { joinJournal, readJournal } from "../../src/trading/journal";

export type JournalEvent = {
  id: number;
  seq: number;
  sector_id: number;
  mission_id: number | null;
  deployment_id?: number | null;
  type: string;
  at: number;
  content: any;
  [k: string]: any;
};

export type SectorStream = {
  /** Resolves with the first journal entry matching `pred` (checks buffered + already-committed entries). */
  waitFor: (pred: (e: JournalEvent) => boolean, timeoutMs?: number, label?: string) => Promise<JournalEvent>;
  /** All entries seen so far, in `seq` order. */
  entries: () => JournalEvent[];
  /** Aborts the SSE connection cleanly; always call in `finally` before stopping the host. */
  close: () => void;
};

/**
 * Opens a race-free SSE stream on `GET /sectors/:sectorId/stream`.
 * Reads through `: connected` before resolving so any action issued afterward is guaranteed to be seen.
 */
export async function openSectorStream(
  baseUrl: string,
  token: string,
  sectorId: number,
  opts: { snapshotExisting?: boolean } = {}
): Promise<SectorStream> {
  const controller = new AbortController();
  const seen = new Map<number, JournalEvent>();
  const waiters: { pred: (e: JournalEvent) => boolean; resolve: (e: JournalEvent) => void }[] = [];

  const push = (e: JournalEvent) => {
    if (seen.has(e.seq)) return;
    seen.set(e.seq, e);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.pred(e)) {
        const w = waiters.splice(i, 1)[0]!;
        w.resolve(e);
      }
    }
  };

  if (opts.snapshotExisting !== false) {
    const res = await fetch(`${baseUrl}/sectors/${sectorId}/journal`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const list = (await res.json()) as JournalEvent[];
      for (const e of list) push(e);
    }
  }

  const res = await fetch(`${baseUrl}/sectors/${sectorId}/stream`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  if (!res.ok || !res.body) {
    controller.abort();
    throw new Error(`SSE stream failed for sector ${sectorId}: ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let connectedResolve!: () => void;
  const connected = new Promise<void>((r) => (connectedResolve = r));
  let isConnected = false;

  const parseFrames = () => {
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (frame.startsWith(": connected")) {
        if (!isConnected) {
          isConnected = true;
          connectedResolve();
        }
        continue;
      }
      const dataLines = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim());
      if (dataLines.length) {
        try {
          push(JSON.parse(dataLines.join("\n")) as JournalEvent);
        } catch {}
      }
    }
  };

  // Background reader loop; exits cleanly on abort/close.
  void (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        parseFrames();
      }
    } catch {
      // Expected on AbortController.abort() or forced host shutdown.
    } finally {
      if (!isConnected) {
        isConnected = true;
        connectedResolve();
      }
    }
  })();

  await connected;

  return {
    entries: () => [...seen.values()].sort((a, b) => a.seq - b.seq),
    waitFor: (pred, timeoutMs = 10_000, label = "journal event") => {
      for (const e of seen.values()) {
        if (pred(e)) return Promise.resolve(e);
      }
      return new Promise<JournalEvent>((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.findIndex((w) => w.resolve === onMatch);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`timed out waiting for ${label} (sector ${sectorId}, saw ${seen.size} entries)`));
        }, timeoutMs);
        const onMatch = (e: JournalEvent) => {
          clearTimeout(timer);
          resolve(e);
        };
        waiters.push({ pred, resolve: onMatch });
      });
    },
    close: () => {
      controller.abort();
      reader.cancel().catch(() => {});
    },
  };
}

/**
 * Tier 2 event waiter: subscribes via `joinJournal` + `rooms.watch` (never overwrites `onAppended`).
 */
export function waitForJournalRoom(
  rooms: Rooms,
  db: Database,
  sectorId: number,
  pred: (e: JournalEvent) => boolean,
  timeoutMs = 5_000,
  label = "journal entry"
): Promise<JournalEvent> {
  const existing = readJournal(db, sectorId, 0, 1000) as unknown as JournalEvent[];
  const hit = existing.find(pred);
  if (hit) return Promise.resolve(hit);

  return new Promise<JournalEvent>((resolve, reject) => {
    const offs: (() => void)[] = [];
    const cleanup = () => {
      clearTimeout(timer);
      for (const off of offs.splice(0)) off();
    };
    const check = () => {
      const list = readJournal(db, sectorId, 0, 1000) as unknown as JournalEvent[];
      const match = list.find(pred);
      if (match) {
        cleanup();
        resolve(match);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${label} in sector ${sectorId}`));
    }, timeoutMs);

    offs.push(joinJournal(rooms, { sector: sectorId }, `journal.${sectorId}`, { name: `wait:${sectorId}:${Date.now()}` }, check));
    offs.push(
      rooms.watch("journal.{sector}.{mission}", { name: `wait-m:${sectorId}:${Date.now()}` }, (m) => {
        if (m.room.startsWith(`journal.${sectorId}.`)) check();
      })
    );
  });
}

/**
 * Bounded waiter for non-journaled row transitions only (orb `connected`, studio test `done`/`failed`/`cancelled`).
 */
export async function waitUntil(
  check: () => Promise<boolean> | boolean,
  what: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const intervalMs = opts.intervalMs ?? 15;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`never: ${what}`);
}
