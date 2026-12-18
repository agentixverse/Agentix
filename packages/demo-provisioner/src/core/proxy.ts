import type { UpstreamTarget } from "./ports";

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

export function buildUpstreamUrl(
  target: UpstreamTarget,
  pathname: string,
  search: string,
): string {
  const base = target.baseUrl.replace(/\/+$/, "");
  const url = new URL(`${base}${pathname}${search}`);
  if (target.queryParams) {
    for (const [k, v] of Object.entries(target.queryParams)) {
      url.searchParams.set(k, v);
    }
  }
  return url.toString();
}

function isGatewayUnreachableResponse(res: Response): boolean {
  if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
    return false;
  }
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  // Real host-old errors are JSON; non-JSON 502/503/504 indicates a dead tunnel/container.
  return !ct.includes("application/json");
}

/**
 * Proxy an authenticated HTTP or SSE request to a workspace upstream.
 *
 * - Strips hop-by-hop headers, `host`, `authorization`, and `cookie`.
 * - Injects `Authorization: Bearer <target.hostToken>` and any `target.queryParams`.
 * - Streams `upstreamRes.body` zero-copy for live SSE.
 * - Throws `UpstreamUnreachableError` on transport failure OR non-JSON gateway 502/503/504.
 */
export async function proxyRequest(
  req: Request,
  target: UpstreamTarget,
  bufferedBody?: ArrayBuffer,
): Promise<Response> {
  const reqUrl = new URL(req.url);
  const upstreamUrl = buildUpstreamUrl(target, reqUrl.pathname, reqUrl.search);

  const outHeaders = new Headers();
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) return;
    if (lower === "host" || lower === "authorization" || lower === "cookie") return;
    outHeaders.set(key, value);
  });
  outHeaders.set("authorization", `Bearer ${target.hostToken}`);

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

  if (isGatewayUnreachableResponse(upstreamRes)) {
    try {
      await upstreamRes.body?.cancel();
    } catch {
      // Ignore cancel errors.
    }
    throw new UpstreamUnreachableError(`upstream gateway returned ${upstreamRes.status}`);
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
