/**
 * Typed rows: a query's result parsed by its owner's zod schema, so a row that doesn't fit is an error where it is read, never a cast. Each owner keeps the schema of its own rows.
 *
 * Owns:    —
 * Offers:  rows(schema, result), row(schema, result)
 * Asks:    —
 * Today:   casts on query results in host-old/src, such as .get() as Deployment; the ratchet in host-old/tests/rules.test.ts counts them
 * Was:     infrastructure/database/schema.ts (one Zod schema typing every row)
 * Was:     infrastructure/database/turso-connection.ts (TypedJsonColumnsPlugin)
 * Spec:    context/build-plan.md
 * Status:  built; each step that touches a query replaces its cast with a schema
 */
import type { z } from "zod";

/** One row, or null when the query found none. */
export const row = <S extends z.ZodType>(schema: S, result: unknown): z.output<S> | null => (result == null ? null : schema.parse(result));

/** Every row the query found. */
export const rows = <S extends z.ZodType>(schema: S, result: readonly unknown[]): z.output<S>[] => result.map((r) => schema.parse(r));
