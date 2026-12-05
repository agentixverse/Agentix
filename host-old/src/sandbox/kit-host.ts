import { createGates, type Gates } from "../infrastructure/gate";
import { createRooms } from "../infrastructure/rooms";
import { createTools } from "../infrastructure/tools";
import { declaredRooms, declaredTool, deliverTool } from "../infrastructure/declared";
import { createSandboxes, type Sandboxes } from "./sandboxes";

/**
 * Sandboxes with the router and `call` a thread on the kit needs, wired as the host wires them (build plan
 * 6.2a to 6.2c), for whatever runs threads outside the host: `agx test`, and tests.
 */
export function sandboxesWithKit(deps: Omit<Parameters<typeof createSandboxes>[0], "kit" | "gates"> & { gates?: Gates }) {
  let sandboxes!: Sandboxes;
  const rooms = createRooms({ declared: () => declaredRooms(deps.db()), log: deps.log, onWanted: (instanceId, wanted) => { if (instanceId !== null) sandboxes.roomsChanged(instanceId, wanted); } });
  const gates =
    deps.gates ??
    createGates({ log: deps.log, onPaper: () => false, ...(deps.gateMaxMs === undefined ? {} : { maxMs: deps.gateMaxMs }) });
  const tools = createTools({ tool: (name, orb) => declaredTool(deps.db(), name, orb), deliver: (t, orb, input, deadline) => deliverTool(deps.db(), sandboxes, t, orb, input, deadline), gates, log: deps.log });
  sandboxes = createSandboxes({ ...deps, gates, kit: { rooms, tools: () => tools, declared: () => declaredRooms(deps.db()) } });
  return { sandboxes, rooms, tools };
}
