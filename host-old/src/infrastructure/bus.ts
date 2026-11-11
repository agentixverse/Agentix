import type { Database } from "bun:sqlite";
import { z } from "zod";
import { row, rows, stopIfBroken } from "@agentix/kernel";

// The bus (docs/reference/threads/rooms/overview.mdx): one primitive, a message on a subject. It runs inside the host,
// in memory for speed, with a SQLite log for what must arrive. Each subscriber has its own bounded
// queue, so a slow one never slows the publisher or anyone else.

export type Message = {
  id: string;
  source: string;
  type: string;
  subject: string;
  seq: number;
  time: number;
  visible_at: number;
  schema: number;
  reply?: string;
  /** A request: when the asker stops waiting. Nobody should start work on it after this. */
  deadline?: number;
  body: unknown;
};
export type Publish = Pick<Message, "source" | "type" | "subject" | "body"> & Partial<Pick<Message, "id" | "seq" | "time" | "schema" | "reply" | "deadline">>;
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

/**
 * How a subject is delivered. Quotes and order books: only the newest counts. Bars, order reports,
 * statements and data must arrive, so they are logged. Anything else passes through: the journal
 * has its own log, the clock can be read again, and a reply has someone waiting for it.
 */
const KEEP_LOGGED = 1000;

export const deliveryOf = (subject: string): "latest" | "logged" | "passing" =>
  /^(market\..*\.(quote|depth)|wanted\..*)$/.test(subject) ? "latest" : /^(market|orders|statement|data)\./.test(subject) ? "logged" : "passing";

const LogRow = z.object({ id: z.string(), source: z.string(), type: z.string(), subject: z.string(), seq: z.number(), time: z.number(), visible_at: z.number(), schema: z.number(), body: z.string() });

type Subscriber = {
  name: string;
  pattern: string;
  handler: Handler;
  queue: Message[];
  running: boolean;
  /** Logged subjects it couldn't hold: read from the log once its queue has room. */
  behind: Set<string>;
  /** The last seq it has been given, per subject. */
  last: Map<string, number>;
  dropped: number;
};

export function createBus(deps: { db: () => Database | null; log: (event: string, detail?: Record<string, unknown>) => void; capacity?: number }) {
  const capacity = deps.capacity ?? 1000;
  const subscribers = new Set<Subscriber>();
  const seqs = new Map<string, number>();
  const newest = new Map<string, Message>();
  const counts = new Map<string, { count: number; last_at: number }>();
  const recentIds = new Set<string>();
  const running = new Set<Promise<void>>();

  function lastSeq(subject: string): number {
    const known = seqs.get(subject);
    if (known !== undefined) return known;
    const d = deps.db();
    const stored = d && deliveryOf(subject) === "logged" ? row(z.object({ s: z.number().nullable() }), d.query("SELECT MAX(seq) AS s FROM bus_log WHERE subject = ?").get(subject))?.s : null;
    return stored ?? 0;
  }

  const fromLog = (r: z.infer<typeof LogRow>): Message => ({ ...r, body: JSON.parse(r.body) });

  function since(subject: string, afterSeq: number, limit = capacity): Message[] {
    const d = deps.db();
    if (!d) return [];
    return rows(LogRow, d.query("SELECT id, source, type, subject, seq, time, visible_at, schema, body FROM bus_log WHERE subject = ? AND seq > ? ORDER BY seq LIMIT ?").all(subject, afterSeq, limit)).map(fromLog);
  }

  function pump(s: Subscriber) {
    if (s.running) return;
    s.running = true;
    const work = (async () => {
      while (subscribers.has(s)) {
        const m = s.queue.shift();
        if (!m) {
          // Its queue has room again: what it couldn't hold is in the log.
          for (const subject of [...s.behind]) {
            const missed = since(subject, s.last.get(subject) ?? 0);
            if (missed.length < capacity) s.behind.delete(subject);
            for (const x of missed) s.queue.push(x), s.last.set(subject, x.seq);
          }
          if (!s.queue.length) break;
          continue;
        }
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
    const kind = deliveryOf(m.subject);
    for (const s of subscribers) {
      if (!subjectMatches(s.pattern, m.subject)) continue;
      if (kind === "latest") {
        const i = s.queue.findIndex((x) => x.subject === m.subject);
        if (i >= 0) s.queue[i] = m;
        else s.queue.push(m);
      } else if (s.behind.has(m.subject)) {
        // Already behind on this subject: the log has it, in order.
      } else if (s.queue.length >= capacity) {
        if (kind === "logged") s.behind.add(m.subject);
        else s.dropped++;
      } else {
        s.queue.push(m);
        s.last.set(m.subject, m.seq);
      }
      pump(s);
    }
  }

  function publish(p: Publish): Message | null {
    const kind = deliveryOf(p.subject);
    if (p.id) {
      if (recentIds.has(p.id)) return null;
      const d = deps.db();
      if (kind === "logged" && d?.query("SELECT 1 FROM bus_log WHERE id = ?").get(p.id)) return null;
    }
    const last = lastSeq(p.subject);
    if (p.seq !== undefined && p.seq <= last) return null;
    if (p.seq !== undefined && p.seq > last + 1) {
      const gap = { subject: p.subject, expected: last + 1, got: p.seq };
      deps.log("bus-gap", gap);
      publish({ source: "host", type: "bus.gap", subject: "bus.gap", body: gap });
    }
    const now = Date.now();
    const m: Message = {
      id: p.id ?? `msg_${crypto.randomUUID()}`,
      source: p.source,
      type: p.type,
      subject: p.subject,
      seq: p.seq ?? last + 1,
      time: p.time ?? now,
      visible_at: now,
      schema: p.schema ?? 1,
      ...(p.reply ? { reply: p.reply } : {}),
      ...(p.deadline ? { deadline: p.deadline } : {}),
      body: p.body,
    };
    // An inbox lives for one answer, so nothing is kept for it.
    if (!isInbox(m.subject)) seqs.set(m.subject, m.seq);
    if (p.id) {
      recentIds.add(p.id);
      if (recentIds.size > 10_000) recentIds.delete(recentIds.values().next().value!);
    }
    if (kind === "logged") {
      deps.db()?.query("INSERT INTO bus_log (id, source, type, subject, seq, time, visible_at, schema, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(m.id, m.source, m.type, m.subject, m.seq, m.time, m.visible_at, m.schema, JSON.stringify(m.body));
    }
    if (kind === "latest") newest.set(m.subject, m);
    if (!isInbox(m.subject)) {
      const c = counts.get(m.subject);
      counts.set(m.subject, { count: (c?.count ?? 0) + 1, last_at: now });
    }
    deliver(m);
    return m;
  }

  function subscribe(pattern: string, handler: Handler, name = pattern) {
    const s: Subscriber = { name, pattern, handler, queue: [], running: false, behind: new Set(), last: new Map(), dropped: 0 };
    subscribers.add(s);
    return () => void subscribers.delete(s);
  }

  /** The log keeps what a subscriber could still need to catch up, and no more. */
  function trim(keep = KEEP_LOGGED) {
    const d = deps.db();
    if (!d) return;
    const subjects = rows(z.object({ subject: z.string(), top: z.number() }), d.query("SELECT subject, MAX(seq) AS top FROM bus_log GROUP BY subject").all());
    for (const { subject, top } of subjects) d.query("DELETE FROM bus_log WHERE subject = ? AND seq <= ?").run(subject, top - keep);
  }

  return {
    publish,
    subscribe,
    since,
    trim,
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
        subscribers: [...subscribers].filter((s) => !isInbox(s.pattern)).map((s) => ({ name: s.name, pattern: s.pattern, queued: s.queue.length, behind: s.behind.size, dropped: s.dropped })),
      };
    },

    /** Waits for what subscribers already hold. */
    drain: () => Promise.allSettled([...running]).then(() => {}),
  };
}
export type Bus = ReturnType<typeof createBus>;
