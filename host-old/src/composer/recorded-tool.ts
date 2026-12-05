import { z } from "zod";
import { REPLY_CAP_BYTES } from "../agents/reads";
import type { UsesMap } from "../reflex/pure-tools";

export const TOOL_ASK_CAUSE = "v2:tool:";

/** Operations the host routes to the Door, by the tool name in the ask (`<scope>.<op>`), never by the guest's
 * `money` flag: the flag is the guest's word for it, the operation is the host's. `transfer` is included so a
 * money operation never even attempts the Bus; the live bridge implements trade/amend/cancel/close and refuses
 * the rest, so `transfer` stays fail-closed at the Door until the Door supports it. */
export const DOOR_OPS = new Set(["trade", "amend", "cancel", "close", "transfer"]);

export const doorOpOf = (tool: string): string => tool.split(".").pop() ?? tool;

export const isDoorTool = (tool: string): boolean => !tool.startsWith("sys.") && DOOR_OPS.has(doorOpOf(tool));

/** How one V2 tool ask is routed, by operation and the guest flag (`null` tool = the body names no operation):
 * door operations always go to the Door, even with the flag false; an affirmative flag on any other operation
 * is a conflicting flag (`conflict`: refuse with no effect, never the Bus and never the Door); other operations
 * go to the bound Bus. Callers route host/agent asks (`sys.*`, scout/user/journal) themselves. */
export type ToolAskRoute = "door" | "conflict" | "bus" | "unknown";

export function routeToolAsk(tool: string | null, money: boolean | undefined): ToolAskRoute {
  if (tool === null) return "unknown";
  if (isDoorTool(tool)) return "door";
  if (money === true) return "conflict";
  return "bus";
}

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

export const ExecutionProvenance = z.discriminatedUnion("outcome", [
  z.strictObject({
    authority: z.enum(["door", "bus"]),
    outcome: z.literal("host_refused"),
    handle: z.string(),
    operation: z.string(),
    request_id: z.string(),
  }),
  z.strictObject({
    authority: z.literal("bus"),
    outcome: z.literal("dispatched"),
    handle: z.string(),
    operation: z.string(),
    instance_id: z.number().int(),
    release_hash: z.string(),
    orb_id: z.number().int().nullable(),
    request_id: z.string(),
  }),
  z.strictObject({
    authority: z.literal("door"),
    outcome: z.literal("paper_executed"),
    handle: z.string(),
    operation: z.string(),
    instance_id: z.number().int(),
    release_hash: z.string(),
    orb_id: z.number().int().nullable(),
    request_id: z.string(),
  }),
  z.strictObject({
    authority: z.literal("door"),
    outcome: z.literal("venue_dispatched"),
    handle: z.string(),
    operation: z.string(),
    instance_id: z.number().int(),
    release_hash: z.string(),
    orb_id: z.number().int().nullable(),
    request_id: z.string(),
  }),
]);
export type ExecutionProvenance = z.infer<typeof ExecutionProvenance>;

export function boundedToolRecord(
  connection: string,
  tool: string,
  input: unknown,
  reply: RecordedToolReply,
  provenance?: ExecutionProvenance,
) {
  const record = { connection, tool, input, answer: reply, ...(provenance ? { provenance } : {}) };
  if (Buffer.byteLength(JSON.stringify(record)) <= REPLY_CAP_BYTES) return record;
  return { connection, tool, input: null, answer: { version: 2, status: "unavailable" }, ...(provenance ? { provenance } : {}) };
}

export function toolReplyEvent(ask: string, connection: string, time: number, reply: RecordedToolReply) {
  const event = { kind: "connection", id: `tool:${ask}`, connection, time };
  return reply.status === "done"
    ? { ...event, body: { ask, value: reply.value } }
    : { ...event, error: { ...reply.error, ask } };
}
