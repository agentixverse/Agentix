// The applied route's reader (host-old/src/sandbox/capped.ts, 128 MiB), on its own, with no sandbox: a chunked body (no
// Content-Length) and a declared over-size body, one case per process, as chunked-check.ts does. The control refuses
// without reading. Prints one JSON line per case.
//
//   bun chunked-check-applied.ts <case>
import { declaredLength, readCapped } from "../../../host-old/src/sandbox/capped.ts";

const MIB = 1024 * 1024;
const CAP = 128 * MIB; // STORAGE_MAX_BYTES in host-old/src/sandbox/sandboxes.ts (decision 43)

const routes: Record<string, (req: Request) => Promise<Response>> = {
  control_refuse_now: async () => new Response("too large", { status: 413 }),
  applied: async (req) => {
    const text = await readCapped(req.body, declaredLength(req.headers), CAP);
    if (text === null) return new Response(`too large: a write holds at most ${CAP} bytes (128 MiB)`, { status: 413 });
    return new Response(String(text.length));
  },
};

// A body of `total` bytes that is streamed, so the client never holds it whole.
function chunked(total: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(120);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= total) return controller.close();
      const n = Math.min(chunk.length, total - sent);
      controller.enqueue(n === chunk.length ? chunk : chunk.subarray(0, n));
      sent += n;
    },
  });
}

const CASES: Record<string, { route: keyof typeof routes; body: () => BodyInit; declared?: number }> = {
  control_refuse_now_128mib: { route: "control_refuse_now", body: () => chunked(128 * MIB) },
  applied_chunked_128mib: { route: "applied", body: () => chunked(CAP) },
  applied_chunked_128mib_plus_1: { route: "applied", body: () => chunked(CAP + 1) },
  applied_declared_129mib: { route: "applied", body: () => "x".repeat(129 * MIB), declared: 129 * MIB },
};

const name = process.argv[2] ?? "";
const spec = CASES[name];
if (!spec) throw new Error(`no case ${name}; cases: ${Object.keys(CASES).join(", ")}`);

const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: routes[spec.route]! });
const base = process.memoryUsage.rss();
const t0 = performance.now();
let status: number | string;
let answer = "";
try {
  const res = await fetch(`http://127.0.0.1:${server.port}/`, { method: "PUT", body: spec.body(), ...(spec.declared !== undefined ? { headers: { "content-length": String(spec.declared) } } : {}) });
  status = res.status;
  answer = (await res.text()).slice(0, 60);
} catch (error) {
  status = `client error: ${(error as Error).message}`;
}
const ms = performance.now() - t0;
const peakKb = process.resourceUsage().maxRSS;
server.stop(true);
console.log(JSON.stringify({ case: name, status, answer, ms: Math.round(ms), rss_at_start_mb: Math.round((base / (1024 * 1024)) * 10) / 10, peak_rss_mb: Math.round((peakKb / 1024) * 10) / 10 }));
process.exit(0);
