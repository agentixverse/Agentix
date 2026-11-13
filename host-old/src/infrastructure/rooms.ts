import { Item, Message as SpecMessage, ThreadError } from "@agentix/spec";
import { stopIfBroken } from "@agentix/kernel";
import { z } from "zod";

// Rooms (docs/reference/threads/rooms/overview.mdx): a named place a thread publishes lists of recent
// items in. The router keeps the newest message of each room and nothing older (rule 10), checks every
// publish against what the publisher declared (rule 8), and hands each listener the newest message when
// it joins (rule 7). It tells a room's thread which of its rooms have listeners, and the longest `last`
// each asked for, up to the room's `max` (rule 5).
//
// The old subjects in bus.ts go on beside it until build plan 6.2c moves the shipped threads here.

export type RoomItem = z.infer<typeof Item>;
export type RoomMessage = z.infer<typeof SpecMessage>;
export type RoomError = z.infer<typeof ThreadError>;

/** A room as its publisher declared it. `{x}` in the pattern is one word; `{orb}` is filled in by the host and makes the room private. */
export type Declared = {
  /** The thread that declared it, or `host` for the host's own rooms. */
  thread: string;
  pattern: string;
  /** Why a body doesn't fit the room's schema, or null when it does. */
  check: (body: unknown) => string | null;
  /** The longest list a listener may ask for. */
  max: number;
  history?: string;
};

/** Who publishes: a thread on an orb (0 is no orb), with its release as the message's `source`. */
export type Publisher = { thread: string; orb: number; source: string };
/** Who listens: an orb's thread, agent or panel, or the host itself, which may join any room. */
export type Who = { orb: number } | "host";

export class RoomRefused extends Error {}

/** A room a capability implies, or one a thread declares, has this many items at most unless it says otherwise (rule 5). */
export const DEFAULT_MAX = 1000;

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
};

export function createRooms(deps: {
  /** Every room declared now: the host's own and every installed thread's. Read at each call, so an install shows at once. */
  declared: () => readonly Declared[];
  log: (event: string, detail?: Record<string, unknown>) => void;
  /** A thread's rooms with listeners changed, or the `last` they want did (rooms "What the host does"). */
  onWanted?: (thread: string, wanted: { room: string; last: number }[]) => void;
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

  /** A newer message of a room replaces an older one still waiting: it holds the recent items already. */
  function hand(l: Listening, m: RoomMessage) {
    const i = l.queue.findIndex((x) => x.room === m.room);
    if (i >= 0) l.queue[i] = m;
    else l.queue.push(m);
    pump(l);
  }

  const counts = new Map<string, number>();
  /** The host's own watchers: every room a pattern matches, as it is published (build plan 6.2c). */
  const watching = new Map<Listening, string>();
  function deliver(m: RoomMessage) {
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
    /** A thread publishes a list, oldest first (kit/publish rules 1 to 3). Refused for a room it didn't declare, or a body that doesn't fit. */
    publish(by: Publisher, room: string, items: readonly unknown[]): RoomMessage {
      const name = placed(by, room);
      const d = find(name, by.thread)!.d;
      const checked: RoomItem[] = [];
      for (const [i, raw] of items.entries()) {
        const item = Item.safeParse(raw);
        if (!item.success) throw new RoomRefused(`item ${i} of ${name} isn't an item: ${item.error.issues[0]?.message ?? "wrong shape"}`);
        const why = d.check(item.data.body);
        if (why) throw new RoomRefused(`item ${i} of ${name} doesn't fit the room's schema: ${why}`);
        checked.push(item.data);
      }
      const m: RoomMessage = { room: name, source: by.source, sent: now(), items: checked };
      deliver(m);
      return m;
    },

    /** A room that can't publish sends an error in place of its list (rooms "Errors"). */
    publishError(by: Publisher, room: string, error: RoomError["error"]): RoomMessage {
      const name = placed(by, room);
      const e = ThreadError.safeParse({ error });
      if (!e.success) throw new RoomRefused(`${name}'s error isn't in the one error shape`);
      const m: RoomMessage = { room: name, source: by.source, sent: now(), ...e.data };
      deliver(m);
      return m;
    },

    /**
     * Joins a room: its newest message at once, then each one after (rule 7). `last` is capped at the
     * room's `max`. A room with `{orb}` in its name takes only that orb's listeners, and the host (rule 9).
     */
    subscribe(room: string, o: { last: number; who: Who; name?: string }, handler: Listening["handler"]): () => void {
      const found = find(room);
      if (!found) throw new RoomRefused(`nobody declares the room ${room}`);
      if ("orb" in found.parts && o.who !== "host" && found.parts.orb !== String(o.who.orb)) throw new RoomRefused(`${room} is private to orb ${found.parts.orb}`);
      const l: Listening = { room, last: Math.max(1, Math.min(Math.floor(o.last), found.d.max)), thread: found.d.thread, handler, name: o.name ?? room, queue: [], running: false };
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
     * The host hears every room a pattern matches, such as `orders.{orb}.report`, from the next message on.
     * Not a listener a thread is told of: a room a thread publishes whether or not anyone joined, such as
     * an orb's statement and its order reports, is heard here the moment it is said.
     */
    watch(pattern: string, o: { name: string }, handler: Listening["handler"]): () => void {
      const w: Listening = { room: pattern, last: 1, thread: "host", handler, name: o.name, queue: [], running: false };
      watching.set(w, pattern);
      return () => void watching.delete(w);
    },

    /** Which of a thread's rooms have listeners, and the longest `last` each, already capped at `max`. */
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

/**
 * A listener's memory of a room (rooms rules 3, 4 and 6): the id of the last item it acted on. It posts
 * only the items after that id. A list that doesn't reach back to it is a gap, and the listener is told:
 * it may raise its `last`, fetch the past with the room's `history` tool, or, as reconciliation does,
 * take the newest item as the whole truth.
 */
export class Listener {
  readonly last: Map<string, string>;
  constructor(saved: Iterable<[string, string]> = []) {
    this.last = new Map(saved);
  }

  /** The new items of a message, and whether there is a gap before them. An error message has none. */
  take(m: RoomMessage): { items: RoomItem[]; gap: boolean; error: RoomError | null } {
    if (!("items" in m)) {
      return { items: [], gap: false, error: m };
    }
    const seen = this.last.get(m.room);
    let items: RoomItem[] = m.items;
    let gap = false;
    if (seen !== undefined) {
      const at = m.items.findIndex((x) => x.id === seen);
      if (at >= 0) items = m.items.slice(at + 1);
      else gap = m.items.length > 0;
    }
    const end = m.items.at(-1);
    if (end && items.length) this.last.set(m.room, end.id);
    return { items, gap, error: null };
  }
}

/** What a reader needs from a list: the last `n` items, or all there are when there are fewer (rule 6). Nothing may depend on a list's length. */
export const lastOf = <T>(items: readonly T[], n: number): { items: T[]; enough: boolean } => ({ items: items.slice(-n), enough: items.length >= n });
