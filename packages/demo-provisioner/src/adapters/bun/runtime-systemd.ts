import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeHandle, UpstreamTarget, WorkspaceRuntime } from "../../core/ports";
import {
  encodeLocalRuntimeState,
  ensureMasterKey,
  isHostReady,
  parseLocalRuntimeState,
} from "./host-helpers";
import type { PortAllocator } from "./port-allocator";

export interface SystemdCommandResult {
  exitCode: number;
  stderr: string;
}

export interface SystemdRuntimeOptions {
  ports: PortAllocator;
  workspacesDir?: string;
  keysDir?: string;
  envDir?: string;
  unitPrefix?: string;
  startupTimeoutMs?: number;
  runCommand?: (cmd: string[]) => Promise<SystemdCommandResult>;
  probeReady?: (port: number) => Promise<boolean>;
}

async function defaultRunCommand(cmd: string[]): Promise<SystemdCommandResult> {
  const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  return { exitCode, stderr };
}

export class SystemdWorkspaceRuntime implements WorkspaceRuntime {
  private readonly ports: PortAllocator;
  private readonly workspacesDir: string;
  private readonly keysDir: string;
  private readonly envDir: string;
  private readonly unitPrefix: string;
  private readonly startupTimeoutMs: number;
  private readonly runCommand: (cmd: string[]) => Promise<SystemdCommandResult>;
  private readonly probeReady: (port: number) => Promise<boolean>;

  constructor(opts: SystemdRuntimeOptions) {
    this.ports = opts.ports;
    this.workspacesDir = opts.workspacesDir ?? "/var/lib/agentix-demo";
    this.keysDir = opts.keysDir ?? "/etc/agentix-demo/keys";
    this.envDir = opts.envDir ?? "/etc/agentix-demo/workspaces";
    this.unitPrefix = opts.unitPrefix ?? "agentix-demo";
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 30_000;
    this.runCommand = opts.runCommand ?? defaultRunCommand;
    this.probeReady = opts.probeReady ?? isHostReady;
  }

  private unitName(workspaceId: string): string {
    return `${this.unitPrefix}@${workspaceId}.service`;
  }

  private envFilePath(workspaceId: string): string {
    return join(this.envDir, `${workspaceId}.env`);
  }

  private async isUnitActive(unit: string): Promise<boolean> {
    const res = await this.runCommand(["systemctl", "is-active", "--quiet", unit]);
    return res.exitCode === 0;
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
      throw new Error(`Invalid systemd runtime state for workspace ${workspaceId}`);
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
      rmSync(this.envFilePath(workspaceId), { force: true });
    } catch {
      // Best-effort cleanup.
    }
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
    const tokenPath = join(dataDir, "api.token");
    mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.envDir, { recursive: true, mode: 0o755 });

    const masterKeyPath = join(this.keysDir, workspaceId);
    ensureMasterKey(masterKeyPath);
    const runtimeState = encodeLocalRuntimeState({ port, dataDir, masterKeyPath });

    const envPath = this.envFilePath(workspaceId);
    writeFileSync(envPath, `AGENTIX_PORT=${port}\n`, { mode: 0o644 });
    try {
      chmodSync(envPath, 0o644);
    } catch {
      // Ignore on filesystems that don't support chmod.
    }

    const unit = this.unitName(workspaceId);

    if ((await this.isUnitActive(unit)) && (await this.probeReady(port)) && existsSync(tokenPath)) {
      const hostToken = readFileSync(tokenPath, "utf8").trim();
      if (hostToken) {
        return {
          runtimeState,
          hostToken,
          upstream: { baseUrl: `http://127.0.0.1:${port}`, hostToken },
        };
      }
    }

    const startRes = await this.runCommand(["systemctl", "start", unit]);
    if (startRes.exitCode !== 0) {
      throw new Error(
        `systemctl start ${unit} failed (${startRes.exitCode}): ${startRes.stderr.trim()}`,
      );
    }

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if ((await this.isUnitActive(unit)) && (await this.probeReady(port)) && existsSync(tokenPath)) {
        const hostToken = readFileSync(tokenPath, "utf8").trim();
        if (hostToken) {
          return {
            runtimeState,
            hostToken,
            upstream: { baseUrl: `http://127.0.0.1:${port}`, hostToken },
          };
        }
      }
      await Bun.sleep(200);
    }

    await this.stop(workspaceId);
    throw new Error(`Timed out waiting for systemd unit ${unit} on port ${port} to open`);
  }

  async stop(workspaceId: string): Promise<void> {
    const unit = this.unitName(workspaceId);
    await this.runCommand(["systemctl", "stop", unit]);
  }
}
