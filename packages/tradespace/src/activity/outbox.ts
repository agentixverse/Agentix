/**
 * Anything done after a commit: queue a job, stop a worker, send a notice. The work is written in the same transaction as the change; a dispatcher carries it out after the commit, and again at every boot until it is done.
 *
 * Owns:    outbox
 * Offers:  later(tx, work), dispatch()
 * Asks:    —
 * Today:   requeueUnconnected in host-old/src/tradespace/connect.ts (the orbs' own requeue step at boot)
 * Today:   the stopSandboxes call after archiveOrb in host-old/src/composition/host.ts
 * Today:   createTest in host-old/src/reflex/commands.ts: a crash between its commit and adding its job leaves the test queued forever
 * Spec:    context/architecture/design-review.md (2.4: doing things after a commit)
 * Status:  to build
 * Note:    the transactional outbox pattern: one mechanism instead of a special step per case, so recovery's special steps go
 */
export {};
