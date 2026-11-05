import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { type Bus, type Message, NoAnswer, subjectMatches } from "../infrastructure/bus";
import { BINDINGS, type BindingName } from "./bindings";
import { canonicalHash, isOneOf, MoneyWire, sha256 } from "@agentix/kernel";
import type { Part } from "../composition/readiness";
import { SANDBOX_ENDING, SANDBOX_STOPPABLE, sandboxMachine, type SandboxState } from "../lifecycle/machines";
import { loadRelease } from "../threads/releases";
import { workerdConfig } from "./config";

export class ThreadUnavailable extends Error {}

export type Scope = { release_hash: string; thread: string; orb_id: number; sector_id: number };

export const Balances = z.object({
  address: z.string().nullable().optional(),
  simulated: z.boolean().optional(),
  as_of: z.number().int().positive(),
  balances: z.array(MoneyWire),
});

const MAX_STORAGE = 5_000_000;
const CALL_TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 10_000;
const STOP_WAIT_MS = 2_000;
const UNHEALTHY_AFTER = 3;
const UNHEALTHY_WINDOW_MS = 60_000;

type Live = {
  id: string;
  scope: Scope;
  state: SandboxState;
  proc: ReturnType<typeof Bun.spawn>;
  socket: string;
  dir: string;
  hostServer: ReturnType<typeof Bun.serve> | null;
  /** The subjects its manifest subscribes to, for this orb. */
  hearing: string[];
  unsubscribe: (() => void)[];
  timeouts: number[];
  stopping: Promise<void> | null;
  calls: number;
  usedAt: number;
};

function workerdBinary(): string | null {
  try {
    const pkg = createRequire(import.meta.url).resolve("workerd/package.json");
    // The binary itself, never a wrapper: a wrapper doesn't forward signals, which is how the
    // old app ended up with 214 orphans.
    const bin = join(dirname(pkg), "bin", "workerd");
    return existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

// Unix sockets, not ports: nothing listens on TCP, so nothing else on the machine can dial a
// worker (16 F03). macOS caps a socket path at 104 characters, so they can't live in the data
// folder. The folder is private; if someone else made it, we refuse rather than use it.
function socketFolder(dataDir: string): string {
  const dir = join(tmpdir().length < 30 ? tmpdir() : "/tmp", `agx-${sha256(dataDir).slice(0, 12)}`);
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const s = lstatSync(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid!() || (s.mode & 0o077) !== 0) {
    throw new Error(`${dir} isn't a private folder of ours`);
  }
  chmodSync(dir, 0o700);
  return dir;
}

const Published = z.strictObject({ subject: z.string().min(1), type: z.string().min(1), body: z.unknown(), id: z.string().optional(), seq: z.number().int().positive().optional(), time: z.number().int().positive().optional() });

/** One worker's calls: a thread on an orb at a release. Orb 0 is no orb, and an orb is in one sector. */
export const callSubject = (s: Scope) => `mcp.${s.thread}.${s.orb_id}.${s.release_hash}`;

export function createSandboxes(deps: {
  bus: Bus;
  dataDir: string;
  db: () => Database | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
  onHealth?: (scope: Scope, unhealthy: boolean) => void;
  idleMs?: number;
}) {
  const { dataDir, log } = deps;
  const root = join(dataDir, "sandboxes");
  const live = new Map<string, Live>();
  const startingNow = new Map<string, Promise<Live>>();
  let stopped = false;

  // A worker for no orb (a block, a test's reads) has no lifecycle of its own to end it, so it
  // ends when unused, or every block ever tested would keep a process until the host stopped.
  const idleMs = deps.idleMs ?? 60_000;
  const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const s of live.values()) {
      if (s.scope.orb_id === 0 && s.state === "ready" && !s.calls && now - s.usedAt > idleMs) void stop(s);
    }
  }, Math.max(50, Math.min(idleMs / 2, 10_000)));
  idleTimer.unref();

  const setState = (s: Live, to: SandboxState) => {
    if (s.state === to) return;
    sandboxMachine.assert(s.state, to);
    if (to === "unhealthy") deps.onHealth?.(s.scope, true);
    else if (s.state === "unhealthy") deps.onHealth?.(s.scope, false);
    s.state = to;
    log("sandbox", { id: s.id.slice(0, 12), thread: s.scope.thread, orb: s.scope.orb_id, state: to });
  };

  // The only way out of a sandbox. It is bound to one thread on one orb when the sandbox starts,
  // and requests carry no ids, so there is nothing to forge (07 F01).
  function hostSide(path: string, scope: Scope, can: { storage: boolean; fills: boolean }, publishing: { source: string; subjects: readonly string[] }) {
    const db = () => {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      return d;
    };
    return Bun.serve({
      unix: path,
      async fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname === "/publish" && req.method === "POST" && publishing.subjects.length) {
          const p = Published.safeParse(await req.json().catch(() => null));
          if (!p.success) return new Response("a message is a subject, a type and a body", { status: 400 });
          // The router checks every message against what this thread's manifest named.
          if (!publishing.subjects.some((pattern) => subjectMatches(pattern, p.data.subject))) return new Response(`${scope.thread} doesn't publish ${p.data.subject}`, { status: 403 });
          deps.bus.publish({ ...p.data, source: publishing.source });
          return new Response(null, { status: 204 });
        }
        if (pathname === "/fills" && can.fills && req.method === "GET") {
          // Read-only, and only this orb's: what its trades moved, and nothing else.
          const rows = db()
            .query(
              `SELECT j.content FROM journal j JOIN actions a ON a.id = j.cause
               WHERE j.type = 'fill' AND a.orb_id = ? ORDER BY j.seq`
            )
            .all(scope.orb_id) as { content: string }[];
          return Response.json(rows.flatMap((r) => (JSON.parse(r.content) as { moved?: unknown[] }).moved ?? []));
        }
        if (pathname !== "/storage" || !can.storage) return new Response("not found", { status: 404 });
        const read = () =>
          db()
            .query("SELECT data, version FROM thread_storage WHERE thread = ? AND orb_id = ?")
            .get(scope.thread, scope.orb_id) as { data: string; version: number } | null;
        if (req.method === "GET") {
          const row = read();
          return new Response(row?.data ?? "{}", {
            headers: { "content-type": "application/json", etag: `"${row?.version ?? 0}"` },
          });
        }
        if (req.method === "PUT") {
          // A write names the version it read. Two writers can't silently overwrite each other,
          // which is how the old whole-blob storage lost trades (07 F07).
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
          const next = db().transaction(() => {
            const version = read()?.version ?? 0;
            if (version !== expected) return null;
            db()
              .query(
                `INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, version = excluded.version`
              )
              .run(scope.thread, scope.orb_id, text, Date.now(), version + 1);
            return version + 1;
          }).immediate();
          if (next === null) return new Response("someone else wrote first", { status: 412 });
          return new Response(null, { status: 204, headers: { etag: `"${next}"` } });
        }
        return new Response("method not allowed", { status: 405 });
      },
    });
  }

  const post = (socket: string, message: unknown, timeoutMs: number) =>
    fetch("http://thread/mcp", {
      method: "POST",
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(timeoutMs),
      unix: socket,
    } as RequestInit & { unix: string });

  async function start(id: string, scope: Scope): Promise<Live> {
    const binary = workerdBinary();
    if (!binary) throw new ThreadUnavailable("workerd isn't installed");
    let release;
    try {
      release = loadRelease(dataDir, scope.release_hash);
    } catch (error) {
      throw new ThreadUnavailable(`${scope.thread}: ${(error as Error).message}`);
    }
    const { manifest, files } = release;
    if (manifest.hosts.length) {
      // Fail closed. A thread that says it needs a host must not start and then quietly fail
      // to reach it; the allowlist arrives with the first live thread.
      throw new ThreadUnavailable(`${scope.thread} needs network hosts, and outbound isn't built yet`);
    }

    const dir = join(root, id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const sockets = socketFolder(dataDir);
    const socket = join(sockets, `${id.slice(0, 16)}.w`);
    const hostSocket = join(sockets, `${id.slice(0, 16)}.h`);
    rmSync(socket, { force: true });
    rmSync(hostSocket, { force: true });

    const modules: string[] = [];
    for (const [path, bytes] of Object.entries(files)) {
      if (!path.startsWith("logic/") || !path.endsWith(".js")) continue;
      const name = path.slice("logic/".length);
      mkdirSync(dirname(join(dir, "logic", name)), { recursive: true });
      writeFileSync(join(dir, "logic", name), bytes);
      modules.push(name);
    }
    if (!modules.includes("worker.js")) throw new ThreadUnavailable(`${scope.thread} has no logic/worker.js`);

    const can = { storage: manifest.permissions.includes("storage"), fills: manifest.permissions.includes("journal:fills") };
    const forOrb = (subjects: readonly string[] = []) => subjects.map((x) => x.replaceAll("{orb}", String(scope.orb_id)));
    const publishes = forOrb(manifest.publishes);
    const bindings: BindingName[] = [...(can.storage ? (["storage"] as const) : []), ...(can.fills ? (["fills"] as const) : []), ...(publishes.length ? (["bus"] as const) : [])];
    mkdirSync(join(dir, "ext"), { recursive: true });
    for (const b of bindings) writeFileSync(join(dir, "ext", `${b}.js`), BINDINGS[b]);
    const wantsHost = bindings.length > 0;
    writeFileSync(join(dir, "scope.json"), JSON.stringify({ orb_id: scope.orb_id, sector_id: scope.sector_id }));
    writeFileSync(join(dir, "config.capnp"), workerdConfig({ modules, socket, hostSocket: wantsHost ? hostSocket : null, bindings }));

    const hostServer = wantsHost ? hostSide(hostSocket, scope, can, { source: `${scope.thread}@${manifest.version}`, subjects: publishes }) : null;
    const proc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
      stdout: "ignore",
      stderr: "pipe",
      env: {}, // nothing of the host's environment goes in (RC10)
      cwd: dir,
    });
    const s: Live = { id, scope, state: "starting", proc, socket, dir, hostServer, timeouts: [], stopping: null, calls: 0, usedAt: Date.now(), hearing: forOrb(manifest.subscribes), unsubscribe: [] };
    log("sandbox", { id: id.slice(0, 12), thread: scope.thread, orb: scope.orb_id, state: "starting", pid: proc.pid });

    let stderr = "";
    (async () => {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
        const text = new TextDecoder().decode(chunk);
        stderr = (stderr + text).slice(-2000);
        log("sandbox-stderr", { id: id.slice(0, 12), text: text.slice(0, 500) });
      }
    })();

    // A sandbox that dies on its own is `stopped`, and the next caller starts a fresh one.
    void proc.exited.then(() => {
      if (isOneOf(SANDBOX_ENDING, s.state)) return;
      setState(s, "stopped");
      cleanup(s);
      if (live.get(id) === s) live.delete(id);
    });

    // A listening socket isn't readiness (16 F02): it must answer the thread contract.
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      if (s.state === "stopped") {
        throw new ThreadUnavailable(`${scope.thread} failed to start: ${stderr.trim().slice(0, 300) || "it exited"}`);
      }
      try {
        const res = await post(socket, { jsonrpc: "2.0", id: 0, method: "ping" }, 500);
        const body = (await res.json()) as { result?: unknown };
        if (body.result !== undefined) break;
        throw new ThreadUnavailable(`${scope.thread} doesn't answer ping`);
      } catch (error) {
        if (error instanceof ThreadUnavailable) {
          await stop(s);
          throw error;
        }
      }
      if (Date.now() > deadline) {
        await stop(s);
        throw new ThreadUnavailable(`${scope.thread} didn't answer within ${START_TIMEOUT_MS} ms`);
      }
      await Bun.sleep(25);
    }

    setState(s, "ready");
    // The router delivers by calling the worker. A worker that is gone hears nothing more.
    for (const pattern of s.hearing) {
      s.unsubscribe.push(
        deps.bus.subscribe(pattern, async (m) => {
          await fetch("http://thread/bus", { method: "POST", body: JSON.stringify(m), signal: AbortSignal.timeout(10_000), unix: s.socket } as RequestInit);
        }, `thread:${scope.thread}:${scope.orb_id}`)
      );
    }
    // Not awaited: a subscriber takes one message at a time, and a slow call mustn't hold up the next.
    s.unsubscribe.push(deps.bus.subscribe(callSubject(scope), (m) => void answer(s, m), `calls:${scope.thread}:${scope.orb_id}`));
    live.set(id, s);
    return s;
  }

  function cleanup(s: Live) {
    for (const off of s.unsubscribe.splice(0)) off();
    s.hostServer?.stop(true);
    s.hostServer = null;
    rmSync(s.socket, { force: true });
    rmSync(`${s.socket.slice(0, -2)}.h`, { force: true });
    rmSync(s.dir, { recursive: true, force: true });
  }

  // Waits for the exit and escalates, instead of signalling and forgetting (16 F02).
  function stop(s: Live): Promise<void> {
    s.stopping ??= stopNow(s);
    return s.stopping;
  }

  async function stopNow(s: Live) {
    if (s.state === "stopped") return;
    // A sandbox still starting goes straight to `stopped`, as the diagram draws it.
    if (isOneOf(SANDBOX_STOPPABLE, s.state)) setState(s, "stopping");
    s.proc.kill("SIGTERM");
    const exited = await Promise.race([s.proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)]);
    if (!exited) {
      s.proc.kill("SIGKILL");
      await s.proc.exited;
    }
    setState(s, "stopped");
    cleanup(s);
    if (live.get(s.id) === s) live.delete(s.id);
  }

  async function get(scope: Scope): Promise<Live> {
    if (stopped) throw new ThreadUnavailable("the host is stopping");
    // The identity includes the scope, so orb 2 can never be handed orb 1's worker (16 F01).
    const id = canonicalHash({ release: scope.release_hash, thread: scope.thread, orb: scope.orb_id, sector: scope.sector_id });
    const running = live.get(id);
    if (running && !running.stopping) return running;
    // A worker on its way out can't answer: wait for it to go, then start a fresh one.
    if (running) await running.stopping;
    if (stopped) throw new ThreadUnavailable("the host is stopping");
    // One in-flight start per identity: three callers at once get one worker (16 F02).
    let starting = startingNow.get(id);
    if (!starting) {
      starting = start(id, scope).finally(() => startingNow.delete(id));
      startingNow.set(id, starting);
    }
    return starting;
  }

  /** The worker's side of a call: over its socket, and back on the subject the request named. Past the deadline nobody is waiting. */
  async function answer(s: Live, m: Message) {
    const left = (m.deadline ?? 0) - Date.now();
    if (left <= 0) return;
    const source = `${s.scope.thread}@${s.scope.release_hash}`;
    try {
      const res = await post(s.socket, m.body, left);
      deps.bus.reply(m, await res.json(), source);
    } catch (error) {
      if ((error as Error).name !== "TimeoutError") deps.bus.reply(m, { error: { message: (error as Error).message } }, source);
    }
  }

  /** One JSON-RPC call, as a request on the bus. Replies are parsed, never trusted, and timeouts count against health. */
  async function call(scope: Scope, method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    // The one way into any worker, so the one place an archived orb is refused (RC9). Orb 0 is
    // no orb: pure code, which has nothing to archive.
    if (scope.orb_id !== 0) {
      const orb = deps.db()?.query("SELECT state FROM orbs WHERE id = ?").get(scope.orb_id) as { state: string } | null | undefined;
      if (orb?.state === "archived") throw new ThreadUnavailable(`orb ${scope.orb_id} is archived, so nothing runs for it`);
    }
    const s = await get(scope);
    let body: { result?: unknown; error?: { message?: string } };
    s.calls++;
    s.usedAt = Date.now();
    try {
      body = (await deps.bus.request(callSubject(scope), { jsonrpc: "2.0", id: 1, method, params }, { source: "host", type: "mcp.call", timeoutMs })) as typeof body;
    } catch (error) {
      if (error instanceof NoAnswer) {
        const now = Date.now();
        s.timeouts = [...s.timeouts.filter((t) => now - t < UNHEALTHY_WINDOW_MS), now];
        if (s.timeouts.length >= UNHEALTHY_AFTER && s.state === "ready") setState(s, "unhealthy");
        throw new ThreadUnavailable(`${scope.thread} didn't answer within ${timeoutMs} ms`);
      }
      throw new ThreadUnavailable(`${scope.thread}: ${(error as Error).message}`);
    } finally {
      s.calls--;
      s.usedAt = Date.now();
    }
    s.timeouts = [];
    if (s.state === "unhealthy") setState(s, "ready");
    if (body.error) throw new ThreadUnavailable(`${scope.thread}: ${body.error.message ?? "error"}`);
    return body.result;
  }

  return {
    get,
    call,
    stop,

    readiness(): Part {
      return workerdBinary() ? { status: "ready" } : { status: "absent", reason: "workerd isn't installed" };
    },

    list: () =>
      [...live.values()].map((s) => ({
        id: s.id,
        thread: s.scope.thread,
        orb_id: s.scope.orb_id,
        release_hash: s.scope.release_hash,
        state: s.state,
        pid: s.proc.pid,
      })),

    /** The orb's balances, from its network thread, right now. */
    async balancesOf(orbId: number) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const row = d
        .query(
          `SELECT o.sector_id, t.release_hash, t.name FROM orbs o
           JOIN threads t ON t.orb_id = o.id AND t.role = 'network' WHERE o.id = ?`
        )
        .get(orbId) as { sector_id: number; release_hash: string; name: string };
      const result = await call(
        { release_hash: row.release_hash, thread: row.name, orb_id: orbId, sector_id: row.sector_id },
        "resources/read",
        { uri: "balances://orb" }
      );
      const parsed = Balances.safeParse(result);
      if (!parsed.success) throw new ThreadUnavailable(`${row.name} sent balances in the wrong shape`);
      return parsed.data;
    },

    async stopAll() {
      stopped = true;
      clearInterval(idleTimer);
      await Promise.allSettled([...startingNow.values()]);
      await Promise.all([...live.values()].map(stop));
    },

    /** Stops an orb's workers, or just one thread's. Nothing may run for what was removed. */
    async stopFor(orbId: number, thread?: string) {
      const going = [...live.values()].filter((s) => s.scope.orb_id === orbId && (!thread || s.scope.thread === thread));
      await Promise.all(going.map(stop));
    },

    /**
     * Workers whose host died. We hold the data folder's lock, so any worker running from our
     * folder isn't ours. Finding them by command line, not by a record, means a crash between
     * starting one and writing it down can't leave one behind, and a reused pid can't match.
     */
    async reapOrphans() {
      const listed = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout;
      const marker = `workerd serve ${root}/`;
      for (const line of listed.split("\n")) {
        if (!line.includes(marker)) continue;
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (pid === process.pid) continue;
        process.kill(pid, "SIGKILL");
        log("sandbox-reaped", { pid });
      }
      rmSync(root, { recursive: true, force: true });
      const sockets = socketFolder(dataDir);
      for (const f of readdirSync(sockets)) rmSync(join(sockets, f), { force: true });
    },
  };
}
export type Sandboxes = ReturnType<typeof createSandboxes>;
