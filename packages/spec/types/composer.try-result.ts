/* Made by packages/spec/build.ts from schemas/composer.try-result.schema.json. Don't edit: run `bun run build` there. */

/**
 * Envelope bound to `as` when a `call` leaf sets `try: true`.
 */
export type ComposerTryResult = Ok | Err;

export interface Ok {
  ok: true;
  value: unknown;
  error: null;
}
export interface Err {
  ok: false;
  value: null;
  error: {
    kind: "refused" | "timeout" | "rate_limited" | "unauthorized" | "venue_down" | "skipped_in_test" | "failed";
    message: string;
  };
}
