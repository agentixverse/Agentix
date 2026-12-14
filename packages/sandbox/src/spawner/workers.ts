import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { Statement as SpecStatement } from "@agentix/spec";
import { AssetList, MODES } from "@agentix/modes";
import {
  isOneOf,
  row,
  rows,
  SANDBOX_ENDING,
  SANDBOX_STOPPABLE,
  sandboxMachine,
  sha256,
  type SandboxState,
} from "@agentix/kernel";
import { instrumentIn } from "../threads/market";
import { createSecrets, resolveMasterKey, SecretRefused, type Secrets } from "../bindings/secrets";
import { threadKit } from "../threads/paper/build";
import { BINDINGS, type BindingName } from "../bindings/host";
import { byHash, loadRelease } from "../registry/releases";
import { isSimulated, kindOf, type Manifest } from "../threads/manifest";
import { onPaper } from "../threads/paper";
import { createGates, type Gates } from "../bindings/outbound";
import { workerdConfig } from "./config";
import { connectKit, type KitHost, type KitLink } from "./kit";
import type { Delivered } from "../bindings/tools";
import { declaredLength, readCapped } from "../bindings/storage";

export type ReadinessPart = { status: "ready" } | { status: "absent"; reason: string };

export class ThreadUnavailable extends Error {}

const ErrorKind = z.enum(["rate_limited", "unauthorized", "venue_down", "refused"]);
export type ErrorKind = z.infer<typeof ErrorKind>;
const ThreadSaid = z.object({ kind: ErrorKind, retry_after_ms: z.number().int().positive().optional() });

/** A thread that said why. A subclass, so whoever only cares that it failed needs nothing new. */
export class ThreadSaysNo extends ThreadUnavailable {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly retryAfterMs?: number,
    readonly shutSince?: number,
  ) {
    super(message);
  }
}

export type Scope =
  | { kind?: "instance"; instance_id: number; release_hash: string; thread: string; orb_id: number | null; sector_id: number }
  | { kind: "public"; release_hash: string; thread: string; instance_id?: undefined; orb_id?: null; sector_id?: undefined };
export type SandboxMode = "fork" | "live";

/**
 * Resolves sandbox runtime mode and host-side capability gates for a thread.
 * A real network thread in a paper sector runs in `fork` mode and NEVER receives live secrets;
 * a public worker NEVER receives secrets, private storage, fills, or paper account.
 */
export function resolveSandboxRuntime(
  manifest: Manifest,
  sectorMode: string | null,
  opts: { onPaperOrb: boolean; isPublic?: boolean },
) {
  if (opts.isPublic) {
    const mode: SandboxMode = "live";
    return {
      mode,
      fork: false,
      can: {
        storage: false,
        secrets: false,
        fills: false,
        account: false,
        store: manifest.permissions.includes("store"),
      },
    };
  }
  const fork = sectorMode === "paper" && !isSimulated(manifest);
  const mode: SandboxMode = fork ? "fork" : "live";
  const can = {
    storage: manifest.permissions.includes("storage::isolated"),
    secrets: (kindOf(manifest) === "data" || !fork) && manifest.permissions.includes("secrets"),
    fills: manifest.permissions.includes("journal:fills"),
    account: opts.onPaperOrb,
    store: manifest.permissions.includes("store"),
  };
  return { mode, fork, can };
}

export const Statement = SpecStatement;
export type Statement = z.infer<typeof Statement>;

const SecretCall = z.object({
  op: z.enum(["get", "put", "delete", "list"]),
  name: z.string().optional(),
  value: z.string().optional(),
});
const STORAGE_MAX_BYTES = 128 * 1024 * 1024;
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
  stopping: Promise<void> | null;
  calls: number;
  usedAt: number;
  kit: KitLink | null;
};

export function workerdBinary(): string | null {
  try {
    const pkg = createRequire(import.meta.url).resolve("workerd/package.json");
    const bin = join(dirname(pkg), "bin", "workerd");
    return existsSync(bin) ? bin : null;
  } catch {
    return null;
  }
}

/** A thread's store holds at most 100 MiB across its keys. */
export const STORE_QUOTA_BYTES = 100 * 1024 * 1024;

const storeFull = (thread: string, quota: number) => `${thread}'s store is full: a thread keeps at most ${quota} bytes`;

/** The store's routes, for one thread: one store per thread, whatever orb its sandbox is for. */
export async function storeRoute(
  d: Database,
  thread: string,
  req: Request,
  opts?: { quota?: number; readOnly?: boolean } | number,
): Promise<Response> {
  const quota = typeof opts === "number" ? opts : (opts?.quota ?? STORE_QUOTA_BYTES);
  const readOnly = typeof opts === "object" && opts?.readOnly === true;
  const url = new URL(req.url);
  if (url.pathname === "/store/keys") {
    const prefix = url.searchParams.get("prefix") ?? "";
    const keys = rows(
      z.object({ key: z.string() }),
      d.query("SELECT key FROM thread_store WHERE thread = ? AND substr(key, 1, length(?)) = ? ORDER BY key").all(thread, prefix, prefix),
    );
    return Response.json(keys.map((k) => k.key));
  }
  const key = url.searchParams.get("key");
  if (!key) return new Response("a store key is required", { status: 400 });
  if (req.method === "GET") {
    const found = row(
      z.object({ value: z.string(), version: z.number() }),
      d.query("SELECT value, version FROM thread_store WHERE thread = ? AND key = ?").get(thread, key),
    );
    return found
      ? new Response(found.value, { headers: { etag: String(found.version) } })
      : new Response("not found", { status: 404, headers: { etag: "0" } });
  }
  if (req.method === "DELETE") {
    if (readOnly) return new Response("store is read-only in a test", { status: 403 });
    d.query("DELETE FROM thread_store WHERE thread = ? AND key = ?").run(thread, key);
    return new Response(null, { status: 204 });
  }
  if (req.method === "PUT") {
    if (readOnly) return new Response("store is read-only in a test", { status: 403 });
    const value = await readCapped(req.body, declaredLength(req.headers), quota);
    if (value === null) return new Response(storeFull(thread, quota), { status: 507 });
    const size = Buffer.byteLength(value) + Buffer.byteLength(key);
    const expected = req.headers.get("if-match");
    const result = d.transaction((): { status: 200; version: number } | { status: 412 } | { status: 507 } => {
      const existing = row(
        z.object({ version: z.number(), size: z.number() }),
        d.query("SELECT version, size FROM thread_store WHERE thread = ? AND key = ?").get(thread, key),
      );
      const currentVersion = existing ? String(existing.version) : "0";
      if (expected !== null && expected !== currentVersion) return { status: 412 };
      const used =
        row(
          z.object({ n: z.number() }),
          d.query("SELECT COALESCE(SUM(size), 0) AS n FROM thread_store WHERE thread = ? AND key != ?").get(thread, key),
        )?.n ?? 0;
      if (used + size > quota) return { status: 507 };
      if (existing) {
        const nextVersion = existing.version + 1;
        d.query("UPDATE thread_store SET value = ?, size = ?, updated_at = ?, version = version + 1 WHERE thread = ? AND key = ?").run(
          value,
          size,
          Date.now(),
          thread,
          key,
        );
        return { status: 200, version: nextVersion };
      }
      d.query("INSERT INTO thread_store (thread, key, value, size, updated_at, version) VALUES (?, ?, ?, ?, ?, 1)").run(
        thread,
        key,
        value,
        size,
        Date.now(),
      );
      return { status: 200, version: 1 };
    })();
    if (result.status === 412) return new Response("someone else wrote first", { status: 412 });
    if (result.status === 507) return new Response(storeFull(thread, quota), { status: 507 });
    return new Response(null, { status: 200, headers: { etag: String(result.version) } });
  }
  return new Response("method not allowed", { status: 405 });
}

const READ_TOOLS = new Set(["bars", "quote", "quotes", "depth", "mark", "funding", "items", "assets", "instruments", "status", "statement"]);

/** A data folder's socket folder: in tmpdir when short enough for macOS 104-char Unix socket limit, else /tmp. */
export function socketFolderPath(dataDir: string): string {
  return join(tmpdir().length < 30 ? tmpdir() : "/tmp", `agx-${sha256(dataDir).slice(0, 12)}`);
}

export function socketFolder(dataDir: string): string {
  const dir = socketFolderPath(dataDir);
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const s = lstatSync(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid!() || (s.mode & 0o077) !== 0) {
    throw new Error(`${dir} isn't a private folder of ours`);
  }
  chmodSync(dir, 0o700);
  return dir;
}

export function threadEnvFor(threadName: string, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const prefix = `AGENTIX_THREAD_${threadName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_`;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(prefix)) continue;
    if (typeof value !== "string" || value.length === 0) continue;
    const stripped = key.slice(prefix.length);
    if (stripped.length === 0) continue;
    out[stripped] = value;
  }
  return out;
}

export function createSandboxes(deps: {
  dataDir: string;
  db: () => Database | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
  onHealth?: (scope: Scope, unhealthy: boolean) => void;
  onThreadSaid?: (scope: Scope, kind: "unauthorized" | "venue_down", standing: boolean) => void;
  idleMs?: number;
  devMode?: boolean;
  offline?: boolean;
  storeReadOnly?: boolean;
  secrets?: Secrets;
  masterKey?: string | null;
  gateMaxMs?: number;
  gates?: Gates;
  kit?: Omit<KitHost, "log">;
}) {
  const { dataDir, log } = deps;
  const secrets =
    deps.secrets ??
    createSecrets({ db: deps.db, masterKey: () => resolveMasterKey(dataDir, deps.masterKey ?? process.env.AGENTIX_MASTER_KEY) });
  const root = join(dataDir, "sandboxes");
  const live = new Map<string, Live>();
  const spawned = new Set<ReturnType<typeof Bun.spawn>>();
  const killWorkers = () => {
    for (const p of spawned) {
      try {
        p.kill("SIGKILL");
      } catch {}
    }
  };
  let socketsRemoved = false;
  const removeSocketFolder = () => {
    const dir = socketFolderPath(dataDir);
    if (!existsSync(dir)) return;
    const s = lstatSync(dir);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid!()) return;
    rmSync(dir, { recursive: true, force: true });
  };
  const gates =
    deps.gates ??
    createGates({
      maxMs: deps.gateMaxMs,
      log,
      onPaper: (orbId) => {
        const d = deps.db();
        return !!d && onPaper(d, orbId);
      },
    });
  const gateMaxMs = gates.maxMs;
  const gateKey = (s: Pick<Scope, "thread" | "orb_id">): { thread: string; orb_id: number } => ({
    thread: s.thread,
    orb_id: s.orb_id ?? 0,
  });
  const shut = (s: Pick<Scope, "thread" | "orb_id">) => gates.shut(gateKey(s));
  const said = new Map<string, "unauthorized" | "venue_down">();
  const startingNow = new Map<string, Promise<Live>>();
  const drainingNow = new Map<string, Promise<void>>();
  let stopped = false;

  const idleMs = deps.idleMs ?? 60_000;
  const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const s of live.values()) {
      const hasNoOrb = s.scope.kind === "public" || s.scope.orb_id === null || s.scope.orb_id === 0;
      const hasWanted = s.scope.kind === "instance" && (deps.kit?.rooms.wanted(s.scope.instance_id).length ?? 0) > 0;
      if (hasNoOrb && !hasWanted && s.state === "ready" && !s.calls && now - s.usedAt > idleMs) void stop(s);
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

  function hostSide(
    path: string,
    scope: Scope,
    can: { storage: boolean; secrets: boolean; fills: boolean; account: boolean; store: boolean },
  ) {
    const db = () => {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      return d;
    };
    return Bun.serve({
      unix: path,
      async fetch(req) {
        const { pathname } = new URL(req.url);
        if ((pathname === "/store" || pathname === "/store/keys") && can.store) {
          return storeRoute(db(), scope.thread, req, { readOnly: deps.storeReadOnly });
        }
        if (pathname === "/fills" && can.fills && req.method === "GET") {
          if (scope.kind === "public" || scope.orb_id === null) return Response.json([]);
          const rows_ = db()
            .query(
              `SELECT j.content FROM journal j JOIN actions a ON a.id = j.cause
               WHERE j.type = 'fill' AND a.orb_id = ? ORDER BY j.seq`,
            )
            .all(scope.orb_id) as { content: string }[];
          return Response.json(rows_.flatMap((r) => (JSON.parse(r.content) as { moved?: unknown[] }).moved ?? []));
        }
        if (pathname === "/secrets" && req.method === "POST") {
          if (scope.kind === "public") return Response.json({ error: "this needs an instance" }, { status: 403 });
          if (!can.secrets) return new Response("not found", { status: 404 });
          const asked = SecretCall.safeParse(await req.json().catch(() => null));
          if (!asked.success) return Response.json({ error: "that isn't a secrets call" }, { status: 400 });
          const whose = { instance_id: scope.instance_id };
          const { op, name, value } = asked.data;
          try {
            if (op === "list") return Response.json({ result: secrets.list(whose) });
            if (op === "get") return Response.json({ result: await secrets.get(whose, name ?? "") });
            if (op === "delete") secrets.delete(whose, name ?? "");
            else await secrets.put(whose, name ?? "", value ?? "");
            return Response.json({ result: null });
          } catch (error) {
            if (error instanceof SecretRefused) return Response.json({ error: error.message }, { status: 400 });
            throw error;
          }
        }
        const account = pathname === "/account" && can.account;
        if (!account && (pathname !== "/storage" || !can.storage)) return new Response("not found", { status: 404 });
        if (scope.kind === "public") return new Response("this needs an instance", { status: 403 });
        const kind = account ? "paper" : "thread";
        const stored = () =>
          db()
            .query("SELECT data, version FROM instance_storage WHERE instance_id = ? AND kind = ?")
            .get(scope.instance_id, kind) as { data: string; version: number } | null;
        if (req.method === "GET") {
          const row_ = stored();
          return new Response(row_?.data ?? "{}", {
            headers: { "content-type": "application/json", etag: `"${row_?.version ?? 0}"` },
          });
        }
        if (req.method === "PUT") {
          const match = req.headers.get("if-match");
          if (!match) return new Response("a write needs If-Match", { status: 428 });
          const text = await readCapped(req.body, declaredLength(req.headers), STORAGE_MAX_BYTES);
          if (text === null) {
            return new Response(`too large: a write holds at most ${STORAGE_MAX_BYTES} bytes (128 MiB)`, { status: 413 });
          }
          try {
            JSON.parse(text);
          } catch {
            return new Response("not JSON", { status: 400 });
          }
          const expected = Number(match.replaceAll('"', ""));
          const next = db()
            .transaction(() => {
              const version = stored()?.version ?? 0;
              if (version !== expected) return null;
              db()
                .query(
                  `INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT (instance_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, version = excluded.version`,
                )
                .run(scope.instance_id, kind, text, Date.now(), version + 1);
              return version + 1;
            })
            .immediate();
          if (next === null) return new Response("someone else wrote first", { status: 412 });
          return new Response(null, { status: 204, headers: { etag: `"${next}"` } });
        }
        return new Response("method not allowed", { status: 405 });
      },
    });
  }

  async function start(id: string, scope: Scope): Promise<Live> {
    const binary = workerdBinary();
    if (!binary) throw new ThreadUnavailable("workerd isn't installed");
    const d = deps.db();
    if (d && byHash(d, scope.release_hash)?.state === "revoked") {
      throw new ThreadUnavailable(`${scope.thread}: you revoked your trust in this release, so it can't run`);
    }
    let release;
    try {
      release = loadRelease(dataDir, scope.release_hash);
    } catch (error) {
      throw new ThreadUnavailable(`${scope.thread}: ${(error as Error).message}`);
    }
    const { manifest, files } = release;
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
      if (!path.startsWith("logic/") || !(path.endsWith(".js") || path.endsWith(".wasm"))) continue;
      const name = path.slice("logic/".length);
      mkdirSync(dirname(join(dir, "logic", name)), { recursive: true });
      writeFileSync(join(dir, "logic", name), bytes);
      modules.push(name);
    }
    if (!modules.includes("worker.js")) throw new ThreadUnavailable(`${scope.thread} has no logic/worker.js`);
    if (!deps.kit) throw new ThreadUnavailable(`${scope.thread}: this host has no router for agentix:thread`);

    const isPublic = scope.kind === "public";
    const sectorMode =
      !isPublic && d ? (row(z.object({ mode: z.string() }), d.query("SELECT mode FROM sectors WHERE id = ?").get(scope.sector_id))?.mode ?? null) : null;
    const onPaperOrb = !isPublic && scope.orb_id !== null && !!deps.db() && onPaper(deps.db()!, scope.orb_id);
    const isNetworkThread =
      !isPublic &&
      scope.orb_id !== null &&
      !!deps.db()?.query("SELECT 1 FROM orbs WHERE id = ? AND instance_id = ?").get(scope.orb_id, scope.instance_id);
    const { mode, can } = resolveSandboxRuntime(manifest, sectorMode, { onPaperOrb, isPublic });
    const bindings: BindingName[] = [
      ...(can.storage ? (["storage"] as const) : []),
      ...(can.secrets ? (["secrets"] as const) : []),
      ...(can.fills ? (["fills"] as const) : []),
      ...(can.account ? (["account"] as const) : []),
      ...(can.store ? (["store"] as const) : []),
    ];
    mkdirSync(join(dir, "ext"), { recursive: true });
    for (const b of bindings) writeFileSync(join(dir, "ext", `${b}.js`), BINDINGS[b]);
    const kit = await threadKit();
    for (const [name, text] of Object.entries(kit.modules)) writeFileSync(join(dir, "ext", `${name}.js`), text);

    let paper: { speaks: boolean } | null = null;
    if (onPaperOrb) {
      for (const [name, text] of Object.entries(kit.paper)) {
        writeFileSync(join(dir, "logic", name), text);
        modules.push(name);
      }
      paper = { speaks: isNetworkThread };
      const modes: Record<string, { name: string; fills: unknown }> = {};
      for (const name of Object.keys(manifest.capabilities.trade ?? {})) {
        const m = MODES[name];
        if (!m) continue;
        modes[name] = { name: m.name, fills: m.test?.fills ?? null };
      }
      writeFileSync(
        join(dir, "paper.json"),
        JSON.stringify({ thread: scope.thread, speaks: paper.speaks, market: manifest.capabilities.market_data ?? null, modes }),
      );
    }
    writeFileSync(
      join(dir, "logic", "kit-entry.js"),
      `export { default } from "./${paper ? "paper-entry.js" : "worker.js"}";\nexport { KitObject } from "agentix:thread";\n`,
    );
    modules.push("kit-entry.js");
    const wantsHost = bindings.length > 0;
    writeFileSync(
      join(dir, "scope.json"),
      JSON.stringify(
        scope.kind === "public"
          ? { mode: "public" }
          : { instance_id: scope.instance_id, orb_id: scope.orb_id, sector_id: scope.sector_id, mode },
      ),
    );
    writeFileSync(join(dir, "thread-env.json"), JSON.stringify(threadEnvFor(scope.thread)));
    writeFileSync(
      join(dir, "config.capnp"),
      workerdConfig({
        modules,
        socket,
        hostSocket: wantsHost ? hostSocket : null,
        bindings,
        kit: Object.keys(kit.modules),
        paper: !!paper,
        mode,
        outbound: manifest.hosts.length && !deps.offline ? (deps.devMode ? "dev" : "public") : null,
      }),
    );

    const hostServer = wantsHost ? hostSide(hostSocket, scope, can) : null;
    const proc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
      stdout: "ignore",
      stderr: "pipe",
      env: {},
      cwd: dir,
    });
    spawned.add(proc);
    void proc.exited.then(() => spawned.delete(proc));
    const s: Live = {
      id,
      scope,
      state: "starting",
      proc,
      socket,
      dir,
      hostServer,
      timeouts: [],
      stopping: null,
      calls: 0,
      usedAt: Date.now(),
      kit: null,
    };
    log("sandbox", { id: id.slice(0, 12), thread: scope.thread, orb: scope.orb_id, state: "starting", pid: proc.pid });

    let stderr = "";
    (async () => {
      for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
        const text = new TextDecoder().decode(chunk);
        stderr = (stderr + text).slice(-2000);
        log("sandbox-stderr", { id: id.slice(0, 12), text: text.slice(0, 500) });
      }
    })();

    void proc.exited.then(() => {
      if (isOneOf(SANDBOX_ENDING, s.state)) return;
      setState(s, "stopped");
      cleanup(s);
      if (live.get(id) === s) live.delete(id);
    });

    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      if (s.state === "stopped") {
        throw new ThreadUnavailable(`${scope.thread} failed to start: ${stderr.trim().slice(0, 300) || "it exited"}`);
      }
      try {
        const res = await fetch("http://thread/kit/hello", { signal: AbortSignal.timeout(500), unix: socket });
        const hello = z.object({ kit: z.literal(1) }).safeParse(await res.json().catch(() => null));
        if (hello.success) break;
        throw new ThreadUnavailable(`${scope.thread} doesn't speak agentix:thread`);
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

    try {
      s.kit = await connectKit({
        socket,
        thread: scope.thread,
        orb: scope.orb_id ?? 0,
        instanceId: scope.kind === "instance" ? scope.instance_id : null,
        source: `${scope.thread}@${manifest.version}`,
        manifest,
        host: { ...deps.kit!, log },
        paper: onPaperOrb,
      });
    } catch (error) {
      await stop(s);
      throw new ThreadUnavailable(`${scope.thread}: ${error instanceof Error ? error.message : String(error)}`);
    }
    setState(s, "ready");
    live.set(id, s);
    return s;
  }

  function cleanup(s: Live) {
    s.kit?.close();
    s.kit = null;
    s.hostServer?.stop(true);
    s.hostServer = null;
    rmSync(s.socket, { force: true });
    rmSync(`${s.socket.slice(0, -2)}.h`, { force: true });
    rmSync(s.dir, { recursive: true, force: true });
  }

  function statementScope(d: Database, orbId: number): Scope | null {
    const row_ = row(
      z.object({ instance_id: z.number(), release_hash: z.string(), thread: z.string(), sector_id: z.number() }),
      d
        .query(
          `SELECT i.id AS instance_id, i.release_hash, i.thread, o.sector_id
           FROM orbs o JOIN instances i ON i.id = o.instance_id
           WHERE o.id = ? AND i.state = 'attached'`,
        )
        .get(orbId),
    );
    if (!row_) return null;
    return {
      kind: "instance",
      instance_id: row_.instance_id,
      release_hash: row_.release_hash,
      thread: row_.thread,
      orb_id: orbId,
      sector_id: row_.sector_id,
    };
  }

  function stop(s: Live): Promise<void> {
    s.stopping ??= stopNow(s);
    return s.stopping;
  }

  async function stopNow(s: Live) {
    if (s.state === "stopped") return;
    if (isOneOf(SANDBOX_STOPPABLE, s.state)) setState(s, "stopping");
    s.kit?.close();
    s.kit = null;
    s.hostServer?.stop(true);
    s.hostServer = null;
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

  async function drainAndStop(s: Live) {
    const deadline = Date.now() + CALL_TIMEOUT_MS;
    while (s.calls > 0 && s.state !== "stopped" && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    await stop(s);
  }

  async function get(scope: Scope): Promise<Live> {
    if (stopped) throw new ThreadUnavailable("the host is stopping");
    const id = scope.kind === "public" ? `public-${scope.release_hash}` : `instance-${scope.instance_id}`;
    const running = live.get(id);
    if (running && !running.stopping && running.scope.release_hash === scope.release_hash) return running;
    if (running) {
      if (running.scope.release_hash !== scope.release_hash && !running.stopping) {
        let draining = drainingNow.get(id);
        if (!draining) {
          draining = drainAndStop(running).finally(() => drainingNow.delete(id));
          drainingNow.set(id, draining);
        }
        await draining;
      } else if (running.stopping) {
        await running.stopping;
      }
    }
    if (stopped) throw new ThreadUnavailable("the host is stopping");
    let starting = startingNow.get(id);
    if (!starting) {
      starting = start(id, scope).finally(() => startingNow.delete(id));
      startingNow.set(id, starting);
    }
    return starting;
  }

  async function call(
    scope: Scope,
    name: string,
    input: unknown,
    timeoutMs = CALL_TIMEOUT_MS,
    o: { urgent?: boolean; ungated?: boolean } = {},
  ): Promise<unknown> {
    if (scope.kind !== "public" && scope.orb_id !== null) {
      const orb = row(z.object({ state: z.string() }), deps.db()?.query("SELECT state FROM orbs WHERE id = ?").get(scope.orb_id) ?? null);
      if (orb?.state === "archived") throw new ThreadUnavailable(`orb ${scope.orb_id} is archived, so nothing runs for it`);
    }
    const gate = shut(scope);
    if (gate && READ_TOOLS.has(name) && !o.urgent && !o.ungated) {
      throw new ThreadSaysNo(
        `${scope.thread} is rate limited for another ${gate.until - Date.now()} ms`,
        "rate_limited",
        gate.until - Date.now(),
        gate.since,
      );
    }
    const s = await get(scope);
    if (!s.kit) throw new ThreadUnavailable(`${scope.thread} has no kit link`);
    s.calls++;
    s.usedAt = Date.now();
    let answer: Delivered;
    try {
      answer = await s.kit.call(name, input, timeoutMs);
    } catch (error) {
      throw new ThreadUnavailable(`${scope.thread}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      s.calls--;
      s.usedAt = Date.now();
    }
    if ("error" in answer) {
      const failed = z.object({ message: z.string().optional(), kind: z.string().optional() }).passthrough().safeParse(answer.error).data ?? {};
      if ("late" in answer && answer.late) {
        const now = Date.now();
        s.timeouts = [...s.timeouts.filter((t) => now - t < UNHEALTHY_WINDOW_MS), now];
        if (s.timeouts.length >= UNHEALTHY_AFTER && s.state === "ready") setState(s, "unhealthy");
        throw new ThreadUnavailable(`${scope.thread} didn't answer within ${timeoutMs} ms`);
      }
      s.timeouts = [];
      if (s.state === "unhealthy") setState(s, "ready");
      const message = `${scope.thread}: ${failed.message ?? "error"}`;
      const why = ThreadSaid.safeParse(answer.error);
      if (!why.success) throw new ThreadUnavailable(message);
      if (why.data.kind === "rate_limited" && !o.ungated) gates.shutFor(gateKey(scope), why.data.retry_after_ms);
      const key = `${scope.thread}:${scope.orb_id ?? 0}`;
      if ((why.data.kind === "unauthorized" || why.data.kind === "venue_down") && scope.orb_id != null) {
        said.set(key, why.data.kind);
        deps.onThreadSaid?.(scope, why.data.kind, true);
      }
      throw new ThreadSaysNo(message, why.data.kind, why.data.retry_after_ms, gates.since(gateKey(scope)));
    }
    s.timeouts = [];
    if (s.state === "unhealthy") setState(s, "ready");
    if (!o.ungated) gates.answered(gateKey(scope));
    const key = `${scope.thread}:${scope.orb_id}`;
    const standing = said.get(key);
    if (standing) {
      said.delete(key);
      deps.onThreadSaid?.(scope, standing, false);
    }
    return answer.output;
  }

  async function ask(
    scope: Scope,
    name: string,
    input: unknown,
    o: { timeoutMs?: number; urgent?: boolean; ungated?: boolean } = {},
  ): Promise<unknown> {
    return call(scope, name, input, o.timeoutMs ?? CALL_TIMEOUT_MS, {
      ...(o.urgent ? { urgent: true } : {}),
      ...(o.ungated ? { ungated: true } : {}),
    });
  }

  async function instrument(scope: Scope, assets: AssetList, o: { timeoutMs?: number; urgent?: boolean } = {}): Promise<unknown> {
    const listed = await ask(scope, "instruments", { assets }, o);
    if (listed === null) return null;
    if (Array.isArray(listed)) return instrumentIn(listed, assets);
    if (typeof listed === "object" && "assets" in listed) return listed;
    throw new ThreadUnavailable(`${scope.thread} answered instruments with something that isn't an instrument or list`);
  }

  return {
    get,
    ask,
    instrument,
    secrets,
    call(scope: Scope, name: string, input: unknown, timeoutMs?: number, o?: { urgent?: boolean; ungated?: boolean }) {
      return call(scope, name, input, timeoutMs, o);
    },
    async tool(scope: Scope, name: string, input: unknown, timeoutMs: number): Promise<Delivered> {
      const s = await get(scope);
      if (!s.kit) throw new ThreadUnavailable(`${scope.thread} has no kit link`);
      s.calls++;
      s.usedAt = Date.now();
      try {
        return await s.kit.call(name, input, timeoutMs);
      } finally {
        s.calls--;
        s.usedAt = Date.now();
      }
    },
    roomsChanged(instanceId: number, wanted?: { room: string; last: number }[]) {
      const s = live.get(`instance-${instanceId}`);
      if (s && s.kit && !s.stopping) {
        s.usedAt = Date.now();
        s.kit.sayRooms();
        return;
      }
      const hasWanted = (wanted?.length ?? deps.kit?.rooms.wanted(instanceId).length ?? 0) > 0;
      if (!hasWanted || stopped) return;
      const d = deps.db();
      if (!d) return;
      const inst = row(
        z.object({ id: z.number(), sector_id: z.number(), thread: z.string(), release_hash: z.string(), orb_id: z.number().nullable() }),
        d
          .query(
            `SELECT i.id, i.sector_id, i.thread, i.release_hash, o.id AS orb_id
             FROM instances i LEFT JOIN orbs o ON o.instance_id = i.id
             WHERE i.id = ? AND i.state = 'attached'`,
          )
          .get(instanceId),
      );
      if (!inst) return;
      void get({
        kind: "instance",
        instance_id: inst.id,
        release_hash: inst.release_hash,
        thread: inst.thread,
        orb_id: inst.orb_id,
        sector_id: inst.sector_id,
      }).catch((error) => {
        if (!stopped) {
          log("sandbox-cold-start-failed", {
            instance_id: instanceId,
            thread: inst.thread,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    gateOf: (s: Pick<Scope, "thread" | "orb_id">) => {
      const gate = shut(s);
      return gate && { left_ms: gate.until - Date.now(), since: gate.since };
    },
    gateMaxMs,
    stop,

    readiness(): ReadinessPart {
      return workerdBinary() ? { status: "ready" } : { status: "absent", reason: "workerd isn't installed" };
    },

    list: () =>
      [...live.values()].map((s) => ({
        id: s.id,
        thread: s.scope.thread,
        orb_id: s.scope.orb_id,
        instance_id: s.scope.kind === "instance" ? s.scope.instance_id : null,
        release_hash: s.scope.release_hash,
        state: s.state,
        pid: s.proc.pid,
        in_flight_calls: s.calls,
      })),

    async listening(orbId: number) {
      const d = deps.db();
      if (!d || stopped) return;
      const scope = statementScope(d, orbId);
      if (!scope || scope.kind === "public") return;
      if (!(byHash(d, scope.release_hash)?.manifest.listens?.length || onPaper(d, orbId))) return;
      await get(scope).catch((error) => log("listener-failed", { thread: scope.thread, orb: orbId, reason: (error as Error).message }));
    },

    statementSaid(orbId: number, why: { kind: string; retry_after_ms?: number | undefined } | null) {
      const d = deps.db();
      const scope = d ? statementScope(d, orbId) : null;
      if (!scope) return;
      const key = `${scope.thread}:${scope.orb_id}`;
      if (!why) {
        gates.answered(gateKey(scope));
        const standing = said.get(key);
        if (standing) {
          said.delete(key);
          deps.onThreadSaid?.(scope, standing, false);
        }
        return;
      }
      if (why.kind === "rate_limited") gates.shutFor(gateKey(scope), why.retry_after_ms);
      if (why.kind === "unauthorized" || why.kind === "venue_down") {
        said.set(key, why.kind);
        deps.onThreadSaid?.(scope, why.kind, true);
      }
    },

    statementGateSince(orbId: number) {
      const d = deps.db();
      const scope = d ? statementScope(d, orbId) : null;
      return scope ? (shut(scope)?.since ?? null) : null;
    },

    async statementOf(orbId: number, after: string | null, o: { urgent?: boolean } = {}): Promise<Statement> {
      const d = deps.db();
      if (!d) throw new ThreadUnavailable("the database is closed");
      const scope = statementScope(d, orbId);
      if (!scope) throw new ThreadUnavailable(`no orb ${orbId}`);
      const reply = Statement.safeParse(await ask(scope, "statement", after ? { after } : {}, o));
      if (!reply.success) throw new ThreadUnavailable(`${scope.thread} sent its statement in the wrong shape`);
      return reply.data;
    },

    async paperDrill(orbId: number, drill: unknown) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue) throw new ThreadUnavailable("only a paper orb runs drills");
      return call(venue, "drill", drill);
    },

    async openPaperAccount(orbId: number) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue || venue.kind === "public") return;
      const c = byHash(d, venue.release_hash)?.manifest.capabilities;
      if (c?.instruments && c.market_data) {
        const listed = z.array(z.object({ assets: AssetList })).safeParse(await ask(venue, "instruments", {}));
        const first = listed.success ? listed.data[0]?.assets : undefined;
        if (!first) throw new ThreadUnavailable(`${venue.thread} lists nothing without a login`);
        const now = Date.now();
        if (c.market_data.quotes) await ask(venue, "quote", { assets: first });
        else await ask(venue, "bars", { assets: first, interval: c.market_data.intervals![0], from: now - 86_400_000, to: now });
      }
      const orb = row(z.object({ paper: z.string().nullable() }), d.query("SELECT paper FROM orbs WHERE id = ?").get(orbId));
      await call(venue, "open_account", JSON.parse(orb?.paper ?? "{}"));
    },

    async paperDeposit(orbId: number, id: string, money: unknown[]) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue) throw new ThreadUnavailable("only a paper orb takes a deposit here");
      return call(venue, "deposit", { id, money });
    },

    killWorkers() {
      killWorkers();
      if (!socketsRemoved) removeSocketFolder();
    },

    async stopAll() {
      stopped = true;
      clearInterval(idleTimer);
      try {
        await Promise.allSettled([...startingNow.values()]);
        await Promise.all([...live.values()].map(stop));
      } finally {
        killWorkers();
        await Promise.allSettled([...spawned].map((p) => p.exited));
        socketsRemoved = true;
        removeSocketFolder();
      }
    },

    async stopFor(orbId: number, thread?: string) {
      const going = [...live.values()].filter((s) => s.scope.orb_id === orbId && (!thread || s.scope.thread === thread));
      await Promise.all(going.map(stop));
    },

    async stopRelease(hash: string) {
      await Promise.all([...live.values()].filter((s) => s.scope.release_hash === hash).map(stop));
    },

    async reapOrphans() {
      const listed = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout;
      const marker = `workerd serve ${root}/`;
      const composerMarker = `workerd serve ${dataDir}/`;
      for (const line of listed.split("\n")) {
        if (!line.includes(marker) && !line.includes(composerMarker)) continue;
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (pid === process.pid) continue;
        process.kill(pid, "SIGKILL");
        log("sandbox-reaped", { pid });
      }
      rmSync(root, { recursive: true, force: true });
      removeSocketFolder();
    },
  };
}
export type Sandboxes = ReturnType<typeof createSandboxes>;
