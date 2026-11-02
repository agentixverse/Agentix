/**
 * Anything done after a commit: queue a job, stop a worker, send a notice. The intent is written in the same transaction as the change; a dispatcher carries it out after the commit, and again at boot until it is done.
 *
 * Owns:    outbox
 * Offers:  later(tx, effect), dispatch()
 * Today:   four separate answers: the orbs' requeue step at boot, worker stops after archive, a reap at boot, and nothing at all for a queued test (a crash between its commit and its job leaves it queued forever)
 * Spec:    the transactional outbox pattern
 * Status:  to build
 */
export {};
