/* Made by packages/spec/build.ts from schemas/tool.cancel.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolCancelInput {
  /**
   * This cancel's own id. Asking again with the same id never cancels twice. 32 characters or fewer.
   */
  action_id: string;
  /**
   * The `action_id` of the resting order to cancel.
   */
  target: string;
}
