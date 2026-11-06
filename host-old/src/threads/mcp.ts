/**
 * The host as an MCP client of a thread (docs/threads/spec.mdx#the-mcp-surface), from MCP's
 * specification 2026-07-28: requests carry their version and client in `_meta`, with headers that
 * mirror the body, and a read answers `contents`. Every other part of the host sees plain data.
 */
import { z } from "zod";

export const MCP_VERSION = "2026-07-28";
const META = "io.modelcontextprotocol/";
const JSON_TYPE = "application/json";

export function mcpRequest(id: number, method: string, params?: unknown) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...(params && typeof params === "object" ? params : {}),
      _meta: { [`${META}protocolVersion`]: MCP_VERSION, [`${META}clientInfo`]: { name: "agentix", version: "0" }, [`${META}clientCapabilities`]: {} },
    },
  };
}

// A name a header can't hold goes in base64, as the transport says.
const headerName = (value: string) => (/^[\x20-\x7e]*$/.test(value) && value.trim() === value ? value : `=?base64?${Buffer.from(value).toString("base64")}?=`);

/** The headers that mirror a request's body. */
export function mcpHeaders(message: unknown): Record<string, string> {
  const m = z.object({ method: z.string(), params: z.object({ name: z.string().optional(), uri: z.string().optional() }).optional() }).safeParse(message);
  const name = m.data?.params?.name ?? m.data?.params?.uri;
  return {
    accept: `${JSON_TYPE}, text/event-stream`,
    "content-type": JSON_TYPE,
    "mcp-protocol-version": MCP_VERSION,
    ...(m.data ? { "mcp-method": m.data.method } : {}),
    ...(name !== undefined && (m.data?.method === "tools/call" || m.data?.method === "resources/read") ? { "mcp-name": headerName(name) } : {}),
  };
}

/** A thread is ready when it says it speaks our version. */
export const speaksOurs = (result: unknown) => z.object({ supportedVersions: z.array(z.string()) }).safeParse(result).data?.supportedVersions.includes(MCP_VERSION) ?? false;

const Read = z.object({ contents: z.tuple([z.object({ mimeType: z.literal(JSON_TYPE), text: z.string() })]) });
const Tool = z.object({ content: z.array(z.unknown()), structuredContent: z.unknown().optional(), isError: z.boolean().optional() });

export type Decoded = { data: unknown } | { failed: { message?: string; data?: unknown } } | { refused: string };

/** What a reply means, as plain data. What isn't the real shape is no answer at all. */
export function decode(method: string, result: unknown): Decoded {
  if (method === "resources/read") {
    const read = Read.safeParse(result);
    if (!read.success) return { refused: "a read that isn't one JSON `contents` item" };
    try {
      return { data: JSON.parse(read.data.contents[0].text) };
    } catch {
      return { refused: "a read whose text isn't JSON" };
    }
  }
  if (method === "tools/call") {
    const tool = Tool.safeParse(result);
    if (!tool.success) return { refused: "a tool result with no `content`" };
    const text = z.object({ text: z.string() }).safeParse(tool.data.content[0]).data?.text;
    if (tool.data.isError) return { failed: { message: text, data: tool.data.structuredContent } };
    if (tool.data.structuredContent !== undefined) return { data: tool.data.structuredContent };
    try {
      return { data: JSON.parse(text ?? "") };
    } catch {
      return { refused: "a tool result whose text isn't JSON" };
    }
  }
  return { data: result };
}
