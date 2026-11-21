// The host's client (9.1 A3, plan Q3/Q4): native fetch, same-origin, one beam
// of the token on every call. A 401 means the token is bad: the stored token
// is cleared so the next boot does not argue with the server, and the app is
// told (via setUnauthenticatedHandler) to show the first-run screen. There is
// no /auth/* endpoint to exempt — the host has no accounts, so every 401 is
// a logout. Detail is the server's sentence, verbatim: never rewritten here.
import { clearToken, getToken, setToken, stripFragment, tokenFromFragment } from "./token";

/** What the server said, in its own words: `status` plus the `error` detail verbatim. */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: string | null;
  /** The parsed body verbatim: structured refusals (open_missions, choices) ride beside the sentence. */
  readonly body: unknown;
  constructor(status: number, detail: string | null, body?: unknown, message?: string) {
    super(message ?? detail ?? `request failed with status ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.body = body;
  }
}

// The app registers this once with the router's navigate to the first-run
// screen; the client itself stays free of routing.
let onUnauthenticated: (() => void) | null = null;

/** Tell the client what a 401 does to the app (the frame routes to /welcome). */
export function setUnauthenticatedHandler(handler: (() => void) | null) {
  onUnauthenticated = handler;
}

/** The token's hand-over (plan Q3), once at boot: fragment to sessionStorage, then stripped. */
export function captureToken() {
  const token = tokenFromFragment();
  if (token) setToken(token);
  stripFragment();
}

export interface Client {
  request(path: string, init?: { method?: string; body?: unknown }): Promise<unknown>;
}

/**
 * One client per origin. The default is same-origin (the served app); the test
 * passes the booted host's base directly so the client never needs a double.
 */
export function createClient(baseUrl = ""): Client {
  return {
    async request(path, init) {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}${path}`, {
        method: init?.method ?? "GET",
        headers,
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const body: unknown = await res.json().catch(() => null);
      const detail = (body as { error?: string } | null)?.error ?? null;
      if (!res.ok) {
        if (res.status === 401) {
          clearToken();
          onUnauthenticated?.();
        }
        throw new ApiError(res.status, detail, body);
      }
      return body;
    },
  };
}

/** The served app's client: same origin, so no base at all. */
export const client: Client = createClient();

// ── The old app's axios-shaped surface (9.1b P2) ─────────────────────────────
// The old tree's hooks and adapters called a default axios instance with
// `api.get/post/put/patch/delete` returning `{ data }`, and read the server's
// own words through `getApiErrorMessage`/`getApiErrorDetail` on an axios error.
// The manager's ruling (9.1b): give this client those names, so the old call
// sites barely change; their insides go to the new routes.

/** The server's own words, verbatim, or `null` if it gave none (the detail). */
export function getApiErrorDetail(error: unknown): string | null {
  return error instanceof ApiError ? (error.detail ?? null) : null;
}

/** A toast's one line: the server's words, or the given fallback. */
export function getApiErrorMessage(error: unknown, fallback: string): string {
  return getApiErrorDetail(error) ?? fallback;
}

// The old `api` instance: same request underneath, axios's `{ data }` wrap.
// The old tree's baseURL was `/api`; the new host has no prefix (9.1 A2).
type OldConfig = { params?: Record<string, unknown> };

type OldApi = {
  get: <T>(path: string, config?: OldConfig) => Promise<{ data: T }>;
  post: <T>(path: string, body?: unknown) => Promise<{ data: T }>;
  put: <T>(path: string, body?: unknown) => Promise<{ data: T }>;
  patch: <T>(path: string, body?: unknown) => Promise<{ data: T }>;
  delete: <T>(path: string) => Promise<{ data: T }>;
};

/** axios's `{ params }`, appended to the path (the old call sites keep shape). */
function withParams(path: string, config?: OldConfig): string {
  const params = config?.params;
  if (!params) return path;
  const query = new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  return query ? `${path}${path.includes("?") ? "&" : "?"}${query}` : path;
}

const api: OldApi = {
  get: async (path: string, config?: OldConfig) => ({ data: (await client.request(withParams(path, config))) as never }),
  post: async (path: string, body?: unknown) => ({ data: (await client.request(path, { method: "POST", body })) as never }),
  put: async (path: string, body?: unknown) => ({ data: (await client.request(path, { method: "PUT", body })) as never }),
  patch: async (path: string, body?: unknown) => ({ data: (await client.request(path, { method: "PATCH", body })) as never }),
  delete: async (path: string) => ({ data: (await client.request(path, { method: "DELETE" })) as never }),
};

export default api;
