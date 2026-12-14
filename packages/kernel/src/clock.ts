import type { Rooms } from "./rooms";

// The host's clock (docs/reference/threads/rooms/clock.mdx): it reads no bars and decides nothing. It only looks at the time.

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** An interval's length in ms, or null for an invalid interval name. */
export function clockMs(interval: string): number | null {
  const m = /^([1-9][0-9]*)([smhdw])$/.exec(interval);
  return m ? Number(m[1]) * UNIT_MS[m[2]!]! : null;
}

/** Throws if interval is invalid; returns duration in ms. */
export function intervalMs(interval: string): number {
  const ms = clockMs(interval);
  if (ms === null) throw new Error(`unknown bar interval: ${interval}`);
  return ms;
}

/** The clock room a whole number of milliseconds fits into: at least `clock.1s`. */
export function clockFor(ms: number): string {
  return `clock.${Math.max(1, Math.ceil(ms / 1000))}s`;
}

/**
 * Publishes `clock.<interval>` for every interval a listener names.
 */
export function startClockRooms(deps: {
  rooms: Pick<Rooms, "wanted" | "publish">;
  tickMs: number;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const ticks = new Map<string, number[]>();
  function tick() {
    const at = now();
    for (const { room, last } of deps.rooms.wanted("host")) {
      const ms = room.startsWith("clock.") ? clockMs(room.slice(6)) : null;
      if (!ms) continue;
      const boundary = Math.floor(at / ms) * ms;
      const kept = ticks.get(room);
      if (!kept) {
        ticks.set(room, []);
        continue;
      }
      const prev = kept.at(-1) ?? boundary - ms;
      if (boundary <= prev) continue;
      for (let t = Math.max(prev + ms, boundary - last * ms); t <= boundary; t += ms) kept.push(t);
      kept.splice(0, Math.max(0, kept.length - last));
      deps.rooms.publish(
        { thread: "host", instanceId: null, source: "host" },
        room,
        kept.map((t) => ({ interval: room.slice(6), time: t })).reverse(),
        { time: boundary },
      );
    }
    for (const room of ticks.keys()) if (!deps.rooms.wanted("host").some((w) => w.room === room)) ticks.delete(room);
  }
  const timer = setInterval(tick, deps.tickMs);
  return { stop: () => clearInterval(timer), tick };
}
