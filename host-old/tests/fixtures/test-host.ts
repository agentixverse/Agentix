// Unified Tier 3 subprocess host harness (testing rules 2, 3, 4, 5).
// Replaces 18 copy-pasted `boot()` / `until()` / `afterEach()` implementations across the suite.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { socketFolderPath } from "../../src/sandbox/sandboxes";
import { sandboxPids, stopHost } from "./stop";
import { threadsBundle, type ThreadBundleName } from "./threads-bundle";
import { openSectorStream, waitUntil, type SectorStream } from "./wait";
import { installEverythingOver } from "./install";

const FIXTURE_HOST = join(import.meta.dir, "host.ts");
const MAIN_ENTRY = join(import.meta.dir, "../../src/main.ts");

let seq = 0;
export const uniqueCmd = (prefix = "w7") => `${prefix}-${process.pid}-${Date.now().toString(36)}-${seq++}`;

export type StartHostOptions = {
  /** Reuse an existing data directory (only for crash/reboot or lock-contention tests). */
  dir?: string;
  /** Thread bundles to expose (symlinked via `threadsBundle` unless `threadsDir` is passed). */
  bundles?: readonly ThreadBundleName[];
  /** Explicit threads directory (for tests that mutate release bytes on disk). */
  threadsDir?: string;
  /** Extra environment variables passed to the host subprocess. */
  env?: Record<string, string>;
  /** Use `src/main.ts` instead of `tests/fixtures/host.ts`. */
  useMain?: boolean;
  /** Boot timeout in ms (default 15_000). */
  bootTimeoutMs?: number;
};

export type TestHost = {
  proc: ReturnType<typeof Bun.spawn>;
  dir: string;
  threadsDir: string;
  port: number;
  baseUrl: string;
  token: string;
  events: Record<string, unknown>[];
  stderr: () => string;
  waitStdout: (pred: (e: Record<string, unknown>) => boolean, timeoutMs?: number, label?: string) => Promise<Record<string, unknown>>;
  call: (method: string, path: string, body?: unknown, opts?: { auth?: boolean; raw?: boolean }) => Promise<{ status: number; body: any }>;
  stream: (sectorId: number, opts?: { snapshotExisting?: boolean }) => Promise<SectorStream>;
  freshSector: (opts?: { name?: string; mode?: "paper" | "live"; network?: string; extensions?: string[]; starting?: object[]; costs?: object; connect?: boolean }) => Promise<{ sector: any; orb: any }>;
  freshOrb: (sectorId: number, opts?: { name?: string; network?: string; extensions?: string[]; starting?: object[]; costs?: object; connect?: boolean }) => Promise<any>;
  /** Intentional SIGKILL for crash-recovery tests; cleans up socket folder only when `cleanSocket: true` (after reboot checks). */
  killHard: (opts?: { cleanSocket?: boolean }) => Promise<void>;
  /** Graceful SIGTERM stop; fails loudly if host exits non-zero or leaks workerd/socket folder. */
  stop: () => Promise<void>;
};

const dirOwners = new Map<string, number>();

export async function stopDedicated(list: TestHost[]): Promise<void> {
  const errors: string[] = [];
  for (const h of list.splice(0).reverse()) {
    try {
      await h.stop();
    } catch (e: any) {
      errors.push(e?.message ?? String(e));
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
}

export function assertHealthy(host: TestHost | null, label = "shared host"): void {
  if (!host) return;
  if (host.proc.exitCode !== null || host.proc.signalCode !== null) {
    throw new Error(`${label} (pid ${host.proc.pid}) died unexpectedly (exitCode=${host.proc.exitCode}, signalCode=${host.proc.signalCode})`);
  }
  if (host.events.some((e) => e.event === "stopping" || (e.event === "host" && e.state === "draining"))) {
    throw new Error(`${label} (pid ${host.proc.pid}) started draining/stopping unexpectedly`);
  }
}

export async function startTestHost(opts: StartHostOptions = {}): Promise<TestHost> {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "agx-h-"));
  const threadsDir = opts.threadsDir ?? threadsBundle(opts.bundles ?? ["shipped"]);
  const entry = opts.useMain ? MAIN_ENTRY : FIXTURE_HOST;

  const proc = Bun.spawn(["bun", "run", entry], {
    env: {
      ...process.env,
      AGENTIX_DATA_DIR: dir,
      AGENTIX_PORT: "0",
      AGENTIX_THREADS_DIR: threadsDir,
      // Default 1500ms drain so shutdown.ts grace timer (6500ms) comfortably exceeds drain + 2000ms STOP_WAIT_MS.
      AGENTIX_DRAIN_MS: "1500",
      CONNECT: "real",
      CALL_MS: "2000",
      SWEEP_MS: "50",
      REFLEX_MS: "100",
      ...opts.env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const events: Record<string, unknown>[] = [];
  dirOwners.set(dir, proc.pid);
  const waiters: { pred: (e: Record<string, unknown>) => boolean; resolve: (e: Record<string, unknown>) => void }[] = [];
  let stderrBuf = "";
  let port = 0;

  // Always drain stderr and stdout continuously to prevent pipe-fill deadlocks.
  void (async () => {
    try {
      for await (const c of proc.stderr as ReadableStream<Uint8Array>) {
        stderrBuf = (stderrBuf + new TextDecoder().decode(c)).slice(-2000);
      }
    } catch {}
  })();

  void (async () => {
    let tail = "";
    try {
      for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
        tail += new TextDecoder().decode(c);
        const lines = tail.split("\n");
        tail = lines.pop()!;
        for (const l of lines) {
          try {
            const e = JSON.parse(l) as Record<string, unknown>;
            events.push(e);
            if (e.event === "listening" && typeof e.port === "number") port = e.port;
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i]!.pred(e)) {
                const w = waiters.splice(i, 1)[0]!;
                w.resolve(e);
              }
            }
          } catch {}
        }
      }
    } catch {}
  })();

  const waitStdout = (pred: (e: Record<string, unknown>) => boolean, timeoutMs = 15_000, label = "stdout event") => {
    const hit = events.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.findIndex((w) => w.resolve === onMatch);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`timed out waiting for ${label}; stderr=${stderrBuf.trim()}`));
      }, timeoutMs);
      const onMatch = (e: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(e);
      };
      waiters.push({ pred, resolve: onMatch });
    });
  };

  await Promise.race([
    waitStdout((e) => e.event === "host" && e.state === "open", opts.bootTimeoutMs ?? 15_000, "host open"),
    proc.exited.then((code) => {
      throw new Error(`host exited (${code}) before opening: ${stderrBuf.trim()}`);
    }),
  ]);
  if (!port) {
    const l = await waitStdout((e) => e.event === "listening", 5_000, "listening");
    port = l.port as number;
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const openStreams = new Set<SectorStream>();
  let intentionallyKilled = false;
  let stopped = false;

  const call: TestHost["call"] = async (method, path, body, o = {}) => {
    const headers: Record<string, string> = {};
    if (o.auth !== false) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: o.raw && typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body: parsed };
  };

  const stream: TestHost["stream"] = async (sectorId, o) => {
    const s = await openSectorStream(baseUrl, token, sectorId, o);
    openStreams.add(s);
    return {
      ...s,
      close: () => {
        openStreams.delete(s);
        s.close();
      },
    };
  };

  const freshOrb: TestHost["freshOrb"] = async (sectorId, o = {}) => {
    const network = o.network ?? "fault-net";
    const extensions = o.extensions ?? (network === "fault-net" ? ["fault-dex"] : []);
    const starting =
      o.starting ??
      (network === "paper-net" || network === "parity-net" || network === "real-net"
        ? [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }]
        : undefined);
    const res = await call("POST", "/orbs", {
      command_id: uniqueCmd("orb"),
      sector_id: sectorId,
      name: o.name ?? `Orb-${seq}`,
      network,
      extensions,
      ...(starting ? { starting } : {}),
      ...(o.costs ? { costs: o.costs } : {}),
    });
    if (res.status >= 300) throw new Error(`freshOrb failed (${res.status}): ${JSON.stringify(res.body)}`);
    const orb = res.body;
    if (o.connect !== false) {
      await waitUntil(async () => (await call("GET", `/orbs/${orb.id}`)).body?.state === "connected", `orb ${orb.id} connected`);
    }
    return orb;
  };

  const freshSector: TestHost["freshSector"] = async (o = {}) => {
    const res = await call("POST", "/sectors", {
      command_id: uniqueCmd("sec"),
      name: o.name ?? `Sector-${seq}`,
      mode: o.mode ?? "paper",
    });
    if (res.status >= 300) throw new Error(`freshSector failed (${res.status}): ${JSON.stringify(res.body)}`);
    const sector = res.body;
    await installEverythingOver(call, sector.id);
    const orb = await freshOrb(sector.id, o);
    return { sector, orb };
  };

  const killHard: TestHost["killHard"] = async (o = {}) => {
    intentionallyKilled = true;
    for (const s of openStreams) s.close();
    openStreams.clear();
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGKILL");
      await proc.exited;
    }
    for (const pid of sandboxPids(dir)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (e: any) {
        if (e.code !== "ESRCH") throw e;
      }
    }
    if (o.cleanSocket) {
      const sock = socketFolderPath(dir);
      if (existsSync(sock)) rmSync(sock, { recursive: true, force: true });
    }
  };

  const stop: TestHost["stop"] = async () => {
    if (stopped) return;
    stopped = true;
    for (const s of openStreams) s.close();
    openStreams.clear();

    const failures: string[] = [];
    if (!intentionallyKilled && proc.signalCode === null && proc.exitCode === null) {
      const graceful = await stopHost(proc);
      if (!graceful) failures.push(`host ${proc.pid} did not stop on SIGTERM`);
      else if (proc.exitCode !== 0) failures.push(`host ${proc.pid} exited with code ${proc.exitCode} on SIGTERM`);
    }

    const crashedOrKilled = intentionallyKilled || proc.signalCode !== null;
    // A killed host never ran its composers' cleanup. Each composer's socket folder is its own (never
    // shared with a later host in the same dir), so remove the ones this host logged, before the
    // dir-owner check below. A graceful stop removes none here: a leak there still fails in tmp.ts.
    if (crashedOrKilled) {
      for (const e of events) {
        if (e.event !== "composer.started" || typeof e.sockets !== "string") continue;
        const folder = e.sockets;
        if (dirname(folder) !== tmpdir() || !/^agx-c-[0-9a-f]{10}$/.test(basename(folder))) continue;
        rmSync(folder, { recursive: true, force: true });
      }
    }

    // If a later host reused `dir` after this host exited, never inspect or kill the newer host's workers/sockets.
    if (dirOwners.get(dir) !== proc.pid) {
      if (failures.length) throw new Error(failures.join("\n"));
      return;
    }

    const pids = sandboxPids(dir);
    if (pids.length && !crashedOrKilled) failures.push(`workerd survived graceful stop in ${dir}: ${pids.join(", ")}`);
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (e: any) {
        if (e.code !== "ESRCH") throw e;
      }
    }

    const sock = socketFolderPath(dir);
    if (existsSync(sock)) {
      if (!crashedOrKilled) failures.push(`socket folder survived graceful stop in ${dir}: ${sock}`);
      rmSync(sock, { recursive: true, force: true });
    }
    if (failures.length) throw new Error(failures.join("\n"));
  };

  return {
    proc,
    dir,
    threadsDir,
    port,
    baseUrl,
    token,
    events,
    stderr: () => stderrBuf,
    waitStdout,
    call,
    stream,
    freshSector,
    freshOrb,
    killHard,
    stop,
  };
}
