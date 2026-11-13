import type { Bus } from "./bus";
import type { Rooms } from "./rooms";

// The host's clock (docs/reference/threads/rooms/overview.mdx): it reads no bars and decides nothing. At each
// bar's close it publishes `bar.<interval>`, for venues that don't push; on a slower schedule it
// publishes `schedule.recheck`, for what can change with no event, such as a statement or a
// threshold's window. It only looks at the time.

export function startClock(deps: { bus: Bus; intervals: () => readonly { name: string; ms: number }[]; tickMs: number; recheckMs: number }) {
  const closes = new Map<string, number>();
  let recheck = Math.floor(Date.now() / deps.recheckMs);
  const timer = setInterval(() => {
    const now = Date.now();
    for (const { name, ms } of deps.intervals()) {
      const close = Math.floor(now / ms) * ms;
      const last = closes.get(name);
      closes.set(name, close);
      // A new interval waits for its next close: the one before it has passed.
      if (last !== undefined && close > last) deps.bus.publish({ source: "host", type: "clock.bar", subject: `bar.${name}`, time: close, body: { close } });
    }
    const r = Math.floor(now / deps.recheckMs);
    if (r > recheck) {
      recheck = r;
      deps.bus.publish({ source: "host", type: "clock.recheck", subject: "schedule.recheck", body: {} });
    }
  }, deps.tickMs);
  return () => clearInterval(timer);
}

// ── Clock rooms (docs/reference/threads/rooms/clock.mdx), build plan 6.2a ──

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** An interval's length, or null for a name that isn't one. `1s` is the shortest (clock rule 7): there is no smaller unit. */
export function clockMs(interval: string): number | null {
  const m = /^([1-9][0-9]*)([smhdw])$/.exec(interval);
  return m ? Number(m[1]) * UNIT_MS[m[2]!]! : null;
}

/** The clock room a whole number of milliseconds fits into: at least `clock.1s`. */
export function clockFor(ms: number): string {
  return `clock.${Math.max(1, Math.ceil(ms / 1000))}s`;
}

/**
 * The host publishes `clock.<interval>` for every interval a listener names, and none other. A tick falls
 * on a whole multiple of its interval since the epoch (rule 6), keeps that boundary as its `time` however
 * late it is sent (rule 9), and each message holds the room's recent ticks, as many as the longest `last`
 * asked for (rule 8). A boundary missed while the host was busy is still a tick of its own.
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
      // A room just joined starts at its next boundary: the one before has passed.
      if (!kept) {
        ticks.set(room, []);
        continue;
      }
      const prev = kept.at(-1) ?? boundary - ms;
      if (boundary <= prev) continue;
      for (let t = Math.max(prev + ms, boundary - last * ms); t <= boundary; t += ms) kept.push(t);
      kept.splice(0, Math.max(0, kept.length - last));
      deps.rooms.publish(
        { thread: "host", orb: 0, source: "host" },
        room,
        kept.map((t) => ({ id: String(t), time: t, body: { interval: room.slice(6) } })),
      );
    }
    for (const room of ticks.keys()) if (!deps.rooms.wanted("host").some((w) => w.room === room)) ticks.delete(room);
  }
  const timer = setInterval(tick, deps.tickMs);
  return { stop: () => clearInterval(timer), tick };
}
