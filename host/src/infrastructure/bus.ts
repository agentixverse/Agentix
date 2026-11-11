/**
 * The bus: one primitive, a message on a subject; publish, request and reply, latest value and a durable log as patterns on it. In memory, with a SQLite log for what must arrive, and a bounded queue per subscriber.
 *
 * Owns:    bus_log
 * Offers:  createBus, subjectMatches, deliveryOf
 * Asks:    —
 * Today:   host-old/src/infrastructure/bus.ts
 * Spec:    docs/reference/threads/rooms/overview.mdx
 * Spec:    context/build-plan.md (S3: the router pushes far faster than bars need)
 * Status:  built (1.3), moving
 * Gap:     the log is never trimmed
 */
export {};
