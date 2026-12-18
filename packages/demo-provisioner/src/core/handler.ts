import { renderLandingHtml, renderWakingHtml } from "./landing";
import { COOKIE_NAME, HttpError, type WorkspaceManager } from "./manager";
import type { StaticAssets } from "./ports";
import { proxyRequest, UpstreamUnreachableError } from "./proxy";

export interface ProvisionerHandlerOptions {
  manager: WorkspaceManager;
  assets?: StaticAssets;
  brandDomain?: string;
  secureCookie?: boolean;
  waitUntil?: (promise: Promise<unknown>) => void;
}

function isHtmlNavigation(req: Request): boolean {
  const auth = req.headers.get("authorization") ?? "";
  if (/^bearer\s+/i.test(auth)) return false;
  const dest = req.headers.get("sec-fetch-dest");
  if (dest !== null) return dest === "document";
  const accept = req.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

function isPublicLandingAsset(pathname: string): boolean {
  return (
    pathname === "/agentix-preview.png" ||
    pathname === "/agentix-preview-mobile.png" ||
    pathname === "/agentix-light.svg" ||
    pathname === "/agentix-dark.svg" ||
    pathname === "/mark.svg" ||
    pathname === "/favicon.ico"
  );
}

function isStaticAssetPath(pathname: string): boolean {
  if (pathname.startsWith("/assets/")) return true;
  if (pathname.startsWith("/threads/") || pathname.startsWith("/provision/")) return false;
  // Root-level static files like /favicon.ico, /manifest.json, /robots.txt
  const lastSlash = pathname.lastIndexOf("/");
  if (lastSlash === 0 && pathname.includes(".")) return true;
  return false;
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

function withShellHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("content-security-policy", "frame-ancestors 'none'");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export function createProvisionerHandler(
  opts: ProvisionerHandlerOptions,
): (req: Request) => Promise<Response> {
  const { manager, assets } = opts;
  const forceSecure = opts.secureCookie ?? false;
  const landingHtml = renderLandingHtml({ brandDomain: opts.brandDomain });
  const wakingHtml = renderWakingHtml({ brandDomain: opts.brandDomain });
  const schedule = (p: Promise<unknown>) => {
    if (opts.waitUntil) {
      opts.waitUntil(p);
    } else {
      void p.catch(() => {});
    }
  };

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const { pathname } = url;

    try {
      // 0. Public pitch deck routes (/pitch -> /pitch/ and /pitch/*)
      if (assets && (req.method === "GET" || req.method === "HEAD")) {
        if (pathname === "/pitch") {
          const target = new URL(`/pitch/${url.search}`, url.origin);
          return Response.redirect(target.toString(), 308);
        }
        if (pathname === "/pitch/") {
          const indexUrl = new URL("/pitch/index.html", url.origin);
          return await assets.fetch(new Request(indexUrl.toString(), { method: req.method }));
        }
        if (pathname.startsWith("/pitch/")) {
          return await assets.fetch(req);
        }
      }

      // 1. Provisioner-owned routes (no host contact)
      if (pathname === "/provision/register" && req.method === "POST") {
        const body: unknown = await req.json().catch(() => null);
        const result = await manager.register(body);
        return json(result, result.resumed ? 200 : 201);
      }

      if (pathname === "/provision/challenge" && req.method === "POST") {
        const body: unknown = await req.json().catch(() => null);
        const result = await manager.createChallenge(body);
        return json(result, 200);
      }

      if (pathname === "/provision/session" && req.method === "POST") {
        const body: unknown = await req.json().catch(() => null);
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
        const auth = await manager.authenticateRequest(req);
        if (!auth) return json({ error: "workspace required" }, 401);
        return json({
          state: auth.workspace.state,
          workspaceId: auth.workspace.id,
          createdAt: auth.workspace.createdAt,
          expiresAt: auth.workspace.expiresAt,
        });
      }

      if (pathname === "/provision/wake" && req.method === "POST") {
        const auth = await manager.authenticateRequest(req);
        if (!auth) return json({ error: "workspace required" }, 401);
        const awake = await manager.ensureRunning(auth.workspace);
        return json({
          state: awake.state,
          workspaceId: awake.id,
          expiresAt: awake.expiresAt,
        });
      }

      if (pathname === "/__demo/session" && req.method === "GET") {
        const auth = await manager.authenticateRequest(req);
        if (!auth) return json({ error: "workspace required" }, 401);
        return json({
          state: "active",
          workspaceId: auth.workspace.id,
          expiresAt: auth.workspace.expiresAt,
        });
      }

      // 2. Authenticated workspace routing
      const auth = await manager.authenticateRequest(req);
      if (auth) {
        // 2a. Edge static assets (served without waking sleeping sandboxes)
        if (assets && (req.method === "GET" || req.method === "HEAD") && isStaticAssetPath(pathname)) {
          return await assets.fetch(req);
        }

        // 2b. Authenticated HTML navigation
        if (req.method === "GET" && isHtmlNavigation(req)) {
          if (auth.workspace.state !== "awake") {
            return new Response(wakingHtml, {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
              },
            });
          }
          schedule(manager.touchActivityIfStale(auth.workspace));
          if (assets) {
            const indexUrl = new URL("/index.html", url.origin);
            const indexRes = await assets.fetch(new Request(indexUrl.toString(), { method: "GET" }));
            return withShellHeaders(indexRes);
          }
        }

        // 2c. API / SSE / non-asset fallback: ensure awake, touch activity, proxy
        // Never blindly retry mutating requests after a gateway 502/503/504.
        const isSafeToRetry = req.method === "GET" || req.method === "HEAD";
        const hasBody = !isSafeToRetry;
        const bufferedBody = hasBody ? await req.arrayBuffer() : undefined;

        let ws = auth.workspace;
        if (ws.state !== "awake") {
          ws = await manager.ensureRunning(ws);
        }
        schedule(manager.touchActivityIfStale(ws));

        let target = manager.runtime.resolveUpstream(ws.runtimeState, ws.hostToken);
        if (!target) {
          ws = await manager.ensureRunning(ws, { forceResume: true });
          target = manager.runtime.resolveUpstream(ws.runtimeState, ws.hostToken);
        }
        if (!target) {
          return json({ error: "workspace restarting, please retry" }, 503, {
            "retry-after": "2",
          });
        }

        try {
          return await proxyRequest(req, target, bufferedBody);
        } catch (err) {
          if (!(err instanceof UpstreamUnreachableError)) throw err;
          if (!isSafeToRetry) {
            return json(
              {
                error: "workspace temporarily unreachable; mutating request was not retried",
                outcomeUnknown: true,
              },
              503,
              { "retry-after": "2" },
            );
          }
          try {
            const fresh = await manager.ensureRunning(ws, { forceResume: true });
            const freshTarget = manager.runtime.resolveUpstream(
              fresh.runtimeState,
              fresh.hostToken,
            );
            if (!freshTarget) {
              return json({ error: "workspace restarting, please retry" }, 503, {
                "retry-after": "2",
              });
            }
            return await proxyRequest(req, freshTarget);
          } catch {
            return json({ error: "workspace restarting, please retry" }, 503, {
              "retry-after": "2",
            });
          }
        }
      }

      // 3. Unauthenticated or expired cookie
      if (assets && (req.method === "GET" || req.method === "HEAD") && isPublicLandingAsset(pathname)) {
        return await assets.fetch(req);
      }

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
      return json({ error: "internal workspace error" }, 500);
    }
  };
}
