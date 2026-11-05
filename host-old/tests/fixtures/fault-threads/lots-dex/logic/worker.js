// A venue with real-looking rules: a lot step, a minimum, and long market orders only. It fills
// whatever reaches it and keeps what it saw, so a test can read what the door really sent.
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
const seen = [];
const INSTRUMENTS = [
  { pair: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", contract_size: "1", contract_asset: "paper:eth", lot_step: "0.5", min_qty: "1", tick_size: "0.5", shortable: false },
  { pair: "FUT/USDC", kind: "perp", base: "paper:fut", quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:fut", contract_size: "1", contract_asset: "paper:fut", lot_step: "1", min_qty: "1", tick_size: "1", shortable: false },
];
export default {
  async fetch(request) {
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method === "probe/seen") return rpc(id, { result: seen });
    if (method === "resources/read" && params?.uri === "instruments://") return rpc(id, { result: INSTRUMENTS });
    if (method === "resources/read" && String(params?.uri).startsWith("instruments://")) return rpc(id, { result: INSTRUMENTS.find((i) => i.pair === decodeURIComponent(params.uri.slice("instruments://".length))) ?? null });
    if (method === "resources/read") return rpc(id, { error: { message: "no such read" } });
    if (method === "tools/call" && params?.name === "trade") {
      const a = params.arguments;
      seen.push(a);
      const report = { action_id: a.action_id, state: "filled", filled: a.qty, price: "100", at: Date.now(), simulated: true, fee: { amount: "0", asset: "paper:usdc", decimals: 6 }, moved: [{ amount: a.qty.amount, asset: a.qty.asset, decimals: a.qty.decimals }] };
      return rpc(id, { result: report });
    }
    return rpc(id, { error: { message: `no ${method}` } });
  },
};
