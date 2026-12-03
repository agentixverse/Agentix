import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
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
  const scan = () => {
    for (const line of buf.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("{")) continue;
      try {
        const e = JSON.parse(t) as Record<string, unknown>;
        events.push(e);
        if (want(e)) return e;
      } catch {}
    }
    return null;
  };
  const deadline = Date.now() + ms;
  for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
    buf += decoder.decode(chunk);
    const e = scan();
    if (e) return e;
    if (Date.now() > deadline) break;
  }
  throw new Error(`timed out waiting for event; saw: ${events.map((e) => JSON.stringify(e)).join("; ").slice(0, 400)}`);
}

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-boot-"));
  proc = Bun.spawn(["bun", "run", MAIN], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return dir;
}

describe("the host prints its address and serves the app", () => {
  test("boot prints the address with the token in a fragment", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    expect(e.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#token=.+/);
  });

  test("the address serves the app page with the no-frames header", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const url = e.address as string;
    const res = await fetch(url, { headers: { "sec-fetch-dest": "document" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("frame-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('<div id="root"></div>');
  });

  test("/api/* still 401s without a token, and with a wrong one", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const base = (e.address as string).split("#")[0].replace(/\/$/, "");
    const noToken = await fetch(`${base}/api/sectors`);
    expect(noToken.status).toBe(401);
    const wrong = await fetch(`${base}/api/sectors`, { headers: { authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);
  });
});

describe("the app front (the 9.1 review rule)", () => {
  test("a page-load navigation to an API-shaped path gets the app front", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const base = (e.address as string).split("#")[0].replace(/\/$/, "");
    const nav = await fetch(`${base}/sectors/1`, { headers: { "sec-fetch-dest": "document" } });
    expect(nav.status).toBe(200);
    expect(nav.headers.get("content-security-policy")).toBe("frame-src 'none'");
    expect(nav.headers.get("content-type")).toContain("text/html");
    expect(await nav.text()).toContain('<div id="root"></div>');
  });

  test("the same path with a bearer token and no navigation headers gets the API's JSON", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const address = e.address as string;
    const base = address.split("#")[0].replace(/\/$/, "");
    const token = address.split("#token=")[1] ?? "";
    const res = await fetch(`${base}/sectors/1`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-security-policy")).not.toBe("frame-src 'none'");
  });

  test("an unknown path that is not a navigation keeps the 401/404 JSON", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const address = e.address as string;
    const base = address.split("#")[0].replace(/\/$/, "");
    const token = address.split("#token=")[1] ?? "";
    const noToken = await fetch(`${base}/nope`, { headers: { accept: "application/json" } });
    expect(noToken.status).toBe(401);
    const withToken = await fetch(`${base}/nope`, { headers: { authorization: `Bearer ${token}` } });
    expect(withToken.status).toBe(404);
    expect(withToken.headers.get("content-type")).toContain("application/json");
  });

  test("a path outside app/dist is never served as a file", async () => {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const address = e.address as string;
    const base = address.split("#")[0].replace(/\/$/, "");
    const token = address.split("#token=")[1] ?? "";
    const passwd = await fetch(`${base}/etc/passwd`, { headers: { "sec-fetch-dest": "document" } });
    const body = await passwd.text();
    expect(passwd.headers.get("content-type")).toContain("text/html");
    expect(body).not.toContain("root:");
    const encoded = await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`, { headers: { authorization: `Bearer ${token}` } });
    expect(encoded.headers.get("content-type")).toContain("application/json");
    expect(await encoded.text()).not.toContain("root:");
  });
});

describe("the guardrails G1–G3 (the master's three)", () => {
  async function fixture() {
    await boot();
    const e = await waitFor(proc!, (e) => e.event === "address");
    const address = e.address as string;
    return {
      base: address.split("#")[0].replace(/\/$/, ""),
      token: address.split("#token=")[1] ?? "",
    };
  }
  // The bundle hash changes with the code; the test finds whatever the build emitted.
  // The entry bundle (index-*.js): lazily loaded chunks such as shiki's grammars sort first and hold no React.
  const ASSETS = readdirSync(join(import.meta.dir, "../dist/assets"));
  const ASSET = `/assets/${ASSETS.find((f) => f.startsWith("index-") && f.endsWith(".js")) ?? ASSETS.find((f) => f.endsWith(".js")) ?? ""}`;

  test("G1: a script request for a real asset gets the file, before the split", async () => {
    const { base } = await fixture();
    const res = await fetch(`${base}${ASSET}`, { headers: { "sec-fetch-dest": "script" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(await res.text()).toContain("createElement");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("G1: a missing asset never renders index.html — 404", async () => {
    const { base } = await fixture();
    const res = await fetch(`${base}/assets/nope.js`, { headers: { "sec-fetch-dest": "script" } });
    expect(res.status).toBe(404);
  });

  test("G2: Authorization with an html Accept gets the API's answer, not the shell", async () => {
    const { base, token } = await fixture();
    const res = await fetch(`${base}/sectors/1`, {
      headers: { authorization: `Bearer ${token}`, accept: "text/html" },
    });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).not.toContain('<div id="root">');
  });

  test("G2: /health is JSON even for a browser page load", async () => {
    const { base } = await fixture();
    const res = await fetch(`${base}/health`, { headers: { "sec-fetch-dest": "document", accept: "text/html" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).not.toContain('<div id="root">');
  });

  test("G3: the shell and static files carry their headers", async () => {
    const { base } = await fixture();
    const page = await fetch(`${base}/`, { headers: { "sec-fetch-dest": "document" } });
    expect(page.headers.get("content-security-policy")).toBe("frame-src 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");
    const asset = await fetch(`${base}${ASSET}`, { headers: { "sec-fetch-dest": "script" } });
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("G2: a plain fetch is an API call — it never stats nor gets the shell", async () => {
    const { base, token } = await fixture();
    const res = await fetch(`${base}/sectors/1`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).not.toContain('<div id="root">');
  });

  test("G1: HEAD serves existing files with headers", async () => {
    const { base } = await fixture();
    const res = await fetch(`${base}${ASSET}`, { method: "HEAD", headers: { "sec-fetch-dest": "script" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("G2: a HEAD page load is not the shell", async () => {
    const { base, token } = await fixture();
    const res = await fetch(`${base}/`, { method: "HEAD", headers: { "sec-fetch-dest": "document", authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.status).toBe(404);
  });
});
