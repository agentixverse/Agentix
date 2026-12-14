import { z } from "zod";
import { stopIfBroken } from "./broken";
import { clockMs } from "./clock";

// Rooms (docs/reference/threads/rooms/overview.mdx): a named place a thread publishes its newest message in.
// A message is a list, newest first, in a fixed envelope, and a new one replaces the last whole.

export const ThreadErrorBodySchema = z.object({
  kind: z.enum(["rate_limited", "unauthorized", "venue_down", "refused"]),
  message: z.string(),
  retry_after_ms: z.number().int().positive().optional(),
});

export const ThreadErrorSchema = z.object({
  error: ThreadErrorBodySchema,
});

export type RoomError = z.infer<typeof ThreadErrorSchema>;

export type RoomMessage =
  | { room: string; source: string; sent: number; time: number; visible_at?: number; body: unknown[] }
  | { room: string; source: string; sent: number; error: RoomError["error"] };

/** A room as its publisher declared it. `{x}` in the pattern is one word. */
export type Declared = {
  thread: string;
  pattern: string;
  check: (body: unknown) => string | null;
  history?: string;
};

export type Publisher = { thread: string; instanceId?: number | null; orb?: number; source: string };
export type Who = { orb: number } | "host";

export type RoomBar = { time: number; open: number; high: number; low: number; close: number; volume: number };

const RoomBarShape = z.object({
  time: z.number(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number(),
});

/** New bars in time order from a newest-first room list. */
export function unseenRoomBars(body: readonly unknown[], after: number): RoomBar[] {
  const out: RoomBar[] = [];
  for (const item of body) {
    const parsed = RoomBarShape.safeParse(item);
    if (parsed.success && parsed.data.time > after) out.push(parsed.data);
  }
  return out.reverse();
}

export class RoomRefused extends Error {}

/** The parts of a name its pattern fills in, or null when they don't match. Words read left to right. */
export function roomMatch(pattern: string, name: string): Record<string, string> | null {
  const p = pattern.split(".");
  const n = name.split(".");
  if (p.length !== n.length) return null;
  const parts: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const hole = /^\{([a-z_]+)\}$/.exec(p[i]!);
    if (hole) {
      if (!n[i]) return null;
      parts[hole[1]!] = n[i]!;
    } else if (p[i] !== n[i]) return null;
  }
  return parts;
}

type Queued = { m: RoomMessage; instanceId: number | null };

type Listening = {
  room: string;
  last: number;
  instanceId: number | null;
  thread: string;
  handler: (m: RoomMessage, instanceId: number | null) => void | Promise<void>;
  name: string;
  queue: Queued[];
  running: boolean;
  held: Map<string, number>;
};

const scopeKey = (instanceId: number | null, room: string): string => `${instanceId ?? "host"}:${room}`;

export type At = { time: number; visible_at?: number };
const Time = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export function createRooms(deps: {
  declared: () => readonly Declared[];
  log: (event: string, detail?: Record<string, unknown>) => void;
  onWanted?: (instanceId: number | null, wanted: { room: string; last: number }[]) => void;
  onBarLate?: (room: string, intervalMs: number, barClose: number, sent: number) => void;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const newest = new Map<string, RoomMessage>();
  const listening = new Set<Listening>();
  const running = new Set<Promise<void>>();

  function find(name: string, thread?: string): { d: Declared; parts: Record<string, string> } | null {
    for (const d of deps.declared()) {
      if (thread !== undefined && d.thread !== thread) continue;
      const parts = roomMatch(d.pattern, name);
      if (parts) return { d, parts };
    }
    return null;
  }

  function wanted(target: number | null | "host"): { room: string; last: number }[] {
    const id = target === "host" ? null : target;
    const longest = new Map<string, number>();
    for (const l of listening) if (l.instanceId === id) longest.set(l.room, Math.max(longest.get(l.room) ?? 0, l.last));
    return [...longest].map(([room, last]) => ({ room, last })).sort((a, b) => a.room.localeCompare(b.room));
  }

  const said = new Map<number | null, string>();
  function sayWanted(instanceId: number | null) {
    const w = wanted(instanceId);
    const key = JSON.stringify(w);
    if (said.get(instanceId) === key) return;
    said.set(instanceId, key);
    deps.onWanted?.(instanceId, w);
  }

  function pump(l: Listening) {
    if (l.running) return;
    l.running = true;
    const work = (async () => {
      while (listening.has(l) || watching.has(l)) {
        const item = l.queue.shift();
        if (!item) break;
        try {
          await l.handler(item.m, item.instanceId);
        } catch (error) {
          stopIfBroken(error);
          deps.log("room-listener-failed", { listener: l.name, room: item.m.room, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      l.running = false;
    })();
    running.add(work);
    void work.finally(() => running.delete(work));
  }

  function hand(l: Listening, m: RoomMessage, instanceId: number | null) {
    const key = scopeKey(instanceId, m.room);
    if (m.sent <= (l.held.get(key) ?? 0)) return;
    l.held.set(key, m.sent);
    const i = l.queue.findIndex((x) => x.m.room === m.room && x.instanceId === instanceId);
    if (i >= 0) l.queue[i] = { m, instanceId };
    else l.queue.push({ m, instanceId });
    pump(l);
  }

  function sent(key: string): number {
    return Math.max(now(), (newest.get(key)?.sent ?? 0) + 1);
  }

  const counts = new Map<string, number>();
  const watching = new Map<Listening, string>();
  function deliver(m: RoomMessage, instanceId: number | null) {
    const key = scopeKey(instanceId, m.room);
    if (m.sent <= (newest.get(key)?.sent ?? 0)) return;
    newest.set(key, m);
    counts.set(m.room, (counts.get(m.room) ?? 0) + 1);
    for (const l of listening) if (l.room === m.room && l.instanceId === instanceId) hand(l, m, instanceId);
    for (const [w, pattern] of watching) if (roomMatch(pattern, m.room)) hand(w, m, instanceId);
  }

  function placed(by: Publisher, room: string): string {
    const found = find(room, by.thread);
    if (!found) throw new RoomRefused(`${by.thread} didn't declare the room ${room}`);
    return room;
  }

  return {
    publish(by: Publisher, room: string, body: readonly unknown[], when: At): RoomMessage {
      const name = placed(by, room);
      const instanceId = by.instanceId ?? null;
      const key = scopeKey(instanceId, name);
      const d = find(name, by.thread)!.d;
      if (!Array.isArray(body)) throw new RoomRefused(`the body of ${name} isn't a list`);
      const time = Time.safeParse(when?.time);
      if (!time.success) throw new RoomRefused(`${name}'s message needs a time, in epoch ms`);
      const seen = when.visible_at === undefined ? null : Time.safeParse(when.visible_at);
      if (seen && !seen.success) throw new RoomRefused(`${name}'s visible_at isn't a time, in epoch ms`);
      for (const [i, item] of body.entries()) {
        const why = d.check(item);
        if (why) throw new RoomRefused(`item ${i} of ${name} doesn't fit the room's schema: ${why}`);
      }
      const m: RoomMessage = {
        room: name,
        source: by.source,
        sent: sent(key),
        time: time.data,
        ...(seen && seen.data !== time.data ? { visible_at: seen.data } : {}),
        body: [...body],
      };
      const found = find(name, by.thread);
      const iv = found?.parts.interval;
      const prev = newest.get(key);
      if (iv !== undefined && deps.onBarLate && prev && body.length > 0) {
        const first = RoomBarShape.safeParse(body[0]);
        const prevFirst = "body" in prev && prev.body.length > 0 ? RoomBarShape.safeParse(prev.body[0]) : null;
        if (first.success && (!prevFirst?.success || first.data.time > prevFirst.data.time)) {
          const ms = clockMs(iv);
          if (ms) deps.onBarLate(name, ms, first.data.time + ms, m.sent);
        }
      }
      deliver(m, instanceId);
      return m;
    },

    publishError(by: Publisher, room: string, error: RoomError["error"]): RoomMessage {
      const name = placed(by, room);
      const instanceId = by.instanceId ?? null;
      const key = scopeKey(instanceId, name);
      const e = ThreadErrorSchema.safeParse({ error });
      if (!e.success) throw new RoomRefused(`${name}'s error isn't in the one error shape`);
      const m: RoomMessage = { room: name, source: by.source, sent: sent(key), ...e.data };
      deliver(m, instanceId);
      return m;
    },

    subscribe(room: string, o: { last: number; who: Who; name?: string; instanceId?: number | null }, handler: Listening["handler"]): (() => void) & { setLast: (last: number) => void } {
      if (!Number.isSafeInteger(o.last) || o.last < 1) throw new RoomRefused(`a listener of ${room} names last, a whole number from 1`);
      const found = find(room);
      if (!found) throw new RoomRefused(`nobody declares the room ${room}`);
      const instanceId = o.instanceId ?? null;
      const l: Listening = { room, last: o.last, instanceId, thread: found.d.thread, handler, name: o.name ?? room, queue: [], running: false, held: new Map() };
      listening.add(l);
      sayWanted(l.instanceId);
      const m = newest.get(scopeKey(instanceId, room));
      if (m) hand(l, m, instanceId);
      const unsubscribe = () => {
        if (!listening.delete(l)) return;
        sayWanted(l.instanceId);
      };
      const setLast = (last: number) => {
        if (!Number.isSafeInteger(last) || last < 1) throw new RoomRefused(`a listener of ${room} names last, a whole number from 1`);
        l.last = last;
        sayWanted(l.instanceId);
      };
      return Object.assign(unsubscribe, { setLast });
    },

    watch(pattern: string, o: { name: string }, handler: Listening["handler"]): () => void {
      const w: Listening = { room: pattern, last: 1, instanceId: null, thread: "host", handler, name: o.name, queue: [], running: false, held: new Map() };
      watching.set(w, pattern);
      return () => void watching.delete(w);
    },

    wanted,
    newest: (room: string, instanceId?: number | null) => {
      if (instanceId !== undefined) return newest.get(scopeKey(instanceId, room)) ?? null;
      const hostMsg = newest.get(scopeKey(null, room));
      if (hostMsg) return hostMsg;
      for (const m of newest.values()) if (m.room === room) return m;
      return null;
    },
    counts: () => Object.fromEntries(counts),
    listeners: () => [...listening, ...watching.keys()].map((l) => ({ name: l.name, room: l.room, instanceId: l.instanceId, last: l.last, queued: l.queue.length })),
    drain: () => Promise.allSettled([...running]).then(() => {}),
  };
}
export type Rooms = ReturnType<typeof createRooms>;
