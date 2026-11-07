/**
 * What makes a thread an MCP server, so its author writes only what it reads and does
 * (docs/threads/spec.mdx#the-mcp-surface). The official server speaks MCP: this is only the shape an
 * author writes in. Threads import it as `agentix:mcp`, a module the sandbox supplies, so a thread
 * carries no copy of it and no bundler is needed.
 *
 *   export default serve({ name, version, resources, templates, read, tools, bus });
 *
 * `read(uri, env, ctx)` returns what a read answers, as plain data, and `tools` holds one function
 * per tool, `(args, env, ctx)`. Either throws `Says` to say why it can't answer.
 */
import { createMcpHandler, ProtocolError, Server } from "@modelcontextprotocol/server";

export const PROTOCOL = "2026-07-28";

// Lists of assets, for a thread (docs/modes/assets.mdx): the same helpers the host uses, so a list's
// address and subject are written one way. A thread reads its list back from the address's parts.
export { assetsKey, assetsPath, assetsSubject, sameAssets } from "../../modes/assets";
/** The list in an address's path, such as `binance%3AETH/binance%3AUSDT`. */
export const assetsFrom = (path: string) => path.split("/").filter(Boolean).map(decodeURIComponent);

type Why = { kind?: string; retry_after_ms?: number };
/** A thread saying no. `kind` is one of the spec's error kinds, when it knows why. */
export class Says extends Error {
  why: { kind: string; retry_after_ms?: number } | null;
  constructor(message: string, why: Why = {}) {
    super(message);
    this.why = why.kind ? { kind: why.kind, ...(why.retry_after_ms ? { retry_after_ms: why.retry_after_ms } : {}) } : null;
  }
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Thread = {
  name: string;
  version?: string;
  resources?: { uri: string; name: string; mimeType?: string; description?: string }[];
  templates?: { uriTemplate: string; name: string; mimeType?: string; description?: string }[];
  read?: (uri: string, env: unknown, ctx: unknown) => unknown;
  tools?: Record<string, (args: Record<string, unknown>, env: unknown, ctx: unknown) => Record<string, unknown> | void | Promise<Record<string, unknown> | void>>;
  bus?: (request: Request, env: unknown, ctx: unknown, app: unknown) => Response | Promise<Response>;
};

function server(thread: Thread, env: unknown, ctx: unknown) {
  const tools = thread.tools ?? {};
  const s = new Server({ name: thread.name, version: thread.version ?? "1.0.0" }, { capabilities: { ...(thread.read ? { resources: {} } : {}), ...(Object.keys(tools).length ? { tools: {} } : {}) } });
  const { read } = thread;
  if (read) {
    s.setRequestHandler("resources/list", () => ({ resources: thread.resources ?? [] }));
    s.setRequestHandler("resources/templates/list", () => ({ resourceTemplates: thread.templates ?? [] }));
    s.setRequestHandler("resources/read", async ({ params: { uri } }) => {
      try {
        return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify((await read(uri, env, ctx)) ?? null) }] };
      } catch (error) {
        if (!(error instanceof Says)) throw new ProtocolError(-32603, said(error));
        throw new ProtocolError(error.why ? -32000 : -32602, error.message, error.why ?? undefined);
      }
    });
  }
  if (Object.keys(tools).length) {
    s.setRequestHandler("tools/list", () => ({ tools: Object.keys(tools).map((name) => ({ name, inputSchema: { type: "object" as const } })) }));
    s.setRequestHandler("tools/call", async ({ params: { name, arguments: args } }) => {
      if (!Object.hasOwn(tools, name)) throw new ProtocolError(-32602, `${thread.name} has no tool ${name}`);
      try {
        const data = (await tools[name]!(args ?? {}, env, ctx)) ?? {};
        return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data, isError: false };
      } catch (error) {
        // A tool that failed answers, rather than erroring, so whoever called it can read why.
        const why = error instanceof Says ? error.why : null;
        return { content: [{ type: "text" as const, text: said(error) }], ...(why ? { structuredContent: why } : {}), isError: true };
      }
    });
  }
  return s;
}

export function serve(thread: Thread) {
  const app = {
    /** What it would tell anyone who asked, as plain data: what `agentix:broadcast` says on the clock. */
    read(uri: string, env: unknown, ctx?: unknown) {
      if (!thread.read) throw new Says(`${thread.name} has no reads`);
      return thread.read(uri, env, ctx);
    },
    async fetch(request: Request, env: unknown, ctx: unknown) {
      const { pathname } = new URL(request.url);
      if (pathname === "/bus" && thread.bus) return thread.bus(request, env, ctx, app);
      if (pathname !== "/mcp") return new Response("Not Found", { status: 404 });
      return createMcpHandler(() => server(thread, env, ctx), { legacy: "reject" }).fetch(request);
    },
  };
  return app;
}
