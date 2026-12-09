import { createProvisionerHandler } from "../../core/handler";
import {
  DEFAULT_MAX_WORKSPACES,
  DEFAULT_TTL_MS,
  type ReconcileReport,
  type RecoveryReport,
  WorkspaceManager,
} from "../../core/manager";
import type { StaticAssets, WorkspaceRuntime } from "../../core/ports";
import { SqliteWorkspaceStore } from "./store-sqlite";

export interface ProvisionerServerOptions {
  port?: number;
  hostname?: string;
  store: SqliteWorkspaceStore;
  runtime: WorkspaceRuntime;
  assets?: StaticAssets;
  brandDomain?: string;
  maxWorkspaces?: number;
  ttlMs?: number;
  secureCookie?: boolean;
  reaperIntervalMs?: number;
  now?: () => number;
}

export interface ProvisionerServer {
  server: ReturnType<typeof Bun.serve>;
  manager: WorkspaceManager;
  store: SqliteWorkspaceStore;
  reapNow: () => Promise<number>;
  reconcileNow: () => Promise<ReconcileReport>;
  recover: () => Promise<RecoveryReport>;
  stop: () => Promise<void>;
}

export function createProvisionerServer(opts: ProvisionerServerOptions): ProvisionerServer {
  const manager = new WorkspaceManager({
    store: opts.store,
    runtime: opts.runtime,
    maxWorkspaces: opts.maxWorkspaces ?? DEFAULT_MAX_WORKSPACES,
    ttlMs: opts.ttlMs ?? DEFAULT_TTL_MS,
    now: opts.now,
  });

  const handler = createProvisionerHandler({
    manager,
    assets: opts.assets,
    brandDomain: opts.brandDomain,
    secureCookie: opts.secureCookie ?? false,
  });

  const server = Bun.serve({
    hostname: opts.hostname ?? "127.0.0.1",
    port: opts.port ?? 8787,
    idleTimeout: 0, // Required for long-lived proxied SSE streams.
    fetch: handler,
  });

  const reaperMs = opts.reaperIntervalMs ?? 60_000;
  const reaperTimer =
    reaperMs > 0
      ? setInterval(() => {
          void manager.reconcileLifecycle();
        }, reaperMs)
      : null;

  const stop = async () => {
    if (reaperTimer) clearInterval(reaperTimer);
    server.stop(true);
    if (opts.runtime.stopAll) {
      await opts.runtime.stopAll();
    }
    opts.store.close();
  };

  return {
    server,
    manager,
    store: opts.store,
    reapNow: () => manager.reapExpired(),
    reconcileNow: () => manager.reconcileLifecycle(),
    recover: () => manager.recoverActiveWorkspaces(),
    stop,
  };
}
