import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A venue whose market data needs a login, so it can't be traded on paper without one.
const login = () => {
  throw new Says("401: this venue's data needs a login", { kind: "unauthorized" });
};
export default thread(venue({ statement: login, serves: { instruments: login, quote: login, bars: login, status: login, trade: login, cancel: login } }));
