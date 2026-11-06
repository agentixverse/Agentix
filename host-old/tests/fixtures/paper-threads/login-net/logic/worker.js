import { serve, Says } from "agentix:mcp";
import { heard } from "agentix:broadcast";
const SAYS = {"name": "login-net", "statement": true, "bars": true, "quotes": true};
// A venue whose market data needs a login, so it can't be traded on paper without one.
export default serve({
  name: "login-net",
  read() {
    throw new Says("401: this venue's data needs a login");
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
