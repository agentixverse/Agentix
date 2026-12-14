/* Made by packages/spec/build.ts from schemas/tool.add-network.input.schema.json. Don't edit: run `bun run build` there. */

export interface ToolAddNetworkInput {
  /**
   * CAIP-2 network identifier the owner is requesting this orb's thread to add (e.g. `eip155:42161`).
   */
  network: string;
}
