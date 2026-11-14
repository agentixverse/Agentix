/* Made by packages/spec/build.ts from schemas/message.schema.json. Don't edit: run `bun run build` there. */

/**
 * What a room sends: its recent items, or an error.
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
   * The list of recent items, oldest first. Absent when the room sends [an error](/reference/threads/errors).
   */
  items: AnItem[];
}
/**
 * One entry in a room's list.
 */
export interface AnItem {
  /**
   * Unique in its room, chosen by the thread. A closed bar's id is its open time.
   */
  id: string;
  /**
   * When it was true at its source, in epoch ms.
   */
  time: number;
  /**
   * When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order.
   */
  visible_at?: number;
  body: unknown;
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
