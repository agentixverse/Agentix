/* Made by packages/spec/build.ts from schemas/journal.template-proposed.schema.json. Don't edit: run `bun run build` there. */

/**
 * Passed, or every refusal with its block's number and the reason.
 */
export type WhatCheckGivesBack = Passed | Refused;

export interface JournalTemplateProposed {
  id: number;
  sector_id: number;
  /**
   * The mission it belongs to, or null.
   */
  mission_id: number | null;
  /**
   * The deployment it is about while fitting, or null.
   */
  deployment_id: number | null;
  /**
   * Its order in its sector.
   */
  seq: number;
  /**
   * Epoch ms.
   */
  at: number;
  /**
   * Epoch ms.
   */
  visible_at: number;
  /**
   * Who wrote it, as `{ kind }`, with `id` for a thread.
   */
  by: {
    kind: "thread" | "composer" | "scout" | "compliance" | "door" | "policy" | "user" | "host";
    id?: string;
  };
  /**
   * The id of what led to it, or null.
   */
  cause: string | null;
  type: "template.proposed";
  content: {
    base_version: string;
    /**
     * A JSON Patch.
     */
    patch: {
      [k: string]: unknown;
    }[];
    hash: string;
    check: WhatCheckGivesBack;
    /**
     * The seqs of the entries it rests on.
     */
    evidence?: number[];
  };
}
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
       * The node's id or tree number (such as `entry_buy` or `1.2`), or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    },
    ...{
      /**
       * The node's id or tree number (such as `entry_buy` or `1.2`), or null for the file's top.
       */
      block: string | null;
      /**
       * A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`.
       */
      pointer: string;
      /**
       * Why, in plain words.
       */
      reason: string;
    }[]
  ];
}
