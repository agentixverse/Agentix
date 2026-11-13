import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { Statement as SpecStatement } from "@agentix/spec";
import { AssetList, assetsPath } from "../modes/assets";
import { instrumentIn } from "../threads/market";
import { BrokenRule } from "@agentix/kernel";
import { declared, matches, MONEY_READS } from "../threads/gateway";
import { createSecrets, keychainKey, SecretRefused, type Secrets } from "./secrets";
import { threadKit } from "../threads/kit/build";
import { decode, mcpHeaders, mcpRequest, MCP_VERSION, speaksOurs, type Decoded } from "../threads/mcp";
import { type Bus, type Message, NoAnswer, subjectMatches } from "../infrastructure/bus";
import { BINDINGS, type BindingName } from "./bindings";
import { canonicalHash, isOneOf, MoneyWire, row, rows, sha256 } from "@agentix/kernel";
import type { Part } from "../composition/readiness";
import { SANDBOX_ENDING, SANDBOX_STOPPABLE, sandboxMachine, type SandboxState } from "../lifecycle/machines";
import { byHash, loadRelease } from "../threads/releases";
import { onPaper } from "../threads/paper";
import { createGates, type Gates } from "../infrastructure/gate";
import { workerdConfig } from "./config";
import { connectKit, type KitHost, type KitLink } from "./kit";

export class ThreadUnavailable extends Error {}

// Why a thread couldn't answer, in its own words (docs/reference/threads/errors.mdx).
const ErrorKind = z.enum(["rate_limited", "unauthorized", "venue_down", "refused"]);
export type ErrorKind = z.infer<typeof ErrorKind>;
const ThreadSaid = z.object({ kind: ErrorKind, retry_after_ms: z.number().int().positive().optional() });
const Reply = z.object({ result: z.unknown().optional(), error: z.object({ message: z.string().optional(), data: z.unknown().optional() }).optional() });

/** A thread that said why. A subclass, so whoever only cares that it failed needs nothing new. */
export class ThreadSaysNo extends ThreadUnavailable {
  constructor(message: string, readonly kind: ErrorKind, readonly retryAfterMs?: number, readonly shutSince?: number) {
    super(message);
  }
}


export type Scope = { release_hash: string; thread: string; orb_id: number; sector_id: number };

/** What a venue says an account holds, at one moment (docs/reference/laws/reconciliation.mdx#what-a-thread-provides). */
// The page's statement moved to @agentix/spec (build plan 6.1b). `address`, `simulated` and `fees.fee_in` are this
// host's own additions, which the page doesn't list (context/reports/6.1b.md).
export const Statement = SpecStatement.extend({
  address: z.string().nullable().optional(),
  simulated: z.boolean().optional(),
  fees: z.object({ maker_bps: z.number().optional(), taker_bps: z.number().optional(), fee_in: z.enum(["received", "quote"]).optional() }).optional(),
});
export type Statement = z.infer<typeof Statement>;

const PAPER_ACCOUNT = "paper";
const NETWORK_STORAGE = "network";
const SecretCall = z.object({ op: z.enum(["get", "put", "delete", "list"]), name: z.string().optional(), value: z.string().optional() });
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
  /** A thread written against `agentix:thread`: its one WebSocket (build plan 6.2b). */
  kit: KitLink | null;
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
/** A thread's store holds at most this much, across its keys (store rule 2; decision 45). */
export const STORE_QUOTA_BYTES = 100 * 1024 * 1024;

/** The store's routes, for one thread: one store per thread, whatever orb its sandbox is for. */
export async function storeRoute(d: Database, thread: string, req: Request, quota = STORE_QUOTA_BYTES): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/store/keys") {
    const prefix = url.searchParams.get("prefix") ?? "";
    const keys = rows(z.object({ key: z.string() }), d.query("SELECT key FROM thread_store WHERE thread = ? AND substr(key, 1, length(?)) = ? ORDER BY key").all(thread, prefix, prefix));
    return Response.json(keys.map((k) => k.key));
  }
  const key = url.searchParams.get("key");
  if (!key) return new Response("a store key is required", { status: 400 });
  if (req.method === "GET") {
    const found = row(z.object({ value: z.string() }), d.query("SELECT value FROM thread_store WHERE thread = ? AND key = ?").get(thread, key));
    return found ? new Response(found.value) : new Response(null, { status: 404 });
  }
  if (req.method === "DELETE") {
    d.query("DELETE FROM thread_store WHERE thread = ? AND key = ?").run(thread, key);
    return new Response(null, { status: 204 });
  }
  if (req.method === "PUT") {
    const value = await req.text();
    const size = Buffer.byteLength(value) + Buffer.byteLength(key);
    const wrote = d.transaction(() => {
      const used = row(z.object({ n: z.number() }), d.query("SELECT COALESCE(SUM(size), 0) AS n FROM thread_store WHERE thread = ? AND key != ?").get(thread, key))?.n ?? 0;
      if (used + size > quota) return false;
      d.query("INSERT INTO thread_store (thread, key, value, size, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (thread, key) DO UPDATE SET value = excluded.value, size = excluded.size, updated_at = excluded.updated_at").run(thread, key, value, size, Date.now());
      return true;
    })();
    return wrote ? new Response(null, { status: 204 }) : new Response(`${thread}'s store is full: 100 MB a thread`, { status: 507 });
  }
  return new Response("method not allowed", { status: 405 });
}

/** The tools that only read (tools "The tools"): routine, so a thread's shut gate holds them. */
const READ_TOOLS = new Set(["bars", "quote", "depth", "mark", "funding", "items", "instruments", "status", "statement"]);

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const Asked = z.object({ assets: AssetList.optional(), at: z.number().optional(), size: z.string().optional(), interval: z.string().optional(), from: z.number().optional(), to: z.number().optional(), action_id: z.string().optional(), after: z.string().optional(), topic: z.string().optional() });
const OldBars = z.object({ bars: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])) }).passthrough();

/**
 * A tool's question as the address a thread still on MCP serves (the test fixtures, until build plan 6.2e
 * moves them to the kit and this goes), and its answer back in the tool's shape.
 */
function oldAddress(name: string, input: unknown): { uri: string; answer: (reply: unknown) => unknown } {
  const a = Asked.parse(input ?? {});
  const path = a.assets ? assetsPath(a.assets) : "";
  const query = (q: Record<string, string | number | undefined>) => {
    const s = new URLSearchParams(Object.entries(q).flatMap(([k, v]): [string, string][] => (v === undefined ? [] : [[k, String(v)]]))).toString();
    return s ? `?${s}` : "";
  };
  const same = { answer: (reply: unknown) => reply };
  if (name === "instruments") return { uri: "instruments://", ...same };
  if (name === "quote") return { uri: `market://${path}/quote${query({ at: a.at, size: a.size })}`, ...same };
  if (name === "depth") return { uri: `market://${path}/depth`, ...same };
  if (name === "status") return { uri: `status://action/${a.action_id}`, ...same };
  if (name === "statement") return { uri: `statement://orb${a.after ? `?after=${encodeURIComponent(a.after)}` : ""}`, ...same };
  if (name === "items") return { uri: `data://${a.topic}${query({ from: a.from, to: a.to })}`, ...same };
  if (name === "bars") {
    const ms = Number(a.interval!.slice(0, -1)) * (UNIT_MS[a.interval!.slice(-1)] ?? 0);
    return {
      uri: `market://${path}/ohlc${query({ interval: a.interval, from: a.from, to: a.to })}`,
      answer: (reply) => {
        const old = OldBars.parse(reply);
        return { items: old.bars.map(([t, open, high, low, close, volume]) => ({ id: String(t), time: t, visible_at: t + ms, body: { open, high, low, close, volume } })), ...(old.simulated === true ? { simulated: true } : {}) };
      },
    };
  }
  throw new ThreadUnavailable(`there is no address for the tool ${name}`);
}

export function socketFolder(dataDir: string): string {
  const dir = join(tmpdir().length < 30 ? tmpdir() : "/tmp", `agx-${sha256(dataDir).slice(0, 12)}`);
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const s = lstatSync(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid!() || (s.mode & 0o077) !== 0) {
    throw new Error(`${dir} isn't a private folder of ours`);
  }
  chmodSync(dir, 0o700);
  return dir;
}

const OrbRead = z.object({ thread: z.string(), uri: z.string().optional(), urgent: z.boolean().optional() });
const Attached = z.object({ release_hash: z.string(), name: z.string() });
const Published = z.strictObject({ subject: z.string().min(1), type: z.string().min(1), body: z.unknown(), id: z.string().optional(), seq: z.number().int().positive().optional(), time: z.number().int().positive().optional() });

/** One worker's calls: a thread on an orb at a release. Orb 0 is no orb, and an orb is in one sector. */
export const callSubject = (s: Scope) => `mcp.${s.thread}.${s.orb_id}.${s.release_hash}`;

export function createSandboxes(deps: {
  bus: Bus;
  dataDir: string;
  db: () => Database | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
  onHealth?: (scope: Scope, unhealthy: boolean) => void;
  /** A thread said its login or its venue is the trouble, or a call succeeded after that. */
  onThreadSaid?: (scope: Scope, kind: "unauthorized" | "venue_down", standing: boolean) => void;
  idleMs?: number;
  /** Threads with `hosts` can also reach your machine and network, for a local node. Read when each sandbox starts. */
  devMode?: boolean;
  /** No thread reaches anything, whatever it declares: how `agx test` sees what a thread does with its venue down. */
  offline?: boolean;
  /** Where a thread's secrets are kept. By default, encrypted under a key in the OS keychain. */
  secrets?: Secrets;
  /** The longest a rate limit is a wait: past it, nobody can check the orb. */
  gateMaxMs?: number;
  /** The gates, shared with `call` (build plan 6.2a). Made here when not given. */
  gates?: Gates;
  /** The router and `call`, for threads written against the kit (build plan 6.2b). Without them a kit thread can't start. */
  kit?: Omit<KitHost, "log">;
}) {
  const { dataDir, log } = deps;
  const secrets = deps.secrets ?? createSecrets({ db: deps.db, masterKey: () => keychainKey(dataDir) });
  const root = join(dataDir, "sandboxes");
  const live = new Map<string, Live>();
  // One per thread, since a venue limits by account or machine. A paper account is one orb's.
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
  const shut = gates.shut;
  const said = new Map<string, "unauthorized" | "venue_down">();
  const startingNow = new Map<string, Promise<Live>>();
  let stopped = false;

  // A worker for no orb (a block, a test's reads) has no lifecycle of its own to end it, and the
  // paper venue doesn't run between wakes, so they end when unused, or every block ever tested would keep a process until the host stopped.
  const idleMs = deps.idleMs ?? 60_000;
  const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const s of live.values()) {
      if (s.scope.orb_id === 0 && !s.hearing.length && s.state === "ready" && !s.calls && now - s.usedAt > idleMs) void stop(s);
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
  function hostSide(path: string, scope: Scope, can: { storage: boolean; secrets: boolean; networkStorage: boolean; writesNetwork: boolean; fills: boolean; orb: boolean; account: boolean; store: boolean }, publishing: { source: string; subjects: readonly string[] }) {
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
          p.data.subject = p.data.subject.replaceAll("{orb}", String(scope.orb_id));
          // The router checks every message against what this thread's manifest named.
          if (!publishing.subjects.some((pattern) => subjectMatches(pattern, p.data.subject))) return new Response(`${scope.thread} doesn't publish ${p.data.subject}`, { status: 403 });
          deps.bus.publish({ ...p.data, source: publishing.source });
          return new Response(null, { status: 204 });
        }
        if ((pathname === "/store" || pathname === "/store/keys") && can.store) return storeRoute(db(), scope.thread, req);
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
        if (pathname.startsWith("/orb/") && can.orb && req.method === "POST") {
          // By name, among what is attached to this one orb. Reads only: there is no other route.
          const asked = OrbRead.safeParse(await req.json().catch(() => null));
          const urgent = can.account && asked.data?.urgent === true;
          const wanted = asked.success ? asked.data.thread : "";
          const target = row(Attached, db().query("SELECT release_hash, name FROM threads WHERE orb_id = ? AND name = ? AND state = 'attached'").get(scope.orb_id, wanted));
          if (!target || (target.name === scope.thread && !can.account)) return Response.json({ error: `no thread ${wanted} to read on this orb` }, { status: 404 });
          if (pathname === "/orb/market") return Response.json({ result: byHash(db(), target.release_hash)?.manifest.capabilities.market_data ?? null });
          const uri = asked.data?.uri;
          if (pathname !== "/orb/read" || !uri) return new Response("not found", { status: 404 });
          try {
            return Response.json({ result: await read({ release_hash: target.release_hash, thread: target.name, orb_id: scope.orb_id, sector_id: scope.sector_id }, uri, { urgent }) });
          } catch (error) {
            const no = error instanceof ThreadSaysNo ? { kind: error.kind, retry_after_ms: error.retryAfterMs } : {};
            return Response.json({ error: (error as Error).message, ...no }, { status: 502 });
          }
        }
        if (pathname === "/secrets" && can.secrets && req.method === "POST") {
          // Scoped by the socket: a request can't name another thread or orb. A refusal says what's wrong, never a value.
          const asked = SecretCall.safeParse(await req.json().catch(() => null));
          if (!asked.success) return Response.json({ error: "that isn't a secrets call" }, { status: 400 });
          const whose = { thread: scope.thread, orb_id: scope.orb_id };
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
        // A thread's own, the orb's network storage, or the account a paper orb's threads share.
        const account = pathname === "/account" && can.account;
        const network = pathname === "/network-storage" && can.networkStorage;
        if (network && req.method !== "GET" && !can.writesNetwork) return new Response("only the network thread writes this", { status: 403 });
        if (!account && !network && (pathname !== "/storage" || !can.storage)) return new Response("not found", { status: 404 });
        const owner = account ? PAPER_ACCOUNT : network ? NETWORK_STORAGE : scope.thread;
        const stored = () =>
          db()
            .query("SELECT data, version FROM thread_storage WHERE thread = ? AND orb_id = ?")
            .get(owner, scope.orb_id) as { data: string; version: number } | null;
        if (req.method === "GET") {
          const row = stored();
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
            const version = stored()?.version ?? 0;
            if (version !== expected) return null;
            db()
              .query(
                `INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, version = excluded.version`
              )
              .run(owner, scope.orb_id, text, Date.now(), version + 1);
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
      headers: mcpHeaders(message),
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(timeoutMs),
      unix: socket,
    } as RequestInit & { unix: string });

  async function start(id: string, scope: Scope): Promise<Live> {
    const binary = workerdBinary();
    if (!binary) throw new ThreadUnavailable("workerd isn't installed");
    const d = deps.db();
    if (d && byHash(d, scope.release_hash)?.state === "revoked") throw new ThreadUnavailable(`${scope.thread}: you revoked your trust in this release, so it can't run`);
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
    // A thread written against the kit imports it; the shipped threads still speak MCP until 6.2c.
    const onKit = Object.entries(files).some(([path, bytes]) => path.startsWith("logic/") && path.endsWith(".js") && new TextDecoder().decode(bytes).includes('"agentix:thread"'));
    if (onKit && !deps.kit) throw new ThreadUnavailable(`${scope.thread} is written against agentix:thread, and this host has no router for it`);

    const onPaperOrb = scope.orb_id !== 0 && !!deps.db() && onPaper(deps.db()!, scope.orb_id);
    const isNetworkThread = row(z.object({ role: z.string() }), deps.db()?.query("SELECT role FROM threads WHERE orb_id = ? AND name = ?").get(scope.orb_id, scope.thread) ?? null)?.role === "network";
    const asked = { orb: manifest.permissions.includes("read:orb"), bus: !!(manifest.publishes?.length || manifest.subscribes?.length) };
    const can = { storage: manifest.permissions.includes("storage::isolated"), secrets: manifest.permissions.includes("secrets"), networkStorage: manifest.permissions.includes("storage::network"), writesNetwork: isNetworkThread && manifest.permissions.includes("storage::network"), fills: manifest.permissions.includes("journal:fills"), orb: asked.orb || onPaperOrb, account: onPaperOrb, store: manifest.permissions.includes("store") };
    const forOrb = (subjects: readonly string[] = []) => subjects.map((x) => x.replaceAll("{orb}", String(scope.orb_id)));
    const publishes = forOrb([...(manifest.publishes ?? []), ...(onPaperOrb ? ["statement.{orb}", "orders.{orb}.report"] : [])]);
    const bindings: BindingName[] = [...(can.storage ? (["storage"] as const) : []), ...(can.secrets ? (["secrets"] as const) : []), ...(can.networkStorage ? (["network_storage"] as const) : []), ...(can.fills ? (["fills"] as const) : []), ...(can.orb ? (["orb"] as const) : []), ...(can.account ? (["account"] as const) : []), ...(can.store ? (["store"] as const) : []), ...(publishes.length ? (["bus"] as const) : [])];
    mkdirSync(join(dir, "ext"), { recursive: true });
    for (const b of bindings) writeFileSync(join(dir, "ext", `${b}.js`), BINDINGS[b]);
    const kit = await threadKit();
    for (const [name, text] of Object.entries(kit.modules)) writeFileSync(join(dir, "ext", `${name}.js`), text);
    // On a paper orb the sandbox starts here: the money routes are answered, and the rest reach the thread.
    let paper: { speaks: boolean } | null = null;
    if (onPaperOrb) {
      for (const [name, text] of Object.entries(onKit ? kit.paperKit : kit.paper)) {
        writeFileSync(join(dir, "logic", name), text);
        modules.push(name);
      }
      paper = { speaks: isNetworkThread };
      writeFileSync(join(dir, "paper.json"), JSON.stringify({ thread: scope.thread, speaks: paper.speaks, asked, market: manifest.capabilities.market_data ?? null }));
    }
    // A thread on the kit runs in one Durable Object that is never evicted, so a push venue's connection
    // lives where the kit's socket does (build plan 6.2c). Its entry exports that object.
    if (onKit) {
      writeFileSync(join(dir, "logic", "kit-entry.js"), `export { default } from "./${paper ? "paper-entry.js" : "worker.js"}";\nexport { KitObject } from "agentix:thread";\n`);
      modules.push("kit-entry.js");
    }
    const wantsHost = bindings.length > 0;
    writeFileSync(join(dir, "scope.json"), JSON.stringify({ orb_id: scope.orb_id, sector_id: scope.sector_id }));
    writeFileSync(join(dir, "config.capnp"), workerdConfig({ modules, socket, hostSocket: wantsHost ? hostSocket : null, bindings, kit: Object.keys(kit.modules), paper: !!paper, onKit, outbound: manifest.hosts.length && !deps.offline ? (deps.devMode ? "dev" : "public") : null }));

    const hostServer = wantsHost ? hostSide(hostSocket, scope, can, { source: `${scope.thread}@${manifest.version}`, subjects: publishes }) : null;
    const proc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
      stdout: "ignore",
      stderr: "pipe",
      env: {}, // nothing of the host's environment goes in (RC10)
      cwd: dir,
    });
    // A thread on no orb has nothing to say for one, unless what it says is its own data.
    const hears = scope.orb_id !== 0 || !!manifest.capabilities.data;
    const s: Live = { id, scope, state: "starting", proc, socket, dir, hostServer, timeouts: [], stopping: null, calls: 0, usedAt: Date.now(), kit: null, hearing: hears ? forOrb([...(manifest.subscribes ?? []), ...(paper?.speaks ? ["schedule.recheck"] : [])]) : [], unsubscribe: [] };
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
        if (onKit) {
          const res = await fetch("http://thread/kit/hello", { signal: AbortSignal.timeout(500), unix: socket });
          const hello = z.object({ kit: z.literal(1) }).safeParse(await res.json().catch(() => null));
          if (hello.success) break;
          throw new ThreadUnavailable(`${scope.thread} doesn't speak agentix:thread`);
        }
        const res = await post(socket, mcpRequest(0, "server/discover"), 500);
        const body = z.object({ result: z.unknown() }).safeParse(await res.json());
        if (body.success && speaksOurs(body.data.result)) break;
        throw new ThreadUnavailable(`${scope.thread} doesn't speak MCP ${MCP_VERSION}`);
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

    if (onKit) {
      try {
        s.kit = await connectKit({ socket, thread: scope.thread, orb: scope.orb_id, source: `${scope.thread}@${manifest.version}`, manifest, host: { ...deps.kit!, log }, paper: onPaperOrb });
      } catch (error) {
        await stop(s);
        throw new ThreadUnavailable(`${scope.thread}: ${error instanceof Error ? error.message : String(error)}`);
      }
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
    // What is wanted of it was said before it started, so it hears the newest now.
    for (const pattern of s.hearing) {
      if (!pattern.startsWith("wanted.")) continue;
      const newest = deps.bus.latest(pattern);
      if (newest) await fetch("http://thread/bus", { method: "POST", body: JSON.stringify(newest), signal: AbortSignal.timeout(10_000), unix: s.socket } as RequestInit).catch(() => {});
    }
    // Not awaited: a subscriber takes one message at a time, and a slow call mustn't hold up the next.
    s.unsubscribe.push(deps.bus.subscribe(callSubject(scope), (m) => void answer(s, m), `calls:${scope.thread}:${scope.orb_id}`));
    live.set(id, s);
    return s;
  }

  function cleanup(s: Live) {
    s.kit?.close();
    s.kit = null;
    for (const off of s.unsubscribe.splice(0)) off();
    s.hostServer?.stop(true);
    s.hostServer = null;
    rmSync(s.socket, { force: true });
    rmSync(`${s.socket.slice(0, -2)}.h`, { force: true });
    rmSync(s.dir, { recursive: true, force: true });
  }

  /** Who speaks for an orb's account: its network thread, whose entry answers on paper. */
  function statementScope(d: Database, orbId: number): Scope | null {
    const row_ = row(Attached, d.query("SELECT t.release_hash, t.name FROM threads t WHERE t.orb_id = ? AND t.role = 'network'").get(orbId));
    const sector = row(z.object({ sector_id: z.number() }), d.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
    if (!row_ || !sector) return null;
    return { release_hash: row_.release_hash, thread: row_.name, orb_id: orbId, sector_id: sector.sector_id };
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
  async function call(scope: Scope, method: string, params: unknown, timeoutMs = CALL_TIMEOUT_MS, o: { urgent?: boolean; ungated?: boolean } = {}): Promise<unknown> {
    // The one way into any worker, so the one place an archived orb is refused (RC9). Orb 0 is
    // no orb: pure code, which has nothing to archive.
    if (scope.orb_id !== 0) {
      const orb = deps.db()?.query("SELECT state FROM orbs WHERE id = ?").get(scope.orb_id) as { state: string } | null | undefined;
      if (orb?.state === "archived") throw new ThreadUnavailable(`orb ${scope.orb_id} is archived, so nothing runs for it`);
    }
    // Routine reads wait, without calling. An action always goes: the door decides what may leave,
    // and a kill has to be able to get out.
    const gate = shut(scope);
    // A read waits, as a URI or as a tool; a tool that moves money, or a paper orb's setup, always goes.
    const routine = method === "resources/read" || (method === "tools/call" && READ_TOOLS.has(z.object({ name: z.string() }).safeParse(params).data?.name ?? ""));
    if (gate && routine && !o.urgent && !o.ungated) {
      throw new ThreadSaysNo(`${scope.thread} is rate limited for another ${gate.until - Date.now()} ms`, "rate_limited", gate.until - Date.now(), gate.since);
    }
    const s = await get(scope);
    let raw: unknown;
    s.calls++;
    s.usedAt = Date.now();
    try {
      // A thread on the kit has no MCP: the host's own tool calls (the door's, a paper orb's setup) go over its link.
      if (s.kit) {
        if (method !== "tools/call") throw new ThreadUnavailable(`${scope.thread} is on agentix:thread, and has no ${method}`);
        const { name, arguments: input } = z.object({ name: z.string(), arguments: z.unknown() }).parse(params);
        const d = await s.kit.call(name, input, timeoutMs);
        raw = "error" in d ? { jsonrpc: "2.0", id: 1, error: { message: z.object({ message: z.string() }).safeParse(d.error).data?.message ?? "error", data: d.error } } : { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(d.output) }], structuredContent: d.output } };
      } else raw = await deps.bus.request(callSubject(scope), mcpRequest(1, method, params), { source: "host", type: "mcp.call", timeoutMs });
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
    const body = Reply.safeParse(raw);
    if (!body.success) throw new ThreadUnavailable(`${scope.thread} answered with something that isn't a reply`);
    const key = `${scope.thread}:${scope.orb_id}`;
    // Only a failed read or tool is an answer with no data. The real shape, or none at all.
    const decoded: Decoded = body.data.error ? { failed: body.data.error } : decode(method, body.data.result);
    if ("refused" in decoded) throw new ThreadUnavailable(`${scope.thread} answered with ${decoded.refused}`);
    if ("failed" in decoded) {
      const message = `${scope.thread}: ${decoded.failed.message ?? "error"}`;
      const why = ThreadSaid.safeParse(decoded.failed.data);
      if (!why.success) throw new ThreadUnavailable(message);
      if (why.data.kind === "rate_limited" && !o.ungated) gates.shutFor(scope, why.data.retry_after_ms);
      if ((why.data.kind === "unauthorized" || why.data.kind === "venue_down") && scope.orb_id !== 0) {
        said.set(key, why.data.kind);
        deps.onThreadSaid?.(scope, why.data.kind, true);
      }
      throw new ThreadSaysNo(message, why.data.kind, why.data.retry_after_ms, gates.since(scope));
    }
    // An answer after the wait is what ends it. One during it, such as a close's, doesn't: the venue said how long.
    if (!o.ungated) gates.answered(scope);
    const standing = said.get(key);
    if (standing) {
      said.delete(key);
      deps.onThreadSaid?.(scope, standing, false);
    }
    return decoded.data;
  }

  /**
   * The one way any part of Agentix reads a thread (docs/reference/threads/gateway.mdx). It answers
   * plain data, and refuses what the thread's manifest doesn't declare, whatever the thread lists.
   */
  // 6.2c bridge: URI to tool for kit threads; deleted in 6.2d.
  // The agents, the MCP endpoint and `agx test` still read at addresses until build plan 6.2d moves them to
  // tools: a thread on the kit is asked the tool its address names, and answers in the address's old shape.
  async function bridgeRead(scope: Scope, uri: string, o: { timeoutMs?: number; urgent?: boolean }): Promise<unknown> {
    const [path = "", query = ""] = uri.split("?");
    const q = new URLSearchParams(query);
    const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
    const assetsIn = (p: string) => p.split("/").filter(Boolean).map(decodeURIComponent);
    if (path === "instruments://") return ask(scope, "instruments", {}, o);
    if (path.startsWith("instruments://")) return instrument(scope, assetsIn(path.slice("instruments://".length)), o);
    if (path.startsWith("status://action/")) return ask(scope, "status", { action_id: path.slice("status://action/".length) }, o);
    if (path === "statement://orb") return ask(scope, "statement", q.has("after") ? { after: q.get("after") } : {}, o);
    const market = /^market:\/\/(.+)\/(quote|depth|ohlc)$/.exec(path);
    if (!market) throw new ThreadUnavailable(`${scope.thread} is on agentix:thread, and has no ${uri}`);
    const assets = assetsIn(market[1]!);
    if (market[2] === "quote") return ask(scope, "quote", { assets, ...(num("at") === undefined ? {} : { at: num("at") }), ...(q.has("size") ? { size: q.get("size") } : {}) }, o);
    if (market[2] === "depth") return ask(scope, "depth", { assets }, o);
    const bars = z
      .object({ items: z.array(z.object({ time: z.number(), body: z.object({ open: z.number(), high: z.number(), low: z.number(), close: z.number(), volume: z.number() }) })), simulated: z.boolean().optional() })
      .parse(await ask(scope, "bars", { assets, interval: q.get("interval"), from: num("from"), to: num("to") }, o));
    return { bars: bars.items.map((i) => [i.time, i.body.open, i.body.high, i.body.low, i.body.close, i.body.volume]), ...(bars.simulated ? { simulated: true } : {}) };
  }

  async function read(scope: Scope, uri: string, o: { timeoutMs?: number; urgent?: boolean } = {}): Promise<unknown> {
    const d = deps.db();
    if (!d) throw new ThreadUnavailable("the database is closed");
    const manifest = byHash(d, scope.release_hash)?.manifest;
    const money = scope.orb_id !== 0 && onPaper(d, scope.orb_id) && MONEY_READS.some((r) => matches(r.template, uri));
    if (!manifest || (!money && !declared(manifest, uri))) throw new ThreadUnavailable(`${scope.thread} doesn't declare the read ${uri}`);
    if ((await get(scope)).kit) return bridgeRead(scope, uri, o);
    return call(scope, "resources/read", { uri }, o.timeoutMs ?? CALL_TIMEOUT_MS, o);
  }

    /**
   * Asks one of a thread's tools (tools "A call"), as the host's own readers do (build plan 6.2c): the
   * answer in the tool's shape, or `ThreadSaysNo` with its kind, through the same gate and health as
   * before. A thread still on MCP is asked at the address it serves instead, until 6.2e.
   */
  async function ask(scope: Scope, name: string, input: unknown, o: { timeoutMs?: number; urgent?: boolean } = {}): Promise<unknown> {
    const s = await get(scope);
    if (s.kit) return call(scope, "tools/call", { name, arguments: input }, o.timeoutMs ?? CALL_TIMEOUT_MS, o.urgent ? { urgent: true } : {});
    const old = oldAddress(name, input);
    return old.answer(await read(scope, old.uri, o));
  }

  /** One list's instrument, or null: from the list a kit thread's `instruments` answers, or a thread still on MCP's own address for it (until 6.2e). */
  async function instrument(scope: Scope, assets: AssetList, o: { timeoutMs?: number; urgent?: boolean } = {}): Promise<unknown> {
    const s = await get(scope);
    if (s.kit) return instrumentIn(await ask(scope, "instruments", {}, o), assets);
    return read(scope, `instruments://${assetsPath(assets)}`, o);
  }

  return {
    get,
    read,
    ask,
    instrument,
    secrets,
    /** Anything but a read, which goes through `read`: the door's tools, and Agentix's own workers. */
    call(scope: Scope, method: string, params: unknown, timeoutMs?: number) {
      if (method === "resources/read") throw new BrokenRule("a read goes through the gateway");
      return call(scope, method, params, timeoutMs);
    },
    /**
     * One tool, for `call` (infrastructure/tools.ts), which checks it and keeps the gate itself: the
     * thread's output, or what it said in the one error shape. Over the shipped threads' MCP `tools/call`
     * until the kit, build plan 6.2b.
     */
    async tool(scope: Scope, name: string, input: unknown, timeoutMs: number): Promise<{ output: unknown } | { error: unknown }> {
      const s = await get(scope);
      if (s.kit) {
        s.calls++;
        s.usedAt = Date.now();
        try {
          return await s.kit.call(name, input, timeoutMs);
        } finally {
          s.calls--;
          s.usedAt = Date.now();
        }
      }
      try {
        return { output: await call(scope, "tools/call", { name, arguments: input }, timeoutMs, { ungated: true }) };
      } catch (error) {
        if (!(error instanceof ThreadSaysNo)) throw error;
        return { error: { kind: error.kind, message: error.message, ...(error.retryAfterMs !== undefined ? { retry_after_ms: error.retryAfterMs } : {}) } };
      }
    },
    /** A thread's rooms with listeners changed: each of its running sandboxes on the kit hears which, for its orb. */
    roomsChanged(thread: string) {
      for (const s of live.values()) if (s.scope.thread === thread && s.kit) s.kit.sayRooms();
    },
    /** How long a thread's gate stays shut, and how long it has been. Null while it's open. */
    gateOf: (s: Pick<Scope, "thread" | "orb_id">) => {
      const gate = shut(s);
      return gate && { left_ms: gate.until - Date.now(), since: gate.since };
    },
    gateMaxMs,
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

    /** Every thread that hears the clock on this orb is running, so nobody's broadcast depends on someone asking first. */
    async listening(orbId: number) {
      const d = deps.db();
      if (!d || stopped) return;
      const sector = row(z.object({ sector_id: z.number() }), d.query("SELECT sector_id FROM orbs WHERE id = ?").get(orbId));
      if (!sector) return;
      const attached = rows(Attached, d.query("SELECT release_hash, name FROM threads WHERE orb_id = ? AND state = 'attached'").all(orbId));
      const scopes: Scope[] = attached.filter((t) => byHash(d, t.release_hash)?.manifest.subscribes?.length || onPaper(d, orbId)).map((t) => ({ release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: sector.sector_id }));
      await Promise.all(scopes.map((scope) => get(scope).catch((error) => log("listener-failed", { thread: scope.thread, orb: orbId, reason: (error as Error).message }))));
    },

    /** A thread said why it has no statement, or spoke again. The same as if it had answered a call. */
    statementSaid(orbId: number, why: { kind: string; retry_after_ms?: number | undefined } | null) {
      const d = deps.db();
      const scope = d ? statementScope(d, orbId) : null;
      if (!scope) return;
      const key = `${scope.thread}:${scope.orb_id}`;
      if (!why) {
        gates.answered(scope);
        const standing = said.get(key);
        if (standing) {
          said.delete(key);
          deps.onThreadSaid?.(scope, standing, false);
        }
        return;
      }
      if (why.kind === "rate_limited") gates.shutFor(scope, why.retry_after_ms);
      if (why.kind === "unauthorized" || why.kind === "venue_down") {
        said.set(key, why.kind);
        deps.onThreadSaid?.(scope, why.kind, true);
      }
    },

    /** How long a thread's gate has stayed shut for this orb's statement, or null. */
    statementGateSince(orbId: number) {
      const d = deps.db();
      const scope = d ? statementScope(d, orbId) : null;
      return scope ? (shut(scope)?.since ?? null) : null;
    },

    /** The orb's statement, from where its last one ended. */
    async statementOf(orbId: number, after: string | null, o: { urgent?: boolean } = {}): Promise<Statement> {
      const d = deps.db();
      if (!d) throw new ThreadUnavailable("the database is closed");
      const scope = statementScope(d, orbId);
      if (!scope) throw new ThreadUnavailable(`no orb ${orbId}`);
      const reply = Statement.safeParse(await ask(scope, "statement", after ? { after } : {}, o));
      if (!reply.success) throw new ThreadUnavailable(`${scope.thread} sent its statement in the wrong shape`);
      return reply.data;
    },

    /** Runs a drill on a paper orb. Only the paper venue has them: real money gets no rehearsal of this kind. */
    async paperDrill(orbId: number, drill: unknown) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue) throw new ThreadUnavailable("only a paper orb runs drills");
      return call(venue, "tools/call", { name: "drill", arguments: drill });
    },

    /**
     * A paper orb's first connect: its reads are tried, then its account opens with what you said.
     * Nothing is declared for this: asking is the only proof a thread needs no login. Safe to run twice.
     */
    async openPaperAccount(orbId: number) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue) return;
      const scopeOf = (t: { release_hash: string; name: string }) => ({ release_hash: t.release_hash, thread: t.name, orb_id: orbId, sector_id: venue.sector_id });
      const attached = rows(Attached, d.query("SELECT release_hash, name FROM threads WHERE orb_id = ? AND state = 'attached'").all(orbId));
      for (const t of attached) {
        const c = byHash(d, t.release_hash)?.manifest.capabilities;
        if (!c?.instruments || !c.market_data) continue;
        const listed = z.array(z.object({ assets: AssetList })).safeParse(await ask(scopeOf(t), "instruments", {}));
        const first = listed.success ? listed.data[0]?.assets : undefined;
        if (!first) throw new ThreadUnavailable(`${t.name} lists nothing without a login`);
        const now = Date.now();
        if (c.market_data.quotes) await ask(scopeOf(t), "quote", { assets: first });
        else await ask(scopeOf(t), "bars", { assets: first, interval: c.market_data.intervals![0], from: now - 86_400_000, to: now });
      }
      const orb = row(z.object({ paper: z.string().nullable() }), d.query("SELECT paper FROM orbs WHERE id = ?").get(orbId));
      await call(venue, "tools/call", { name: "open_account", arguments: JSON.parse(orb?.paper ?? "{}") });
    },

    /** More money into a paper orb's account. It arrives as a line on the statement, like any deposit. */
    async paperDeposit(orbId: number, id: string, money: unknown[]) {
      const d = deps.db();
      if (!d) throw new Error("the database is closed");
      const venue = onPaper(d, orbId) ? statementScope(d, orbId) : null;
      if (!venue) throw new ThreadUnavailable("only a paper orb takes a deposit here");
      return call(venue, "tools/call", { name: "deposit", arguments: { id, money } });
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

    /** Stops a release's workers everywhere, shared ones included. */
    async stopRelease(hash: string) {
      await Promise.all([...live.values()].filter((s) => s.scope.release_hash === hash).map(stop));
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
