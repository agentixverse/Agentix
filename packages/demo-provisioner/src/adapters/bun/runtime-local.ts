import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../../core/crypto";
import type { RuntimeHandle, UpstreamTarget, WorkspaceRuntime } from "../../core/ports";
import {
  buildHostEnv,
  encodeLocalRuntimeState,
  ensureMasterKey,
  isHostReady,
  parseLocalRuntimeState,
} from "./host-helpers";
import type { PortAllocator } from "./port-allocator";

export interface LocalRuntimeOptions {
  workspacesDir: string;
  keysDir: string;
  ports: PortAllocator;
  hostDir?: string;
  threadsDir?: string;
  startupTimeoutMs?: number;
  sourceEnv?: Record<string, string | undefined>;
}

interface RunningHost {
  proc: ReturnType<typeof Bun.spawn>;
  exited: Promise<number>;
  port: number;
}

export class LocalWorkspaceRuntime implements WorkspaceRuntime {
  private readonly workspacesDir: string;
  private readonly keysDir: string;
  private readonly ports: PortAllocator;
  private readonly hostDir: string;
  private readonly threadsDir: string;
  private readonly startupTimeoutMs: number;
  private readonly sourceEnv: Record<string, string | undefined>;
  private readonly running = new Map<string, RunningHost>();

  constructor(opts: LocalRuntimeOptions) {
    this.workspacesDir = resolve(opts.workspacesDir);
    this.keysDir = resolve(opts.keysDir);
    this.ports = opts.ports;
    const repoRoot = resolve(import.meta.dir, "../../../../..");
    this.hostDir = resolve(opts.hostDir ?? join(repoRoot, "host-old"));
    this.threadsDir = resolve(opts.threadsDir ?? join(repoRoot, "threads"));
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 30_000;
    this.sourceEnv = opts.sourceEnv ?? process.env;

    mkdirSync(this.workspacesDir, { recursive: true });
    mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
  }

  async create(workspaceId: string): Promise<RuntimeHandle> {
    const port = await this.ports.allocate();
    try {
      return await this.spawnOnPort(workspaceId, port);
    } finally {
      this.ports.release(port);
    }
  }

  async resume(workspaceId: string, runtimeState: string): Promise<RuntimeHandle> {
    const parsed = parseLocalRuntimeState(runtimeState);
    if (!parsed) {
      throw new Error(`Invalid local runtime state for workspace ${workspaceId}`);
    }
    return this.spawnOnPort(workspaceId, parsed.port);
  }

  resolveUpstream(runtimeState: string, hostToken: string): UpstreamTarget | null {
    const parsed = parseLocalRuntimeState(runtimeState);
    if (!parsed || parsed.port <= 0) return null;
    return {
      baseUrl: `http://127.0.0.1:${parsed.port}`,
      hostToken,
    };
  }

  async destroy(workspaceId: string, runtimeState: string): Promise<void> {
    await this.stop(workspaceId);
    const parsed = parseLocalRuntimeState(runtimeState);
    const dataDir = parsed?.dataDir ?? join(this.workspacesDir, workspaceId);
    const masterKeyPath = parsed?.masterKeyPath ?? join(this.keysDir, workspaceId);
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
    try {
      rmSync(masterKeyPath, { force: true });
    } catch {
      // Best-effort cleanup.
    }
  }

  private async spawnOnPort(workspaceId: string, port: number): Promise<RuntimeHandle> {
    const dataDir = join(this.workspacesDir, workspaceId);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });

    const masterKeyPath = join(this.keysDir, workspaceId);
    const masterKey = ensureMasterKey(masterKeyPath);
    const tokenPath = join(dataDir, "api.token");
    const runtimeState = encodeLocalRuntimeState({ port, dataDir, masterKeyPath });

    // Idempotent check: if already tracked and responding on its fixed port, reuse it.
    const existing = this.running.get(workspaceId);
    if (existing && existing.port === port && (await isHostReady(port))) {
      if (existsSync(tokenPath)) {
        const hostToken = readFileSync(tokenPath, "utf8").trim();
        if (hostToken) {
          return {
            runtimeState,
            hostToken,
            upstream: { baseUrl: `http://127.0.0.1:${port}`, hostToken },
          };
        }
      }
    } else if (existing) {
      await this.stop(workspaceId);
    }

    const env = buildHostEnv(this.sourceEnv, {
      AGENTIX_DATA_DIR: dataDir,
      AGENTIX_PORT: String(port),
      AGENTIX_DEV_MODE: "0",
      AGENTIX_DRAIN_MS: "3000",
      AGENTIX_THREADS_DIR: this.threadsDir,
      AGENTIX_MASTER_KEY: masterKey,
    });

    const proc = Bun.spawn(["bun", "run", "src/main.ts"], {
      cwd: this.hostDir,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });

    const exited = proc.exited;
    this.running.set(workspaceId, { proc, exited, port });

    void exited.then(() => {
      const current = this.running.get(workspaceId);
      if (current && current.proc === proc) {
        this.running.delete(workspaceId);
      }
    });

    let reportedPort: number | null = null;
    let isOpen = false;
    let stderrTail = "";

    const drainStderr = async () => {
      if (!proc.stderr || typeof proc.stderr === "number") return;
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          stderrTail = (stderrTail + decoder.decode(value, { stream: true })).slice(-2000);
        }
      } catch {
        // Stream closed on shutdown.
      }
    };
    void drainStderr();

    try {
      reportedPort = await this.waitForReady(
        proc,
        exited,
        (p) => {
          reportedPort = p;
        },
        () => {
          isOpen = true;
        },
      );
    } catch (err) {
      await this.stop(workspaceId);
      const detail = stderrTail ? ` (stderr: ${stderrTail.trim()})` : "";
      throw new Error(
        `Failed to start workspace ${workspaceId}: ${err instanceof Error ? err.message : String(err)}${detail}`,
      );
    }

    if (!reportedPort || !isOpen) {
      await this.stop(workspaceId);
      throw new Error(`Workspace ${workspaceId} did not report listening+open`);
    }

    if (reportedPort !== port) {
      await this.stop(workspaceId);
      throw new Error(
        `Workspace ${workspaceId} bound unexpected port ${reportedPort} (expected ${port})`,
      );
    }

    const hostToken = readFileSync(tokenPath, "utf8").trim();
    if (!hostToken) {
      await this.stop(workspaceId);
      throw new Error(`Workspace ${workspaceId} produced an empty api.token`);
    }

    return {
      runtimeState,
      hostToken,
      upstream: { baseUrl: `http://127.0.0.1:${reportedPort}`, hostToken },
    };
  }

  private waitForReady(
    proc: ReturnType<typeof Bun.spawn>,
    exited: Promise<number>,
    onPort: (port: number) => void,
    onOpen: () => void,
  ): Promise<number> {
    return new Promise<number>((resolveReady, rejectReady) => {
      let settled = false;
      let foundPort: number | null = null;
      let foundOpen = false;

      const finish = (err: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) rejectReady(err);
        else resolveReady(foundPort!);
      };

      const timer = setTimeout(() => {
        finish(new Error(`Timed out after ${this.startupTimeoutMs}ms waiting for host open`));
      }, this.startupTimeoutMs);

      exited.then((code) => {
        finish(new Error(`Host process exited prematurely with code ${code}`));
      });

      const readStdout = async () => {
        if (!proc.stdout || typeof proc.stdout === "number") {
          finish(new Error("Host stdout is not a readable stream"));
          return;
        }
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buffer.indexOf("\n")) !== -1) {
              const line = buffer.slice(0, idx).trim();
              buffer = buffer.slice(idx + 1);
              if (!line || !line.startsWith("{")) continue;
              try {
                const ev: unknown = JSON.parse(line);
                if (!isRecord(ev)) continue;
                if (ev.event === "listening" && typeof ev.port === "number") {
                  foundPort = ev.port;
                  onPort(ev.port);
                } else if (ev.event === "host" && ev.state === "open") {
                  foundOpen = true;
                  onOpen();
                }
                if (foundPort !== null && foundOpen) {
                  finish(null);
                }
              } catch {
                // Non-JSON log line; ignore.
              }
            }
          }
        } catch {
          // Stream closed on shutdown.
        }
      };
      void readStdout();
    });
  }

  async stop(workspaceId: string): Promise<void> {
    const entry = this.running.get(workspaceId);
    if (!entry) return;
    this.running.delete(workspaceId);

    try {
      entry.proc.kill("SIGTERM");
    } catch {
      return;
    }

    const exitedCleanly = await Promise.race([
      entry.exited.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 10_000)),
    ]);

    if (!exitedCleanly) {
      try {
        entry.proc.kill("SIGKILL");
      } catch {
        // Already exited.
      }
      await entry.exited.catch(() => {});
    }
  }

  async stopAll(): Promise<void> {
    const ids = [...this.running.keys()];
    await Promise.all(ids.map((id) => this.stop(id)));
  }

  activeProcessCount(): number {
    return this.running.size;
  }

  getPid(workspaceId: string): number | null {
    return this.running.get(workspaceId)?.proc.pid ?? null;
  }
}
