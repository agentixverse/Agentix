/* Made by packages/spec/build.ts from schemas/strategy.schema.json. Don't edit: run `bun run build` there. */

/**
 * A positive duration with unit `ms`, `s`, `m`, `h`, `d`, or `w`.
 */
export type Duration = string;
export type Capability = Orb | Thread;
export type NodeId = string;
export type Identifier = string;
export type Node = Line | If | All | Race | Watch | Wait | Let | Set | Call;

/**
 * An agentix: 2 strategy file: explicit capabilities (uses), read-only parameters (inputs), relative room subscriptions (rooms), and a fractal tree of 5 combinators and 4 leaves.
 */
export interface Strategy {
  /**
   * Strategy file format version.
   */
  agentix: 2;
  /**
   * Lowercase strategy slug.
   */
  name: string;
  /**
   * Plain-English strategy intent read by the Scout and displayed in Studio.
   */
  directions?: string;
  /**
   * Mission exploration cadence.
   */
  explore?:
    | "once"
    | {
        every: Duration;
      };
  /**
   * Explicit object-capability handles (`orb` or `thread`). May be empty (`{}`) on blank draft templates before orbs or threads are wired.
   */
  uses: {
    [k: string]: Capability;
  };
  /**
   * Read-only strategy parameters.
   */
  inputs?: {
    [k: string]: InputSpec;
  };
  /**
   * Relative room subscriptions.
   */
  rooms?: {
    [k: string]: RoomSpec;
  };
  /**
   * Root node of the fractal strategy tree.
   */
  tree: Line | If | All | Race | Watch | Wait | Let | Set | Call;
}
export interface Orb {
  /**
   * The id of the orb this strategy trades through, as you write it. The host binds it to that orb's network thread before anything runs, so what the composer reads is that thread's name.
   */
  orb: number | string;
  /**
   * How this capability behaves in Studio backtests.
   */
  in_test?: "pass" | "block" | "skip";
}
export interface Thread {
  /**
   * Global or stateless thread name (such as indicators, scout, or telegram).
   */
  thread: string;
  /**
   * How this capability behaves in Studio backtests.
   */
  in_test?: "pass" | "block" | "skip";
}
export interface InputSpec {
  /**
   * JSON Schema describing this input value.
   */
  schema: {
    [k: string]: unknown;
  };
  /**
   * Whether this input is fixed by the template or configurable at deploy time.
   */
  by: "fixed" | "deploy";
  default?: unknown;
}
export interface RoomSpec {
  /**
   * Capability handle in `uses`.
   */
  from: string;
  /**
   * Relative room pattern served by the `from` capability.
   */
  room: string;
  /**
   * Input names or literal asset lists filling `{assets}`.
   *
   * @minItems 1
   */
  assets?: [unknown, ...unknown[]];
  /**
   * Number of newest items retained in `body`.
   */
  last: number;
  /**
   * Wake cadence: `each` (default), `{ every }`, or `{ all }`.
   */
  wake?:
    | "each"
    | {
        every: Duration;
      }
    | {
        all: Duration;
      };
  /**
   * Backtest behavior for this room.
   */
  in_test?: "pass" | "block";
}
export interface Line {
  id: NodeId;
  kind: "line";
  title?: string;
  tags?: string[];
  each?: Identifier;
  state?: StateMap;
  /**
   * @minItems 1
   */
  children: [Node, ...Node[]];
}
/**
 * Mutable cross-cycle accumulators initialized by bare CEL expressions and read via `state.<name>`.
 */
export interface StateMap {
  [k: string]: string;
}
export interface If {
  id: NodeId;
  kind: "if";
  title?: string;
  tags?: string[];
  each?: Identifier;
  state?: StateMap;
  if: string;
  /**
   * @minItems 1
   */
  then: [Node, ...Node[]];
  /**
   * @minItems 1
   */
  else?: [Node, ...Node[]];
}
export interface All {
  id: NodeId;
  kind: "all";
  title?: string;
  tags?: string[];
  each?: Identifier;
  state?: StateMap;
  /**
   * @minItems 1
   */
  children: [Node, ...Node[]];
}
export interface Race {
  id: NodeId;
  kind: "race";
  title?: string;
  tags?: string[];
  each?: Identifier;
  state?: StateMap;
  /**
   * @minItems 1
   */
  children: [Node, ...Node[]];
}
export interface Watch {
  id: NodeId;
  kind: "watch";
  title?: string;
  tags?: string[];
  each?: Identifier;
  state?: StateMap;
  on: Identifier;
  if?: string;
  /**
   * @minItems 1
   */
  children: [Node, ...Node[]];
}
export interface Wait {
  id: NodeId;
  kind: "wait";
  title?: string;
  tags?: string[];
  if: string;
  commit?: true;
}
export interface Let {
  id: NodeId;
  kind: "let";
  title?: string;
  tags?: string[];
  values: ValuesMap;
}
export interface ValuesMap {
  [k: string]: string;
}
export interface Set {
  id: NodeId;
  kind: "set";
  title?: string;
  tags?: string[];
  values: ValuesMap;
}
export interface Call {
  id: NodeId;
  kind: "call";
  title?: string;
  tags?: string[];
  /**
   * `<handle>.<tool>` on a `uses` handle, or `sys.<role>.<tool>` on the system (`sys.scout.ask`, `sys.journal.note`).
   */
  tool: string;
  input: {
    [k: string]: unknown;
  };
  try?: boolean;
  deadline?: Duration;
  retries?: number;
  as?: Identifier;
  commit?: true;
}
