/**
 * A thread's way onto the bus: env.bus.publish, checked by the router against the manifest's subjects with {orb} filled in, and delivery of what it subscribes to by calling its worker.
 *
 * Owns:    —
 * Offers:  —
 * Asks:    host's router, through ports
 * Today:   BINDINGS.bus in host-old/src/sandbox/bindings.ts; the /publish route and the delivery in host-old/src/sandbox/sandboxes.ts
 * Spec:    docs/threads/bus.mdx#who-may-publish-and-subscribe
 * Status:  built (1.3), moving
 */
export {};
