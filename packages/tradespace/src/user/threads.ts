/**
 * The threads attached to an orb, and threadFor(orb, capability): the one answer to 'which thread does this here?'
 *
 * Owns:    threads, the attachment machine
 * Offers:  —
 * Asks:    —
 * Today:   the attach and detach in host-old/src/tradespace/orbs.ts
 * Today:   threadFor in host-old/src/trading/door.ts
 * Today:   the network-thread SQL in host-old/src/sandbox/sandboxes.ts
 * Was:     services/user/tradespace-service.ts (threads)
 * Spec:    docs/concepts/threads.mdx
 * Status:  to merge: three lookups for one fact
 */
export {};
