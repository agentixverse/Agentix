export type Capability = { status: "ready" | "degraded" | "absent"; reason?: string };

// What actually works right now, so nothing has to pretend (RC11). Pieces that don't exist yet
// say so and name the flow that builds them.
export function capabilities(parts: { database: boolean; queue: boolean }): Record<string, Capability> {
  const up = (ok: boolean, what: string): Capability =>
    ok ? { status: "ready" } : { status: "absent", reason: `${what} is not open` };
  return {
    database: up(parts.database, "the database"),
    queue: up(parts.queue, "the job queue"),
    orbs: { status: "absent", reason: "built in flow 02" },
    sandbox: { status: "absent", reason: "built in flow 03" },
    door: { status: "absent", reason: "built in flow 04" },
    reflex: { status: "absent", reason: "built in flow 05" },
    agents: { status: "absent", reason: "built in flow 06" },
  };
}
