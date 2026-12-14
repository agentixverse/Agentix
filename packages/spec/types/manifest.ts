/* Made by packages/spec/build.ts from schemas/manifest.schema.json. Don't edit: run `bun run build` there. */

/**
 * A thread's agx.json.
 */
export interface Manifest {
  /**
   * The thread's name.
   */
  name: string;
  /**
   * Its version.
   */
  version: string;
  /**
   * Its author.
   */
  author: string;
  /**
   * Its name as people read it, such as `Paper Network`. Shown in the threads list and on its page; `name` stays its id. Display only: it grants nothing.
   */
  display_name?: string;
  /**
   * One line under its name in the threads list: what it is for. Display only. What it does with an account is `account`.
   */
  description?: string;
  /**
   * A square image in the release, such as `icon.svg`: SVG, or PNG at least 128 pixels. Part of the release's hash, like the README.
   */
  icon?: string;
  /**
   * Where it is listed in the threads screen. Display only.
   *
   * @minItems 1
   * @maxItems 3
   */
  categories?:
    | ["exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research"]
    | [
        "exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research",
        "exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research"
      ]
    | [
        "exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research",
        "exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research",
        "exchange" | "broker" | "chain" | "market-data" | "indicators" | "news" | "research"
      ];
  /**
   * Where its source lives, an https link. Shown on its page; never fetched.
   */
  repository?: string;
  /**
   * Its license, as an SPDX id such as `MIT`.
   */
  license?: string;
  /**
   * Whether this thread works offline without network access. Left out: false.
   */
  offline?: boolean;
  /**
   * Makes this a network thread, which makes orbs and owns everything they can do. `custody: "thread"` means it holds the venue's credentials itself; `"wallet"` means it signs with [the wallet](/reference/threads/bindings/wallet). Without it, it is a data thread.
   */
  network?: {
    id: string;
    custody: "thread" | "wallet";
  };
  /**
   * The one declaration. It drives the install screen, the door's checks, the agents' tools and the app's buttons. See [capabilities](/reference/threads/capabilities/overview). Left out, it declares nothing.
   */
  capabilities?: {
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
       * Optional list of CAIP-2-prefixed contract addresses this thread is allowed to call (e.g. `eip155:8453:0x...`).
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
      fields?: {
        name: string;
        label: string;
        placeholder?: string;
      }[];
    };
  };
  /**
   * One plain sentence, shown at install, saying what it does with the user's account. It should agree with `capabilities`, but no check enforces that: the install screen shows the sentence beside the capabilities, and the user judges.
   */
  account?: string;
  /**
   * The origins it says it talks to, shown at install. See [hosts](/reference/threads/hosts). A thread with none reaches nothing.
   */
  hosts: string[];
  /**
   * Which modules it gets, each one a binding. See [bindings](/reference/threads/bindings/overview).
   */
  permissions: ("storage::isolated" | "store" | "secrets" | "journal:fills" | "wallet")[];
  /**
   * [Rooms](/reference/threads/rooms/overview) of its own: each one's `body` schema, the shape of one item in its list, and the `history` tool that serves its past. The rooms a capability implies need no entry.
   */
  rooms?: {
    [k: string]: {
      /**
       * The schema of each item in the room's list. Required.
       */
      body: {
        [k: string]: unknown;
      };
      /**
       * The tool that serves its past.
       */
      history?: string;
    };
  };
  /**
   * [Tools](/reference/threads/tools/overview) of its own: each one's `input` and `output` schema, and whether it is `pure`. They only read: a tool of its own can't move money.
   */
  tools?: {
    [k: string]: {
      /**
       * A JSON Schema.
       */
      input: {
        [k: string]: unknown;
      };
      /**
       * A JSON Schema.
       */
      output: {
        [k: string]: unknown;
      };
      /**
       * The same input always gives the same answer.
       */
      pure?: boolean;
    };
  };
  /**
   * The rooms it listens to, from the host and other threads, shown at install like any permission.
   */
  listens?: {
    room: string;
    last: number;
  }[];
  /**
   * Panels, and journal entry types of its own. A thread never adds blocks to the composer: a strategy connects to a thread through [a connection](/reference/composer/connections).
   */
  contributes?: {
    panels?: unknown;
    blocks?: unknown;
    journal_types?: unknown;
  };
  /**
   * Panels, by slot. Each names the `rooms` it listens to and the `tools` it calls. See [panels](/reference/threads/panels). Planned.
   */
  ui?: {
    [k: string]: unknown;
  };
}
