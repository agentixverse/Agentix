import { join } from "node:path";
import { ProvisionerDb } from "./db";
import { renderLandingHtml } from "./landing";
import { proxyToWorkspace, UpstreamUnreachableError } from "./proxy";
import type { WorkspaceSpawner } from "./spawner";
import { LocalWorkspaceSpawner } from "./spawner-local";
import { SystemdWorkspaceSpawner } from "./spawner-systemd";
import {
  COOKIE_NAME,
  DEFAULT_MAX_WORKSPACES,
  DEFAULT_PORT_END,
  DEFAULT_PORT_START,
  DEFAULT_TTL_MS,
  HttpError,
  type RecoveryReport,
  WorkspaceManager,
} from "./workspaces";

export interface ProvisionerServerOptions {
  port?: number;
  hostname?: string;
  dbPath?: string;
  spawner: WorkspaceSpawner;
  maxWorkspaces?: number;
  ttlMs?: number;
  portStart?: number;
  portEnd?: number;
  secureCookie?: boolean;
  reaperIntervalMs?: number;
  now?: () => number;
}

export interface ProvisionerServer {
  server: ReturnType<typeof Bun.serve>;
  manager: WorkspaceManager;
  db: ProvisionerDb;
  reapNow: () => Promise<number>;
  recover: () => Promise<RecoveryReport>;
  stop: () => Promise<void>;
}

function isHtmlNavigation(req: Request): boolean {
  const dest = req.headers.get("sec-fetch-dest");
  if (dest === "document") return true;
  const accept = req.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

function shouldUseSecureCookie(req: Request, forceSecure: boolean): boolean {
  if (forceSecure) return true;
  const proto = req.headers.get("x-forwarded-proto");
  if (proto && proto.toLowerCase().split(",")[0]?.trim() === "https") return true;
  return new URL(req.url).protocol === "https:";
}

export function createProvisionerServer(opts: ProvisionerServerOptions): ProvisionerServer {
  const db = new ProvisionerDb(opts.dbPath ?? ":memory:");
  const manager = new WorkspaceManager({
    db,
    spawner: opts.spawner,
    maxWorkspaces: opts.maxWorkspaces ?? DEFAULT_MAX_WORKSPACES,
    ttlMs: opts.ttlMs ?? DEFAULT_TTL_MS,
    portStart: opts.portStart ?? DEFAULT_PORT_START,
    portEnd: opts.portEnd ?? DEFAULT_PORT_END,
    now: opts.now,
  });

  const forceSecure = opts.secureCookie ?? false;
  const landingHtml = renderLandingHtml();

  const server = Bun.serve({
    hostname: opts.hostname ?? "127.0.0.1",
    port: opts.port ?? 8787,
    idleTimeout: 0, // Required for long-lived proxied SSE streams.
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const { pathname } = url;

      try {
        // 1. Provisioner-owned routes (no host contact)
        if (pathname === "/provision/register" && req.method === "POST") {
          const body = await req.json().catch(() => null);
          const result = await manager.register(body);
          return json(result, result.resumed ? 200 : 201);
        }

        if (pathname === "/provision/challenge" && req.method === "POST") {
          const body = await req.json().catch(() => null);
          const result = manager.createChallenge(body);
          return json(result, 200);
        }

        if (pathname === "/provision/session" && req.method === "POST") {
          const body = await req.json().catch(() => null);
          const result = await manager.createSession(body);
          const secureAttr = shouldUseSecureCookie(req, forceSecure) ? "; Secure" : "";
          const cookie = `${COOKIE_NAME}=${result.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${result.maxAgeSec}${secureAttr}`;
          return json(
            {
              state: "active",
              workspaceId: result.workspaceId,
              createdAt: result.createdAt,
              expiresAt: result.expiresAt,
            },
            200,
            { "set-cookie": cookie },
          );
        }

        if (pathname === "/provision/status" && req.method === "GET") {
          const auth = manager.authenticateRequest(req);
          if (!auth) return json({ error: "workspace required" }, 401);
          return json({
            state: "active",
            workspaceId: auth.workspace.id,
            createdAt: auth.workspace.created_at,
            expiresAt: auth.workspace.expires_at,
          });
        }

        if (pathname === "/__demo/session" && req.method === "GET") {
          const auth = manager.authenticateRequest(req);
          if (!auth) return json({ error: "workspace required" }, 401);
          return json({
            state: "active",
            workspaceId: auth.workspace.id,
            expiresAt: auth.workspace.expires_at,
          });
        }

        // 2. Authenticated workspace proxy (with automatic crash recovery + 1 retry)
        const auth = manager.authenticateRequest(req);
        if (auth) {
          const hasBody = req.method !== "GET" && req.method !== "HEAD";
          const bufferedBody = hasBody ? await req.arrayBuffer() : undefined;
          try {
            return await proxyToWorkspace(req, auth.workspace, bufferedBody);
          } catch (err) {
            if (!(err instanceof UpstreamUnreachableError)) throw err;
            try {
              const fresh = await manager.ensureRunning(auth.workspace);
              return await proxyToWorkspace(req, fresh, bufferedBody);
            } catch {
              return json({ error: "workspace restarting, please retry" }, 503, {
                "retry-after": "2",
              });
            }
          }
        }

        // 3. Unauthenticated or expired cookie
        if (req.method === "GET" && isHtmlNavigation(req)) {
          return new Response(landingHtml, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          });
        }

        return json({ error: "workspace required" }, 401);
      } catch (err) {
        if (err instanceof HttpError) {
          return json({ error: err.message }, err.status);
        }
        return json(
          { error: err instanceof Error ? err.message : "internal error" },
          500,
        );
      }
    },
  });

  const reaperMs = opts.reaperIntervalMs ?? 60_000;
  const reaperTimer =
    reaperMs > 0
      ? setInterval(() => {
          void manager.reapExpired();
        }, reaperMs)
      : null;

  const stop = async () => {
    if (reaperTimer) clearInterval(reaperTimer);
    server.stop(true);
    if (opts.spawner.stopAll) {
      await opts.spawner.stopAll();
    }
    db.close();
  };

  return {
    server,
    manager,
    db,
    reapNow: () => manager.reapExpired(),
    recover: () => manager.recoverActiveWorkspaces(),
    stop,
  };
}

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

  const spawner: WorkspaceSpawner =
    backend === "systemd"
      ? new SystemdWorkspaceSpawner({
          workspacesDir: process.env.PROVISIONER_WORKSPACES_DIR ?? "/var/lib/agentix-demo",
          keysDir: process.env.PROVISIONER_KEYS_DIR ?? "/etc/agentix-demo/keys",
          envDir:
            process.env.PROVISIONER_WORKSPACE_ENV_DIR ?? "/etc/agentix-demo/workspaces",
        })
      : new LocalWorkspaceSpawner({
          workspacesDir: process.env.PROVISIONER_WORKSPACES_DIR ?? join(dataRoot, "workspaces"),
          keysDir: process.env.PROVISIONER_KEYS_DIR ?? join(dataRoot, "keys"),
        });

  const prov = createProvisionerServer({
    port,
    hostname,
    dbPath,
    spawner,
    maxWorkspaces,
    ttlMs,
    portStart,
    portEnd,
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
