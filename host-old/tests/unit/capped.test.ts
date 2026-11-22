// A write to a thread's storage is read as it arrives, and refused past 128 MiB in bytes (decision 43; capped.ts).
// These test the reader itself: what it reads, and when it stops. The sandbox test proves the same through a real
// workerd, with a 20 MiB write.
import { describe, expect, test } from "bun:test";
import { declaredLength, readCapped } from "../../src/sandbox/capped";

const MIB = 1024 * 1024;

// A body of `chunks` chunks of `size` bytes. `pulled` counts the reads the reader made of it. The stream has a
// high-water mark of 0, so it makes no read nobody asked for, and the count is exact. `cancelled` says whether the
// reader let go of the rest.
function counted(chunks: number, size = MIB) {
  const seen = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (seen.pulled >= chunks) return controller.close();
        seen.pulled++;
        controller.enqueue(new Uint8Array(size).fill(120));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );
  return { stream, seen };
}

describe("a body declared over the cap is refused before any of it is read", () => {
  test("nothing is read, and the answer is a refusal", async () => {
    const { stream, seen } = counted(100);
    expect(await readCapped(stream, 5 * MIB, 4 * MIB)).toBeNull();
    expect(seen.pulled).toBe(0);
  });

  test("a declared length exactly at the cap is not over it", async () => {
    const { stream } = counted(4);
    expect((await readCapped(stream, 4 * MIB, 4 * MIB))?.length).toBe(4 * MIB);
  });
});

describe("a body with no declared length, or a wrong one, is counted as it arrives", () => {
  test("it stops at the cap plus one chunk, and lets go of the rest", async () => {
    const { stream, seen } = counted(100);
    expect(await readCapped(stream, null, 4 * MIB)).toBeNull();
    expect(seen.pulled).toBe(5); // four chunks fit; the fifth takes it over the cap
    expect(seen.cancelled).toBe(true);
  });

  test("a length declared under the cap is not trusted: a longer body is refused all the same", async () => {
    const { stream, seen } = counted(100);
    expect(await readCapped(stream, 10, 4 * MIB)).toBeNull();
    expect(seen.pulled).toBe(5);
    expect(seen.cancelled).toBe(true);
  });

  test("a body exactly at the cap is read whole", async () => {
    const { stream, seen } = counted(4);
    const text = await readCapped(stream, null, 4 * MIB);
    expect(text?.length).toBe(4 * MIB);
    expect(seen.pulled).toBe(4);
    expect(seen.cancelled).toBe(false);
  });
});

describe("the text is decoded as it arrives", () => {
  test("a character split across two chunks is decoded whole", async () => {
    // "é" is two bytes, C3 A9, and the chunks split them.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(0x61, 0xc3));
        controller.enqueue(Uint8Array.of(0xa9, 0x62));
        controller.close();
      },
    });
    expect(await readCapped(stream, null, MIB)).toBe("aéb");
  });

  test("no body is an empty text, which the route then refuses as not JSON", async () => {
    expect(await readCapped(null, null, MIB)).toBe("");
  });
});

describe("declaredLength reads a Content-Length it can trust", () => {
  test("digits are the length; anything else is no length", () => {
    expect(declaredLength(new Headers({ "content-length": "1048576" }))).toBe(1048576);
    expect(declaredLength(new Headers())).toBeNull();
    for (const raw of ["", "abc", "-5", "1e3", "9007199254740993"]) {
      expect(declaredLength(new Headers({ "content-length": raw }))).toBeNull();
    }
  });
});
