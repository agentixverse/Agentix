// Flow 02: real host process, real migrations, the real threads folder, real kills. The only
// stand-in is the sandbox, which doesn't exist until Flow 03.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalHash } from "@agentix/kernel";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const running = new Set<ReturnType<typeof Bun.spawn>>();
afterEach(() => {
  for (const p of running) p.kill("SIGKILL");
  running.clear();
});
const tempDir = () => mkdtempSync(join(tmpdir(), "agentix-orb-"));

async function start(dir: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  running.add(proc);
  const events: Record<string, unknown>[] = [];
  let resolveOpen!: () => void;
  const opened = new Promise<void>((r) => (resolveOpen = r));
  (async () => {
    let tail = "";
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(chunk);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          events.push(e);
          if (e.event === "host" && e.state === "open") resolveOpen();
        } catch {}
      }
    }
  })();
  await Promise.race([opened, Bun.sleep(8000).then(() => { throw new Error(`no open: ${JSON.stringify(events)}`); })]);
  const port = events.find((e) => e.event === "listening")!.port as number;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, events, call, port, kill: async () => (proc.kill("SIGKILL"), await proc.exited) };
}

const count = (dir: string, sql: string) => {
  const db = new Database(join(dir, "agentix.db"), { readonly: true });
  const n = (db.query(sql).get() as { n: number }).n;
  db.close();
  return n;
};
async function until(check: () => Promise<boolean>, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(40);
  }
  throw new Error("timed out waiting");
}
const paperSector = async (h: Awaited<ReturnType<typeof start>>, command_id = "sector-cmd-1") => {
  const r = await h.call("POST", "/sectors", { command_id, name: "Paper desk", mode: "paper" });
  if (r.status < 300) await installEverythingOver(h.call, r.body.id);
  return r;
};
const orbBody = (sector_id: number, command_id = "orb-cmd-0001") => ({
  command_id,
  sector_id,
  name: "Main",
  context: "My own notes about this account",
  network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
  extensions: ["paper-dex"],
});

describe("thread releases", () => {
  test("the shipped paper threads install, and the scan says what it didn't check", async () => {
    const h = await start(tempDir());
    const { body } = await h.call("GET", "/threads");
    expect(body.map((t: any) => [t.name, t.state, t.kind, t.trusted_by])).toEqual([
      ["binance-testnet", "installed", "network", "bundled"],
      ["indicators", "installed", "data", "bundled"],
      ["paper-dex", "installed", "extension", "bundled"],
      ["paper-net", "installed", "network", "bundled"],
    ]);
    const dex = body.find((t: any) => t.name === "paper-dex");
    expect(dex.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(dex.scan.flags).toEqual([]);
    expect(dex.scan.not_checked.length).toBeGreaterThan(0);
  });

  test("a second boot changes nothing", async () => {
    const dir = tempDir();
    const a = await start(dir);
    const before = (await a.call("GET", "/threads")).body;
    await a.kill();
    const b = await start(dir);
    expect((await b.call("GET", "/threads")).body).toEqual(before);
  });

  test("one changed byte of code is a new release; the old one is superseded", async () => {
    const dir = tempDir();
    const threads = tempDir();
    cpSync(THREADS, threads, { recursive: true });
    const a = await start(dir, { AGENTIX_THREADS_DIR: threads });
    const old = (await a.call("GET", "/threads")).body.find((t: any) => t.name === "paper-net");
    await a.kill();
    writeFileSync(join(threads, "paper-net/logic/worker.js"), readFileSync(join(threads, "paper-net/logic/worker.js"), "utf8") + "\n// x\n");
    const b = await start(dir, { AGENTIX_THREADS_DIR: threads });
    const rows = (await b.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-net");
    expect(rows.map((r: any) => r.state)).toEqual(["superseded", "installed"]);
    expect(rows[0].hash).toBe(old.hash);
    expect(rows[1].hash).not.toBe(old.hash);
  });

  test("an update asking for a new host waits for you, and the old release keeps running", async () => {
    const dir = tempDir();
    const threads = tempDir();
    cpSync(THREADS, threads, { recursive: true });
    const a = await start(dir, { AGENTIX_THREADS_DIR: threads });
    await a.kill();
    const path = join(threads, "paper-net/agx.json");
    const m = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...m, version: "1.1.0", hosts: ["https://api.example.com"] }));
    const b = await start(dir, { AGENTIX_THREADS_DIR: threads });
    const rows = (await b.call("GET", "/threads")).body.filter((t: any) => t.name === "paper-net");
    expect(rows.map((r: any) => [r.version, r.state])).toEqual([["1.0.0", "installed"], ["1.1.0", "scanned"]]);
  });

  test("code the scan flags isn't trusted, and a broken manifest doesn't stop the host", async () => {
    const threads = tempDir();
    cpSync(THREADS, threads, { recursive: true });
    writeFileSync(join(threads, "paper-dex/logic/worker.js"), "eval('1'); fetch('https://evil.example.com')");
    const m = JSON.parse(readFileSync(join(threads, "paper-net/agx.json"), "utf8"));
    cpSync(join(threads, "paper-net"), join(threads, "broken"), { recursive: true });
    writeFileSync(join(threads, "broken/agx.json"), JSON.stringify({ ...m, name: "broken", surprise: true }));
    const h = await start(tempDir(), { AGENTIX_THREADS_DIR: threads });
    const rows = (await h.call("GET", "/threads")).body;
    const dex = rows.find((t: any) => t.name === "paper-dex");
    expect(dex.state).toBe("scanned");
    expect(dex.scan.flags).toEqual(["logic/worker.js: eval", "logic/worker.js: undeclared address https://evil.example.com"]);
    expect(rows.some((t: any) => t.name === "broken")).toBe(false);
    expect(h.events.some((e) => e.event === "thread-refused" && e.folder === "broken")).toBe(true);
    const sector = (await paperSector(h)).body;
    expect((await h.call("POST", "/orbs", orbBody(sector.id))).status).toBe(400);
  });

  test("hashes see nested values: the old hash didn't (18 F03)", () => {
    expect(canonicalHash({ a: { x: 1 } })).not.toBe(canonicalHash({ a: { x: 2 } }));
    expect(canonicalHash({ a: 1, b: { c: 2, d: 3 } })).toBe(canonicalHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(() => canonicalHash({ a: NaN })).toThrow();
    expect(() => canonicalHash({ a: undefined })).toThrow();
  });
});

describe("creating a paper orb", () => {
  test("one orb, its network thread and its extension, in one step", async () => {
    const h = await start(tempDir());
    const sector = (await paperSector(h)).body;
    const { status, body: orb } = await h.call("POST", "/orbs", orbBody(sector.id));
    expect(status).toBe(201);
    expect(orb.state).toBe("created");
    expect(orb.network).toBe("paper");
    expect(orb.threads.map((t: any) => [t.name, t.role, t.state])).toEqual([
      ["paper-net", "network", "attached"],
      ["paper-dex", "extension", "attached"],
    ]);
    expect(Object.keys(orb)).not.toContain("command_id");
  });

  test("retrying the same command gives back the same orb", async () => {
    const dir = tempDir();
    const h = await start(dir);
    const sector = (await paperSector(h)).body;
    const a = (await h.call("POST", "/orbs", orbBody(sector.id))).body;
    const b = (await h.call("POST", "/orbs", orbBody(sector.id))).body;
    expect(b.id).toBe(a.id);
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(1);
    expect(count(dir, "SELECT COUNT(*) AS n FROM threads")).toBe(2);
  });

  test("twenty retries at once still make one orb", async () => {
    const dir = tempDir();
    const h = await start(dir);
    const sector = (await paperSector(h)).body;
    const results = await Promise.all(Array.from({ length: 20 }, () => h.call("POST", "/orbs", orbBody(sector.id))));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(1);
  });

  test("kill -9 right after a create: the retry finds the orb, no second one", async () => {
    const dir = tempDir();
    const a = await start(dir);
    const sector = (await paperSector(a)).body;
    const first = (await a.call("POST", "/orbs", orbBody(sector.id))).body;
    await a.kill();
    const b = await start(dir);
    const again = await b.call("POST", "/orbs", orbBody(sector.id));
    expect(again.body.id).toBe(first.id);
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(1);
  });

  test("the same command id with different content is refused, not guessed at", async () => {
    const h = await start(tempDir());
    const sector = (await paperSector(h)).body;
    await h.call("POST", "/orbs", orbBody(sector.id));
    const res = await h.call("POST", "/orbs", { ...orbBody(sector.id), name: "Other" });
    expect(res.status).toBe(409);
  });

  test("a refused create leaves nothing behind", async () => {
    const dir = tempDir();
    const h = await start(dir);
    const sector = (await paperSector(h)).body;
    const cases: [any, number][] = [
      [{ ...orbBody(sector.id), network: "paper-dex" }, 400], // an extension can't make an orb
      [{ ...orbBody(sector.id), network: "nope" }, 400],
      [{ ...orbBody(sector.id), extensions: ["paper-net"] }, 400], // a network isn't an extension
      [{ ...orbBody(sector.id), extensions: ["nope"] }, 400],
      [{ ...orbBody(sector.id), sector_id: 999 }, 404],
    ];
    for (const [body, status] of cases) expect((await h.call("POST", "/orbs", body)).status).toBe(status);
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(0);
    expect(count(dir, "SELECT COUNT(*) AS n FROM threads")).toBe(0);
  });

  test("a paper thread can't go in a live sector", async () => {
    const h = await start(tempDir());
    const live = (await h.call("POST", "/sectors", { command_id: "live-sector-1", name: "Live", mode: "live" })).body;
    await installEverythingOver(h.call, live.id);
    const res = await h.call("POST", "/orbs", orbBody(live.id));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("live sector");
  });
});

describe("what can't change", () => {
  test("an update can't carry sector_id or anything else unlisted (05 F01)", async () => {
    const h = await start(tempDir());
    const a = (await paperSector(h, "sector-cmd-a")).body;
    const b = (await paperSector(h, "sector-cmd-b")).body;
    const orb = (await h.call("POST", "/orbs", orbBody(a.id))).body;
    expect((await h.call("PATCH", `/orbs/${orb.id}`, { sector_id: b.id })).status).toBe(400);
    expect((await h.call("PATCH", `/orbs/${orb.id}`, { state: "archived" })).status).toBe(400);
    expect((await h.call("PATCH", `/sectors/${a.id}`, { mode: "live" })).status).toBe(400);
    expect((await h.call("GET", `/orbs/${orb.id}`)).body.sector_id).toBe(a.id);
  });

  test("even raw SQL can't move an orb, change its network, or change a sector's mode", async () => {
    const dir = tempDir();
    const h = await start(dir);
    const a = (await paperSector(h, "sector-cmd-a")).body;
    const b = (await paperSector(h, "sector-cmd-b")).body;
    const orb = (await h.call("POST", "/orbs", orbBody(a.id))).body;
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    expect(() => db.run(`UPDATE orbs SET sector_id = ${b.id} WHERE id = ${orb.id}`)).toThrow("fixed for life");
    expect(() => db.run(`UPDATE orbs SET network = 'x' WHERE id = ${orb.id}`)).toThrow("fixed for life");
    expect(() => db.run(`UPDATE sectors SET mode = 'live' WHERE id = ${a.id}`)).toThrow("fixed");
    expect(() => db.run(`UPDATE threads SET state = 'detached' WHERE role = 'network'`)).toThrow("fixed");
    expect(() => db.run(`UPDATE orbs SET state = 'paused' WHERE id = ${orb.id}`)).toThrow();
    expect(() => db.run(`INSERT INTO threads (orb_id, release_hash, name, role, state, created_at)
      SELECT ${orb.id}, hash, 'second', 'network', 'attached', 1 FROM thread_registry LIMIT 1`)).toThrow();
    db.close();
  });

  test("attaching and detaching never touch your context (10 F04)", async () => {
    const h = await start(tempDir());
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", { ...orbBody(s.id), extensions: [] })).body;
    const after = (await h.call("POST", `/orbs/${orb.id}/threads`, { thread: "paper-dex" })).body;
    expect(after.context).toBe("My own notes about this account");
    const dex = after.threads.find((t: any) => t.name === "paper-dex");
    const detached = (await h.call("DELETE", `/orbs/${orb.id}/threads/${dex.id}`)).body;
    expect(detached.context).toBe("My own notes about this account");
    expect(detached.threads.find((t: any) => t.id === dex.id).state).toBe("detached");
  });

  test("a network thread can't be detached, and attaching twice is one attachment", async () => {
    const h = await start(tempDir());
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    const net = orb.threads.find((t: any) => t.role === "network");
    expect((await h.call("DELETE", `/orbs/${orb.id}/threads/${net.id}`)).status).toBe(409);
    const again = (await h.call("POST", `/orbs/${orb.id}/threads`, { thread: "paper-dex" })).body;
    expect(again.threads.length).toBe(2);
  });

  test("nothing can be deleted, and a sector with orbs can't be archived (10 F05)", async () => {
    const h = await start(tempDir());
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    expect((await h.call("DELETE", `/orbs/${orb.id}`)).status).toBe(404);
    expect((await h.call("DELETE", `/sectors/${s.id}`)).status).toBe(404);
    expect((await h.call("POST", `/sectors/${s.id}/archive`)).status).toBe(409);
    expect((await h.call("POST", `/orbs/${orb.id}/archive`)).body.state).toBe("archived");
    expect((await h.call("POST", `/sectors/${s.id}/archive`)).body.state).toBe("archived");
    const blocked = await h.call("POST", "/orbs", orbBody(s.id, "orb-cmd-0002"));
    expect(blocked.status).toBe(409);
  });
});

describe("the token", () => {
  test("nothing about the tradespace is readable or changeable without it (07 F01)", async () => {
    const dir = tempDir();
    const h = await start(dir);
    for (const [m, p] of [["GET", "/threads"], ["GET", "/sectors"], ["POST", "/sectors"], ["POST", "/orbs"]] as const) {
      expect((await h.call(m, p, m === "POST" ? {} : undefined, false)).status).toBe(401);
    }
    const wrong = await fetch(`http://127.0.0.1:${h.port}/sectors`, { headers: { authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);
    expect((await h.call("GET", "/health", undefined, false)).status).toBe(200);
    expect(Bun.file(join(dir, "api.token")).size).toBeGreaterThan(0);
    const { mode } = await Bun.file(join(dir, "api.token")).stat();
    expect(mode & 0o077).toBe(0);
  });

  test("the same token survives a restart", async () => {
    const dir = tempDir();
    const a = await start(dir);
    const t = readFileSync(join(dir, "api.token"), "utf8");
    await a.kill();
    await start(dir);
    expect(readFileSync(join(dir, "api.token"), "utf8")).toBe(t);
  });
});

describe("connecting", () => {
  const connected = (h: Awaited<ReturnType<typeof start>>, id: number) => async () =>
    (await h.call("GET", `/orbs/${id}`)).body.state === "connected";

  test("the thread answers: connected, with its address", async () => {
    const h = await start(tempDir(), { CONNECT: "ok" });
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    await until(connected(h, orb.id));
    expect((await h.call("GET", `/orbs/${orb.id}`)).body.address).toBe(`0xpaper${orb.id}`);
  });

  test("the failure from the old app: two failures, then a retry, and still one orb (10 F02)", async () => {
    const dir = tempDir();
    const h = await start(dir, { CONNECT: "ok", CONNECT_FAILS: "2" });
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.last_error !== null);
    await until(connected(h, orb.id));
    const done = (await h.call("GET", `/orbs/${orb.id}`)).body;
    expect(done.last_error).toBeNull();
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(1);
    expect(readFileSync(join(dir, "connect-calls.log"), "utf8").trim().split("\n").length).toBe(3);
  });

  test("while it keeps failing the orb stays created and says why", async () => {
    const h = await start(tempDir(), { CONNECT: "ok", CONNECT_FAILS: "999" });
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.last_error !== null);
    const now = (await h.call("GET", `/orbs/${orb.id}`)).body;
    expect(now.state).toBe("created");
    expect(now.last_error).toContain("venue said no");
    expect(now.address).toBeNull();
  });

  test("asking again after retries run out works, and asking a connected orb does nothing", async () => {
    const dir = tempDir();
    const h = await start(dir, { CONNECT: "ok", CONNECT_FAILS: "8" });
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    const calls = () => readFileSync(join(dir, "connect-calls.log"), "utf8").trim().split("\n").length;
    await until(async () => {
      try {
        return calls() === 8;
      } catch {
        return false;
      }
    }, 20_000);
    await Bun.sleep(500);
    expect((await h.call("GET", `/orbs/${orb.id}`)).body.state).toBe("created");
    await h.call("POST", `/orbs/${orb.id}/connect`);
    await until(connected(h, orb.id));
    const n = calls();
    await h.call("POST", `/orbs/${orb.id}/connect`);
    await Bun.sleep(300);
    expect(calls()).toBe(n);
  }, 30_000);

  test("kill -9 mid-connect: the next boot finishes it, with one orb", async () => {
    const dir = tempDir();
    const a = await start(dir, { CONNECT: "hang" });
    const s = (await paperSector(a)).body;
    const orb = (await a.call("POST", "/orbs", orbBody(s.id))).body;
    await until(async () => a.events.some((e) => e.event === "connect-called"));
    await a.kill();
    const b = await start(dir, { CONNECT: "ok" });
    await until(connected(b, orb.id), 15_000);
    expect(count(dir, "SELECT COUNT(*) AS n FROM orbs")).toBe(1);
  }, 25_000);

  test("an orb committed with no job at all is picked up at the next boot", async () => {
    // A crash between the commit and adding the job leaves this. So does any orb made before
    // the sandbox existed, which is every orb until Flow 03.
    const dir = tempDir();
    const a = await start(dir);
    const s = (await paperSector(a)).body;
    const orb = (await a.call("POST", "/orbs", orbBody(s.id))).body;
    await a.kill();
    const b = await start(dir, { CONNECT: "ok" });
    await until(connected(b, orb.id));
  });

  test("two orbs get their own addresses (16 F01)", async () => {
    const h = await start(tempDir(), { CONNECT: "ok" });
    const s = (await paperSector(h)).body;
    const a = (await h.call("POST", "/orbs", orbBody(s.id, "orb-cmd-aaaa"))).body;
    const b = (await h.call("POST", "/orbs", orbBody(s.id, "orb-cmd-bbbb"))).body;
    await until(connected(h, a.id));
    await until(connected(h, b.id));
    const addr = async (id: number) => (await h.call("GET", `/orbs/${id}`)).body.address;
    expect(await addr(a.id)).not.toBe(await addr(b.id));
  });

  test("with the sandbox off, the orb stays created and /ready says so", async () => {
    const h = await start(tempDir());
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    await Bun.sleep(300);
    expect((await h.call("GET", `/orbs/${orb.id}`)).body.state).toBe("created");
    const caps = (await h.call("GET", "/ready", undefined, false)).body.parts;
    expect(caps.orbs.status).toBe("degraded");
    expect(caps.sandbox.status).toBe("absent");
  });
});

describe("crash points", () => {
  test("an empty token file gets a new token, and an empty token never works", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "api.token"), "");
    const h = await start(dir);
    const token = readFileSync(join(dir, "api.token"), "utf8");
    expect(token.length).toBeGreaterThan(32);
    const empty = await fetch(`http://127.0.0.1:${h.port}/sectors`, { headers: { authorization: "Bearer " } });
    expect(empty.status).toBe(401);
  });

  test("a half-written lock file doesn't block the boot", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "host.lock"), "");
    await start(dir);
  });

  test("half a copied release is ignored, and the whole one is stored", async () => {
    const dir = tempDir();
    const a = await start(dir);
    const hash = (await a.call("GET", "/threads")).body[0].hash;
    await a.kill();
    const stored = join(dir, "releases", hash);
    rmSync(stored, { recursive: true });
    mkdirSync(`${stored}.partial`);
    writeFileSync(join(`${stored}.partial`, "junk"), "half");
    await start(dir);
    expect(existsSync(join(stored, "agx.json"))).toBe(true);
    expect(existsSync(`${stored}.partial`)).toBe(false);
  });

  test("a worker with no record of it anywhere is reaped", async () => {
    const dir = tempDir();
    const a = await start(dir, { CONNECT: "real" });
    const s = (await paperSector(a)).body;
    const orb = (await a.call("POST", "/orbs", orbBody(s.id))).body;
    await until(async () => (await a.call("GET", `/orbs/${orb.id}`)).body.state === "connected");
    const [{ pid, id }] = (await a.call("GET", "/sandboxes")).body;
    await a.kill();
    rmSync(join(dir, "sandboxes", id, "logic"), { recursive: true, force: true });
    await start(dir, { CONNECT: "real" });
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });

  test("if adding the job fails, the committed orb still comes back, and the next boot connects it", async () => {
    const dir = tempDir();
    const a = await start(dir, { CONNECT: "ok", ADD_FAILS: "1" });
    const s = (await paperSector(a)).body;
    const res = await a.call("POST", "/orbs", orbBody(s.id));
    expect(res.status).toBe(201);
    await a.kill();
    const b = await start(dir, { CONNECT: "ok" });
    await until(async () => (await b.call("GET", `/orbs/${res.body.id}`)).body.state === "connected");
  });

  test("archiving while a connect is in flight ends archived, with no address", async () => {
    const dir = tempDir();
    const h = await start(dir, { CONNECT: "slow" });
    const s = (await paperSector(h)).body;
    const orb = (await h.call("POST", "/orbs", orbBody(s.id))).body;
    await until(async () => h.events.some((e) => e.event === "connect-called"));
    await h.call("POST", `/orbs/${orb.id}/archive`);
    await Bun.sleep(700);
    const now = (await h.call("GET", `/orbs/${orb.id}`)).body;
    expect([now.state, now.address]).toEqual(["archived", null]);
  });
});

test("nothing that changes the tradespace works before the door opens", async () => {
  const dir = tempDir();
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", RECOVER_MS: "1500" },
    stdout: "pipe",
    stderr: "inherit",
  });
  running.add(proc);
  let port = 0;
  let tail = "";
  for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
    tail += new TextDecoder().decode(chunk);
    const m = tail.match(/"event":"listening","port":(\d+)/);
    if (m) {
      port = Number(m[1]);
      break;
    }
  }
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const res = await fetch(`http://127.0.0.1:${port}/sectors`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ command_id: "too-early-1", name: "x", mode: "paper" }),
  });
  expect(res.status).toBe(503);
});
