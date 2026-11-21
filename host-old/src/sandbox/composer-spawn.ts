import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { COMPOSER_BINDINGS, COMPOSER_JS } from "./composer-worker";
import { composerConfig, type ComposerBindingName } from "./config";

const REPO_ROOT = join(import.meta.dir, "../../..");
const DEFAULT_AGX_JSON = join(REPO_ROOT, "packages/composer/agx.json");
const DEFAULT_WASM = join(REPO_ROOT, "packages/composer/dist/composer.wasm");
const DEFAULT_WORKERD = join(REPO_ROOT, "host-old/node_modules/workerd/bin/workerd");
const STOP_WAIT_MS = 2000;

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

/** Validates `packages/composer/agx.json`'s binding list. Any name outside the four refuses to start (Q2). */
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

// What the program answers, read as the composer's shapes (`packages/composer/src/shapes.rs`): `Answer`, and `load`'s rooms.
export const ComposerRooms = z.object({ rooms: z.array(z.object({ room: z.string(), last: z.number() })), refused: z.array(z.string()).optional() });
export type ComposerRooms = z.infer<typeof ComposerRooms>;
const Call = z.object({ connection: z.string(), tool: z.string(), input: z.unknown(), deadline_ms: z.number() });
const Ask = z.object({ id: z.string(), mission: z.number(), block: z.string(), block_id: z.string().optional(), to: z.string(), body: z.unknown() });
export const ComposerAnswer = z.discriminatedUnion("answer", [
  z.object({ answer: z.literal("idle") }),
  z.object({ answer: z.literal("gather"), event: z.string().optional(), calls: z.array(Call), version: z.string().optional() }),
  z.object({
    answer: z.literal("commit"),
    save: z.unknown(),
    outbox: z.array(Ask),
    trace: z.object({ event: z.string(), lines: z.array(z.unknown()), notes: z.array(z.string()) }),
    close_failed: z.array(z.object({ mission: z.number(), block: z.string(), ask: z.string(), tries: z.number(), reason: z.string() })).optional(),
    version: z.string().optional(),
  }),
  z.object({ answer: z.literal("refused"), error: z.string(), reason: z.string(), bytes: z.number(), limit: z.number() }),
]);
export type ComposerAnswer = z.infer<typeof ComposerAnswer>;

export type ComposerHandle = {
  deploymentId: number;
  dir: string;
  bindings: readonly ComposerBindingName[];
  check: (file: string, surface: string) => Promise<unknown>;
  load: (file: string, saved: string, surface?: string) => Promise<ComposerRooms>;
  loadVersion: (file: string, saved: string, surface?: string) => Promise<ComposerRooms>;
  take: (event: unknown) => Promise<unknown>;
  next: () => Promise<ComposerAnswer>;
  answer: (answers: unknown) => Promise<ComposerAnswer>;
  callBinding: (name: ComposerBindingName, payload: unknown) => Promise<unknown>;
  stop: () => Promise<void>;
};

async function unixFetch(socket: string, path: string, body?: unknown): Promise<unknown> {
  const res =
    body === undefined
      ? await fetch(`http://composer${path}`, { unix: socket })
      : await fetch(`http://composer${path}`, { unix: socket, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`composer ${path} (${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

/**
 * Spawns one workerd worker for a deployment with a strategy file (Q1, Q2):
 * `logic/composer.js` + `logic/composer.wasm`, bindings granted from `agx.json` alone, no `thread_registry` row.
 */
export async function spawnComposer(opts: {
  deploymentId: number;
  dataDir: string;
  handlers: ComposerHandlers;
  agxJsonPath?: string;
  wasmPath?: string;
  workerdBin?: string;
}): Promise<ComposerHandle> {
  const agxPath = opts.agxJsonPath ?? DEFAULT_AGX_JSON;
  const wasmPath = opts.wasmPath ?? DEFAULT_WASM;
  const binary = opts.workerdBin ?? DEFAULT_WORKERD;

  if (!existsSync(wasmPath)) throw new Error(`composer.wasm not found at ${wasmPath}; run bun run build:composer`);
  const manifest = AgxManifest.parse(JSON.parse(readFileSync(agxPath, "utf8")));
  const bindings = parseComposerBindings(manifest.bindings);

  const id = createHash("sha256").update(`composer:${opts.deploymentId}:${Date.now()}:${Math.random()}`).digest("hex");
  const dir = join(opts.dataDir, "sandboxes", `composer-${opts.deploymentId}-${id.slice(0, 8)}`);
  const sockets = join(tmpdir(), `agx-c-${id.slice(0, 10)}`);
  mkdirSync(join(dir, "logic"), { recursive: true });
  mkdirSync(join(dir, "ext"), { recursive: true });
  mkdirSync(sockets, { recursive: true });

  const socket = join(sockets, "c.w");
  const hostSocket = join(sockets, "c.h");
  rmSync(socket, { force: true });
  rmSync(hostSocket, { force: true });

  writeFileSync(join(dir, "logic", "composer.js"), COMPOSER_JS);
  writeFileSync(join(dir, "logic", "composer.wasm"), readFileSync(wasmPath));
  for (const b of bindings) writeFileSync(join(dir, "ext", `${b}.js`), COMPOSER_BINDINGS[b]);
  writeFileSync(join(dir, "config.capnp"), composerConfig({ socket, hostSocket, bindings }));

  const hostServer = Bun.serve({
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

  const proc = Bun.spawn([binary, "serve", join(dir, "config.capnp")], {
    stdout: "ignore",
    stderr: "pipe",
    env: {}, // RC10: nothing of the host's environment goes in
    cwd: dir,
  });

  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break;
    try {
      await unixFetch(socket, "/health");
      ready = true;
      break;
    } catch {
      await Bun.sleep(25);
    }
  }
  if (!ready) {
    proc.kill("SIGKILL");
    await proc.exited;
    hostServer.stop(true);
    rmSync(sockets, { recursive: true, force: true });
    throw new Error(`composer worker for deployment ${opts.deploymentId} failed to become ready`);
  }

  let stopped = false;
  return {
    deploymentId: opts.deploymentId,
    dir,
    bindings,
    check: (file, surface) => unixFetch(socket, "/check", { file, surface }),
    load: async (file, saved, surface = "") => ComposerRooms.parse(await unixFetch(socket, "/load", { file, saved, surface })),
    loadVersion: async (file, saved, surface = "") => ComposerRooms.parse(await unixFetch(socket, "/load-version", { file, saved, surface })),
    take: (event) => unixFetch(socket, "/take", { event }),
    next: async () => ComposerAnswer.parse(await unixFetch(socket, "/next")),
    answer: async (answers) => ComposerAnswer.parse(await unixFetch(socket, "/answer", { answers })),
    callBinding: (name, payload) => unixFetch(socket, `/binding/${name}`, payload),
    async stop() {
      if (stopped) return;
      stopped = true;
      if (proc.exitCode === null) {
        proc.kill("SIGTERM");
        const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(STOP_WAIT_MS).then(() => false)]);
        if (!exited) {
          proc.kill("SIGKILL");
          await proc.exited;
        }
      }
      hostServer.stop(true);
      rmSync(sockets, { recursive: true, force: true });
    },
  };
}
