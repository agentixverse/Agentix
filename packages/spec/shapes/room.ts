/**
 * An item, and a message: what a room carries.
 *
 * Spec: docs/reference/threads/rooms/overview.mdx, "Item", "Message", rule 1; errors.mdx, "Schema"
 */
import { z } from "zod";
import { ThreadError } from "./error";
import { Time } from "./values";

/** An item, with its body's shape given. */
export const itemOf = <B extends z.ZodType>(body: B) =>
  z.strictObject({
    id: z.string().min(1).describe("Unique in its room, chosen by the thread. A closed bar's id is its open time."),
    time: Time.describe("When it was true at its source, in epoch ms."),
    visible_at: Time.optional().describe("When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order."),
    body,
  });

export const Item = itemOf(z.unknown().describe("The data, fitting the room's schema.")).meta({ title: "An item", description: "One entry in a room's list." });

const head = {
  room: z.string().min(1).describe("The room's name."),
  source: z.string().min(1).describe("The release that published it."),
  sent: Time.describe("When it was published."),
};

export const Message = z
  .union([
    z.strictObject({ ...head, items: z.array(Item).describe("The list of recent items, oldest first. Absent when the room sends [an error](/reference/threads/errors).") }).meta({ title: "a list" }),
    z.strictObject({ ...head, ...ThreadError.shape }).meta({ title: "an error" }),
  ])
  .meta({ title: "A message", description: "What a room sends: its recent items, or an error." });
