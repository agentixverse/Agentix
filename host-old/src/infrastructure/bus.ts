import { stopIfBroken } from "@agentix/kernel";

// The old bus: a message on a subject, in memory. Each subscriber has its own bounded queue, so a slow
// one never slows the publisher or anyone else. It keeps no history (rooms rule 10): the log it had went
// in build plan 6.2a, with `since`, `trim` and a seq per subject. Rooms (rooms.ts) replace it; it stays
// for the shipped threads' subjects until 6.2c, and for the journal's until 6.7a.

export type Message = {
  id: string;
  source: string;
  type: string;
  subject: string;
  time: number;
  visible_at: number;
  schema: number;
  reply?: string;
  /** A request: when the asker stops waiting. Nobody should start work on it after this. */
  deadline?: number;
  body: unknown;
};
export type Publish = Pick<Message, "source" | "type" | "subject" | "body"> & Partial<Pick<Message, "id" | "time" | "schema" | "reply" | "deadline">>;
export class NoAnswer extends Error {}
const isInbox = (subject: string) => subject.startsWith("_inbox.");
export type Handler = (m: Message) => void | Promise<void>;

/** Names read left to right. `*` is one word; a last `*` is all the words that are left. */
export function subjectMatches(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "*" && i === p.length - 1) return s.length > i;
    if (i >= s.length || (p[i] !== "*" && p[i] !== s[i])) return false;
  }
  return p.length === s.length;
}

/** Quotes, order books and what listeners want: only the newest counts, so a waiting one is replaced. */
const latestOnly = (subject: string) => /^(market\..*\.(quote|depth)|wanted\..*)$/.test(subject);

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
  const newest = new Map<string, Message>();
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
    const latest = latestOnly(m.subject);
    for (const s of subscribers) {
      if (!subjectMatches(s.pattern, m.subject)) continue;
      const i = latest ? s.queue.findIndex((x) => x.subject === m.subject) : -1;
      if (i >= 0) s.queue[i] = m;
      else if (s.queue.length >= capacity) s.dropped++;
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
      ...(p.reply ? { reply: p.reply } : {}),
      ...(p.deadline ? { deadline: p.deadline } : {}),
      body: p.body,
    };
    if (p.id) {
      recentIds.add(p.id);
      if (recentIds.size > 10_000) recentIds.delete(recentIds.values().next().value!);
    }
    if (latestOnly(m.subject)) newest.set(m.subject, m);
    if (!isInbox(m.subject)) {
      const c = counts.get(m.subject);
      counts.set(m.subject, { count: (c?.count ?? 0) + 1, last_at: now });
    }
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
    latest: (subject: string) => newest.get(subject) ?? null,

    /** Answers a request on the subject it named. */
    reply(m: Message, body: unknown, source = "host") {
      if (m.reply) publish({ source, type: `${m.type}.reply`, subject: m.reply, body });
    },

    /** Asks, and waits for the answer on a subject of its own. */
    request(subject: string, body: unknown, o: { source: string; type: string; timeoutMs: number }): Promise<unknown> {
      const inbox = `_inbox.${crypto.randomUUID()}`;
      return new Promise((resolve, reject) => {
        const off = subscribe(inbox, (m) => {
          clearTimeout(timer);
          off();
          resolve(m.body);
        });
        const timer = setTimeout(() => {
          off();
          reject(new NoAnswer(`nobody answered on ${subject} within ${o.timeoutMs} ms`));
        }, o.timeoutMs);
        publish({ source: o.source, type: o.type, subject, body, reply: inbox, deadline: Date.now() + o.timeoutMs });
      });
    },

    stats() {
      return {
        subjects: Object.fromEntries(counts),
        subscribers: [...subscribers].filter((s) => !isInbox(s.pattern)).map((s) => ({ name: s.name, pattern: s.pattern, queued: s.queue.length, dropped: s.dropped })),
      };
    },

    /** Waits for what subscribers already hold. */
    drain: () => Promise.allSettled([...running]).then(() => {}),
  };
}
export type Bus = ReturnType<typeof createBus>;
