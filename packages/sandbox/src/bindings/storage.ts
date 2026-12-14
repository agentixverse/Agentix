// Capped byte reader for thread storage and store writes.
// Refuses declared lengths over the cap before reading, and enforces the cap while streaming.

/** The Content-Length a request declares, or null when the header is missing or isn't a plain number of bytes. */
export function declaredLength(headers: Headers): number | null {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

class OverCap extends Error {}

/**
 * The body as text, or null when it is over `max` bytes. A declared length over `max` is refused with nothing read.
 * Otherwise the body is counted as it arrives, whatever length it declared.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, declared: number | null, max: number): Promise<string | null> {
  if (declared !== null && declared > max) return null;
  if (body === null) return "";
  const reader = body.getReader();
  let bytes = 0;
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
    { highWaterMark: 0 },
  );
  try {
    return await new Response(counted).text();
  } catch (error) {
    if (error instanceof OverCap) return null;
    throw error;
  }
}
