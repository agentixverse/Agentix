/* Made by packages/spec/build.ts from schemas/tool.statement.output.schema.json. Don't edit: run `bun run build` there. */

/**
 * Each place an asset's full name, or a list of them, as the mode's shape says.
 */
export type AListOfAssets = readonly (string | AListOfAssets)[];

export interface ToolStatementOutput {
  /**
   * The moment it is of.
   */
  as_of: number;
  /**
   * Where the next statement starts.
   */
  next?: string;
  /**
   * What the account holds.
   */
  balances: AnAmount[];
  /**
   * The account's own totals, as the venue says them (reconciliation rule 8). Agentix shows these and never works them out itself. Each one is given only when the venue gives it.
   */
  account?: {
    /**
     * What the whole account is worth, as the venue values it.
     */
    equity_usd?: {
      amount: string;
      asset: "fiat:usd";
      decimals: number;
    };
    /**
     * Cash and stablecoins, as the venue values them.
     */
    cash_usd?: {
      amount: string;
      asset: "fiat:usd";
      decimals: number;
    };
    /**
     * Margin committed to open positions.
     */
    margin_used_usd?: {
      amount: string;
      asset: "fiat:usd";
      decimals: number;
    };
    /**
     * Margin still free to use.
     */
    margin_free_usd?: {
      amount: string;
      asset: "fiat:usd";
      decimals: number;
    };
    /**
     * What the venue says the account can buy now.
     */
    buying_power_usd?: {
      amount: string;
      asset: "fiat:usd";
      decimals: number;
    };
  };
  /**
   * Its positions, if the platform has them.
   */
  positions?: {
    assets: AListOfAssets;
    side: "long" | "short";
    qty: AnAmount1;
    /**
     * Venue or isolated subaccount position identity, when the venue separates positions.
     */
    position_id?: string;
    /**
     * Average entry price of the open position.
     */
    entry_price?: string;
    /**
     * Collateral margin allocated to this position.
     */
    margin?: {
      amount: string;
      asset: string;
      decimals: number;
    };
    /**
     * Effective or configured leverage of the position.
     */
    leverage?: number;
    /**
     * Estimated liquidation price, when reported by the venue.
     */
    liquidation_price?: string;
    /**
     * Unrealized profit or loss at current mark price.
     */
    unrealized_pnl?: {
      amount: string;
      asset: string;
      decimals: number;
    };
    /**
     * Accrued unsettled funding on the position.
     */
    unsettled_funding?: {
      amount: string;
      asset: string;
      decimals: number;
    };
  }[];
  /**
   * Its orders still open.
   */
  open_orders?: {
    client_id: string;
    [k: string]: unknown;
  }[];
  /**
   * The account's address on its network, when it has one.
   */
  address?: string | null;
  /**
   * Whether it is made up.
   */
  simulated?: boolean;
  /**
   * The account's fee rates, in basis points (100 is 1%), when the venue says them. A maker order waits in the book; a taker order fills against one already there.
   */
  fees?: {
    maker_bps?: number;
    taker_bps?: number;
    /**
     * What a fee is taken in: what the trade received, or the quote asset.
     */
    fee_in?: "received" | "quote";
  };
  /**
   * The venue's own record since `after`: trades, fees, funding, liquidations, transfers.
   */
  lines?: {
    id: string;
    at?: number;
    /**
     * The Agentix action id, sent with every order as the platform's own order id. It matches a line to an action. 32 characters or fewer.
     */
    client_id?: string;
    /**
     * The platform's own word, such as `trade`, `funding` or `liquidation`. Agentix keeps no list of kinds.
     */
    kind: string;
    /**
     * The amounts the line moved.
     */
    moved: AnAmount2[];
    note?: string;
  }[];
}
export interface AnAmount {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AnAmount1 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
export interface AnAmount2 {
  /**
   * A whole number in a string, in the asset's smallest unit. Negative for money that left.
   */
  amount: string;
  /**
   * The asset, named `type:address`, such as `binance:SOL`.
   */
  asset: string;
  /**
   * How many decimal places the asset has.
   */
  decimals: number;
}
