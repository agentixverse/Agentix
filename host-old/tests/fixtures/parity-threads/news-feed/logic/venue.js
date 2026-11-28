/**
 * What a test venue does with its rooms, on `agentix:thread` (build plan 6.2e). Copied into each fixture
 * thread's `logic/`, since a release holds only its own code; edit it here, and `bun tests/fixtures/copy-venue.ts`
 * puts the copies back.
 *
 *   On each clock message it publishes, for the rooms somebody joined: its bar rooms of that clock's
 *   interval, their recent closed bars (bar rules 1 to 3); its quote rooms, the newest quote; and on
 *   `clock.1s`, its statement and its data rooms' newest items. A room nobody joined isn't published.
 *   Each message is a list, newest first, with the envelope's times from index 0 (rooms rule 1, 6.7e).
 *
 * A fixture writes its answers plainly: `bars` may answer `[t, open, high, low, close, volume]` tuples,
 * which become items here.
 */
import { publish, publishError, Says } from "agentix:thread";

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
export const msOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];

/** A list's word in a room name, back to its assets (rooms "Naming"). */
export const assetsOfWord = (word) => word.split("-").map((part) => (part.includes("+") ? part.split("+").map(decodeURIComponent) : decodeURIComponent(part)));

/** A bar tuple as an item. */
export const barItem = ([t, open, high, low, close, volume], ms) => ({ time: t, visible_at: t + ms, body: { open, high, low, close, volume } });

/**
 * How long a thread waits before its next routine clock-driven read while its venue says `rate_limited`
 * (errors rule 11): the venue's wait when it gave one, at most 5 minutes (rule 7), otherwise 1 second doubling
 * to at most 60 (rule 8), starting again once a read succeeds. Only routine reads wait: never a close, a cancel or a stop.
 */
export function backoff(now = Date.now) {
  let until = 0;
  let waitMs = 0;
  return {
    ready: (at = now()) => at >= until,
    // `at` is when the refused read was asked: the wait runs from the ask, so the clock tick it ends on isn't missed.
    said(error, at = now()) {
      if (!(error instanceof Says) || error.kind !== "rate_limited") return;
      waitMs = error.retry_after_ms ? Math.min(error.retry_after_ms, 300_000) : waitMs ? Math.min(waitMs * 2, 60_000) : 1_000;
      until = at + waitMs;
    },
    answered() {
      until = 0;
      waitMs = 0;
    },
  };
}

/** Two lists the same. */
export const sameAssets = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A thread definition from plain answers. `serves` are its tools; `bars` may answer tuples. `statement`
 * is published on `clock.1s` when given; `data` is `{ topic: (now) => items }`, the newest items said
 * on `clock.1s`. `more(room, env)` runs on each clock message after the rest.
 */
export function venue({ serves = {}, tools = {}, statement, data = {}, more, quoteEvery = "1s", now = Date.now }) {
  let rooms = [];
  // One wait per read: a refused statement doesn't hold back a bar that is answering, nor does that bar's answer end it.
  const waits = new Map();
  const waitOf = (room) => waits.get(room) ?? waits.set(room, backoff(now)).get(room);
  const bars = serves.bars
    ? async (input, env) => {
        const out = await serves.bars(input, env);
        const ms = msOf(input.interval);
        if (Array.isArray(out)) return { items: out.map((b) => barItem(b, ms)) };
        if (Array.isArray(out?.bars)) return { items: out.bars.map((b) => barItem(b, ms)), ...(out.simulated ? { simulated: true } : {}) };
        return out;
      }
    : undefined;
  // A fixture says its items plainly, oldest first, as `{ time, visible_at?, body }`; a room's message is
  // their bodies newest first, a bar's with its time, and the envelope's times are the newest's.
  const say = (room, work, { withTime = false, routine = false, at = now() } = {}) => {
    const wait = waitOf(room);
    return work().then(
      (items) => {
        if (routine) wait.answered();
        if (!items?.length) return;
        const newest = [...items].reverse();
        const top = newest[0];
        publish(room, newest.map((i) => (withTime ? { time: i.time, ...i.body } : i.body)), { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) });
      },
      (error) => {
        if (routine) wait.said(error, at);
        if (error instanceof Says && error.kind) publishError(room, error);
      },
    );
  };
  return {
    tools,
    serves: { ...serves, ...(bars ? { bars } : {}), ...(statement ? { statement } : {}) },
    onRooms(next) {
      rooms = next;
    },
    async on(room, ticks, env) {
      if (!room.startsWith("clock.")) return;
      const interval = room.slice("clock.".length);
      const tick = ticks[0]?.time ?? Date.now();
      const jobs = [];
      // A venue that said wait isn't asked again on the clock until it has waited (errors rule 11).
      // Timed by the tick, so a wait ends on the tick it is due and not one later.
      const asks = (room) => waitOf(room).ready(tick);
      for (const r of rooms) {
        if (r.name.startsWith("market.") && r.assets) {
          const assets = assetsOfWord(r.assets);
          if (!asks(r.name)) continue;
          if (bars && r.name.endsWith(`.bar.${interval}`)) {
            const ms = msOf(interval);
            // The most recent closed bars it has, as many as asked: a feed that stopped still says its last ones.
            jobs.push(say(r.name, async () => (await bars({ assets, interval, from: tick - Math.max(r.last, 60) * ms, to: tick }, env)).items.filter((i) => i.time + ms <= tick).slice(-r.last), { withTime: true, routine: true, at: tick }));
          } else if (serves.quote && r.name.endsWith(".quote") && interval === quoteEvery) {
            jobs.push(say(r.name, async () => {
              const q = await serves.quote({ assets }, env);
              return q && q.as_of ? [{ time: q.as_of, body: q }] : [];
            }, { routine: true, at: tick }));
          }
        }
        if (interval === "1s" && r.name.startsWith("data.")) {
          const topic = r.name.split(".").at(-1);
          if (data[topic]) jobs.push(say(r.name, async () => data[topic](Date.now(), env)));
        }
      }
      if (statement && interval === "1s" && asks("statement.{thread}.{orb}")) {
        jobs.push(say("statement.{thread}.{orb}", async () => {
          const s = await statement({}, env);
          return [{ time: s.as_of, body: s }];
        }, { routine: true, at: tick }));
      }
      await Promise.all(jobs);
      if (more) await more(room, env);
    },
  };
}
