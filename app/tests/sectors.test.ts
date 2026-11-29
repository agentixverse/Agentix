// The sector screens through the client (9.1 A5): create, rename, archive —
// the server's refusals shown verbatim, never a generic headline. The selection
// rules sit here too (the manager asked): adopt-first, keep, heal; and a failed
// read shows the server's sentence and never "empty".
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

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-sectors-"));
  proc = Bun.spawn(["bun", "run", MAIN], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const e = await waitFor(proc, (e) => e.event === "address");
  const address = e.address as string;
  const { setToken } = await import("../src/api/token");
  setToken(address.split("#token=")[1] ?? "");
  const { createClient } = await import("../src/api/client");
  return createClient(address.split("#")[0].replace(/\/$/, ""));
}

const browserStub = () => {
  const map = new Map<string, string>();
  Object.assign(globalThis, {
    sessionStorage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
    },
    location: { hash: "", href: "http://127.0.0.1:1/" },
    history: { replaceState: () => {} },
  });
};

describe("the selection rules (Q6)", () => {
  test("with nothing chosen, the first sector is adopted", async () => {
    const { chooseInitial } = await import("../src/sectors/selection");
    expect(chooseInitial([{ id: 7 }, { id: 9 }], null, true)).toBe(7);
  });

  test("a stored id still in the list is kept", async () => {
    const { chooseInitial } = await import("../src/sectors/selection");
    expect(chooseInitial([{ id: 7 }, { id: 9 }], 9, true)).toBe(9);
  });

  test("a stored id missing from the settled list heals to the first sector", async () => {
    const { chooseInitial } = await import("../src/sectors/selection");
    expect(chooseInitial([{ id: 7 }, { id: 9 }], 55, true)).toBe(7);
  });

  test("before the list settles, nothing is adopted or healed", async () => {
    const { chooseInitial } = await import("../src/sectors/selection");
    expect(chooseInitial([{ id: 7 }, { id: 9 }], 55, false)).toBe(55);
    expect(chooseInitial([7, 9].map((id) => ({ id })), null, false)).toBeNull();
  });
});

describe("the sector screens through the client", () => {
  test("an empty tradespace reads as an empty list, not an error", async () => {
    browserStub();
    const client = await boot();
    expect(await client.request("/sectors")).toEqual([]);
  });

  test("a failed list read shows the server's sentence verbatim, never an empty list", async () => {
    browserStub();
    const client = await boot();
    const { setToken } = await import("../src/api/token");
    setToken("wrong-token");
    const { ApiError } = await import("../src/api/client");
    const error = await client.request("/sectors").catch((e) => e as InstanceType<typeof ApiError>);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(401);
    expect((error as InstanceType<typeof ApiError>).detail).toBe("a valid token is required");
  });

  test("create, rename, and archive a sector through the routes", async () => {
    browserStub();
    const client = await boot();
    type Sector = { id: number; name: string; mode: "paper" | "live"; state: "active" | "archived" };
    const created = (await client.request("/sectors", {
      method: "POST",
      body: { command_id: crypto.randomUUID(), name: "First", mode: "paper" },
    })) as Sector;
    expect(created.id).toBeGreaterThan(0);
    expect(created.state).toBe("active");

    const renamed = (await client.request(`/sectors/${created.id}`, {
      method: "PATCH",
      body: { name: "Renamed" },
    })) as Sector;
    expect(renamed.name).toBe("Renamed");

    const archived = (await client.request(`/sectors/${created.id}/archive`, { method: "POST" })) as Sector;
    expect(archived.state).toBe("archived");

    // Nothing is deleted: the record is still readable.
    const fetched = (await client.request(`/sectors/${created.id}`)) as Sector;
    expect(fetched.state).toBe("archived");
  });

  test("archiving a sector with an open orb is refused with the server's sentence", async () => {
    browserStub();
    const client = await boot();
    type Sector = { id: number; name: string; mode: "paper" | "live"; state: "active" | "archived" };
    const sector = (await client.request("/sectors", {
      method: "POST",
      body: { command_id: crypto.randomUUID(), name: "WithOrb", mode: "paper" },
    })) as Sector;
    await client.request(`/sectors/${sector.id}/threads/paper-net/install`, { method: "POST" });
    await client.request("/orbs", {
      method: "POST",
      body: {
        command_id: crypto.randomUUID(),
        sector_id: sector.id,
        name: "Keeper",
        network: "paper-net",
        starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
      },
    });
    const { ApiError } = await import("../src/api/client");
    const error = await client
      .request(`/sectors/${sector.id}/archive`, { method: "POST" })
      .catch((e) => e as InstanceType<typeof ApiError>);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).status).toBe(409);
    expect((error as InstanceType<typeof ApiError>).detail).toBe(`sector ${sector.id} still has 1 orb(s); archive them first`);
  });
});
