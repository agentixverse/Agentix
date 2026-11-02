import type { Capability } from "../capabilities/report";
import type { HostState } from "../lifecycle/machines";

export type Status = { state: HostState; port: number | null; bootId: number | null; previous: string };

const json = (body: unknown, status = 200) => Response.json(body, { status });

// Read-only until the door is open, and only ever on loopback. Routes that change anything
// arrive with the flows that need them, and they must check `status().state === "open"`.
export function serve(
  port: number,
  status: () => Status,
  caps: () => Record<string, Capability>
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      if (pathname === "/health") return json(status());
      if (pathname === "/ready") {
        const s = status();
        return json({ ready: s.state === "open", state: s.state }, s.state === "open" ? 200 : 503);
      }
      if (pathname === "/capabilities") return json(caps());
      return json({ error: "not found" }, 404);
    },
  });
}
