/** The clock room's body. Spec: docs/reference/threads/rooms/clock.mdx, "Schema", "Fields" */
import { z } from "zod";

export const ClockBody = z
  .strictObject({ interval: z.string().regex(/^[1-9][0-9]*[smhdw]$/).describe("The interval, as in the room's name. No months.") })
  .meta({ title: "A clock tick" });
