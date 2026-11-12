/**
 * What `take(event)` takes: one of the six kinds of event.
 *
 * An item's and a message's own shapes are build plan 6.1b's (`room.ts`); until then an item is
 * written here with its body left open.
 *
 * Spec: docs/reference/composer/runtime.mdx, "Events"; docs/reference/threads/rooms/overview.mdx, "Item"
 */
import { z } from "zod";

const id = z.string().min(1).describe("The event's id. An ask's id is made from it (runtime rule 8).");
const time = z.int().describe("Milliseconds since the epoch.");
const Item = z.strictObject({ id: z.string().min(1), time, visible_at: time.optional(), body: z.unknown() });

const Data = z.strictObject({
  kind: z.literal("data"), id,
  room: z.string().min(1),
  items: z.array(Item).optional().describe("The room's recent items, oldest first."),
  error: z.strictObject({ kind: z.string(), message: z.string() }).optional().describe("The thread's error, in place of items."),
}).meta({ title: "data" });

const Door = z.strictObject({
  kind: z.literal("door"), id,
  ask: z.string().min(1).describe("The id of the ask this answers."),
  status: z.enum(["refused", "sent", "unknown", "resting", "done", "failed"]).describe("The action's state, as the door has it."),
  filled: z.string().regex(/^[0-9]+$/).optional().describe("How much has filled, in the base's smallest unit."),
  trade: z.string().optional().describe("The trade's id, once the door gives one."),
  reason: z.string().optional().describe("Why, when refused or failed."),
}).meta({ title: "door" });

const Clock = z.strictObject({ kind: z.literal("clock"), id, room: z.string().regex(/^clock\.[0-9]+[smhdw]$/), time }).meta({ title: "clock" });

const tool = z.enum(["select", "read", "fill", "set"]).describe("One of the four block tools.");
const Agent = z.strictObject({ kind: z.literal("agent"), id, mission: z.int(), tool, input: z.unknown() }).meta({ title: "agent" });
const Edit = z.strictObject({ kind: z.literal("edit"), id, mission: z.int(), tool, input: z.unknown() }).meta({ title: "edit" });

const Mission = z.strictObject({
  kind: z.literal("mission"), id,
  mission: z.int().describe("The new mission's id, minted by the host."),
}).meta({ title: "mission" });

export const Event = z
  .union([Data, Door, Clock, Agent, Edit, Mission])
  .meta({ title: "An event", description: "Everything that can change a strategy, one at a time." });
