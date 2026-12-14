/* Made by packages/spec/build.ts from schemas/tool.status.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolStatusInput {
  /**
   * The action asked about: a trade, a cancel or a transfer.
   */
  action_id: string;
}
