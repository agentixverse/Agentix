/* Made by packages/spec/build.ts from schemas/tool.add-network.output.schema.json. Don't edit: run `bun run build` there. */

export interface ToolAddNetworkOutput {
  /**
   * CAIP-2 network identifier that was checked or proposed.
   */
  network: string;
  /**
   * `approved` when the network is already active on this orb; `proposed` when the thread called `wallet_addEthereumChain` and opened a pending owner approval.
   */
  status: "approved" | "proposed";
}
