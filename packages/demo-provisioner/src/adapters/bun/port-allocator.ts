import { HttpError } from "../../core/manager";
import type { WorkspaceStore } from "../../core/ports";
import { parseLocalRuntimeState } from "./host-helpers";

export const DEFAULT_PORT_START = 18000;
export const DEFAULT_PORT_END = 19999;

function isPortAvailable(port: number): boolean {
  try {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port,
      socket: {
        data() {},
      },
    });
    listener.stop(true);
    return true;
  } catch {
    return false;
  }
}

export class PortAllocator {
  private readonly portStart: number;
  private readonly portEnd: number;
  private readonly store: WorkspaceStore;
  private readonly reservedPorts = new Set<number>();

  constructor(opts: { store: WorkspaceStore; portStart?: number; portEnd?: number }) {
    this.store = opts.store;
    this.portStart = opts.portStart ?? DEFAULT_PORT_START;
    this.portEnd = opts.portEnd ?? DEFAULT_PORT_END;
  }

  async allocate(): Promise<number> {
    const allWorkspaces = await this.store.listActiveWorkspaces(0);
    const used = new Set<number>();
    for (const ws of allWorkspaces) {
      const parsed = parseLocalRuntimeState(ws.runtimeState);
      if (parsed && parsed.port > 0) {
        used.add(parsed.port);
      }
    }

    for (let port = this.portStart; port <= this.portEnd; port++) {
      if (used.has(port) || this.reservedPorts.has(port)) continue;
      if (!isPortAvailable(port)) continue;
      this.reservedPorts.add(port);
      return port;
    }
    throw new HttpError(503, "no free workspace ports available");
  }

  release(port: number): void {
    this.reservedPorts.delete(port);
  }
}
