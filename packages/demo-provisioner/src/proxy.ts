import type { WorkspaceRow } from "./db";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export class UpstreamUnreachableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "UpstreamUnreachableError";
  }
}

/**
 * Proxy an authenticated HTTP or SSE request to the workspace's local `host-old`
 * process on `127.0.0.1:<port>`.
 *
 * - Strips any browser-supplied `Authorization` header and unconditionally
 *   injects `Authorization: Bearer <workspace.host_token>`.
 * - Zero-buffering: returns the upstream `Response` body stream directly so
 *   SSE streams (`/sectors/:id/stream`, `/missions/:id/journal/stream`, etc.)
 *   deliver live frames immediately.
 * - Preserves host headers including `Content-Security-Policy: frame-src 'none'`.
 * - Throws `UpstreamUnreachableError` when the upstream host cannot be reached
 *   so the caller can trigger crash recovery and retry once.
 */
export async function proxyToWorkspace(
  req: Request,
  workspace: WorkspaceRow,
  bufferedBody?: ArrayBuffer,
): Promise<Response> {
  const url = new URL(req.url);
  const upstreamUrl = `http://127.0.0.1:${workspace.port}${url.pathname}${url.search}`;

  const outHeaders = new Headers();
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) return;
    if (lower === "host" || lower === "authorization" || lower === "cookie") return;
    outHeaders.set(key, value);
  });
  outHeaders.set("authorization", `Bearer ${workspace.host_token}`);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? (bufferedBody ?? (await req.arrayBuffer())) : undefined;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers: outHeaders,
      body,
      redirect: "manual",
    });
  } catch (err) {
    throw new UpstreamUnreachableError(err);
  }

  const resHeaders = new Headers();
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) return;
    resHeaders.append(key, value);
  });

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}
