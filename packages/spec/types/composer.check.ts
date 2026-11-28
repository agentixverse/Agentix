/* Made by packages/spec/build.ts from schemas/composer.check.schema.json. Don't edit: run `bun run build` there. */

/**
 * Passed, or every refusal with its block's number and the reason.
 */
export type ComposerCheck = Passed | Refused;

export interface Passed {
  /**
   * The file passed every check.
   */
  passed: true;
  /**
   * Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name)).
   */
  names: {
    [k: string]: {
      [k: string]: unknown;
    };
  };
  /**
   * The file as it is saved: as given, with the scout, the journal and the mission written into `connections` under their fixed names where it didn't have them ([the data plane](/reference/composer/data-plane#rules), rule 1).
   */
  file: {
    [k: string]: unknown;
  };
  /**
   * Non-blocking warnings or informational notices from check.
   */
  warnings?: {
    /**
     * The block’s or group’s number, or null for the file’s top.
     */
    block: string | null;
    /**
     * A JSON Pointer to the part warned on.
     */
    pointer: string;
    /**
     * A stable code for the warning, listed on /reference/composer/codes.
     */
    code: string;
    /**
     * Severity of the notice: `info` or `warning`.
     */
    severity: "info" | "warning";
    /**
     * Why, in plain words.
     */
    reason: string;
  }[];
  /**
   * First-class protection posture per entry block, distinguishing venue-held stops (survive offline) from harness-managed exits (require Agentix online).
   */
  protection?: {
    entry_block: string;
    via: string;
    posture: "venue" | "venue_and_harness" | "harness_only" | "none";
    reason?: "venue_unsupported" | "strategy_choice";
    venue_stop_block: string | null;
    venue_stop_updates_on: string | null;
    harness_exit_blocks: string[];
    survives_offline: boolean;
  }[];
}
export interface Refused {
  /**
   * Refused.
   */
  passed: false;
  /**
   * Every refusal, each with its block's number and the reason.
   *
   * @minItems 1
   */
  refusals: [
    {
      /**
       * The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * A stable code for the cause, listed on /reference/composer/codes.
       */
      code: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    },
    ...{
      /**
       * The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * A stable code for the cause, listed on /reference/composer/codes.
       */
      code: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    }[]
  ];
  /**
   * Non-blocking warnings or informational notices from check.
   */
  warnings?: {
    /**
     * The block’s or group’s number, or null for the file’s top.
     */
    block: string | null;
    /**
     * A JSON Pointer to the part warned on.
     */
    pointer: string;
    /**
     * A stable code for the warning, listed on /reference/composer/codes.
     */
    code: string;
    /**
     * Severity of the notice: `info` or `warning`.
     */
    severity: "info" | "warning";
    /**
     * Why, in plain words.
     */
    reason: string;
  }[];
  /**
   * First-class protection posture per entry block, distinguishing venue-held stops (survive offline) from harness-managed exits (require Agentix online).
   */
  protection?: {
    entry_block: string;
    via: string;
    posture: "venue" | "venue_and_harness" | "harness_only" | "none";
    reason?: "venue_unsupported" | "strategy_choice";
    venue_stop_block: string | null;
    venue_stop_updates_on: string | null;
    harness_exit_blocks: string[];
    survives_offline: boolean;
  }[];
}
