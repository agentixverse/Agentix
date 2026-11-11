import type { Bus } from "./bus";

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
