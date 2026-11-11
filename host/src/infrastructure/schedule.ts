/**
 * When work happens, kept as repeatable jobs in the queue so a restart keeps every schedule: each deployment at its bar's close; reconciliation on a slow schedule, and after fills; the sweep; idle workers stopped; thread releases discovered again, locally and from the remote registry. The jobs are rebuilt from what should exist (live deployments, open orbs), so a schedule nobody needs is removed. Journal entries wake everything else.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    bunqueue upsertJobScheduler, removeJobScheduler, getJobSchedulers
 * Today:   host-old/src/infrastructure/clock.ts: publishes bar.<interval> at each close and schedule.recheck, in memory; boot catches up what it missed
 * Was:     infrastructure/cron/trading/trade-cycler.ts (repeatable jobs reconciled every 5 minutes)
 * Was:     services/trading/mission-population.ts (the desired schedules, as pure maths)
 * Was:     infrastructure/cron/system/thread-discovery.ts
 * Was:     infrastructure/cron/system/thread-cleanup.ts
 * Spec:    docs/reference/threads/trust.mdx
 * Status:  built as the clock (1.3); to rebuild as queue schedules
 * Note:    that bunqueue keeps schedules across a kill -9 is to be proved by a test, as durable adds were
 */
export {};
