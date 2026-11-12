/**
 * The small values the strategy's shapes share: a duration, a formula, a title, a connection's name.
 *
 * Spec: docs/reference/composer/strategy-file.mdx, rules 6, 7, 9 and 10
 */
import { z } from "zod";

export const Duration = z
  .string()
  .regex(/^[1-9][0-9]*[smhdw]$/)
  .describe("A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.");

export const Formula = z.string().min(1).describe("A CEL formula.");

/** A field written as a formula in place of a value. */
export const Cel = z.strictObject({ cel: Formula }).meta({ title: "a formula" }).describe("A CEL formula whose answer is the field's value.");

export const Title = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9 -]*$/)
  .describe("Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.");

/** No lookahead in the pattern, since Rust's `regex` crate has none: the two reserved names are a `not`. */
export const ConnectionName = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .refine((n) => n !== "self" && n !== "event", "`self` and `event` are reserved")
  .meta({ not: { enum: ["self", "event"] } })
  .describe("Lowercase letters, digits and `_`, starting with a letter, and never `self` or `event`.");
