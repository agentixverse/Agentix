/** The clock room's body. Spec: docs/reference/threads/rooms/clock.mdx, "Schema", "Fields" */
import { z } from "zod";

export const ClockBody = z
  .strictObject({ interval: z.string().regex(/^[1-9][0-9]*[smhdw]$/).describe("The interval, as in the room's name: a whole number followed by `s`, `m`, `h`, `d` or `w`, such as `5s` or `15m`. Months aren't allowed, since a month has no one length.") })
  .meta({ title: "A clock tick" });
