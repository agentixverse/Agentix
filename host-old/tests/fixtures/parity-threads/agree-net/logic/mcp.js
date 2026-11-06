/**
 * What makes a thread an MCP server, so its author writes only what it reads and does
 * (docs/threads/spec.mdx#the-mcp-surface, from MCP's specification, 2026-07-28: server/discover,
 * resources, tools, and the streamable HTTP transport's headers).
 *
 *   export default serve({ name, version, resources, templates, read, tools, bus });
 *
 * `read(uri, env, ctx)` returns what a read answers, as plain data, and `tools` holds one function
 * per tool, `(args, env, ctx)`. Either throws `Says` to say why it can't answer.
 */
export const PROTOCOL = "2026-07-28";
const META = "io.modelcontextprotocol/";

/** A thread saying no. `kind` is one of the spec's error kinds, when it knows why. */
export class Says extends Error {
  constructor(message, why = {}) {
    super(message);
    this.why = why.kind ? { kind: why.kind, ...(why.retry_after_ms ? { retry_after_ms: why.retry_after_ms } : {}) } : null;
  }
}

const rpc = (id, body, status = 200) => Response.json({ jsonrpc: "2.0", id, ...body }, { status });
const fail = (id, code, message, data, status) => rpc(id, { error: { code, message, ...(data ? { data } : {}) } }, status);
const done = (id, result) => rpc(id, { result: { resultType: "complete", ...result } });
// `=?base64?...?=` is how a client sends a name a header can't hold.
const named = (value) => {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? "");
  return encoded ? new TextDecoder().decode(Uint8Array.from(atob(encoded[1]), (c) => c.charCodeAt(0))) : value;
};

/** The headers are checked against the body, since a proxy may route on one and we act on the other. */
function refused(request, id, method, params) {
  const version = params?._meta?.[`${META}protocolVersion`];
  const header = request.headers.get("mcp-protocol-version");
  const mismatch = (message) => fail(id, -32020, `Header mismatch: ${message}`, undefined, 400);
  if (header !== version) return mismatch(`MCP-Protocol-Version says ${header ?? "nothing"}, and the body ${version}`);
  if (version !== PROTOCOL) return fail(id, -32022, `this thread doesn't speak ${version}`, { supported: [PROTOCOL], requested: version }, 400);
  if (request.headers.get("mcp-method") !== method) return mismatch("Mcp-Method doesn't match the body");
  if (method === "tools/call" || method === "resources/read") {
    if (named(request.headers.get("mcp-name")) !== (method === "tools/call" ? params?.name : params?.uri)) return mismatch("Mcp-Name doesn't match the body");
  }
  return null;
}

export function serve(thread) {
  const tools = thread.tools ?? {};
  const answer = async (id, method, params, env, ctx) => {
    switch (method) {
      case "server/discover":
        return done(id, {
          supportedVersions: [PROTOCOL],
          capabilities: { ...(thread.read ? { resources: {} } : {}), ...(Object.keys(tools).length ? { tools: {} } : {}) },
          _meta: { [`${META}serverInfo`]: { name: thread.name, version: thread.version ?? "1.0.0" } },
          ttlMs: 0,
          cacheScope: "private",
        });
      case "resources/list":
        return done(id, { resources: thread.resources ?? [], ttlMs: 0, cacheScope: "private" });
      case "resources/templates/list":
        return done(id, { resourceTemplates: thread.templates ?? [], ttlMs: 0, cacheScope: "private" });
      case "tools/list":
        return done(id, { tools: Object.keys(tools).map((name) => ({ name, inputSchema: { type: "object" } })), ttlMs: 0, cacheScope: "private" });
      case "resources/read": {
        if (!thread.read) return fail(id, -32601, `${thread.name} has no reads`, undefined, 404);
        const uri = String(params?.uri ?? "");
        try {
          const data = await thread.read(uri, env, ctx);
          return done(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(data ?? null) }], ttlMs: 0, cacheScope: "private" });
        } catch (error) {
          return error instanceof Says ? fail(id, error.why ? -32000 : -32602, error.message, error.why) : fail(id, -32603, error.message);
        }
      }
      case "tools/call": {
        const tool = Object.hasOwn(tools, String(params?.name)) ? tools[params.name] : null;
        if (!tool) return fail(id, -32602, `${thread.name} has no tool ${params?.name}`);
        try {
          const data = await tool(params.arguments ?? {}, env, ctx);
          return done(id, { content: [{ type: "text", text: JSON.stringify(data ?? {}) }], structuredContent: data ?? {}, isError: false });
        } catch (error) {
          // A tool that failed answers, rather than erroring, so whoever called it can read why.
          return done(id, { content: [{ type: "text", text: error.message }], ...(error.why ? { structuredContent: error.why } : {}), isError: true });
        }
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`, undefined, 404);
    }
  };
  const app = {
    async fetch(request, env, ctx) {
      const { pathname } = new URL(request.url);
      if (pathname === "/bus" && thread.bus) return thread.bus(request, env, ctx, app);
      if (pathname !== "/mcp") return new Response("Not Found", { status: 404 });
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      let message;
      try {
        message = await request.json();
      } catch {
        return fail(null, -32700, "that isn't JSON", undefined, 400);
      }
      const { id, method, params } = message;
      if (id === undefined || id === null) return new Response(null, { status: 202 }); // a notification
      return refused(request, id, method, params) ?? answer(id, method, params, env, ctx);
    },
  };
  return app;
}

/**
 * A read of itself, for what it broadcasts: what it would tell anyone who asked. Answers
 * `{ result }` or `{ error }`. Not a real Request, which needs an http address the install scan refuses.
 */
export async function readSelf(app, env, uri) {
  const params = { uri, _meta: { [`${META}protocolVersion`]: PROTOCOL } };
  const headers = new Headers({ "mcp-protocol-version": PROTOCOL, "mcp-method": "resources/read", "mcp-name": uri });
  const res = await app.fetch({ url: "thread:/mcp", method: "POST", headers, json: async () => ({ jsonrpc: "2.0", id: 0, method: "resources/read", params }) }, env);
  const { result, error } = await res.json();
  if (error || result === undefined) return { error: error ?? {} };
  return { result: JSON.parse(result.contents[0].text) };
}
