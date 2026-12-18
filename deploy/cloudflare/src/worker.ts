import { createProvisionerHandler } from "../../../packages/demo-provisioner/src/core/handler";
import { WorkspaceManager } from "../../../packages/demo-provisioner/src/core/manager";
import type { StaticAssets } from "../../../packages/demo-provisioner/src/core/ports";
import { ModalWorkspaceRuntime } from "./runtime-modal";
import { D1WorkspaceStore } from "./store-d1";

export interface WorkerEnv {
  DB: D1Database;
  ASSETS: StaticAssets;
  BRAND_DOMAIN?: string;
  MAX_WORKSPACES?: string;
  IDLE_PAUSE_MINUTES?: string;
  ROLLOVER_HOURS?: string;
  TTL_DAYS?: string;
  MODAL_CONTROL_URL: string;
  MODAL_CONTROL_SECRET: string;
  WORKSPACE_KEY_WRAP_SECRET: string;
  AGENTIX_DESIRED_BUILD?: string;
}

function buildManager(env: WorkerEnv): WorkspaceManager {
  const store = new D1WorkspaceStore(env.DB);
  const runtime = new ModalWorkspaceRuntime({
    controlUrl: env.MODAL_CONTROL_URL,
    controlSecret: env.MODAL_CONTROL_SECRET,
    wrapSecret: env.WORKSPACE_KEY_WRAP_SECRET,
  });

  const maxWorkspaces = Number(env.MAX_WORKSPACES ?? 100);
  const idlePauseMs = Number(env.IDLE_PAUSE_MINUTES ?? 20) * 60 * 1000;
  const rolloverAgeMs = Number(env.ROLLOVER_HOURS ?? 22) * 60 * 60 * 1000;
  const ttlMs = Number(env.TTL_DAYS ?? 3) * 24 * 60 * 60 * 1000;
  const desiredBuild = env.AGENTIX_DESIRED_BUILD?.trim() || undefined;

  return new WorkspaceManager({
    store,
    runtime,
    maxWorkspaces,
    idlePauseMs,
    rolloverAgeMs,
    ttlMs,
    desiredBuild,
  });
}

export default {
  async fetch(req: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const manager = buildManager(env);
    const handler = createProvisionerHandler({
      manager,
      assets: env.ASSETS,
      brandDomain: env.BRAND_DOMAIN ?? "agentixverse.tech",
      secureCookie: true,
      waitUntil: (p) => ctx.waitUntil(p),
    });
    return handler(req);
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    const manager = buildManager(env);
    ctx.waitUntil(
      manager.reconcileLifecycle().then((report) => {
        console.log(JSON.stringify({ event: "worker.reconciled", ...report }));
      }),
    );
  },
};
