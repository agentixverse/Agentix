// The orb list and form through the client (9.1 A5): a paper-sector orb is
// created with the paper net and its starting money, and appears in `created`
// (orb.mdx:53 — created → connected → archived).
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
  const dir = mkdtempSync(join(tmpdir(), "agentix-orbs-"));
  proc = Bun.spawn(["bun", "run", MAIN], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const e = await waitFor(proc, (e) => e.event === "address");
  const address = e.address as string;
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
  const { setToken } = await import("../src/api/token");
  setToken(address.split("#token=")[1] ?? "");
  const { createClient } = await import("../src/api/client");
  return createClient(address.split("#")[0].replace(/\/$/, ""));
}

describe("the orb screens through the client", () => {
  test("create an orb in a sector; it appears in created state", async () => {
    const client = await boot();
    type Sector = { id: number };
    type Orb = { id: number; sector_id: number; name: string; network: string; state: string };

    const sector = (await client.request("/sectors", {
      method: "POST",
      body: { command_id: crypto.randomUUID(), name: "Trading", mode: "paper" },
    })) as Sector;

    expect(await client.request(`/sectors/${sector.id}/orbs`)).toEqual([]);
    await client.request(`/sectors/${sector.id}/threads/paper-net/install`, { method: "POST" });

    const out = (await client.request("/orbs", {
      method: "POST",
      body: {
        command_id: crypto.randomUUID(),
        sector_id: sector.id,
        name: "Main",
        network: "paper-net",
        starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
      },
    })) as Orb;
    expect(out.state).toBe("created");

    const list = (await client.request(`/sectors/${sector.id}/orbs`)) as Orb[];
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("Main");
    expect(list[0].state).toBe("created");
  });
});
