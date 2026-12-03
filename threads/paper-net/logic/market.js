/**
 * What a market thread does with its rooms and its store, on `agentix:thread` (build plan 6.2c). Kept in
 * the thread's own release: the kit supplies only its five exports.
 *
 *   Rooms: a bar room publishes when its clock room arrives, the list of recent closed bars, as long as
 *   the longest `last` (bar rules 1 to 3). A quote room publishes the newest quote.
 *   Store: every bar published is kept, in chunks of 500 by interval and asset list, and `bars` is served
 *   from it, filling gaps from the venue (bar rule 4; bars rule 4). What it fetched is kept too, unless the
 *   venue is the thread's own generator, as on paper, where keeping it buys nothing.
 *
 * Spec: docs/reference/threads/rooms/bar.mdx, tools/bars.mdx, bindings/store.mdx, kit/thread.mdx.
 */

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
export const msOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const CHUNK = 500;

/** The asset list a room name's one word stands for: parts joined by `-`, each with `%`, `-`, `.` and `*` escaped. */
export function assetsOfWord(word) {
  return word.split("-").map((part) => (part.includes("+") ? part.split("+").map(decodeURIComponent) : decodeURIComponent(part)));
}

/** A bar as an item of its room: its time is its open time, and it is known when it closes. */
export const barItem = (t, ms, body) => ({ time: t, visible_at: t + ms, body });

const chunkKey = (interval, assets, start) => `bars/${interval}/${JSON.stringify(assets)}/${start}`;

/**
 * Closed bars in [from, to), oldest first, from the store, with any gap filled by `fetchVenue(from, to)`
 * (which answers items), and kept unless `keepFetched` is false. Without a store, straight from the venue.
 */
export async function keptBars(store, { assets, interval, from, to }, fetchVenue, { keepFetched = true, now = Date.now() } = {}) {
  const ms = msOf(interval);
  const end = Math.min(to, Math.floor(now / ms) * ms); // only closed bars
  if (end <= from) return [];
  if (!store) return (await fetchVenue(from, end)).filter((i) => i.time >= from && i.time < end);
  const span = CHUNK * ms;
  const out = [];
  for (let start = Math.floor(from / span) * span; start < end; start += span) {
    const key = chunkKey(interval, assets, start);
    const kept = JSON.parse((await store.get(key)) ?? "[]");
    const lo = Math.max(from, start);
    const hi = Math.min(end, start + span);
    const have = new Set(kept.map((i) => i.time));
    let missing = false;
    for (let t = Math.ceil(lo / ms) * ms; t < hi; t += ms) if (!have.has(t)) missing = true;
    let items = kept;
    if (missing) {
      const fetched = await fetchVenue(lo, hi);
      const byTime = new Map(kept.map((i) => [i.time, i]));
      for (const i of fetched) if (!byTime.has(i.time)) byTime.set(i.time, i);
      items = [...byTime.values()].sort((a, b) => a.time - b.time);
      if (fetched.length && keepFetched) await store.put(key, JSON.stringify(items));
    }
    for (const i of items) if (i.time >= lo && i.time < hi) out.push(i);
  }
  return out;
}

/** Keeps bars just published, so `bars` serves what the room said (bar rule 4). */
export async function keep(store, { assets, interval }, items) {
  if (!store || !items.length) return;
  const span = CHUNK * msOf(interval);
  const byChunk = new Map();
  for (const i of items) {
    const start = Math.floor(i.time / span) * span;
    byChunk.set(start, [...(byChunk.get(start) ?? []), i]);
  }
  for (const [start, adding] of byChunk) {
    const key = chunkKey(interval, assets, start);
    const kept = new Map(JSON.parse((await store.get(key)) ?? "[]").map((i) => [i.time, i]));
    let changed = false;
    for (const i of adding) if (!kept.has(i.time)) (kept.set(i.time, i), (changed = true));
    if (changed) await store.put(key, JSON.stringify([...kept.values()].sort((a, b) => a.time - b.time)));
  }
}

/**
 * The thread's side of its market rooms. `rooms` is what `onRooms` last said. On a clock message, each
 * bar room of that interval publishes its recent closed bars, and on `quoteClock` each quote room its
 * newest quote. A room nobody joined isn't published (kit/thread rule 1).
 */
/**
 * A bar room's message from the store's bars, oldest first: the newest `last`, newest first, each with its
 * open time, and the envelope's times from the newest (bar rules 1 and 3). `publish(room, ...barList(...))`.
 */
export function barList(items, last) {
  const newest = items.slice(-last).reverse();
  const top = newest[0];
  return [newest.map((i) => ({ time: i.time, ...i.body })), top ? { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) } : { time: Date.now() }];
}

export function marketRooms({ name, bars, quote, quoteClock }) {
  let rooms = [];
  return {
    onRooms(next) {
      rooms = next;
    },
    async on(room, ticks, env, publish) {
      if (!room.startsWith("clock.")) return;
      const interval = room.slice("clock.".length);
      const tick = ticks[0]?.time ?? Date.now();
      for (const r of rooms) {
        if (!r.name.startsWith(`market.${name}.`)) continue;
        const assets = assetsOfWord(r.assets);
        if (r.name.endsWith(`.bar.${interval}`)) {
          const ms = msOf(interval);
          const list = await bars({ assets, interval, from: tick - r.last * ms, to: tick }, env);
          if (list.length) publish(r.name, ...barList(list, r.last));
        } else if (r.name.endsWith(".quote") && interval === quoteClock) {
          const q = await quote({ assets }, env);
          publish(r.name, [q], { time: q.as_of });
        }
      }
    },
  };
}
