import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { COMPOSER_BINDINGS, COMPOSER_JS } from "./composer-worker";
import { composerConfig, type ComposerBindingName } from "./config";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const DEFAULT_AGX_JSON = join(REPO_ROOT, "packages/composer/agx.json");
const DEFAULT_WASM = join(REPO_ROOT, "packages/composer/dist/composer.wasm");
export const STOP_WAIT_MS = 2000;

function resolveWorkerdBin(): string {
  const pkg = createRequire(import.meta.url).resolve("workerd/package.json");
  const bin = join(dirname(pkg), "bin", "workerd");
  if (!existsSync(bin)) throw new Error(`workerd binary not found at ${bin}`);
  return bin;
}

const spawned = new Set<{ proc: ReturnType<typeof Bun.spawn>; owner: symbol; sockets: string }>();

/**
 * Sweeps composer processes still in the set: SIGKILL, then wait — bounded per process — for them
 * to go, and remove their socket folders.
 */
export async function sweepComposerProcs(owner?: symbol): Promise<void> {
  const rest = [...spawned].filter((e) => owner === undefined || e.owner === owner);
  for (const e of rest) {
    if (e.proc.exitCode === null) {
      try {
        e.proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  await Promise.allSettled(
    rest.map((e) => Promise.race([e.proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)])),
  );
  for (const e of rest) {
    try {
      rmSync(e.sockets, { recursive: true, force: true });
    } catch {
      /* nothing more to do here */
    }
  }
}

/** Synchronous: every spawned composer proc still running gets SIGKILL. */
export function killComposerProcs(): void {
  for (const e of [...spawned]) {
    if (e.proc.exitCode !== null) continue;
    try {
      e.proc.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

const ALLOWED_BINDINGS: Record<string, ComposerBindingName> = {
  "agentix:bus": "bus",
  "agentix:trade": "trade",
  "agentix:storage": "storage",
  "agentix:agent": "agent",
};

const AgxManifest = z.object({
  name: z.string(),
  bindings: z.array(z.string()),
});

/** Validates `packages/composer/agx.json`'s binding list. Any name outside the four refuses to start. */
export function parseComposerBindings(raw: readonly string[]): ComposerBindingName[] {
  const out: ComposerBindingName[] = [];
  for (const name of raw) {
    const mapped = ALLOWED_BINDINGS[name];
    if (!mapped) throw new Error(`composer manifest asks for unknown binding: ${name}`);
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
}

export type ComposerHandlers = Record<ComposerBindingName, (payload: unknown) => Promise<unknown> | unknown>;

export const ComposerRooms = z.object({
  rooms: z.array(z.object({ key: z.string().optional(), from: z.string().optional(), room: z.string(), last: z.number() })),
  refused: z.array(z.string()).optional(),
});
export type ComposerRooms = z.infer<typeof ComposerRooms>;

const Call = z.object({ connection: z.string(), tool: z.string(), input: z.unknown(), deadline_ms: z.number() });
const Ask = z.object({
  id: z.string(),
  mission: z.number(),
  block: z.string(),
  block_id: z.string().optional(),
  to: z.string(),
  body: z.unknown(),
});

export const ComposerAnswer = z.discriminatedUnion("answer", [
  z.object({ answer: z.literal("idle") }),
  z.object({
    answer: z.literal("gather"),
    event: z.string().optional(),
    plan: z.record(z.string(), z.unknown()).optional(),
    calls: z.array(Call).default([]),
    version: z.string().optional(),
  }),
  z.object({
    answer: z.literal("commit"),
    save: z.unknown(),
    outbox: z.array(Ask),
    trace: z.object({ event: z.string(), lines: z.array(z.unknown()), notes: z.array(z.string()) }),
    close_failed: z
      .array(z.object({ mission: z.number(), block: z.string(), ask: z.string(), tries: z.number(), reason: z.string() }))
      .optional(),
    version: z.string().optional(),
  }),
  z.object({ answer: z.literal("refused"), error: z.string(), reason: z.string(), bytes: z.number(), limit: z.number() }),
]);
export type ComposerAnswer = z.infer<typeof ComposerAnswer>;

export type ComposerHandle = {
  deploymentId: number;
  sockets: string;
  dir: string;
  bindings: readonly ComposerBindingName[];
  check: (file: string, surface: string) => Promise<unknown>;
  load: (file: string, saved: string, surface?: string, context?: string) => Promise<ComposerRooms>;
  loadVersion: (file: string, saved: string, surface?: string) => Promise<ComposerRooms>;
  take: (event: unknown) => Promise<unknown>;
  next: () => Promise<ComposerAnswer>;
  answer: (answers: unknown) => Promise<ComposerAnswer>;
  callBinding: (name: ComposerBindingName, payload: unknown) => Promise<unknown>;
  stop: () => Promise<void>;
};

async function unixFetch(socket: string, path: string, body?: unknown, timeoutMs?: number): Promise<unknown> {
  const attempt = async () => {
    const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
    const res =
      body === undefined
        ? await fetch(`http://composer${path}`, { unix: socket, headers: { connection: "close" }, signal })
        : await fetch(`http://composer${path}`, {
            unix: socket,
            method: "POST",
            headers: { "content-type": "application/json", connection: "close" },
            body: JSON.stringify(body),
            signal,
          });
    const text = await res.text();
    if (!res.ok) throw new Error(`composer ${path} (${res.status}): ${text}`);
    return text ? JSON.parse(text) : null;
  };
  try {
    return await attempt();
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "ECONNRESET") return await attempt();
    throw err;
  }
}

/**
 * Spawns one workerd worker for a deployment with a strategy file:
 * `logic/composer.js` + `logic/composer.wasm`, bindings granted from `agx.json` alone.
 */
export async function spawnComposer(opts: {
  owner?: symbol;
  deploymentId: number;
  dataDir: string;
  handlers: ComposerHandlers;
  agxJsonPath?: string;
  wasmPath?: string;
  workerdBin?: string;
}): Promise<ComposerHandle> {
  const agxPath = opts.agxJsonPath ?? DEFAULT_AGX_JSON;
  const wasmPath = opts.wasmPath ?? DEFAULT_WASM;
  const binary = opts.workerdBin ?? resolveWorkerdBin();

  if (!existsSync(wasmPath)) throw new Error(`composer.wasm not found at ${wasmPath}; run bun run build:composer`);
  const manifest = AgxManifest.parse(JSON.parse(readFileSync(agxPath, "utf8")));
  const bindings = parseComposerBindings(manifest.bindings);

  const id = createHash("sha256").update(`composer:${opts.deploymentId}:${Date.now()}:${Math.random()}`).digest("hex");
  const dir = join(opts.dataDir, "sandboxes", `composer-${opts.deploymentId}-${id.slice(0, 8)}`);
  const sockets = join(tmpdir().length < 30 ? tmpdir() : "/tmp", `agx-c-${id.slice(0, 10)}`);
  mkdirSync(join(dir, "logic"), { recursive: true });
  mkdirSync(join(dir, "ext"), { recursive: true });
  mkdirSync(sockets, { recursive: true });

  const socket = join(sockets, "c.w");
  let hostServer: ReturnType<typeof Bun.serve> | undefined;
  let spawnedProc: ReturnType<typeof Bun.spawn> | undefined;
  const cleanup = () => {
    if (spawnedProc?.exitCode === null) {
      try {
        spawnedProc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
    if (hostServer) {
      try {
        hostServer.stop(true);
      } catch {
        /* folder removal below */
      }
    }
    try {
      rmSync(sockets, { recursive: true, force: true });
    } catch {
      /* nothing more to do */
    }
  };
  try {
    const hostSocket = join(sockets, "c.h");
    rmSync(socket, { force: true });
    rmSync(hostSocket, { force: true });

    writeFileSync(join(dir, "logic", "composer.js"), COMPOSER_JS);
    writeFileSync(join(dir, "logic", "composer.wasm"), readFileSync(wasmPath));
    for (const b of bindings) writeFileSync(join(dir, "ext", `${b}.js`), COMPOSER_BINDINGS[b]);
    writeFileSync(join(dir, "config.capnp"), composerConfig({ socket, hostSocket, bindings }));

    hostServer = Bun.serve({
      unix: hostSocket,
      async fetch(req) {
        const asked = new URL(req.url).pathname.slice(1);
        const name = bindings.find((b) => b === asked);
        if (!name) return new Response(`binding ${asked} not granted`, { status: 403 });
        try {
          const payload = await req.json();
          const result = await opts.handlers[name](payload);
          return Response.json(result ?? null);
        } catch (err) {
          return new Response(err instanceof Error ? err.message : String(err), { status: 500 });
        }
      },
    });

    spawnedProc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
      stdout: "ignore",
      stderr: "pipe",
      env: {},
      cwd: dir,
    });
  } catch (err) {
    cleanup();
    throw err;
  }
  const proc = spawnedProc;
  const entry = { proc, owner: opts.owner ?? Symbol("composer-default"), sockets };
  spawned.add(entry);
  void proc.exited.then(() => spawned.delete(entry)).catch(() => spawned.delete(entry));
  void (async () => {
    try {
      for await (const _ of proc.stderr as ReadableStream<Uint8Array>) {
        // drain stderr so child never blocks
      }
    } catch {
      // process went away mid-drain
    }
  })();

  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break;
    try {
      await unixFetch(socket, "/health", undefined, 1000);
      ready = true;
      break;
    } catch {
      await Bun.sleep(25);
    }
  }
  if (!ready) {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    await Promise.race([
      proc.exited.then(
        () => true,
        () => true,
      ),
      Bun.sleep(STOP_WAIT_MS).then(() => false),
    ]);
    const fresh = hostServer!;
    try {
      fresh.stop(true);
    } catch {
      /* folder removal below */
    }
    try {
      rmSync(sockets, { recursive: true, force: true });
    } catch {
      /* nothing more to do */
    }
    throw new Error(`composer worker for deployment ${opts.deploymentId} failed to become ready`);
  }

  let stopped = false;
  return {
    deploymentId: opts.deploymentId,
    dir,
    sockets,
    bindings,
    check: (file, surface) => unixFetch(socket, "/check", { file, surface }),
    load: async (file, saved, surface = "", context) =>
      ComposerRooms.parse(
        await unixFetch(socket, "/load", { file, saved, surface, ...(context === undefined ? {} : { context }) }),
      ),
    loadVersion: async (file, saved, surface = "") =>
      ComposerRooms.parse(await unixFetch(socket, "/load-version", { file, saved, surface })),
    take: (event) => unixFetch(socket, "/take", { event }),
    next: async () => ComposerAnswer.parse(await unixFetch(socket, "/next")),
    answer: async (answers) => ComposerAnswer.parse(await unixFetch(socket, "/answer", { answers })),
    callBinding: (name, payload) => unixFetch(socket, `/binding/${name}`, payload),
    async stop() {
      if (stopped) return;
      stopped = true;
      try {
        if (proc.exitCode === null) {
          proc.kill("SIGTERM");
          const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)]);
          if (!exited) {
            proc.kill("SIGKILL");
            await Promise.race([proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)]);
          }
        }
      } finally {
        try {
          hostServer.stop(true);
        } catch {
          /* folder removal below */
        }
        try {
          rmSync(sockets, { recursive: true, force: true });
        } catch {
          /* owner reclaims */
        }
      }
    },
  };
}
