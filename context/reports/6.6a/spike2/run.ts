// Spike 2 of build plan 6.6a: one commit as one storage value, through `agentix:storage`, under workerd.
//
// The wiring is the host's (host-old/src/sandbox/config.ts and bindings.ts): a thread's `storage` binding is the
// `agentix:storage` extension module wrapping a `host` service, and the host answers `/storage` with GET and PUT
// (If-Match, a version, one row per thread and orb in `thread_storage`, a transaction, SQLite in WAL with
// synchronous FULL, as host-old/src/infrastructure/database.ts opens it). Two differences, both for the spike only:
// the links are TCP on 127.0.0.1, because a unix socket path under this machine's scratch folder is too long for one,
// and the host here is a standalone Bun server with the same `/storage` logic, not the sandbox server.
//
// The value written is `payload.json` (made by payload.ts): a real commit of 50 missions and 50 asks.
// Each round writes it 200 times in a row, each write naming the version the last one left. Times: the host's own
// time for each PUT (JSON parse, transaction, commit to disk), and the client's time for a round, which is workerd,
// the binding, the link and the host together. Run after payload.ts.
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BINDINGS } from "../../../../host-old/src/sandbox/bindings.ts";

const SCRATCH = process.env.SPIKE2_DIR ?? join(process.env.TMPDIR ?? "/tmp", "agentix-spike2");
const WORKERD = "/Users/kelvx/Dev/projects/hackathons/agentix/host-old/node_modules/workerd/bin/workerd";
const HOST_PORT = 59811;
const MAIN_PORT = 59812;
const ROUNDS = 3;
const WRITES = 200;
const MAX_STORAGE = 5_000_000; // host-old/src/sandbox/sandboxes.ts

// The host's database, opened as host-old/src/infrastructure/database.ts opens it, with the table as migrations 0003
// and 0004 make it.
rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(SCRATCH, { recursive: true });
const db = new Database(join(SCRATCH, "host.db"), { create: true, strict: true });
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA synchronous = FULL");
db.run("CREATE TABLE orbs (id INTEGER PRIMARY KEY)");
db.run("INSERT INTO orbs (id) VALUES (1)");
db.run(`CREATE TABLE thread_storage (thread TEXT NOT NULL, orb_id INTEGER NOT NULL REFERENCES orbs (id), data TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (thread, orb_id)) STRICT`);
db.run("ALTER TABLE thread_storage ADD COLUMN version INTEGER NOT NULL DEFAULT 1");
const OWNER = "spike2-thread";
const ORB = 1;
const stored = () => db.query("SELECT data, version FROM thread_storage WHERE thread = ? AND orb_id = ?").get(OWNER, ORB) as { data: string; version: number } | null;
const upsert = db.query("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES (?, ?, ?, ?, ?) ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, version = excluded.version");

const hostTimes: number[] = [];
const host = Bun.serve({
  hostname: "127.0.0.1",
  port: HOST_PORT,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname !== "/storage") return new Response("not found", { status: 404 });
    if (req.method === "GET") {
      const row = stored();
      return new Response(row?.data ?? "{}", { headers: { "content-type": "application/json", etag: `"${row?.version ?? 0}"` } });
    }
    if (req.method === "PUT") {
      const t0 = performance.now();
      const match = req.headers.get("if-match");
      if (!match) return new Response("a write needs If-Match", { status: 428 });
      const text = await req.text();
      if (text.length > MAX_STORAGE) return new Response("too large", { status: 413 });
      try {
        JSON.parse(text);
      } catch {
        return new Response("not JSON", { status: 400 });
      }
      const expected = Number(match.replaceAll('"', ""));
      const next = db.transaction(() => {
        const version = stored()?.version ?? 0;
        if (version !== expected) return null;
        upsert.run(OWNER, ORB, text, Date.now(), version + 1);
        return version + 1;
      }).immediate();
      hostTimes.push(performance.now() - t0);
      if (next === null) return new Response("someone else wrote first", { status: 412 });
      return new Response(null, { status: 204, headers: { etag: `"${next}"` } });
    }
    return new Response("method not allowed", { status: 405 });
  },
});

// The thread: the host's binding module, the payload, and a worker that writes it in a row.
const dir = join(SCRATCH, "config");
mkdirSync(join(dir, "ext"), { recursive: true });
writeFileSync(join(dir, "ext", "storage.js"), BINDINGS.storage);
copyFileSync(process.env.SPIKE2_PAYLOAD ?? join(import.meta.dir, "payload.json"), join(dir, "payload.json"));
writeFileSync(join(dir, "worker.js"), `import payload from "payload.json";
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== "/run") return new Response("not found", { status: 404 });
    const n = Number(url.searchParams.get("n") ?? "1");
    let version = (await env.storage.read()).version;
    let ok = 0;
    for (let i = 0; i < n; i++) {
      const written = await env.storage.write(payload, version);
      if (!written) break;
      ok++;
      version = '"' + (Number(version.replaceAll('"', "")) + 1) + '"';
    }
    return Response.json({ ok, version });
  },
};
`);
writeFileSync(join(dir, "config.capnp"), `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .thread),
    (name = "host", external = (address = "127.0.0.1:${HOST_PORT}", http = ())),
    (name = "blocked", network = (allow = [])),
  ],
  sockets = [(name = "http", address = "127.0.0.1:${MAIN_PORT}", http = (), service = "main")],
  extensions = [(modules = [(name = "agentix:storage", esModule = embed "ext/storage.js", internal = true)])],
);

const thread :Workerd.Worker = (
  modules = [(name = "worker.js", esModule = embed "worker.js"), (name = "payload.json", json = embed "payload.json")],
  compatibilityDate = "2026-08-01",
  globalOutbound = "blocked",
  bindings = [(name = "storage", wrapped = (moduleName = "agentix:storage", innerBindings = [(name = "host", service = "host")]))],
);
`);

const proc = Bun.spawn([WORKERD, "serve", join(dir, "config.capnp")], { stdout: "pipe", stderr: "pipe" });
let up = false;
for (let i = 0; i < 100 && !up; i++) {
  try {
    await fetch(`http://127.0.0.1:${MAIN_PORT}/run?n=0`);
    up = true;
  } catch {
    await Bun.sleep(100);
  }
}
if (!up) throw new Error("workerd did not start");

const roundsMs: number[] = [];
const results: unknown[] = [];
try {
  for (let r = 1; r <= ROUNDS; r++) {
    hostTimes.length = 0;
    const t0 = performance.now();
    const res = await fetch(`http://127.0.0.1:${MAIN_PORT}/run?n=${WRITES}`);
    const body = (await res.json()) as { ok: number; version: string };
    const ms = performance.now() - t0;
    if (body.ok !== WRITES) throw new Error(`round ${r}: ${body.ok} of ${WRITES} writes went through`);
    roundsMs.push(ms);
    const sorted = [...hostTimes].sort((a, b) => a - b);
    const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    results.push({ round: r, writes: body.ok, client_ms_per_write: +(ms / WRITES).toFixed(3), host_median_ms: +pick(0.5).toFixed(3), host_p95_ms: +pick(0.95).toFixed(3), host_max_ms: +sorted.at(-1)!.toFixed(3) });
  }
} finally {
  proc.kill();
  host.stop(true);
}
const stats = stored();
const bytes = Buffer.byteLength(readFileSync(join(dir, "payload.json"), "utf8"));
const out = { value_bytes: bytes, stored_version: stats?.version, stored_bytes: stats ? Buffer.byteLength(stats.data) : 0, rounds: results };
console.log(JSON.stringify(out, null, 1));
