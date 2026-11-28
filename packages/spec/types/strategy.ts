/* Made by packages/spec/build.ts from schemas/strategy.schema.json. Don't edit: run `bun run build` there. */

/**
 * A named source the blocks read: a value, a room, a tool's answer, or the thread its orders go to; or the scout, the journal or the mission, under their fixed names.
 */
export type AConnection =
  ValueWritten | ValueOpen | ValueScout | Room | Function | TradeSpot | Scout | Journal | Mission;
/**
 * One group, holding blocks and groups.
 */
export type AGroup = Line | If | All | Race;
export type Node = ABlock | AGroup1;
/**
 * A leaf of the tree: `logic`, `listen` or `order`.
 */
export type ABlock = Logic | Listen | Order;
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held1 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held2 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held3 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held4 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held5 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step. Only on a sell.
 */
export type Held6 = "held";
/**
 * Everything the trade holds, worked out by the door at placing time: its unlocked closable, floored onto the lot step.
 */
export type Held7 = "held";
/**
 * A node of the tree: `line`, `if`, `all` or `race`.
 */
export type AGroup1 = Line | If | All | Race;

/**
 * One strategy: its connections and its tree of blocks.
 */
export interface Strategy {
  /**
   * The file format's number.
   */
  agentix: 1;
  /**
   * Lowercase letters, digits and `-`.
   */
  name: string;
  /**
   * How the user trades, in their own words. The scout reads it.
   */
  directions?: string;
  /**
   * How often to check whether to start an exploration, such as `{ "every": "2s" }`, or `once`: one exploration in the deployment's life. Read once, at deploy, and it can be changed for one deployment without a new version.
   */
  explore?:
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        every: string;
      }
    | "once";
  /**
   * Name → connection.
   */
  connections: {
    [k: string]: AConnection;
  };
  tree: AGroup;
  /**
   * Named CEL expressions scoped to this strategy or group, evaluated in dependency order.
   */
  let?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
}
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
export interface Line {
  /**
   * `line`: its children run in order; when one passes, the next listens.
   */
  type: "line";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * A room connection: one copy of this group per list of assets on it.
   */
  each?: string;
  /**
   * The template version and JSON Pointer it was copied from. Never read by the runtime.
   */
  copied_from?: {
    version: string;
    path: string;
  };
  /**
   * Blocks and groups, in order.
   *
   * @minItems 1
   */
  children: [Node, ...Node[]];
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
  /**
   * Named CEL expressions scoped to this strategy or group, evaluated in dependency order.
   */
  let?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
}
export interface Logic {
  /**
   * `logic`: runs a CEL formula; `true` passes.
   */
  type: "logic";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * Labels, found as `.tag`.
   */
  tags?: string[];
  /**
   * How often it may pass. Required on a block that can pass more than once.
   */
  bound?:
    | "once"
    | {
        max: number;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        ttl: string;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        cooldown: string;
      };
  /**
   * On any block that asks the door or the scout: how long it waits, and what it does when the ask fails.
   */
  ask?: {
    /**
     * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
     */
    deadline: string;
    /**
     * What a failed ask does: `{ "retry": 3 }`, `{ "back": "<title>" }` to an earlier block of its line, `"end_group"`, or `"up"` to fail its group.
     */
    catch:
      | {
          retry: number;
        }
      | {
          /**
           * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
           */
          back: string;
        }
      | "end_group"
      | "up";
  };
  /**
   * Prose for the scout, sent when this block notifies or asks.
   */
  directions?: string;
  /**
   * Sets made when it passes, each `[selector, property, value]`.
   */
  on_pass?: [string, string, unknown][];
  /**
   * What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.
   */
  keep?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
  /**
   * Once it passes, every block before it is `locked`.
   */
  no_return?: true;
  /**
   * `true` passes. Left out, it passes when its turn comes and its ask, if any, is answered.
   */
  pass?: string;
  /**
   * `go`, or the value connection the scout fills.
   */
  asks_scout?: "go" | string;
  /**
   * Asks you for a go or no-go, in place of the scout.
   */
  asks_user?: "go";
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
}
export interface Listen {
  /**
   * `listen`: reacts when new items arrive on `on`.
   */
  type: "listen";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * Labels, found as `.tag`.
   */
  tags?: string[];
  /**
   * How often it may pass. Required on a block that can pass more than once.
   */
  bound?:
    | "once"
    | {
        max: number;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        ttl: string;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        cooldown: string;
      };
  /**
   * On any block that asks the door or the scout: how long it waits, and what it does when the ask fails.
   */
  ask?: {
    /**
     * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
     */
    deadline: string;
    /**
     * What a failed ask does: `{ "retry": 3 }`, `{ "back": "<title>" }` to an earlier block of its line, `"end_group"`, or `"up"` to fail its group.
     */
    catch:
      | {
          retry: number;
        }
      | {
          /**
           * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
           */
          back: string;
        }
      | "end_group"
      | "up";
  };
  /**
   * Prose for the scout, sent when this block notifies or asks.
   */
  directions?: string;
  /**
   * Sets made when it passes, each `[selector, property, value]`.
   */
  on_pass?: [string, string, unknown][];
  /**
   * What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.
   */
  keep?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
  /**
   * Once it passes, every block before it is `locked`.
   */
  no_return?: true;
  /**
   * The connection whose new items it reacts to.
   */
  on: string;
  /**
   * `true` passes.
   */
  pass: string;
  /**
   * Tell the scout when it passes.
   */
  notify?: true;
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
}
export interface Order {
  /**
   * `order`: asks the door to place the mode's order.
   */
  type: "order";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * Labels, found as `.tag`.
   */
  tags?: string[];
  /**
   * How often it may pass. Required on a block that can pass more than once.
   */
  bound?:
    | "once"
    | {
        max: number;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        ttl: string;
      }
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
         */
        cooldown: string;
      };
  /**
   * On any block that asks the door or the scout: how long it waits, and what it does when the ask fails.
   */
  ask?: {
    /**
     * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`.
     */
    deadline: string;
    /**
     * What a failed ask does: `{ "retry": 3 }`, `{ "back": "<title>" }` to an earlier block of its line, `"end_group"`, or `"up"` to fail its group.
     */
    catch:
      | {
          retry: number;
        }
      | {
          /**
           * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
           */
          back: string;
        }
      | "end_group"
      | "up";
  };
  /**
   * Prose for the scout, sent when this block notifies or asks.
   */
  directions?: string;
  /**
   * Sets made when it passes, each `[selector, property, value]`.
   */
  on_pass?: [string, string, unknown][];
  /**
   * What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.
   */
  keep?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
  /**
   * Once it passes, every block before it is `locked`.
   */
  no_return?: true;
  /**
   * A `trade` connection. The order's mode and assets come from it.
   */
  via: string;
  /**
   * The spot order's fields, less `assets`, which come from `via`. Each is a value or `{ cel }`; `type` and `side` are values.
   */
  fields:
    | MarketByQuantity
    | MarketByWhatToSpend
    | Limit
    | StopLoss
    | StopLossLimit
    | TakeProfit
    | TakeProfitLimit
    | Oco
    | Close;
  /**
   * The ranges this order is measured against, by measure.
   */
  expect?: {
    [k: string]: ARange;
  };
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
  /**
   * Declarative update rule for a resting order (for example a trailing stop or breakeven move). Refused on non-resting order types (`market`, `close`).
   */
  update?: {
    /**
     * A declared room or connection whose updates evaluate `when`.
     */
    on: string;
    /**
     * A CEL boolean guard; when true, the resting order is updated with `fields`.
     */
    when: string;
    /**
     * Field overrides for the resting order (values or `{ cel }`). Validated against the `(mode, order_type)` schema.
     */
    fields: {
      [k: string]: unknown;
    };
  };
}
export interface MarketByQuantity {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `market`.
   */
  type: "market";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula
    | Held;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  stop_loss?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula1;
        price?: string | AFormula2;
      }
    | AFormula3;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  take_profit?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula4;
        price?: string | AFormula5;
      }
    | AFormula6;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula1 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula2 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula3 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula4 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula5 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula6 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface MarketByWhatToSpend {
  /**
   * `buy`. Only a buy spends a set amount.
   */
  side: "buy";
  /**
   * Which order this is: `market`.
   */
  type: "market";
  /**
   * How much of the quote to spend. A market buy only.
   */
  quote_qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula7;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  stop_loss?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula8;
        price?: string | AFormula9;
      }
    | AFormula10;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  take_profit?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula11;
        price?: string | AFormula12;
      }
    | AFormula13;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula7 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula8 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula9 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula10 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula11 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula12 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula13 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface Limit {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `limit`.
   */
  type: "limit";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula14
    | Held1;
  /**
   * A limit price, in the quote.
   */
  price: string | AFormula15;
  time_in_force?: ("gtc" | "ioc" | "fok") | AFormula16;
  post_only?: boolean | AFormula17;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  stop_loss?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula18;
        price?: string | AFormula19;
      }
    | AFormula20;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  take_profit?:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula21;
        price?: string | AFormula22;
      }
    | AFormula23;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula14 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula15 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula16 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula17 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula18 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula19 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula20 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula21 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula22 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula23 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface StopLoss {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `stop_loss`.
   */
  type: "stop_loss";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula24
    | Held2;
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string | AFormula25;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula24 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula25 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface StopLossLimit {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `stop_loss_limit`.
   */
  type: "stop_loss_limit";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula26
    | Held3;
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string | AFormula27;
  /**
   * A limit price, in the quote.
   */
  price: string | AFormula28;
  time_in_force?: ("gtc" | "ioc" | "fok") | AFormula29;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula26 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula27 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula28 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula29 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface TakeProfit {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `take_profit`.
   */
  type: "take_profit";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula30
    | Held4;
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string | AFormula31;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula30 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula31 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface TakeProfitLimit {
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `take_profit_limit`.
   */
  type: "take_profit_limit";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula32
    | Held5;
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string | AFormula33;
  /**
   * A limit price, in the quote.
   */
  price: string | AFormula34;
  time_in_force?: ("gtc" | "ioc" | "fok") | AFormula35;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula32 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula33 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula34 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula35 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface Oco {
  /**
   * `sell`. An oco guards what is held.
   */
  side: "sell";
  /**
   * Which order this is: `oco`.
   */
  type: "oco";
  /**
   * How much of the base.
   */
  qty:
    | {
        /**
         * A whole number in a string: the amount in the asset's smallest unit.
         */
        amount: string;
        /**
         * The asset's full name, such as `binance:SOL`.
         */
        asset: string;
        /**
         * How many decimal places the asset has.
         */
        decimals: number;
      }
    | number
    | AFormula36
    | Held6;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  stop_loss:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula37;
        price?: string | AFormula38;
      }
    | AFormula39;
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  take_profit:
    | {
        /**
         * The price that fires it.
         */
        trigger_price: string | AFormula40;
        price?: string | AFormula41;
      }
    | AFormula42;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula36 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula37 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula38 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula39 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula40 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula41 {
  /**
   * A CEL formula.
   */
  cel: string;
}
/**
 * A CEL formula whose answer is the field's value.
 */
export interface AFormula42 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface Close {
  /**
   * Close the position through the mode’s `close` contract.
   */
  type: "close";
  /**
   * How much to close: `"held"` for the whole open position, or a positive number / `{ cel }` for a partial close.
   */
  qty: number | AFormula43 | Held7;
}
export interface AFormula43 {
  /**
   * A CEL formula.
   */
  cel: string;
}
export interface ARange {
  /**
   * The most the measure may be and still be met, in the measure's unit.
   */
  normal: number;
  /**
   * The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`.
   */
  limit: number;
  /**
   * What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.
   */
  on_miss?: "note" | "issue" | "wake";
  /**
   * When drifting too often counts as a miss: `{ "of": 20, "drifted": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.
   */
  runs?: {
    of: number;
    drifted: number;
  };
}
export interface If {
  /**
   * `if`: its children are branches, read top to bottom; the first whose guard is true runs.
   */
  type: "if";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * A room connection: one copy of this group per list of assets on it.
   */
  each?: string;
  /**
   * The template version and JSON Pointer it was copied from. Never read by the runtime.
   */
  copied_from?: {
    version: string;
    path: string;
  };
  /**
   * Branches, read top to bottom. The last has no guard: it is the `else`.
   *
   * @minItems 2
   */
  children: [
    {
      /**
       * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
       */
      title?: string;
      /**
       * A CEL guard. The last branch has none: it is the `else`.
       */
      guard?: string;
      /**
       * @minItems 1
       */
      children: [Node, ...Node[]];
      /**
       * The node's stable id, unique in the file.
       */
      id?: string;
    },
    {
      /**
       * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
       */
      title?: string;
      /**
       * A CEL guard. The last branch has none: it is the `else`.
       */
      guard?: string;
      /**
       * @minItems 1
       */
      children: [Node, ...Node[]];
      /**
       * The node's stable id, unique in the file.
       */
      id?: string;
    },
    ...{
      /**
       * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
       */
      title?: string;
      /**
       * A CEL guard. The last branch has none: it is the `else`.
       */
      guard?: string;
      /**
       * @minItems 1
       */
      children: [Node, ...Node[]];
      /**
       * The node's stable id, unique in the file.
       */
      id?: string;
    }[]
  ];
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
  /**
   * Named CEL expressions scoped to this strategy or group, evaluated in dependency order.
   */
  let?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
}
export interface All {
  /**
   * `all`: its children listen at the same time.
   */
  type: "all";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * A room connection: one copy of this group per list of assets on it.
   */
  each?: string;
  /**
   * The template version and JSON Pointer it was copied from. Never read by the runtime.
   */
  copied_from?: {
    version: string;
    path: string;
  };
  /**
   * Blocks and groups, listening at the same time.
   *
   * @minItems 1
   */
  children: [Node, ...Node[]];
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
  /**
   * Named CEL expressions scoped to this strategy or group, evaluated in dependency order.
   */
  let?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
}
export interface Race {
  /**
   * `race`: its children listen at the same time; the first child to pass completes the group and disarms the rest.
   */
  type: "race";
  /**
   * Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces.
   */
  title?: string;
  /**
   * A room connection: one copy of this group per list of assets on it.
   */
  each?: string;
  /**
   * The template version and JSON Pointer it was copied from. Never read by the runtime.
   */
  copied_from?: {
    version: string;
    path: string;
  };
  /**
   * Blocks and groups racing in parallel; the first to pass completes the group.
   *
   * @minItems 1
   */
  children: [Node, ...Node[]];
  /**
   * The node's stable id, unique in the file.
   */
  id?: string;
  /**
   * Named CEL expressions scoped to this strategy or group, evaluated in dependency order.
   */
  let?: {
    /**
     * A CEL formula.
     */
    [k: string]: string;
  };
}
