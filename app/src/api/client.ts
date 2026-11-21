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
  constructor(status: number, detail: string | null, message?: string) {
    super(message ?? detail ?? `request failed with status ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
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
        throw new ApiError(res.status, detail);
      }
      return body;
    },
  };
}

/** The served app's client: same origin, so no base at all. */
export const client: Client = createClient();
