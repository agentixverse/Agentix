// The byte cap on its own, with no sandbox: a body the client sends in chunks (no Content-Length, which the binding
// never does but a client could), against the shipped route (read it all, then count) and the streamed route (count
// while reading, refuse past the cap). One case per process, so the peak RSS (the OS's maximum-RSS counter) is the
// case's own. The control case refuses without reading a byte, so the client's own cost shows apart from the server's.
//
//   bun chunked-check.ts <case>      prints one JSON line
const MIB = 1024 * 1024;
const CAP = 16 * MIB;
const SHIPPED_CAP_UNITS = 5_000_000;

// The proposed route's reader, as the scratch copy in the report has it. `held` is the most bytes it kept at once.
async function readCapped(req: Request, max: number): Promise<{ text: string | null; held: number }> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > max) return { text: null, held: 0 };
  if (!req.body) return { text: "", held: 0 };
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return { text: null, held: total - value.byteLength };
    }
    parts.push(value);
  }
  return { text: new TextDecoder().decode(Buffer.concat(parts)), held: total };
}

const routes: Record<string, (req: Request) => Promise<Response>> = {
  control_refuse_now: async () => new Response("too large", { status: 413 }),
  shipped: async (req) => {
    const text = await req.text();
    if (text.length > SHIPPED_CAP_UNITS) return new Response("too large", { status: 413, headers: { "x-held": String(text.length) } });
    return new Response(String(text.length));
  },
  streamed: async (req) => {
    const { text, held } = await readCapped(req, CAP);
    if (text === null) return new Response("too large", { status: 413, headers: { "x-held": String(held) } });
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
  shipped_chunked_1mib: { route: "shipped", body: () => chunked(1 * MIB) },
  shipped_chunked_128mib: { route: "shipped", body: () => chunked(128 * MIB) },
  streamed_chunked_16mib: { route: "streamed", body: () => chunked(CAP) },
  streamed_chunked_16mib_plus_1: { route: "streamed", body: () => chunked(CAP + 1) },
  streamed_chunked_128mib: { route: "streamed", body: () => chunked(128 * MIB) },
  streamed_declared_17mib: { route: "streamed", body: () => "x".repeat(17 * MIB), declared: 17 * MIB },
};

const name = process.argv[2] ?? "";
const spec = CASES[name];
if (!spec) throw new Error(`no case ${name}; cases: ${Object.keys(CASES).join(", ")}`);

const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: routes[spec.route]! });
const base = process.memoryUsage.rss();
const t0 = performance.now();
let status: number | string;
let answer = "";
let held: string | null = null;
try {
  const res = await fetch(`http://127.0.0.1:${server.port}/`, { method: "PUT", body: spec.body(), ...(spec.declared !== undefined ? { headers: { "content-length": String(spec.declared) } } : {}) });
  status = res.status;
  held = res.headers.get("x-held");
  answer = (await res.text()).slice(0, 40);
} catch (error) {
  status = `client error: ${(error as Error).message}`;
}
const ms = performance.now() - t0;
const peakKb = process.resourceUsage().maxRSS; // kilobytes, the most resident memory this process has had
server.stop(true);
console.log(JSON.stringify({ case: name, bun: Bun.version, status, answer, bytes_held_by_route: held === null ? null : Number(held), ms: Math.round(ms), rss_at_start_mb: Math.round((base / MIB) * 10) / 10, peak_rss_mb: Math.round((peakKb / 1024) * 10) / 10 }));
process.exit(0);
