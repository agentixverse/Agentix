import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Capability } from "../capabilities/report";
import { canonicalHash, sha256 } from "../infrastructure/canonical";
import { sandboxMachine, type SandboxState } from "../lifecycle/machines";
import { loadRelease } from "../threads/releases";
import { workerdConfig } from "./config";

export class ThreadUnavailable extends Error {}

export type Scope = { release_hash: string; thread: string; orb_id: number; sector_id: number };

export const Money = z.strictObject({
  amount: z.string().regex(/^-?\d+$/),
  asset: z.string().min(1),
  decimals: z.number().int().min(0).max(36),
});
export const Balances = z.object({
  address: z.string().nullable().optional(),
  simulated: z.boolean().optional(),
  as_of: z.number().int().positive(),
  balances: z.array(Money),
});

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
  timeouts: number[];
};

type Record_ = { id: string; pid: number; owner: number; socket: string; hostSocket: string };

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

export function createSandboxes(deps: {
  dataDir: string;
  db: () => Database | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const { dataDir, log } = deps;
  const root = join(dataDir, "sandboxes");
  const live = new Map<string, Live>();
  const startingNow = new Map<string, Promise<Live>>();
  let stopped = false;

  const setState = (s: Live, to: SandboxState) => {
    if (s.state === to) return;
    sandboxMachine.assert(s.state, to);
    s.state = to;
    log("sandbox", { id: s.id.slice(0, 12), thread: s.scope.thread, orb: s.scope.orb_id, state: to });
  };

  // The only way out of a sandbox. It is bound to one thread on one orb when the sandbox starts,
  // and requests carry no ids, so there is nothing to forge (07 F01).
  function hostSide(path: string, scope: Scope) {
    const db = () => {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      return d;
    };
    return Bun.serve({
      unix: path,
      async fetch(req) {
        if (new URL(req.url).pathname !== "/storage") return new Response("not found", { status: 404 });
        if (req.method === "GET") {
          const row = db()
            .query("SELECT data FROM thread_storage WHERE thread = ? AND orb_id = ?")
            .get(scope.thread, scope.orb_id) as { data: string } | null;
          return new Response(row?.data ?? "{}", { headers: { "content-type": "application/json" } });
        }
        if (req.method === "PUT") {
          const text = await req.text();
          if (text.length > 5_000_000) return new Response("too large", { status: 413 });
          try {
            JSON.parse(text);
          } catch {
            return new Response("not JSON", { status: 400 });
          }
          db()
            .query(
              `INSERT INTO thread_storage (thread, orb_id, data, updated_at) VALUES (?, ?, ?, ?)
               ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
            )
            .run(scope.thread, scope.orb_id, text, Date.now());
          return new Response(null, { status: 204 });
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
    const { manifest, files } = loadRelease(dataDir, scope.release_hash);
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
    for (const [path, text] of Object.entries(files)) {
      if (!path.startsWith("logic/") || !path.endsWith(".js")) continue;
      const name = path.slice("logic/".length);
      mkdirSync(dirname(join(dir, "logic", name)), { recursive: true });
      writeFileSync(join(dir, "logic", name), text);
      modules.push(name);
    }
    if (!modules.includes("worker.js")) throw new ThreadUnavailable(`${scope.thread} has no logic/worker.js`);

    const wantsStorage = manifest.permissions.includes("storage");
    writeFileSync(join(dir, "scope.json"), JSON.stringify({ orb_id: scope.orb_id, sector_id: scope.sector_id }));
    writeFileSync(join(dir, "config.capnp"), workerdConfig({ modules, socket, hostSocket: wantsStorage ? hostSocket : null }));

    const hostServer = wantsStorage ? hostSide(hostSocket, scope) : null;
    const proc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
      stdout: "ignore",
      stderr: "pipe",
      env: {}, // nothing of the host's environment goes in (RC10)
      cwd: dir,
    });
    const s: Live = { id, scope, state: "starting", proc, socket, dir, hostServer, timeouts: [] };
    writeFileSync(
      join(dir, "record.json"),
      JSON.stringify({ id, pid: proc.pid, owner: process.pid, socket, hostSocket } satisfies Record_)
    );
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
      if (s.state === "stopped" || s.state === "stopping") return;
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
    live.set(id, s);
    return s;
  }

  function cleanup(s: Live) {
    s.hostServer?.stop(true);
    s.hostServer = null;
    rmSync(s.socket, { force: true });
    rmSync(`${s.socket.slice(0, -2)}.h`, { force: true });
    rmSync(s.dir, { recursive: true, force: true });
  }

  // Waits for the exit and escalates, instead of signalling and forgetting (16 F02).
  async function stop(s: Live) {
    if (s.state === "stopped") return;
    // A sandbox still starting goes straight to `stopped`, as the diagram draws it.
    if (s.state === "ready" || s.state === "unhealthy") setState(s, "stopping");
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
    if (running) return running;
    // One in-flight start per identity: three callers at once get one worker (16 F02).
    let starting = startingNow.get(id);
    if (!starting) {
      starting = start(id, scope).finally(() => startingNow.delete(id));
      startingNow.set(id, starting);
    }
    return starting;
  }

  /** One JSON-RPC call. Replies are parsed, never trusted, and timeouts count against health. */
  async function call(scope: Scope, method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    const s = await get(scope);
    let body: { result?: unknown; error?: { message?: string } };
    try {
      const res = await post(s.socket, { jsonrpc: "2.0", id: 1, method, params }, timeoutMs);
      body = (await res.json()) as typeof body;
    } catch (error) {
      if ((error as Error).name === "TimeoutError") {
        const now = Date.now();
        s.timeouts = [...s.timeouts.filter((t) => now - t < UNHEALTHY_WINDOW_MS), now];
        if (s.timeouts.length >= UNHEALTHY_AFTER && s.state === "ready") setState(s, "unhealthy");
        throw new ThreadUnavailable(`${scope.thread} didn't answer within ${timeoutMs} ms`);
      }
      throw new ThreadUnavailable(`${scope.thread}: ${(error as Error).message}`);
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

    capability(): Capability {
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
      await Promise.allSettled([...startingNow.values()]);
      await Promise.all([...live.values()].map(stop));
    },

    /**
     * Workers whose host died. We hold the data folder's lock, so any record here isn't ours.
     * Before killing, the pid must still be that worker: a reused pid is someone else's process,
     * and a decline is logged, because a guard that refuses mustn't look like nothing to do.
     */
    async reapOrphans() {
      if (!existsSync(root)) return;
      for (const name of readdirSync(root)) {
        const dir = join(root, name);
        const path = join(dir, "record.json");
        if (existsSync(path)) {
          let record: Record_ | null = null;
          try {
            record = JSON.parse(readFileSync(path, "utf8")) as Record_;
          } catch {}
          if (record) {
            const command = spawnSync("ps", ["-p", String(record.pid), "-o", "command="], { encoding: "utf8" }).stdout.trim();
            if (command.includes("workerd") && command.includes(record.id)) {
              process.kill(record.pid, "SIGKILL");
              log("sandbox-reaped", { id: record.id.slice(0, 12), pid: record.pid });
            } else if (command) {
              log("sandbox-not-reaped", { id: record.id.slice(0, 12), pid: record.pid, saw: command.slice(0, 100) });
            }
            rmSync(record.socket, { force: true });
            rmSync(record.hostSocket, { force: true });
          }
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },

  };
}
export type Sandboxes = ReturnType<typeof createSandboxes>;
