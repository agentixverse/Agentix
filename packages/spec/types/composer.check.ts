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
}
