import { join } from "node:path";
import { DEFAULT_PORT_END, DEFAULT_PORT_START, PortAllocator } from "./adapters/bun/port-allocator";
import { LocalWorkspaceRuntime } from "./adapters/bun/runtime-local";
import { SystemdWorkspaceRuntime } from "./adapters/bun/runtime-systemd";
import { createProvisionerServer } from "./adapters/bun/server";
import { SqliteWorkspaceStore } from "./adapters/bun/store-sqlite";
import { DEFAULT_MAX_WORKSPACES, DEFAULT_TTL_MS } from "./core/manager";
import type { WorkspaceRuntime } from "./core/ports";

export * from "./core/crypto";
export * from "./core/handler";
export * from "./core/landing";
export * from "./core/manager";
export * from "./core/ports";
export * from "./core/proxy";
export * from "./adapters/bun/host-helpers";
export * from "./adapters/bun/port-allocator";
export * from "./adapters/bun/runtime-local";
export * from "./adapters/bun/runtime-systemd";
export * from "./adapters/bun/server";
export * from "./adapters/bun/store-sqlite";

if (import.meta.main) {
  const backend =
    process.env.PROVISIONER_BACKEND ?? (process.platform === "linux" ? "systemd" : "local");
  const port = Number(process.env.PROVISIONER_PORT ?? 8787);
  const hostname = process.env.PROVISIONER_HOST ?? "127.0.0.1";
  const dataRoot = process.env.PROVISIONER_DATA_DIR ?? join(process.cwd(), ".provisioner-data");
  const dbPath = process.env.PROVISIONER_DB_PATH ?? join(dataRoot, "provisioner.db");
  const maxWorkspaces = Number(process.env.PROVISIONER_MAX_WORKSPACES ?? DEFAULT_MAX_WORKSPACES);
  const ttlMs = Number(process.env.PROVISIONER_TTL_MS ?? DEFAULT_TTL_MS);
  const portStart = Number(process.env.PROVISIONER_PORT_START ?? DEFAULT_PORT_START);
  const portEnd = Number(process.env.PROVISIONER_PORT_END ?? DEFAULT_PORT_END);
  const secureCookie = process.env.PROVISIONER_SECURE_COOKIE === "1";
  const brandDomain = process.env.PROVISIONER_BRAND_DOMAIN ?? "agentixverse.tech";

  const store = new SqliteWorkspaceStore(dbPath);
  const ports = new PortAllocator({ store, portStart, portEnd });

  const runtime: WorkspaceRuntime =
    backend === "systemd"
      ? new SystemdWorkspaceRuntime({
          ports,
          workspacesDir: process.env.PROVISIONER_WORKSPACES_DIR ?? "/var/lib/agentix-demo",
          keysDir: process.env.PROVISIONER_KEYS_DIR ?? "/etc/agentix-demo/keys",
          envDir:
            process.env.PROVISIONER_WORKSPACE_ENV_DIR ?? "/etc/agentix-demo/workspaces",
        })
      : new LocalWorkspaceRuntime({
          ports,
          workspacesDir: process.env.PROVISIONER_WORKSPACES_DIR ?? join(dataRoot, "workspaces"),
          keysDir: process.env.PROVISIONER_KEYS_DIR ?? join(dataRoot, "keys"),
        });

  const prov = createProvisionerServer({
    port,
    hostname,
    store,
    runtime,
    brandDomain,
    maxWorkspaces,
    ttlMs,
    secureCookie,
  });

  console.log(
    JSON.stringify({
      event: "provisioner.listening",
      hostname,
      port: prov.server.port,
      backend,
      maxWorkspaces,
      portRange: [portStart, portEnd],
    }),
  );

  void prov.recover().then((report) => {
    console.log(
      JSON.stringify({
        event: "provisioner.recovered",
        ...report,
      }),
    );
  });

  const shutdown = async () => {
    await prov.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
