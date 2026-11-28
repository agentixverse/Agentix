import { Message as SpecMessage, ThreadError } from "@agentix/spec";
import { stopIfBroken } from "@agentix/kernel";
import { z } from "zod";
import { intervalMs as intervalMsOf } from "../reflex/bars";

// Rooms (docs/reference/threads/rooms/overview.mdx): a named place a thread publishes its newest message
// in. A message is a list, newest first, in a fixed envelope, and a new one replaces the last whole (rule 1).
// The router keeps the newest message of each room and nothing older (rule 10), checks each item of every
// publish against the room's schema (rule 8), and hands each listener the newest message when it joins
// (rule 7). It tells a room's thread which of its rooms have listeners, and the longest `last` each named
// (rule 5). No item ids and no gaps (rule 6).

export type RoomMessage = z.infer<typeof SpecMessage>;
export type RoomError = z.infer<typeof ThreadError>;

/** A room as its publisher declared it. `{x}` in the pattern is one word; `{orb}` is filled in by the host and makes the room private. */
export type Declared = {
  /** The thread that declared it, or `host` for the host's own rooms. */
  thread: string;
  pattern: string;
  /** Why a body doesn't fit the room's schema, or null when it does. */
  check: (body: unknown) => string | null;
  history?: string;
};

/** Who publishes: a thread on an orb (0 is no orb), with its release as the message's `source`. */
export type Publisher = { thread: string; orb: number; source: string };
/** Who listens: an orb's thread, agent or panel, or the host itself, which may join any room. */
export type Who = { orb: number } | "host";

export type RoomBar = { time: number; open: number; high: number; low: number; close: number; volume: number };

const RoomBarShape = z.object({ time: z.number(), open: z.number(), high: z.number(), low: z.number(), close: z.number(), volume: z.number() });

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

type Listening = {
  room: string;
  last: number;
  thread: string;
  handler: (m: RoomMessage) => void | Promise<void>;
  name: string;
  queue: RoomMessage[];
  running: boolean;
  /** The `sent` of the newest message it was handed, per room: an older one is ignored (rule 3). */
  held: Map<string, number>;
};

/** When a message's newest item was true, and when the thread could first know it (the envelope). */
export type At = { time: number; visible_at?: number };
const Time = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export function createRooms(deps: {
  /** Every room declared now: the host's own and every installed thread's. Read at each call, so an install shows at once. */
  declared: () => readonly Declared[];
  log: (event: string, detail?: Record<string, unknown>) => void;
  /** A thread's rooms with listeners changed, or the `last` they want did (rooms "What the host does"). */
  onWanted?: (thread: string, wanted: { room: string; last: number }[]) => void;
  /** A bar arrived after it closed (build plan 8.2a's bar_late_seconds). */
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

  function wanted(thread: string): { room: string; last: number }[] {
    const longest = new Map<string, number>();
    for (const l of listening) if (l.thread === thread) longest.set(l.room, Math.max(longest.get(l.room) ?? 0, l.last));
    return [...longest].map(([room, last]) => ({ room, last })).sort((a, b) => a.room.localeCompare(b.room));
  }

  const said = new Map<string, string>();
  function sayWanted(thread: string) {
    const w = wanted(thread);
    const key = JSON.stringify(w);
    if (said.get(thread) === key) return;
    said.set(thread, key);
    deps.onWanted?.(thread, w);
  }

  function pump(l: Listening) {
    if (l.running) return;
    l.running = true;
    const work = (async () => {
      while (listening.has(l) || watching.has(l)) {
        const m = l.queue.shift();
        if (!m) break;
        try {
          await l.handler(m);
        } catch (error) {
          stopIfBroken(error);
          deps.log("room-listener-failed", { listener: l.name, room: m.room, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      l.running = false;
    })();
    running.add(work);
    void work.finally(() => running.delete(work));
  }

  /** A newer message of a room replaces an older one still waiting: it holds the recent items already. A message
   * not later than the one the listener holds is ignored (rule 3). */
  function hand(l: Listening, m: RoomMessage) {
    if (m.sent <= (l.held.get(m.room) ?? 0)) return;
    l.held.set(m.room, m.sent);
    const i = l.queue.findIndex((x) => x.room === m.room);
    if (i >= 0) l.queue[i] = m;
    else l.queue.push(m);
    pump(l);
  }

  function sent(room: string): number {
    return Math.max(now(), (newest.get(room)?.sent ?? 0) + 1);
  }

  const counts = new Map<string, number>();
  /** The host's own watchers: every room a pattern matches, as it is published (build plan 6.2c). */
  const watching = new Map<Listening, string>();
  function deliver(m: RoomMessage) {
    if (m.sent <= (newest.get(m.room)?.sent ?? 0)) return;
    newest.set(m.room, m);
    counts.set(m.room, (counts.get(m.room) ?? 0) + 1);
    for (const l of listening) if (l.room === m.room) hand(l, m);
    for (const [w, pattern] of watching) if (roomMatch(pattern, m.room)) hand(w, m);
  }

  /** The name the message goes under: `{orb}` is the publisher's orb, whatever it wrote there. */
  function placed(by: Publisher, room: string): string {
    const filled = room.replaceAll("{orb}", String(by.orb));
    const found = find(filled, by.thread);
    if (!found) throw new RoomRefused(`${by.thread} didn't declare the room ${room}`);
    if ("orb" in found.parts && found.parts.orb !== String(by.orb)) throw new RoomRefused(`${room} belongs to orb ${found.parts.orb}, not ${by.thread}'s orb ${by.orb}`);
    return filled;
  }

  return {
    /** A thread publishes a list, newest first, with the envelope's times (kit/publish). Refused for a room it
     * didn't declare, a body that isn't a list, an item that doesn't fit, or no `time`. */
    publish(by: Publisher, room: string, body: readonly unknown[], when: At): RoomMessage {
      const name = placed(by, room);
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
      const m: RoomMessage = { room: name, source: by.source, sent: sent(name), time: time.data, ...(seen && seen.data !== time.data ? { visible_at: seen.data } : {}), body: [...body] };
      // Build plan 8.2a (composer/expectations.5's bar_late_seconds): a declared bar room whose newest bar
      // arrived after the bar had already closed is late by the difference. The interval comes from the
      // pattern's own parts, not the room name's suffix.
      const found = find(name, by.thread);
      const iv = found?.parts.interval;
      const prev = newest.get(name);
      if (iv !== undefined && deps.onBarLate && prev && body.length > 0) {
        // Only audit the newly arrived bar (body[0], newest-first) on live updates after initial
        // backfill — never historical window items (body[1..N]) or the initial warm-up snapshot.
        const first = RoomBarShape.safeParse(body[0]);
        const prevFirst = "body" in prev && prev.body.length > 0 ? RoomBarShape.safeParse(prev.body[0]) : null;
        if (first.success && (!prevFirst?.success || first.data.time > prevFirst.data.time)) {
          // An unknown interval or a failing audit must not block the bar from reaching its readers (8.2a).
          try { const ms = intervalMsOf(iv); deps.onBarLate(name, ms, first.data.time + ms, m.sent); } catch { /* bar audit never blocks delivery */ }
        }
      }
      deliver(m);
      return m;
    },

    /** A room that can't publish sends an error in place of its list (rooms "Errors"). */
    publishError(by: Publisher, room: string, error: RoomError["error"]): RoomMessage {
      const name = placed(by, room);
      const e = ThreadError.safeParse({ error });
      if (!e.success) throw new RoomRefused(`${name}'s error isn't in the one error shape`);
      const m: RoomMessage = { room: name, source: by.source, sent: sent(name), ...e.data };
      deliver(m);
      return m;
    },

    /**
     * Joins a room: its newest message at once, then each one after (rule 7). `last` is how many items it
     * needs, a whole number from 1, with no default and no cap: a thread that publishes fewer is not wrong
     * (rule 5). A room with `{orb}` in its name takes only that orb's listeners, and the host (rule 9).
     */
    subscribe(room: string, o: { last: number; who: Who; name?: string }, handler: Listening["handler"]): () => void {
      if (!Number.isSafeInteger(o.last) || o.last < 1) throw new RoomRefused(`a listener of ${room} names last, a whole number from 1`);
      const found = find(room);
      if (!found) throw new RoomRefused(`nobody declares the room ${room}`);
      if ("orb" in found.parts && o.who !== "host" && found.parts.orb !== String(o.who.orb)) throw new RoomRefused(`${room} is private to orb ${found.parts.orb}`);
      const l: Listening = { room, last: o.last, thread: found.d.thread, handler, name: o.name ?? room, queue: [], running: false, held: new Map() };
      listening.add(l);
      sayWanted(l.thread);
      const m = newest.get(room);
      if (m) hand(l, m);
      return () => {
        if (!listening.delete(l)) return;
        sayWanted(l.thread);
      };
    },

    /**
     * The host hears every room a pattern matches, such as `orders.{thread}.{orb}.report`, from the next message on.
     * Not a listener a thread is told of: a room a thread publishes whether or not anyone joined, such as
     * an orb's statement and its order reports, is heard here the moment it is said.
     */
    watch(pattern: string, o: { name: string }, handler: Listening["handler"]): () => void {
      const w: Listening = { room: pattern, last: 1, thread: "host", handler, name: o.name, queue: [], running: false, held: new Map() };
      watching.set(w, pattern);
      return () => void watching.delete(w);
    },

    /** Which of a thread's rooms have listeners, and the longest `last` each. */
    wanted,
    newest: (room: string) => newest.get(room) ?? null,
    /** How many messages each room has had since the host started: for authors and tests, as the old bus's counts. */
    counts: () => Object.fromEntries(counts),
    listeners: () => [...listening, ...watching.keys()].map((l) => ({ name: l.name, room: l.room, last: l.last, queued: l.queue.length })),
    /** Waits for what listeners already hold. */
    drain: () => Promise.allSettled([...running]).then(() => {}),
  };
}
export type Rooms = ReturnType<typeof createRooms>;
