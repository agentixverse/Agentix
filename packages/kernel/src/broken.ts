/**
 * A rule of our own broke, so the money record can't be trusted: the host stops, loudly, and boot
 * recovery picks up. An error from outside is never one of these.
 *
 * Owns:    —
 * Offers:  BrokenRule, onBrokenRule, stopIfBroken
 * Asks:    —
 * Spec:    docs/concepts/failures.mdx#what-may-stop-the-host
 * Status:  built
 */
export class BrokenRule extends Error {}

let stopping: ((error: BrokenRule) => void) | null = null;

/** What the host does about one. Until it says, nothing: a test of one part has no host to stop. */
export function onBrokenRule(fn: ((error: BrokenRule) => void) | null) {
  stopping = fn;
}

/** A part's catch asks this first: its own trouble is logged, and only this stops everything. */
export function stopIfBroken(error: unknown) {
  if (error instanceof BrokenRule) stopping?.(error);
}
