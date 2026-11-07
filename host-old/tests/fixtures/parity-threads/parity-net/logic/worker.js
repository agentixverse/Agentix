import { Says, assetsFrom, sameAssets, serve } from "agentix:mcp";
import { heard } from "agentix:broadcast";
const SAYS = {"name": "parity-net", "statement": true, "bars": true, "quotes": true};
// One pair for each thing the door can say about a pair, at one flat price, so the door and a test
// are asked about exactly the same world. It only ever reads: a paper orb's trades don't reach it.
const pair = (name, more = {}) => ({ assets: [`x:${name}`, "x:USDC"], display: `${name}/USDC`, kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01", ...more });
const PAIRS = [pair("OPEN"), pair("GONE", { expiry: 1000 }), pair("DEAR", { min_notional: "1000000" }), pair("HUGE", { min_qty: "1000" }), pair("PERP", { kind: "perp" }), pair("OPTN", { kind: "option", expiry: 4102444800000, strike: "100", right: "call", underlying: "paper:eth" }), pair("COIN", { qty_asset: "paper:other" })];
const PRICE = 100;
const USD = 250; // What a coin is worth against the dollar, apart from what it trades at in USDC.
export default serve({
  name: "parity-net",
  read(uri) {
    if (uri === "instruments://") return PAIRS;
    if (uri.startsWith("instruments://")) return PAIRS.find((p) => sameAssets(p.assets, assetsFrom(uri.slice("instruments://".length)))) ?? null;
    const inUsd = uri.includes("fiat%3Ausd");
    const at = inUsd ? USD : PRICE;
    if (uri.includes("/quote")) return { bid: String(at), ask: String(at), as_of: Date.now() };
    if (uri.includes("/ohlc")) {
      const q = new URLSearchParams(uri.split("?")[1]);
      const bars = [];
      for (let t = Math.ceil(Number(q.get("from")) / 60_000) * 60_000; t < Number(q.get("to")); t += 60_000) bars.push([t, at, at, at, at, 1_000_000]);
      return { bars };
    }
    if (uri.startsWith("statement://")) return { as_of: Date.now(), balances: [] };
    throw new Says(`no ${uri}`);
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
