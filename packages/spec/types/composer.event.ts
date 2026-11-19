/* Made by packages/spec/build.ts from schemas/composer.event.schema.json. Don't edit: run `bun run build` there. */

/**
 * Everything that can change a strategy, one at a time.
 */
export type ComposerEvent = Data | Door | Clock | ScoutState | Agent | Edit | Mission;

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
   * The room's recent items, oldest first.
   */
  items?: {
    id: string;
    /**
     * Milliseconds since the epoch.
     */
    time: number;
    /**
     * Milliseconds since the epoch.
     */
    visible_at?: number;
    body: unknown;
  }[];
  /**
   * The thread's error, in place of items.
   */
  error?: {
    kind: string;
    message: string;
  };
}
export interface Door {
  /**
   * From the door: the state of an action a block asked for.
   */
  kind: "door";
  /**
   * The event's id. An ask's id is made from it (runtime rule 8).
   */
  id: string;
  /**
   * The id of the ask this answers.
   */
  ask: string;
  /**
   * The action's state, as the door has it.
   */
  status: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
  /**
   * How much has filled, in the base's smallest unit.
   */
  filled?: string;
  /**
   * The trade's id, once the door gives one.
   */
  trade?: string;
  /**
   * Why, when refused or failed.
   */
  reason?: string;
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
export interface Agent {
  /**
   * From the scout, through one of its four block tools.
   */
  kind: "agent";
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
export interface Mission {
  /**
   * From the host, on the strategy's explore schedule: start a mission.
   */
  kind: "mission";
  /**
   * The event's id. An ask's id is made from it (runtime rule 8).
   */
  id: string;
  /**
   * The new mission's id, minted by the host.
   */
  mission: number;
}
