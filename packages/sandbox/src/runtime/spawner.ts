/**
 * One worker per release, thread, orb and sector: single-flight starts, readiness by ping, stop with escalation, orphans reaped by command line, idle workers for no orb stopped.
 *
 * Owns:    the sandbox machine (in memory)
 * Offers:  get, stop, stopFor, stopAll, reapOrphans, list
 * Asks:    —
 * Today:   host/src/sandbox/sandboxes.ts
 * Spec:    —
 * Status:  built, moving
 */
export {};
