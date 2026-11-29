// A thread's secure storage (docs/reference/threads/bindings/secrets.mdx). Real workerd, a real host, and one
// real keychain test, which cleans up after itself: everything else is given a key.
import { sandboxesWithKit } from "../../src/sandbox/kit-host";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBus } from "../../src/infrastructure/bus";
import { migrate, openDatabase } from "../../src/infrastructure/database";
import { createSandboxes, type Sandboxes } from "../../src/sandbox/sandboxes";
import { createSecrets, keychainKey, MAX_NAME_CHARS, MAX_TOTAL_BYTES, MAX_VALUE_BYTES } from "../../src/sandbox/secrets";
import { Manifest } from "../../src/threads/manifest";
import { discoverReleases, installedRelease } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const SHIPPED = join(import.meta.dir, "../../../threads");
const MARKER = "SECRET-MARKER-7f3a9c";
const KEY = Buffer.alloc(32, "a");
const worlds: { sb: Sandboxes; db: Database }[] = [];
const hosts: ReturnType<typeof Bun.spawn>[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.sb.stopAll();
    w.db.close();
  }
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
  }
});

function memory() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
  for (const id of [1, 2]) db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (?, 1, ?, 'n', 'o', 'connected', 1)", [id, `c${id}`]);
  return db;
}
const store = (db: Database, key: Buffer | null = KEY) => createSecrets({ db: () => db, masterKey: async () => key });
const A = { thread: "a-net", orb_id: 1 };

describe("the store", () => {
  test("it gives back what went in, replaces it, lists names, and forgets", async () => {
    const s = store(memory());
    expect(await s.get(A, "k")).toBeNull();
    await s.put(A, "k", MARKER);
    expect(await s.get(A, "k")).toBe(MARKER);
    await s.put(A, "k", "again");
    expect(await s.get(A, "k")).toBe("again");
    await s.put(A, "b", "two");
    expect(s.list(A).map((x) => x.name)).toEqual(["b", "k"]);
    s.delete(A, "k");
    expect(await s.get(A, "k")).toBeNull();
  });

  test("any value: a cookie jar, unicode, an empty string", async () => {
    const s = store(memory());
    for (const value of ["c=".repeat(50_000), "кукі 🍪", ""]) {
      await s.put(A, "v", value);
      expect(await s.get(A, "v")).toBe(value);
    }
  });

  test("on disk it is sealed: the value isn't there, and two of the same differ", async () => {
    const db = memory();
    const s = store(db);
    await s.put(A, "one", MARKER);
    await s.put(A, "two", MARKER);
    const rows = db.query("SELECT value FROM secrets").all() as { value: Uint8Array }[];
    for (const r of rows) expect(Buffer.from(r.value).toString("latin1")).not.toContain(MARKER);
    // What's sealed differs, past its nonce and tag, so a repeated value can't be spotted.
    const sealed = (r: { value: Uint8Array }) => Buffer.from(r.value).subarray(28);
    expect(sealed(rows[0]!).equals(sealed(rows[1]!))).toBe(false);
  });

  test.each([
    ["another thread", { thread: "b-net", orb_id: 1 }, "k"],
    ["another orb", { thread: "a-net", orb_id: 2 }, "k"],
    ["another name", A, "other"],
  ])("a row moved to %s can't be read, and says so", async (_n, to, name) => {
    const db = memory();
    await store(db).put(A, "k", MARKER);
    db.run("UPDATE secrets SET thread = ?, orb_id = ?, name = ?", [to.thread, to.orb_id, name]);
    await expect(store(db).get(to, name)).rejects.toThrow("can't be decrypted");
  });

  test("the wrong master key says so, rather than looking empty", async () => {
    const db = memory();
    await store(db).put(A, "k", MARKER);
    await expect(store(db, Buffer.alloc(32, "b")).get(A, "k")).rejects.toThrow("can't be decrypted");
  });

  test("a tampered row says so", async () => {
    const db = memory();
    await store(db).put(A, "k", MARKER);
    const { value } = db.query("SELECT value FROM secrets").get() as { value: Uint8Array };
    const bad = Buffer.from(value);
    bad[bad.length - 1]! ^= 1;
    db.query("UPDATE secrets SET value = ?").run(bad);
    await expect(store(db).get(A, "k")).rejects.toThrow("can't be decrypted");
  });

  test("no keychain: the store refuses, by name", async () => {
    const s = store(memory(), null);
    await expect(s.put(A, "k", "v")).rejects.toThrow("no keychain");
    await expect(s.get(A, "k")).rejects.toThrow("no keychain");
  });

  test.each([
    ["a name past the limit", "n".repeat(MAX_NAME_CHARS + 1), "v", "name"],
    ["an empty name", "", "v", "name"],
    ["a value past the limit", "k", "v".repeat(MAX_VALUE_BYTES + 1), "at most"],
  ])("%s is refused, and nothing is stored", async (_n, name, value, says) => {
    const db = memory();
    await expect(store(db).put(A, name, value)).rejects.toThrow(says);
    expect((db.query("SELECT COUNT(*) AS n FROM secrets").get() as { n: number }).n).toBe(0);
  });

  test("the limits fit: a value at its limit, up to the total, and replacing one counts only once", async () => {
    const db = memory();
    const s = store(db);
    const big = "v".repeat(MAX_VALUE_BYTES);
    const fits = MAX_TOTAL_BYTES / MAX_VALUE_BYTES;
    for (let i = 0; i < fits; i++) await s.put(A, `k${i}`, big);
    await s.put(A, "k0", big); // replacing, still within it
    await expect(s.put(A, "one-more", "v")).rejects.toThrow("at most");
    await s.put({ ...A, thread: "b-net" }, "other", big); // another thread has its own
  });

  test("a refusal never repeats the value", async () => {
    const s = store(memory());
    const too = MARKER + "v".repeat(MAX_VALUE_BYTES);
    expect(await s.put(A, "k", too).catch((e: Error) => e.message)).not.toContain(MARKER);
  });

  test("the real keychain: one key per data folder, kept across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-kc-"));
    const name = `master:${dir}`;
    try {
      const first = await keychainKey(dir);
      if (!first) return; // this machine has none: the refusal is tested above
      expect(first).toHaveLength(32);
      expect((await keychainKey(dir))!.equals(first)).toBe(true);
      expect((await keychainKey(`${dir}-other`))!.equals(first)).toBe(false);
    } finally {
      await Bun.secrets.delete({ service: "agentix", name });
      await Bun.secrets.delete({ service: "agentix", name: `master:${dir}-other` });
    }
  });
});

// Does what it's told with its secrets, and its network storage, and says what happened.
const WORKER = `import { thread } from "agentix:thread";
export default thread({ tools: {
  async do({ op, name, value }, env) {
    try {
      if (op === "keys") return Object.keys(env);
      if (op === "put") { await env.secrets.put(name, value); return "ok"; }
      if (op === "get") return { value: await env.secrets.get(name) };
      if (op === "delete") { await env.secrets.delete(name); return "ok"; }
      if (op === "list") return (await env.secrets.list()).map((s) => s.name);
      if (op === "net-read") return (await env.network_storage.read()).data;
      if (op === "net-write") { const { version } = await env.network_storage.read(); return { wrote: await env.network_storage.write({ said: value }, version) }; }
    } catch (e) { return { failed: e.message }; }
    return null;
  },
} });`;
const TOOLS = { do: { input: { type: "object" }, output: { type: "object" }, pure: false } };

function world(mode: "paper" | "live" = "paper") {
  const dataDir = mkdtempSync(join(tmpdir(), "agentix-sec-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-sec-th-"));
  const write = (name: string, m: object) => {
    mkdirSync(join(threads, name, "logic"), { recursive: true });
    writeFileSync(join(threads, name, "logic/worker.js"), WORKER.replace("THREAD", name));
    writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], capabilities: { simulated: true }, listens: [], tools: TOOLS, ...m }));
  };
  const NET = { network: { id: "paper", custody: "thread" } };
  const EXT = { requires: { network: "paper@^1" } };
  write("keeper-net", { ...NET, permissions: ["secrets", "storage::network"] });
  write("keeper-ext", { ...EXT, permissions: ["secrets", "storage::network"] });
  write("plain-ext", { ...EXT, permissions: [] });
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  discoverReleases(db, threads, dataDir, () => {});
  const bus = createBus({ log: () => {} });
  const sb = sandboxesWithKit({ dataDir, db: () => db, log: () => {}, secrets: createSecrets({ db: () => db, masterKey: async () => KEY }) }).sandboxes;
  worlds.push({ sb, db });
  const { sector } = createSector(db, { command_id: "sector-1", name: "S", mode });
  const orb = (name: string) => createOrb(db, { command_id: `orb-cmd-${name}`, sector_id: sector.id, name, network: "keeper-net", extensions: ["keeper-ext", "plain-ext"], starting: [{ amount: "1", asset: "paper:usdc", decimals: 6 }] }).orb.id;
  const ask = (thread: string, orbId: number, args: Record<string, string>) => sb.ask({ thread, orb_id: orbId, sector_id: sector.id, release_hash: installedRelease(db, thread)!.hash }, "do", args) as Promise<any>;
  return { sb, db, orb, ask };
}

describe("a thread's binding, in a real sandbox", () => {
  test("a thread keeps and reads its own, on a paper orb like any other", async () => {
    const w = world();
    const o = w.orb("a");
    expect(await w.ask("keeper-net", o, { op: "put", name: "api_key", value: MARKER })).toBe("ok");
    expect(await w.ask("keeper-net", o, { op: "get", name: "api_key" })).toEqual({ value: MARKER });
    expect(await w.ask("keeper-net", o, { op: "list" })).toEqual(["api_key"]);
    expect(await w.ask("keeper-net", o, { op: "delete", name: "api_key" })).toBe("ok");
    expect(await w.ask("keeper-net", o, { op: "get", name: "api_key" })).toEqual({ value: null });
  });

  test("two threads on an orb, and one thread on two orbs, each see only their own", async () => {
    const w = world();
    const [a, b] = [w.orb("a"), w.orb("b")];
    await w.ask("keeper-net", a, { op: "put", name: "k", value: MARKER });
    expect(await w.ask("keeper-ext", a, { op: "get", name: "k" })).toEqual({ value: null });
    expect(await w.ask("keeper-net", b, { op: "get", name: "k" })).toEqual({ value: null });
  });

  test("no permission, no binding", async () => {
    const w = world();
    const o = w.orb("a");
    expect(await w.ask("plain-ext", o, { op: "keys" })).not.toContain("secrets");
    expect(await w.ask("keeper-net", o, { op: "keys" })).toContain("secrets");
  });

  test("a refusal reaches the thread in words", async () => {
    const w = world();
    const said = await w.ask("keeper-net", w.orb("a"), { op: "get", name: "" });
    expect(said.failed).toContain("name");
  });
});

describe("storage::network", () => {
  test("the network writes, and an extension that asked reads; nobody else", async () => {
    const w = world();
    const o = w.orb("a");
    expect(await w.ask("keeper-net", o, { op: "net-write", value: "gas is 3" })).toEqual({ wrote: true });
    expect(await w.ask("keeper-net", o, { op: "net-read" })).toEqual({ said: "gas is 3" });
    expect(await w.ask("keeper-ext", o, { op: "net-read" })).toEqual({ said: "gas is 3" });
    expect((await w.ask("keeper-ext", o, { op: "net-write", value: "lies" })).failed).toContain("403");
    expect(await w.ask("keeper-ext", o, { op: "net-read" })).toEqual({ said: "gas is 3" });
    expect(await w.ask("plain-ext", o, { op: "keys" })).not.toContain("network_storage");
  });

  test("it's one orb's, and empty until written", async () => {
    const w = world();
    const [a, b] = [w.orb("a"), w.orb("b")];
    expect(await w.ask("keeper-ext", a, { op: "net-read" })).toEqual({});
    await w.ask("keeper-net", a, { op: "net-write", value: "here" });
    expect(await w.ask("keeper-ext", a, { op: "net-read" })).toEqual({ said: "here" });
    expect(await w.ask("keeper-ext", b, { op: "net-read" })).toEqual({});
  });
});

describe("the names", () => {
  test("storage is storage::isolated, and the old word is refused", () => {
    const m = (permissions: string[]) => Manifest.safeParse({ name: "t", version: "1.0.0", author: "t", hosts: [], permissions, requires: { network: "n@^1" } }).success;
    expect(m(["storage::isolated"])).toBe(true);
    expect(m(["storage::network"])).toBe(true);
    expect(m(["storage"])).toBe(false);
  });
});

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
async function host(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-sech-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-secht-"));
  cpSync(SHIPPED, threads, { recursive: true });
  cpSync(join(import.meta.dir, "../fixtures/paper-threads"), threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", ...env }, stdout: "pipe", stderr: "pipe" });
  hosts.push(proc);
  const output: string[] = [];
  let port = 0;
  let onOpen!: () => void;
  const opened = new Promise<void>((r) => (onOpen = r));
  void (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        output.push(l);
        try {
          const e = JSON.parse(l);
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await opened;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const raw = (method: string, path: string, body?: unknown, tok = token) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${tok}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await raw(method, path, body);
    return { status: r.status, text: await r.text() };
  };
  const sector = JSON.parse((await call("POST", "/sectors", { command_id: "sector-cmd", name: "S", mode: "paper" })).text);
  await installEverythingOver(async (m, p, b) => { const r = await call(m, p, b); return { status: r.status, body: JSON.parse(r.text) }; }, sector.id);
  const orb = JSON.parse((await call("POST", "/orbs", { command_id: "orbcmd-1", sector_id: sector.id, name: "O", network: "real-net", starting: [{ amount: "1000000", asset: "erc20:usdc", decimals: 6 }] })).text);
  return { dir, sector, orb, call, raw, output, proc, port: () => port };
}

describe("storing one from outside", () => {
  test("REST stores it; nothing reads it back; only its name is on the record", async () => {
    const h = await host();
    const put = await h.call("PUT", `/orbs/${h.orb.id}/secrets/api_key`, { thread: "real-net", value: MARKER });
    expect(put.status).toBe(200);
    expect(put.text).not.toContain(MARKER);
    const listed = await h.call("GET", `/orbs/${h.orb.id}/secrets`);
    expect(listed.text).toContain("api_key");
    expect(listed.text).not.toContain(MARKER);
    const journal = await h.call("GET", `/sectors/${h.sector.id}/journal`);
    expect(journal.text).toContain("secret.stored");
    // A marker through every other way out.
    for (const path of ["/threads", `/orbs/${h.orb.id}`, `/sectors/${h.sector.id}/journal`, "/bus", "/sandboxes", "/ready", `/orbs/${h.orb.id}/balances`]) expect((await h.call("GET", path)).text).not.toContain(MARKER);
    expect(h.output.join("\n")).not.toContain(MARKER);
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
    for (const f of walk(h.dir)) if (statSync(f).size < 50_000_000) expect([f, readFileSync(f).includes(MARKER)]).toEqual([f, false]);
  }, 30_000);

  // Decision 46: Agentix serves no MCP, so there is no second token and no second way in.
  test("there is no MCP endpoint, and no token for one", async () => {
    const h = await host();
    expect(existsSync(join(h.dir, "mcp.token"))).toBe(false);
    expect((await h.call("POST", "/mcp", {})).status).toBe(404);
  }, 30_000);

  test.each([
    ["a thread not on this orb", { thread: "paper-dex", value: "v" }],
    ["a thread on it with no permission", { thread: "paper-net", value: "v" }],
  ])("%s is refused", async (_n, body) => {
    const h = await host();
    expect((await h.call("PUT", `/orbs/${h.orb.id}/secrets/k`, body)).status).toBe(400);
  }, 30_000);

  test("a value past the limit is refused in words, without repeating it", async () => {
    const h = await host();
    const r = await h.call("PUT", `/orbs/${h.orb.id}/secrets/k`, { thread: "real-net", value: MARKER + "v".repeat(MAX_VALUE_BYTES) });
    expect(r.status).toBe(400);
    expect(r.text).toContain("at most");
    expect(r.text).not.toContain(MARKER);
  }, 30_000);

  test("no keychain: storing is refused, and the rest of the host runs", async () => {
    const h = await host({ MASTER_KEY: "none" });
    const r = await h.call("PUT", `/orbs/${h.orb.id}/secrets/k`, { thread: "real-net", value: "v" });
    expect(r.status).toBe(400);
    expect(r.text).toContain("no keychain");
    expect((await h.call("GET", "/ready")).status).toBe(200);
  }, 30_000);

  test("archiving an orb keeps them", async () => {
    const h = await host();
    await h.call("PUT", `/orbs/${h.orb.id}/secrets/k`, { thread: "real-net", value: MARKER });
    expect((await h.call("POST", `/orbs/${h.orb.id}/archive`, {})).status).toBeLessThan(300);
    const db = new Database(join(h.dir, "agentix.db"), { readonly: true });
    expect((db.query("SELECT COUNT(*) AS n FROM secrets").get() as { n: number }).n).toBe(1);
    db.close();
    expect((await h.call("GET", `/orbs/${h.orb.id}/secrets`)).text).toContain("\"k\"");
  }, 30_000);
});
