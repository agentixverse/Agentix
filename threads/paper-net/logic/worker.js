/**
 * Paper Network: a simulated network with no account of its own. On its orbs the paper venue keeps
 * the account (docs/reference/threads/paper-venue.mdx#simulated-threads). It makes an orb, and serves
 * nothing. Written against `agentix:thread` (build plan 6.2c). It listens to `clock.1s` so the paper
 * venue in front of it can say its account's statement and fills on the clock.
 */
import { thread } from "agentix:thread";

export default thread({});
