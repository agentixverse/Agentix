/* Made by packages/spec/build.ts from schemas/connection.schema.json. Don't edit: run `bun run build` there. */

/**
 * A named source the blocks read: a value, a room, a tool's answer, or the thread its orders go to; or the scout, the journal or the mission, under their fixed names.
 */
export type Connection =
  ValueWritten | ValueOpen | ValueScout | Room | Function | TradeSpot | Scout | Journal | Mission;

export interface ValueWritten {
  /**
   * A JSON Schema for the value.
   */
  value: {
    [k: string]: unknown;
  };
  /**
   * Fixed in the file.
   */
  set_by: "written";
  is: unknown;
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface ValueOpen {
  /**
   * A JSON Schema for the value.
   */
  value: {
    [k: string]: unknown;
  };
  /**
   * Filled by the user or the scout before deploy.
   */
  set_by: "open";
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface ValueScout {
  /**
   * A JSON Schema for the value.
   */
  value: {
    [k: string]: unknown;
  };
  /**
   * Picked by the scout when a block asks, inside the schema's bounds.
   */
  set_by: "scout";
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface Room {
  /**
   * The room's name, with `{assets}` in place of the list of assets.
   */
  room: string;
  /**
   * The lists of assets, one room per list. At most 1,000.
   *
   * @minItems 1
   * @maxItems 1000
   */
  assets?: [[string, ...string[]], ...[string, ...string[]][]];
  /**
   * How many items it wants. Required.
   */
  last: number;
  /**
   * When its messages wake a block. `each` when left out.
   */
  wake?:
    | "each"
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        every: string;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        all: string;
      };
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface Function {
  /**
   * The tool's name, such as `indicators.sma`.
   */
  function: string;
  /**
   * The room connection it follows.
   */
  when: string;
  /**
   * A CEL formula giving the tool's input.
   */
  input: string;
  /**
   * How long to wait for the answer. 2 seconds when left out.
   */
  deadline?: string;
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface TradeSpot {
  /**
   * The trading thread.
   */
  trade: string;
  /**
   * The portfolio mode.
   */
  mode: "spot";
  /**
   * The spot order's list, `[base, quote]`. Refused inside a group with `each`, whose copy gives its own.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets?: [string, string];
  /**
   * How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.
   */
  in_test?: "pass" | "block";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface Scout {
  /**
   * The scout's connection, under its fixed name: a block's question leaves by it, and the scout's tool calls arrive by it.
   */
  channel: "scout";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
    out?: string[];
  };
}
export interface Journal {
  /**
   * The journal's connection, under its fixed name: a block's note leaves by it.
   */
  channel: "journal";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    out?: string[];
  };
}
export interface Mission {
  /**
   * The mission's connection, under its fixed name: a mission's start arrives by it.
   */
  channel: "mission";
  /**
   * CEL formulas run in order on data crossing this connection (`data` is the crossing value).
   */
  modifiers?: {
    in?: string[];
  };
}
