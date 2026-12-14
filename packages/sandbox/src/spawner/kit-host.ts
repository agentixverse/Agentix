import { createRooms } from "@agentix/kernel";
import { createGates, type Gates } from "../bindings/outbound";
import { createTools } from "../bindings/tools";
import { declaredRooms, declaredTool, deliverTool } from "../registry/declared";
import { onPaper } from "../threads/paper";
import { createSandboxes, type Sandboxes } from "./workers";

/**
 * Sandboxes with the router and `call` a thread on the kit needs, wired as the host wires them.
 */
export function sandboxesWithKit(deps: Omit<Parameters<typeof createSandboxes>[0], "kit" | "gates"> & { gates?: Gates }) {
  let sandboxes!: Sandboxes;
  const rooms = createRooms({
    declared: () => declaredRooms(deps.db()),
    log: deps.log,
    onWanted: (instanceId, wanted) => {
      if (instanceId !== null) sandboxes.roomsChanged(instanceId, wanted);
    },
  });
  const gates =
    deps.gates ??
    createGates({
      log: deps.log,
      onPaper: (orbId) => {
        const d = deps.db();
        return !!d && onPaper(d, orbId);
      },
      ...(deps.gateMaxMs === undefined ? {} : { maxMs: deps.gateMaxMs }),
    });
  const tools = createTools({
    tool: (name, target) => declaredTool(deps.db(), name, target),
    deliver: (t, target, input, deadline) => deliverTool(deps.db(), sandboxes, t, target, input, deadline),
    gates,
    log: deps.log,
  });
  sandboxes = createSandboxes({ ...deps, gates, kit: { rooms, tools: () => tools, declared: () => declaredRooms(deps.db()) } });
  return { sandboxes, rooms, tools };
}
