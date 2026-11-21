// no-frames (9.1 A6, plan Q9): the app is one frame of a party. Content
// Security policy `frame-src 'none'` is in host-old's app serving (served
// page AND every static file), and the dev/preview servers set it too. The
// route content renders client-side, so this test proves the load-bearing
// parts in Bun (no DOM): (1) the served shell carries `frame-src 'none'`;
// (2) the built bundle — every route's content — contains no frame tag;
// (3) vite.config's server/preview set the header too. If a route ever adds
// an iframe, its string lands in the bundle and this fails.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN = join(import.meta.dir, "../../host-old/src/main.ts");
const DIST = join(import.meta.dir, "../dist");
let proc: ReturnType<typeof Bun.spawn> | null = null;

afterEach(() => {
  proc?.kill("SIGKILL");
  proc = null;
});

async function waitFor(proc: ReturnType<typeof Bun.spawn>, want: (e: Record<string, unknown>) => boolean, ms = 8000) {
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
        if (want(e)) return e;
      } catch {}
    }
    if (Date.now() > deadline) break;
  }
  throw new Error("timed out waiting for event");
}

const FRAME_TAGS = ["<iframe", "<frame", "<object", "<embed"];

function bundleFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) out.push(...bundleFiles(path));
    else out.push(path);
  }
  return out;
}

describe("no frames", () => {
  test("the served shell carries frame-src 'none'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-noframes-"));
    proc = Bun.spawn(["bun", "run", MAIN], {
      env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const e = await waitFor(proc, (e) => e.event === "address");
    const base = (e.address as string).split("#")[0].replace(/\/$/, "");
    const res = await fetch(`${base}/`, { headers: { "sec-fetch-dest": "document" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-src 'none'");
  });

  test("no frame tag anywhere in the built bundle", async () => {
    const files = bundleFiles(DIST);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const tag of FRAME_TAGS) {
        expect(text.includes(tag)).toBe(false);
      }
    }
  });

  test("vite's dev and preview servers set the header too", async () => {
    const config = readFileSync(join(import.meta.dir, "../vite.config.ts"), "utf8");
    expect(config).toContain("frame-src 'none'");
    expect(config).toContain("preview");
    expect(config).toContain("server");
  });
});
