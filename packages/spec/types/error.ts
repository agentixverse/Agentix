/* Made by packages/spec/build.ts from schemas/error.schema.json. Don't edit: run `bun run build` there. */

/**
 * The one shape for a thread that can't answer.
 */
export interface Error {
  error: ErrorBody;
}
export interface ErrorBody {
  /**
   * A closed list. A thread says the first four; the host adds `invalid` and `timeout`.
   */
  kind: "rate_limited" | "unauthorized" | "venue_down" | "refused" | "invalid" | "timeout";
  /**
   * What went wrong, in words.
   */
  message: string;
  /**
   * With `rate_limited`: how long the venue said to wait.
   */
  retry_after_ms?: number;
}
