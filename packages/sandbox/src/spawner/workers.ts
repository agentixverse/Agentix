/**
 * One worker per release, thread, orb and sector: single-flight starts, readiness by ping, stop with escalation, orphans reaped, idle workers stopped.
 *
 * Owns:    the sandbox machine (in memory)
 * Offers:  get, stop, stopFor, stopAll, reapOrphans, list
 * Asks:    —
 * Today:   host-old/src/sandbox/sandboxes.ts
 * Was:     services/system/threads/thread-service.ts
 * Was:     services/system/threads/worker-registry.ts
 * Was:     infrastructure/cron/system/thread-cleanup.ts
 * Status:  built, moving
 */
export {};
