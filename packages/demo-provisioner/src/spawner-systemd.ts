import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ensureMasterKey,
  isHostReady,
  type SpawnOptions,
  type SpawnResult,
  type WorkspaceSpawner,
} from "./spawner";

export interface SystemdCommandResult {
  exitCode: number;
  stderr: string;
}

export interface SystemdSpawnerOptions {
  /** Base directory for workspace data (default `/var/lib/agentix-demo`). */
  workspacesDir?: string;
  /** Base directory for master keys (default `/etc/agentix-demo/keys`). */
  keysDir?: string;
  /** Directory for per-workspace env files (default `/etc/agentix-demo/workspaces`). */
  envDir?: string;
  /** Template unit prefix (default `agentix-demo`). */
  unitPrefix?: string;
  /** Startup timeout in ms (default 30_000). */
  startupTimeoutMs?: number;
  /** Injectable command runner for tests (defaults to `Bun.spawn`). */
  runCommand?: (cmd: string[]) => Promise<SystemdCommandResult>;
  /** Injectable live readiness probe for tests (defaults to `isHostReady`). */
  probeReady?: (port: number) => Promise<boolean>;
}

async function defaultRunCommand(cmd: string[]): Promise<SystemdCommandResult> {
  const proc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  return { exitCode, stderr };
}

export class SystemdWorkspaceSpawner implements WorkspaceSpawner {
  private readonly workspacesDir: string;
  private readonly keysDir: string;
  private readonly envDir: string;
  private readonly unitPrefix: string;
  private readonly startupTimeoutMs: number;
  private readonly runCommand: (cmd: string[]) => Promise<SystemdCommandResult>;
  private readonly probeReady: (port: number) => Promise<boolean>;

  constructor(opts: SystemdSpawnerOptions = {}) {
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

  async spawn(workspaceId: string, opts: SpawnOptions): Promise<SpawnResult> {
    const dataDir = join(this.workspacesDir, workspaceId);
    const tokenPath = join(dataDir, "api.token");
    mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.envDir, { recursive: true, mode: 0o755 });

    // Preserve existing master key across restarts; only generate if absent.
    const masterKeyPath = join(this.keysDir, workspaceId);
    ensureMasterKey(masterKeyPath);

    // Pin fixed port in per-workspace env file (0644 so systemd/DynamicUser can read it).
    const envPath = this.envFilePath(workspaceId);
    writeFileSync(envPath, `AGENTIX_PORT=${opts.port}\n`, { mode: 0o644 });
    try {
      chmodSync(envPath, 0o644);
    } catch {
      // Ignore on filesystems that don't support chmod.
    }

    const unit = this.unitName(workspaceId);

    // If unit is already active and answering live health probe, reuse it without restarting.
    if ((await this.isUnitActive(unit)) && (await this.probeReady(opts.port)) && existsSync(tokenPath)) {
      const hostToken = readFileSync(tokenPath, "utf8").trim();
      if (hostToken) {
        return { port: opts.port, dataDir, hostToken, masterKeyPath };
      }
    }

    const startRes = await this.runCommand(["systemctl", "start", unit]);
    if (startRes.exitCode !== 0) {
      throw new Error(
        `systemctl start ${unit} failed (${startRes.exitCode}): ${startRes.stderr.trim()}`,
      );
    }

    // Wait for actual live HTTP readiness on 127.0.0.1:<port> (never trust stale journal lines).
    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if ((await this.isUnitActive(unit)) && (await this.probeReady(opts.port)) && existsSync(tokenPath)) {
        const hostToken = readFileSync(tokenPath, "utf8").trim();
        if (hostToken) {
          return { port: opts.port, dataDir, hostToken, masterKeyPath };
        }
      }
      await Bun.sleep(200);
    }

    await this.stop(workspaceId);
    throw new Error(`Timed out waiting for systemd unit ${unit} on port ${opts.port} to open`);
  }

  async stop(workspaceId: string): Promise<void> {
    const unit = this.unitName(workspaceId);
    await this.runCommand(["systemctl", "stop", unit]);
  }

  async cleanup(workspaceId: string): Promise<void> {
    try {
      rmSync(this.envFilePath(workspaceId), { force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}
