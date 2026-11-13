/**
 * Paper Network: a simulated network with no account of its own. On its orbs the paper venue keeps
 * the account (docs/reference/threads/paper-venue.mdx#simulated-threads). It makes an orb, and serves nothing.
 */
import { serve } from "agentix:mcp";

export default serve({ name: "paper-net" });
