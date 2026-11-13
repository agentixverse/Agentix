// The gate (docs/reference/threads/errors.mdx, "The gate", rules 7 to 10): when a thread says
// `rate_limited`, its gate shuts for the wait the venue gave. One gate per thread, across every orb using
// it; on a paper orb, that orb's alone. Moved here from sandboxes.ts unchanged (build plan 6.2a), so the
// old calls and `call` share one gate per thread.

const FIRST_WAIT_MS = 1_000;
const LONGEST_GUESS_MS = 60_000;

export type Gate = { until: number; waitMs: number; since: number };
export type GateKey = { thread: string; orb_id: number };

export function createGates(deps: { onPaper: (orbId: number) => boolean; maxMs?: number; log: (event: string, detail?: Record<string, unknown>) => void; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const maxMs = deps.maxMs ?? 300_000;
  const gates = new Map<string, Gate>();
  const key = (s: GateKey) => (s.orb_id !== 0 && deps.onPaper(s.orb_id) ? `${s.thread}:${s.orb_id}` : s.thread);
  const shut = (s: GateKey) => {
    const gate = gates.get(key(s));
    return gate && gate.until > now() ? gate : null;
  };
  return {
    maxMs,
    /** The gate while it is shut, or null. */
    shut,
    /** Past the venue's say, at most the longest we'd wait. With no say, it starts small and doubles (rules 7 and 8). */
    shutFor(s: GateKey, retryAfterMs?: number) {
      const was = gates.get(key(s));
      const waitMs = Math.min(retryAfterMs ?? (was ? was.waitMs * 2 : FIRST_WAIT_MS), retryAfterMs ? maxMs : LONGEST_GUESS_MS);
      gates.set(key(s), { until: now() + waitMs, waitMs, since: was?.since ?? now() });
      deps.log("gate-shut", { thread: s.thread, wait_ms: waitMs });
    },
    /** An answer after the wait is what ends it. One during it, such as a close's, doesn't: the venue said how long. */
    answered(s: GateKey) {
      if (!shut(s)) gates.delete(key(s));
    },
    /** When the gate first shut, if it was ever shut and not yet opened by an answer. */
    since: (s: GateKey) => gates.get(key(s))?.since,
  };
}
export type Gates = ReturnType<typeof createGates>;
