/**
 * Which threads are attached to an orb, and threadFor(orb, capability): the one answer to 'which thread does this here?'
 *
 * Owns:    threads, the attachment machine
 * Offers:  attach, detach, threadsOf, threadFor
 * Asks:    —
 * Today:   host/src/tradespace/orbs.ts, door.threadFor, the network-thread SQL in sandboxes.ts, the readBars lookup: three lookups for one fact
 * Spec:    —
 * Status:  to merge
 */
export {};
