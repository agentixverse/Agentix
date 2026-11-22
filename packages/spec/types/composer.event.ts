/* Made by packages/spec/build.ts from schemas/composer.event.schema.json. Don't edit: run `bun run build` there. */

/**
 * Everything that can change a strategy, one at a time.
 */
export type ComposerEvent = Data | Connection | Clock | ScoutState | Deployment | Edit | VenueGone;

export interface Data {
  /**
   * From a room: its newest list, or its error.
   */
  kind: "data";
  /**
   * The event's id. An ask's id is made from it (runtime rule 8).
   */
  id: string;
  /**
   * The room's name.
   */
  room: string;
  /**
   * The room's newest-first list of items, index 0 the latest.
   */
  body?: unknown[];
  /**
   * Milliseconds since the epoch.
   */
  time?: number;
  /**
   * Milliseconds since the epoch, when it differs from time.
   */
  visible_at?: number;
  /**
   * The thread's error, in place of body.
   */
  error?: {
    kind: string;
    message: string;
  };
}
export interface Connection {
  /**
   * From a connection: a door answer, a scout tool call, or a mission event.
   */
  kind: "connection";
  /**
   * The event's id.
   */
  id: string;
  /**
   * The connection that carries this message (a trade connection, `scout`, or `mission`).
   */
  connection: string;
  way?: "in";
  /**
   * Milliseconds since the epoch.
   */
  time?: number;
  body?: unknown;
  /**
   * The thread's error, in place of body.
   */
  error?: {
    kind: string;
    message: string;
    code?: string;
    ask?: string;
  };
}
export interface Clock {
  /**
   * From a clock room: a tick.
   */
  kind: "clock";
  /**
   * The event's id. An ask's id is made from it (runtime rule 8).
   */
  id: string;
  /**
   * The clock room, such as `clock.1s`.
   */
  room: string;
  /**
   * The boundary the tick ended on.
   */
  time: number;
}
export interface ScoutState {
  kind: "scout_state";
  id: string;
  /**
   * Whether the scout is unavailable; the newest state is read at the start of each cycle.
   */
  scout_down: boolean;
}
export interface Deployment {
  kind: "deployment";
  id: string;
  /**
   * The deployment's state; the newest state is read at the start of each cycle.
   */
  state: "deployed" | "paused" | "winding_down";
}
export interface Edit {
  /**
   * From the user, in the app: the same four tools, by hand.
   */
  kind: "edit";
  /**
   * The event's id. An ask's id is made from it (runtime rule 8).
   */
  id: string;
  /**
   * The mission it acts in.
   */
  mission: number;
  /**
   * One of the four block tools.
   */
  tool: "select" | "read" | "fill" | "set";
  input: unknown;
}
export interface VenueGone {
  kind: "venue_gone";
  id: string;
  gone: {
    ask: string;
    by_us: boolean;
  }[];
}
