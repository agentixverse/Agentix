/* Made by packages/spec/build.ts from schemas/capabilities.schema.json. Don't edit: run `bun run build` there. */

export interface Capabilities {
  /**
   * `true` means everything this thread says about money is made up. Left out: `false`.
   */
  simulated?: boolean;
  /**
   * Whether this real thread implements fork mode for paper sectors and backtests. Left out: false.
   */
  fork?: boolean;
  /**
   * Market data: bars, quotes, depth, marks and funding.
   */
  market_data?: {
    /**
     * Bar intervals: a whole number and `s`, `m`, `h`, `d` or `w`, such as `15m`. No months. Left out: no bars.
     */
    intervals?: string[];
    /**
     * How many days of past it serves: a whole number, 0 or more. Required with `intervals`.
     */
    history_days?: number;
    /**
     * It serves quotes. Left out: `false`.
     */
    quotes?: boolean;
    /**
     * Its quotes depend on the size asked, as a pool's do. Needs `quotes`. Left out: `false`.
     */
    sized_quotes?: boolean;
    /**
     * It serves the order book. Left out: `false`.
     */
    depth?: boolean;
    /**
     * It serves mark prices. Needs `perp`, `future` or `option`. Left out: `false`.
     */
    marks?: boolean;
    /**
     * It serves funding rates. Needs `perp`. Left out: `false`.
     */
    funding?: boolean;
    /**
     * It serves margin tiers (the `margin` tool). Needs `perp`, `future` or `option`. Left out: `false`.
     */
    margin?: boolean;
  };
  /**
   * Data rooms of its own, by topic.
   */
  data?: {
    /**
     * At least one topic.
     *
     * @minItems 1
     */
    topics: [
      {
        /**
         * Dot-separated lowercase segments (`a-z`, `0-9`, `-`) or `{param}` holes, such as `news-eth`, `rainfall.{city}`, or `scores.v2`.
         */
        name: string;
        /**
         * How many days of past it serves. `0` means it only exists live.
         */
        history_days: number;
        /**
         * The JSON Schema of each item's body. Required: an untyped topic isn't installed, and every item is checked against it when it is published. Once released, it never changes: a new shape is a new topic.
         */
        body: {
          [k: string]: unknown;
        };
      },
      ...{
        /**
         * Dot-separated lowercase segments (`a-z`, `0-9`, `-`) or `{param}` holes, such as `news-eth`, `rainfall.{city}`, or `scores.v2`.
         */
        name: string;
        /**
         * How many days of past it serves. `0` means it only exists live.
         */
        history_days: number;
        /**
         * The JSON Schema of each item's body. Required: an untyped topic isn't installed, and every item is checked against it when it is published. Once released, it never changes: a new shape is a new topic.
         */
        body: {
          [k: string]: unknown;
        };
      }[]
    ];
  };
  /**
   * What it lists as tradable.
   */
  instruments?: {
    /**
     * At least one of `spot`, `perp`, `future`, `option`, `pool`, `outcome`.
     *
     * @minItems 1
     */
    kinds: [
      "spot" | "perp" | "future" | "option" | "pool" | "outcome",
      ...("spot" | "perp" | "future" | "option" | "pool" | "outcome")[]
    ];
  };
  /**
   * One key per mode, at least one built mode (`spot` today). Anything else under a mode is what [that mode's spec](/modes/overview) says, and is checked by that mode.
   */
  trade?: {
    [k: string]: {
      /**
       * `market`, and any other type the mode's order lists. For `spot`: [the seven types](/reference/modes/spot/overview#what-each-type-needs).
       *
       * @minItems 1
       */
      order_types: [string, ...string[]];
      /**
       * Its venue places attachments itself. Left out: `false`.
       */
      brackets?: boolean;
      [k: string]: unknown;
    };
  };
  /**
   * It says what the account holds.
   */
  statement?: {
    /**
     * The statement lists each movement, such as a deposit, a trade or a fee. Left out: `false`.
     */
    lines?: boolean;
    /**
     * It lists the positions the account holds. Left out: `false`.
     */
    positions?: boolean;
    /**
     * It gives the account's fee rates. Left out: `false`.
     */
    fees?: boolean;
    /**
     * The statement carries `account`: the account's own totals as the venue says them. Left out: `false`, and Agentix shows its own valuation, labelled as its own.
     */
    totals?: boolean;
  };
  /**
   * It moves money out, only through the door.
   */
  transfer?: {
    /**
     * At least one asset by its full name. No wildcard.
     *
     * @minItems 1
     */
    assets: [string, ...string[]];
  };
  /**
   * It signs with the wallet.
   */
  sign?: {
    /**
     * At least one chain, named the [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) way, such as `eip155:1` for Ethereum.
     *
     * @minItems 1
     */
    chains: [string, ...string[]];
    /**
     * At least one of `eip1559`, `eip712`, `eip191`, `solana`.
     *
     * @minItems 1
     */
    standards: ["eip1559" | "eip712" | "eip191" | "solana", ...("eip1559" | "eip712" | "eip191" | "solana")[]];
    /**
     * Contracts the thread may call or approve, in [CAIP-10](https://chainagnostic.org/CAIPs/caip-10) form such as `eip155:177:0x...`. Each entry's chain prefix must be listed in `sign.chains`.
     */
    contracts?: string[];
  };
  /**
   * The secrets it needs from the user.
   */
  credentials?: {
    /**
     * At least one of `api_key`, `cookie`, `oauth_token`.
     *
     * @minItems 1
     */
    kinds: ["api_key" | "cookie" | "oauth_token", ...("api_key" | "cookie" | "oauth_token")[]];
    /**
     * Named secret fields rendered by the host outside thread panels for Connect.
     */
    fields?: {
      name: string;
      label: string;
      placeholder?: string;
    }[];
  };
}
