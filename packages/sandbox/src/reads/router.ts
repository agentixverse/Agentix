/**
 * The one way anything reads from a thread: scoped to an orb, archived orbs refused, the read's fingerprint kept, never its bars. The gateway, the reflex, agents, panels and extensions all read through here.
 *
 * Owns:    tape (fingerprints only, after 1.3)
 * Offers:  read(scope, uri), subscribe(scope, uri)
 * Asks:    runtime, ports.orbFacts
 * Today:   readSegment in host/src/reflex/tape.ts and the readBars closure in host/src/composition/host.ts
 * Spec:    docs/threads/spec.mdx#the-gateway
 * Status:  part built (1.3)
 * Gap:     a data thread has no orb: reads must take a scope with no orb, as blocks already do
 */
export {};
