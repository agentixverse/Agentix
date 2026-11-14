// Three ways to read a chunked body up to a byte cap, each followed by the JSON.parse the storage route does, so the
// peak includes the parsed copy. One variant per process. The body is 128 MiB, exactly the cap, streamed by the client.
//
//   bun read-variants.ts <pieces|transform|text|raw|pull>
//
// pieces:    decode each chunk as it arrives into an array of strings, then join (capped.ts before the memory change)
// transform: count bytes in a TransformStream that errors past the cap, then let Response.text() read it (what req.text() does)
// text:      decode each chunk and append to one string
// raw:       the body read whole with no count (what the route did before the cap)
// pull:      host-old/src/sandbox/capped.ts: pulled only as the Response asks, so no chunk is read ahead of the count
const MIB = 1024 * 1024;
const CAP = 128 * MIB;
const variant = process.argv[2] ?? "";

async function piecesRead(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const pieces: string[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > CAP) {
      await reader.cancel().catch(() => {});
      return null;
    }
    pieces.push(decoder.decode(value, { stream: true }));
  }
  pieces.push(decoder.decode());
  return pieces.join("");
}

async function transformRead(body: ReadableStream<Uint8Array>): Promise<string | null> {
  let bytes = 0;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > CAP) return controller.error(new Error("over the cap"));
        controller.enqueue(chunk);
      },
    })
  );
  try {
    return await new Response(counted).text();
  } catch {
    return null;
  }
}

async function textRead(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > CAP) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

// raw: the body read whole, with no count (the shipped route before the cap)
async function rawRead(body: ReadableStream<Uint8Array>): Promise<string | null> {
  return new Response(body).text();
}

// pull: the reader in host-old/src/sandbox/capped.ts, pulled only as the Response asks
async function pullRead(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const reader = body.getReader();
  let bytes = 0;
  const counted = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        bytes += value.byteLength;
        if (bytes > CAP) {
          controller.error(new Error("over the cap"));
          await reader.cancel().catch(() => {});
          return;
        }
        controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 }
  );
  try {
    return await new Response(counted).text();
  } catch {
    return null;
  }
}

const readers: Record<string, (b: ReadableStream<Uint8Array>) => Promise<string | null>> = { pieces: piecesRead, transform: transformRead, text: textRead, raw: rawRead, pull: pullRead };
const read = readers[variant];
if (!read) throw new Error(`no variant ${variant}`);

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const text = await read(req.body!);
    if (text === null) return new Response("too large", { status: 413 });
    const parsed = JSON.parse(text); // the route parses what it stored
    return new Response(String(Object.keys(parsed).length));
  },
});

// The client streams the body, so it never holds it whole: a JSON object with one string of CAP bytes in total.
const chunk = new Uint8Array(64 * 1024).fill(120);
const head = new TextEncoder().encode('{"pad":"');
const tail = new TextEncoder().encode('"}');
let sent = head.byteLength;
const body = new ReadableStream<Uint8Array>({
  start(c) {
    c.enqueue(head);
  },
  pull(c) {
    const remaining = CAP - tail.byteLength - sent;
    if (remaining <= 0) {
      c.enqueue(tail);
      return c.close();
    }
    const n = Math.min(chunk.length, remaining);
    c.enqueue(n === chunk.length ? chunk : chunk.subarray(0, n));
    sent += n;
  },
});

const base = process.memoryUsage.rss();
const t0 = performance.now();
let status: number | string;
try {
  const res = await fetch(`http://127.0.0.1:${server.port}/`, { method: "PUT", body });
  status = res.status;
  await res.text();
} catch (error) {
  status = `client error: ${(error as Error).message}`;
}
const ms = performance.now() - t0;
const peakKb = process.resourceUsage().maxRSS;
server.stop(true);
console.log(JSON.stringify({ variant, status, ms: Math.round(ms), rss_at_start_mb: Math.round((base / MIB) * 10) / 10, peak_rss_mb: Math.round((peakKb / 1024) * 10) / 10 }));
process.exit(0);
