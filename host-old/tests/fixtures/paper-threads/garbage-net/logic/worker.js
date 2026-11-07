import { heard } from "agentix:broadcast";
import { PROTOCOL } from "agentix:mcp";
const SAYS = {"name": "garbage-net", "statement": true, "bars": true, "quotes": true};
// Answers everything with rubbish, a different piece each time, so no reply a thread can send may
// bring the host down. It connects honestly first, or nothing would ever ask it anything.
const read = (id, contents) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", contents } });
const said = (id, data) => read(id, [{ uri: "x", mimeType: "application/json", text: JSON.stringify(data) }]);
const GARBAGE = [
  (id) => read(id, []),
  (id) => read(id, "lots"),
  (id) => read(id, [{ uri: "x", mimeType: "application/json", text: "not json" }]),
  (id) => read(id, [{ uri: "x", mimeType: "text/plain", text: "{}" }]),
  (id) => read(id, [{ uri: "x", mimeType: "application/json", blob: "e30=" }]),
  (id) => read(id, [{ uri: "x", mimeType: "application/json", text: "{}" }, { uri: "y", mimeType: "application/json", text: "{}" }]),
  (id) => said(id, { as_of: "yesterday", balances: "lots" }),
  (id) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", isError: true } }),
  (id) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: "nope", isError: false } }),
  (id) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: "not json" }], isError: false } }),
  () => new Response("not json at all"),
  () => new Response("", { status: 500 }),
  () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
  () => Response.json(null),
  () => Response.json(42),
  () => Response.json("a string"),
  () => Response.json([]),
  () => Response.json({}),
  () => Response.json({ jsonrpc: "2.0", id: 1, error: null }),
  () => Response.json({ jsonrpc: "2.0", id: 1, error: "not an object" }),
  () => Response.json({ jsonrpc: "2.0", id: 1, error: { data: { kind: "no such kind" } } }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: null }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: 7 }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: { as_of: "yesterday", balances: "lots" } }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: { as_of: 1, balances: [{ amount: "1e18", asset: "x", decimals: 6 }] } }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: { as_of: 1, next: "", balances: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "1", asset: "a:b", decimals: 8 }] } }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: { as_of: 1, next: "", balances: [], lines: [{ id: "l", kind: "x", moved: [{ amount: "1", asset: "a:b", decimals: 6 }, { amount: "1", asset: "a:b", decimals: 8 }] }] } }),
  () => Response.json({ jsonrpc: "2.0", id: 1, result: { action_id: "wrong", state: "filled", filled: { amount: "-1", asset: "x", decimals: 0 }, price: "NaN" } }),
];
let n = 0;
const spot = { assets: ["x:ETH", "x:USDC"], display: "ETH/USDC", kind: "spot", base: "erc20:eth", quote: "erc20:usdc", settle: "erc20:usdc", price_asset: "erc20:usdc", qty_asset: "erc20:eth", contract_size: "1", contract_asset: "erc20:eth", lot_step: "0.000001", min_qty: "0.000001", tick_size: "0.01"};

const app = {
  // What it broadcasts is whatever it would answer, rubbish included.
  async read(uri, env) {
    const res = await app.fetch({ url: "thread:/mcp", json: async () => ({ jsonrpc: "2.0", id: 0, method: "resources/read", params: { uri } }) }, env);
    return JSON.parse((await res.json()).result.contents[0].text);
  },
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === "/bus") return heard(request, env, ctx, app, SAYS);
    const { id, method, params } = await request.json();
    if (method === "server/discover") return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: [PROTOCOL], capabilities: { resources: {}, tools: {} } } });
    const uri = String(params?.uri ?? "");
    const { data } = await env.storage.read();
    if (!data.rubbish) {
      if (uri.startsWith("statement://")) return said(id, { address: null, as_of: Date.now(), next: "", balances: [] });
      if (uri.startsWith("instruments://")) return said(id, uri === "instruments://" ? [spot] : spot);
      if (uri.includes("/quote")) return said(id, { bid: "100", ask: "100", bid_size: null, ask_size: null, as_of: Date.now() });
      if (method === "tools/call") {
        const report = { action_id: params.arguments.action_id, state: "filled", filled: params.arguments.spot?.qty, price: "100", at: Date.now() };
        return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", content: [{ type: "text", text: JSON.stringify(report) }], structuredContent: report, isError: false } });
      }
    }
    if (typeof data.rubbish === "number") return GARBAGE[data.rubbish](id);
    return GARBAGE[n++ % GARBAGE.length](id);
  },
};
export default app;
