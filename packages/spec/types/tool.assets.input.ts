/* Made by packages/spec/build.ts from schemas/tool.assets.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolAssetsInput {
  /**
   * Optional CAIP-2 network filter (e.g. `eip155:8453`).
   */
  network?: string;
  /**
   * Optional list of exact asset IDs to look up.
   *
   * @minItems 1
   * @maxItems 200
   */
  assets?: [string, ...string[]];
  /**
   * Optional case-insensitive substring match on symbol, name, or asset ID.
   */
  query?: string;
  /**
   * Opaque pagination cursor returned as `next` by a previous call.
   */
  after?: string;
  /**
   * Maximum number of items to return in one page.
   */
  limit?: number;
}
