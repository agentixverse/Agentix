// The auth seam (9.1 A3): the token's hand-over, the Bearer on every call,
// and the 401 that sends the app to the first-run screen. The token tests stub
// the browser globals (there is no DOM here); the HTTP tests boot a real host.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "../../host-old/src/main.ts");
let proc: ReturnType<typeof Bun.spawn> | null = null;

afterEach(() => {
  proc?.kill("SIGKILL");
  proc = null;
});

async function waitFor(proc: ReturnType<typeof Bun.spawn>, want: (e: Record<string, unknown>) => boolean, ms = 8000) {
  const events: Record<string, unknown>[] = [];
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + ms;
  for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
    buf += decoder.decode(chunk);
    for (const line of buf.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      try {
        const e = JSON.parse(t) as Record<string, unknown>;
        events.push(e);
        if (want(e)) return e;
      } catch {}
    }
    if (Date.now() > deadline) break;
  }
  throw new Error(`timed out waiting for event; saw: ${events.map((e) => JSON.stringify(e)).join("; ").slice(0, 400)}`);
}

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-client-"));
  proc = Bun.spawn(["bun", "run", MAIN], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const e = await waitFor(proc, (e) => e.event === "address");
  const address = e.address as string;
  return { base: address.split("#")[0].replace(/\/$/, ""), token: address.split("#token=")[1] ?? "" };
}

// A tiny in-memory browser: sessionStorage + localStorage maps, a location
// and a history that remembers the last replaceState.
function browser() {
  const writes: { where: string; key: string; value: string }[] = [];
  const makeStore = (where: string) => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
        writes.push({ where, key: k, value: v });
      },
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
    };
  };
  const session = makeStore("session");
  const local = makeStore("local");
  let loc = { hash: "", href: "" };
  let replaced: string | null = null;
  const grant = () => {
    Object.assign(globalThis, {
      sessionStorage: session,
      localStorage: local,
      location: {
        get hash() {
          return loc.hash;
        },
        get href() {
          return loc.href;
        },
      },
      history: {
        replaceState: (_s: unknown, _t: string, url?: string) => {
          replaced = url ?? null;
        },
      },
    });
  };
  grant();
  return {
    session,
    local,
    writes,
    open(url: string) {
      loc = { hash: url.split("#")[1] ? `#${url.split("#")[1]}` : "", href: url };
      grant();
    },
    replaced: () => replaced,
  };
}

describe("the token's hand-over", () => {
  test("the fragment is captured into sessionStorage only, and the hash is stripped", async () => {
    const b = browser();
    b.open("http://127.0.0.1:4848/#token=abc123");
    const { captureToken } = await import("../src/api/client");
    const { getToken } = await import("../src/api/token");
    captureToken();
    expect(getToken()).toBe("abc123");
    expect(b.replaced()).toBe("http://127.0.0.1:4848/");
    expect(b.local.getItem("agentix.token")).toBeNull();
    expect(b.writes.some((w) => w.where === "local")).toBe(false);
  });

  test("no token in the fragment: nothing stored, the hash is still stripped", async () => {
    const b = browser();
    b.open("http://127.0.0.1:4848/");
    const { captureToken } = await import("../src/api/client");
    const { getToken } = await import("../src/api/token");
    captureToken();
    expect(getToken()).toBeNull();
    expect(b.replaced()).toBe("http://127.0.0.1:4848/");
  });
});

describe("the client against the real host", () => {
  test("every call carries the bearer token", async () => {
    const { base, token } = await boot();
    const { createClient } = await import("../src/api/client");
    const { setToken } = await import("../src/api/token");
    browser();
    setToken(token);
    const client = createClient(base);
    const sectors = (await client.request("/sectors")) as unknown[];
    expect(Array.isArray(sectors)).toBe(true);
  });

  test("no token: the server's sentence comes verbatim, the stored token is cleared, the first-run handler fires", async () => {
    const { base } = await boot();
    const { createClient, setUnauthenticatedHandler, ApiError } = await import("../src/api/client");
    const { setToken, getToken } = await import("../src/api/token");
    browser();
    setToken("wrong-token");
    let handled = 0;
    setUnauthenticatedHandler(() => handled++);
    const client = createClient(base);
    const error = await client.request("/sectors").catch((e) => e as InstanceType<typeof ApiError>);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(401);
    expect((error as InstanceType<typeof ApiError>).detail).toBe("a valid token is required");
    expect(getToken()).toBeNull();
    expect(handled).toBe(1);
    setUnauthenticatedHandler(null);
  });
});
