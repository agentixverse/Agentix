import { z } from "zod";
import { REPLY_CAP_BYTES } from "../agents/reads";
import type { UsesMap } from "../reflex/pure-tools";

export const TOOL_ASK_CAUSE = "v2:tool:";

export const RecordedToolReply = z.discriminatedUnion("status", [
  z.strictObject({ version: z.literal(2), status: z.literal("done"), value: z.json() }),
  z.strictObject({ version: z.literal(2), status: z.literal("failed"), error: z.strictObject({ kind: z.string(), message: z.string() }) }),
]);
export type RecordedToolReply = z.infer<typeof RecordedToolReply>;

export function resolveThreadTool(tool: string, uses: UsesMap): string {
  const dot = tool.indexOf(".");
  if (dot <= 0) return tool;
  const scope = uses[tool.slice(0, dot)];
  const target = scope?.thread ?? scope?.orb;
  return target ? target + tool.slice(dot) : tool;
}

export function boundedToolRecord(connection: string, tool: string, input: unknown, reply: RecordedToolReply) {
  const record = { connection, tool, input, answer: reply };
  if (Buffer.byteLength(JSON.stringify(record)) <= REPLY_CAP_BYTES) return record;
  return { connection, tool, input: null, answer: { version: 2, status: "unavailable" } };
}

export function toolReplyEvent(ask: string, connection: string, time: number, reply: RecordedToolReply) {
  const event = { kind: "connection", id: `tool:${ask}`, connection, time };
  return reply.status === "done"
    ? { ...event, body: { ask, value: reply.value } }
    : { ...event, error: { ...reply.error, ask } };
}
