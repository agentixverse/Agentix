/**
 * The one way anything reads from a thread: scoped to an orb, or to no orb for a data thread; archived orbs refused; each read's fingerprint kept under its hash.
 *
 * Owns:    tape
 * Offers:  read(scope, uri), subscribe(scope, uri)
 * Asks:    mcp/client, ports
 * Today:   readSegment in host-old/src/reflex/tape.ts
 * Today:   the readBars closure in host-old/src/composition/host.ts
 * Was:     services/strategy/thread-tape-service.ts
 * Spec:    docs/threads/spec.mdx#the-gateway
 * Spec:    docs/concepts/tape-and-clock.mdx#the-tape
 * Status:  part built (1.3)
 */
export {};
