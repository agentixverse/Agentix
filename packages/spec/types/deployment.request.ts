/* Made by packages/spec/build.ts from schemas/deployment.request.schema.json. Don't edit: run `bun run build` there. */

/**
 * What `POST /deployments` takes: which template version runs, where, and this deployment's own values.
 */
export interface DeploymentRequest {
  /**
   * The caller's idempotency key: the same key with the same body answers again, with a different body is refused.
   */
  command_id: string;
  /**
   * The template version the deployment runs.
   */
  version_id: number;
  /**
   * The orb it trades on.
   */
  orb_id: number;
  /**
   * What it opens, as its mode's own JSON, such as `{ "spot": { ... } }`. The template's own trade if it states one. Its mode checks the rest.
   */
  trade?: {
    [k: string]: unknown;
  };
  /**
   * How often it reads bars, such as `"1s"`. The template's own if it states one.
   */
  interval?: string;
  /**
   * The named numbers the template states, by name. What you give wins over the template's own.
   */
  values?: {
    [k: string]: number;
  };
  /**
   * A strategy file as a string, checked against the installed surface before it is stored. The template's newest strategy file if you give none.
   */
  file?: string;
  /**
   * How often to check whether to start an exploration, or `"once"`: one exploration in this deployment's life. Read once, at deploy, and can be changed for one deployment without a new version.
   */
  explore?:
    | {
        /**
         * A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`.
         */
        every: string;
      }
    | "once";
}
