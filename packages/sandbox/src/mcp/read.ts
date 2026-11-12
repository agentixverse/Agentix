/**
 * The one way anything reads from a thread: scoped to an orb, or to no orb for a data thread; archived orbs refused; each read's fingerprint kept under its hash.
 *
 * Owns:    tape
 * Offers:  read(scope, uri), subscribe(scope, uri)
 * Asks:    mcp/client, ports
 * Today:   readBars in host-old/src/reflex/bars.ts
 * Today:   the readBars closure in host-old/src/composition/host.ts
 * Was:     services/strategy/thread-tape-service.ts
 * Spec:    docs/reference/threads/tools/overview.mdx
 * Spec:    docs/reference/threads/capabilities/market-data.mdx
 * Status:  part built (1.3)
 */
export {};
