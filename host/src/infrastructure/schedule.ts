/**
 * When work happens, kept as repeatable jobs in the queue so a restart keeps every schedule: each deployment at its bar's close; reconciliation on a slow schedule, and after fills; the sweep; idle workers stopped; thread releases discovered again, locally and from the remote registry. The jobs are rebuilt from what should exist (live deployments, open orbs), so a schedule nobody needs is removed. Journal entries wake everything else.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    bunqueue upsertJobScheduler, removeJobScheduler, getJobSchedulers
 * Today:   the beat in host-old/src/composition/host.ts: one in-memory 1-second timer, lost on a crash
 * Was:     infrastructure/cron/trading/trade-cycler.ts (repeatable jobs reconciled every 5 minutes)
 * Was:     services/trading/mission-population.ts (the desired schedules, as pure maths)
 * Was:     infrastructure/cron/system/thread-discovery.ts
 * Was:     infrastructure/cron/system/thread-cleanup.ts
 * Spec:    docs/threads/trust.mdx
 * Status:  built as a timer; to rebuild as queue schedules
 * Note:    that bunqueue keeps schedules across a kill -9 is to be proved by a test, as durable adds were
 */
export {};
