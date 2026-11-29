/* Made by packages/spec/build.ts from schemas/composer.gather-plan.schema.json. Don't edit: run `bun run build` there. */

/**
 * Cap'n Web Phase 1 pure-gather DAG plan: content-addressed pure tool calls with `$ref` pipelining and `$map` vectorization.
 */
export interface ComposerGatherPlan {
  [k: string]: Call | Map;
}
export interface Call {
  /**
   * Capability handle from `uses`.
   */
  scope: string;
  /**
   * Pure tool name on that capability.
   */
  tool: string;
  input: unknown;
}
export interface Map {
  $map: {
    items: unknown;
    scope: string;
    tool: string;
    template: unknown;
  };
}
