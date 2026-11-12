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
  kind: z.literal("data").describe("From a room: its newest list, or its error."), id,
  room: z.string().min(1).describe("The room's name."),
  items: z.array(Item).optional().describe("The room's recent items, oldest first."),
  error: z.strictObject({ kind: z.string(), message: z.string() }).optional().describe("The thread's error, in place of items."),
}).meta({ title: "data" });

const Door = z.strictObject({
  kind: z.literal("door").describe("From the door: the state of an action a block asked for."), id,
  ask: z.string().min(1).describe("The id of the ask this answers."),
  status: z.enum(["refused", "sent", "unknown", "resting", "done", "failed"]).describe("The action's state, as the door has it."),
  filled: z.string().regex(/^[0-9]+$/).optional().describe("How much has filled, in the base's smallest unit."),
  trade: z.string().optional().describe("The trade's id, once the door gives one."),
  reason: z.string().optional().describe("Why, when refused or failed."),
}).meta({ title: "door" });

const Clock = z.strictObject({ kind: z.literal("clock").describe("From a clock room: a tick."), id, room: z.string().regex(/^clock\.[0-9]+[smhdw]$/).describe("The clock room, such as `clock.1s`."), time: time.describe("The boundary the tick ended on.") }).meta({ title: "clock" });

const tool = z.enum(["select", "read", "fill", "set"]).describe("One of the four block tools.");
const Agent = z.strictObject({ kind: z.literal("agent").describe("From the scout, through one of its four block tools."), id, mission: z.int().describe("The mission it acts in."), tool, input: z.unknown().describe("The tool's input.") }).meta({ title: "agent" });
const Edit = z.strictObject({ kind: z.literal("edit").describe("From the user, in the app: the same four tools, by hand."), id, mission: z.int().describe("The mission it acts in."), tool, input: z.unknown().describe("The tool's input.") }).meta({ title: "edit" });

const Mission = z.strictObject({
  kind: z.literal("mission").describe("From the host, on the strategy's explore schedule: start a mission."), id,
  mission: z.int().describe("The new mission's id, minted by the host."),
}).meta({ title: "mission" });

export const Event = z
  .union([Data, Door, Clock, Agent, Edit, Mission])
  .meta({ title: "An event", description: "Everything that can change a strategy, one at a time." });
