// A venue with one pair for each rule the door checks before an entry. It answers quotes for its
// own pairs, and USD prices for paper assets, so it is also a paper sector's price source.
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
const pair = (name, more = {}) => ({ pair: `${name}/USDC`, kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", lot_step: "1", min_qty: "1", tick_size: "1", shortable: false, ...more });
const PAIRS = [pair("OPEN"), pair("SHUT"), pair("GONE", { expiry: 1000 }), pair("SOON", { expiry: 4102444800000 }), pair("BIG", { min_notional: "1000" }), pair("LOST")];
export default {
  async fetch(request) {
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    const uri = String(params?.uri ?? "");
    if (method === "resources/read" && uri.startsWith("instruments://")) return rpc(id, { result: PAIRS.find((p) => p.pair === decodeURIComponent(uri.slice("instruments://".length))) ?? null });
    if (method === "resources/read" && uri.startsWith("market://LOST/")) return rpc(id, { error: { message: "the venue is down" } });
    if (method === "resources/read" && uri.startsWith("market://")) {
      const closed = uri.startsWith("market://SHUT/");
      return rpc(id, { result: { bid: "100", ask: "100", as_of: Date.now() - (closed ? 86_400_000 : 0), ...(closed ? { closed: true } : {}) } });
    }
    if (method === "tools/call" && params?.name === "trade") {
      const a = params.arguments;
      return rpc(id, { result: { action_id: a.action_id, state: "filled", filled: a.qty, price: "100", at: Date.now(), simulated: true, moved: [{ amount: a.qty.amount, asset: a.qty.asset, decimals: a.qty.decimals }] } });
    }
    return rpc(id, { error: { message: `no ${method}` } });
  },
};
