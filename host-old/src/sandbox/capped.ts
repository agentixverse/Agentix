// How a write to a thread's storage is read, in bytes (decision 43; docs/reference/threads/bindings/storage.mdx,
// rule 3). The body is counted as it arrives, so the host never holds more than the cap plus one chunk, however much
// a client sends.
//
// A body the request declares over the cap is refused before a byte of it is read. A body that turns out over is
// refused the moment its count passes the cap: the stream errors there, the rest is never read, and the client's
// body is cancelled. The Response decodes the text once, as req.text() does. Counting before decoding costs about one
// more copy of the body at the top size: the host peaked at 562 MB for a 128 MiB write, against 429 MB for req.text().
// Decoding each chunk into strings first was worse still (625 MB). See context/reports/storage-limit.md.

/** The Content-Length a request declares, or null when the header is missing or isn't a plain number of bytes. */
export function declaredLength(headers: Headers): number | null {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/** The count passed the cap. Told apart from any other failure by identity. */
class OverCap extends Error {}

/**
 * The body as text, or null when it is over `max` bytes. A declared length over `max` is refused with nothing read.
 * Otherwise the body is counted as it arrives, whatever length it declared: a declared length is never trusted alone.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, declared: number | null, max: number): Promise<string | null> {
  if (declared !== null && declared > max) return null;
  if (body === null) return "";
  const reader = body.getReader();
  let bytes = 0;
  // Pulled only when the Response asks for a chunk (high-water mark 0), so no chunk is read ahead of the count.
  const counted = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        bytes += value.byteLength;
        if (bytes > max) {
          controller.error(new OverCap());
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
  } catch (error) {
    if (error instanceof OverCap) return null;
    throw error;
  }
}
