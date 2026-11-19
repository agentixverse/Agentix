/* Made by packages/spec/build.ts from schemas/message.schema.json. Don't edit: run `bun run build` there. */

/**
 * One body in a fixed envelope. Each new message replaces the last.
 */
export type Message = AList | AnError;

export interface AList {
  /**
   * The room's name.
   */
  room: string;
  /**
   * The release that published it.
   */
  source: string;
  /**
   * When it was published.
   */
  sent: number;
  /**
   * When the newest item, index 0, was true at its source, in epoch ms.
   */
  time: number;
  /**
   * When the thread could first know it. Left out when it is the same as `time`. A replay hands messages over in this order.
   */
  visible_at?: number;
  /**
   * The room's list, newest first: index 0 is the latest. Each item fits the room's schema. A new message replaces the last whole.
   */
  body: unknown[];
}
export interface AnError {
  /**
   * The room's name.
   */
  room: string;
  /**
   * The release that published it.
   */
  source: string;
  /**
   * When it was published.
   */
  sent: number;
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
