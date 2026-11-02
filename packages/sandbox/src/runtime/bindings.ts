/**
 * The HOST binding a thread talks through: storage, secrets, read:orb, journal:fills, each only if the manifest asks.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    storage, secrets, reads, ports.orbFacts
 * Today:   hostSide in host/src/sandbox/sandboxes.ts
 * Spec:    docs/threads/spec.mdx#what-the-host-gives-a-thread
 * Status:  part built
 */
export {};
