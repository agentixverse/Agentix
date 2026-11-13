import { stopIfBroken } from "@agentix/kernel";

// The old bus: a message on a subject, in memory. Each subscriber has its own bounded queue, so a slow
// one never slows the publisher or anyone else. It keeps no history (rooms rule 10). Rooms (rooms.ts)
// replaced it for threads (build plan 6.2a to 6.2e); it stays only for the journal's events, `journal.<sector>.<type>`,
// until 6.7a.

export type Message = {
  id: string;
  source: string;
  type: string;
  subject: string;
  time: number;
  visible_at: number;
  schema: number;
  body: unknown;
};
export type Publish = Pick<Message, "source" | "type" | "subject" | "body"> & Partial<Pick<Message, "id" | "time" | "schema">>;
export type Handler = (m: Message) => void | Promise<void>;

/** A journal subject under a subscriber's pattern, read left to right: `*` is one word; a last `*` is all the words that are left. */
function under(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "*" && i === p.length - 1) return s.length > i;
    if (i >= s.length || (p[i] !== "*" && p[i] !== s[i])) return false;
  }
  return p.length === s.length;
}

type Subscriber = {
  name: string;
  pattern: string;
  handler: Handler;
  queue: Message[];
  running: boolean;
  dropped: number;
};

export function createBus(deps: { log: (event: string, detail?: Record<string, unknown>) => void; capacity?: number }) {
  const capacity = deps.capacity ?? 1000;
  const subscribers = new Set<Subscriber>();
  const counts = new Map<string, { count: number; last_at: number }>();
  const recentIds = new Set<string>();
  const running = new Set<Promise<void>>();

  function pump(s: Subscriber) {
    if (s.running) return;
    s.running = true;
    const work = (async () => {
      while (subscribers.has(s)) {
        const m = s.queue.shift();
        if (!m) break;
        try {
          await s.handler(m);
        } catch (error) {
          // One subscriber's trouble is that subscriber's, unless a rule of our own broke.
          stopIfBroken(error);
          deps.log("bus-subscriber-failed", { subscriber: s.name, subject: m.subject, reason: (error as Error).message });
        }
      }
      s.running = false;
    })();
    running.add(work);
    void work.finally(() => running.delete(work));
  }

  function deliver(m: Message) {
    for (const s of subscribers) {
      if (!under(s.pattern, m.subject)) continue;
      if (s.queue.length >= capacity) s.dropped++;
      else s.queue.push(m);
      pump(s);
    }
  }

  function publish(p: Publish): Message | null {
    if (p.id && recentIds.has(p.id)) return null;
    const now = Date.now();
    const m: Message = {
      id: p.id ?? `msg_${crypto.randomUUID()}`,
      source: p.source,
      type: p.type,
      subject: p.subject,
      time: p.time ?? now,
      visible_at: now,
      schema: p.schema ?? 1,
      body: p.body,
    };
    if (p.id) {
      recentIds.add(p.id);
      if (recentIds.size > 10_000) recentIds.delete(recentIds.values().next().value!);
    }
    const c = counts.get(m.subject);
    counts.set(m.subject, { count: (c?.count ?? 0) + 1, last_at: now });
    deliver(m);
    return m;
  }

  function subscribe(pattern: string, handler: Handler, name = pattern) {
    const s: Subscriber = { name, pattern, handler, queue: [], running: false, dropped: 0 };
    subscribers.add(s);
    return () => void subscribers.delete(s);
  }

  return {
    publish,
    subscribe,
    stats() {
      return {
        subjects: Object.fromEntries(counts),
        subscribers: [...subscribers].map((s) => ({ name: s.name, pattern: s.pattern, queued: s.queue.length, dropped: s.dropped })),
      };
    },

    /** Waits for what subscribers already hold. */
    drain: () => Promise.allSettled([...running]).then(() => {}),
  };
}
export type Bus = ReturnType<typeof createBus>;
