/**
 * Typed rows: a query's result parsed by its owner's zod schema, so a row that doesn't fit is an error where it is read, never a cast. Each owner keeps the schema of its own rows.
 *
 * Owns:    —
 * Offers:  rows(schema, query), row(schema, query)
 * Asks:    —
 * Today:   87 casts on query results in host-old/src, such as .get() as Deployment
 * Was:     infrastructure/database/schema.ts (one Zod schema typing every row)
 * Was:     infrastructure/database/turso-connection.ts (TypedJsonColumnsPlugin)
 * Spec:    context/build-plan.md
 * Status:  to build
 * Note:    the build plan's ratchet counts casts; each step that touches a query replaces its cast with a schema
 */
export {};
