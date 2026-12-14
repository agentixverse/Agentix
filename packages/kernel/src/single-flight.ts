/**
 * Work keyed by what it's about: a second start while the first runs is skipped, and drain() waits for what's running.
 *
 * Owns:    —
 * Offers:  singleFlight
 * Asks:    —
 * Status:  built
 */
import { stopIfBroken } from "./broken";
export function singleFlight(log: (event: string, detail?: Record<string, unknown>) => void) {
  const running = new Map<string, Promise<void>>();
  return {
    run(key: string, work: () => Promise<void>) {
      if (running.has(key)) return;
      const p = work()
        .catch((error) => {
          stopIfBroken(error);
          log("unit-failed", { unit: key, reason: (error as Error).message });
        })
        .finally(() => running.delete(key));
      running.set(key, p);
    },
    drain: () => Promise.allSettled([...running.values()]).then(() => {}),
  };
}
