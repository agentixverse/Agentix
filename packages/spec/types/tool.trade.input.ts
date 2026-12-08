/* Made by packages/spec/build.ts from schemas/tool.trade.input.schema.json. Don't edit: run `bun run build` there. */

export type ToolTradeInput = Spot | PerpIsolated;

export interface Spot {
  /**
   * The idempotency key, and the venue's own order id. 32 characters or fewer.
   */
  action_id: string;
  /**
   * The mode's own order, under the mode's name: for `spot`, the spot order.
   */
  spot: MarketByQuantity | MarketByWhatToSpend | Limit | StopLoss | StopLossLimit | TakeProfit | TakeProfitLimit | Oco;
}
export interface MarketByQuantity {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `market`.
   */
  type: "market";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * A stop the venue places when this order fills. Needs a thread that declares `brackets`.
   */
  stop_loss?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
  /**
   * A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.
   */
  take_profit?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
}
export interface MarketByWhatToSpend {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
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
  quote_qty: {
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
  };
  /**
   * A stop the venue places when this order fills. Needs a thread that declares `brackets`.
   */
  stop_loss?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
  /**
   * A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.
   */
  take_profit?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
}
export interface Limit {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `limit`.
   */
  type: "limit";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * A limit price, in the quote.
   */
  price: string;
  /**
   * How long a limit rests. Left out, it is `gtc`.
   */
  time_in_force?: "gtc" | "ioc" | "fok";
  /**
   * Refuse a limit that would fill at once.
   */
  post_only?: boolean;
  /**
   * A stop the venue places when this order fills. Needs a thread that declares `brackets`.
   */
  stop_loss?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
  /**
   * A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.
   */
  take_profit?: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
}
export interface StopLoss {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `stop_loss`.
   */
  type: "stop_loss";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string;
}
export interface StopLossLimit {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `stop_loss_limit`.
   */
  type: "stop_loss_limit";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string;
  /**
   * A limit price, in the quote.
   */
  price: string;
  /**
   * How long a limit rests. Left out, it is `gtc`.
   */
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface TakeProfit {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `take_profit`.
   */
  type: "take_profit";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string;
}
export interface TakeProfitLimit {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `buy` or `sell`. A sell is only of what is held.
   */
  side: "buy" | "sell";
  /**
   * Which order this is: `take_profit_limit`.
   */
  type: "take_profit_limit";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * The price that wakes a resting order.
   */
  trigger_price: string;
  /**
   * A limit price, in the quote.
   */
  price: string;
  /**
   * How long a limit rests. Left out, it is `gtc`.
   */
  time_in_force?: "gtc" | "ioc" | "fok";
}
export interface Oco {
  /**
   * `[base, quote]`, each by its full name, such as `binance:SOL`.
   *
   * @minItems 2
   * @maxItems 2
   */
  assets: [string, string];
  /**
   * `sell`. An oco guards what is held.
   */
  side: "sell";
  /**
   * Which order this is: `oco`.
   */
  type: "oco";
  /**
   * How much of the base. A sell can use `held` for the trade’s unlocked closable quantity, fitted down to the lot step.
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
    | "held";
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  stop_loss: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
  /**
   * An order the venue places when this one fills, for the quantity that filled.
   */
  take_profit: {
    /**
     * The price that fires it.
     */
    trigger_price: string;
    /**
     * Given, it fires as a limit at this price. Left out, it fires at market.
     */
    price?: string;
  };
}
export interface PerpIsolated {
  /**
   * The idempotency key, and the venue's own order id. 32 characters or fewer.
   */
  action_id: string;
  /**
   * An isolated perpetual contract order (`perp::isolated`).
   */
  "perp::isolated": {
    /**
     * `[tracks, settles]`, each by its full name.
     *
     * @minItems 2
     * @maxItems 2
     */
    assets: [string, string];
    /**
     * `long` or `short`.
     */
    side: "long" | "short";
    /**
     * Order type (`market` for immediate execution).
     */
    type: "market" | "limit" | "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit";
    /**
     * Contract quantity.
     */
    qty: {
      /**
       * A whole number in a string: contract quantity in smallest units.
       */
      amount: string;
      /**
       * The instrument's `qty_asset`.
       */
      asset: string;
      /**
       * How many decimal places `qty_asset` has.
       */
      decimals: number;
    };
    /**
     * Requested initial leverage for an isolated entry.
     */
    leverage?: number;
    /**
     * Optional explicit isolated collateral margin to allocate.
     */
    margin?: {
      amount: string;
      asset: string;
      decimals: number;
    };
    /**
     * When true, this order may only reduce an existing isolated position.
     */
    reduce_only?: boolean;
    /**
     * Limit price, in the quote.
     */
    price?: string;
    /**
     * Trigger price for stop or take-profit orders.
     */
    trigger_price?: string;
    time_in_force?: "gtc" | "ioc" | "fok";
    post_only?: boolean;
    /**
     * Optional isolated subaccount slot index when targeting a specific isolated position.
     */
    subaccount?: number;
  };
}
