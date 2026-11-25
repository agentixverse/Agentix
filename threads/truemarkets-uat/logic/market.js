/**
 * Market room and bar-store helpers for `truemarkets-uat` on `agentix:thread`.
 * Mirrors `threads/binance-testnet/logic/market.js`.
 */

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
export const msOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
const CHUNK = 500;

export function assetsOfWord(word) {
  return word.split("-").map((part) => (part.includes("+") ? part.split("+").map(decodeURIComponent) : decodeURIComponent(part)));
}

export const barItem = (t, ms, body) => ({ time: t, visible_at: t + ms, body });

const chunkKey = (interval, assets, start) => `bars/${interval}/${JSON.stringify(assets)}/${start}`;

export async function keptBars(store, { assets, interval, from, to }, fetchVenue, { keepFetched = true, now = Date.now() } = {}) {
  const ms = msOf(interval);
  const end = Math.min(to, Math.floor(now / ms) * ms);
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

export function barList(items, last) {
  const newest = items.slice(-last).reverse();
  const top = newest[0];
  return [
    newest.map((i) => ({ time: i.time, ...i.body })),
    top ? { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) } : { time: Date.now() },
  ];
}
