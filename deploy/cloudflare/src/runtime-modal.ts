import {
  isRecord,
  randomHex,
  sealSecret,
  unsealSecret,
} from "../../../packages/demo-provisioner/src/core/crypto";
import type {
  RuntimeHandle,
  UpstreamTarget,
  WorkspaceRuntime,
} from "../../../packages/demo-provisioner/src/core/ports";

export interface ModalRuntimeState {
  storageVersion: 1 | 2;
  sandboxId: string | null;
  connectUrl: string | null;
  connectToken: string | null;
  snapshotImageId: string | null;
  sealedMasterKey: string;
  volumeName?: string | null;
  generationId?: string | null;
  sha256?: string | null;
  buildId?: string | null;
}

export interface ModalRuntimeOptions {
  controlUrl: string;
  controlSecret: string;
  wrapSecret: string;
  fetchImpl?: typeof fetch;
}

export function parseModalRuntimeState(raw: string): ModalRuntimeState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.sealedMasterKey !== "string" || !parsed.sealedMasterKey) return null;

    let storageVersion: 1 | 2;
    if (parsed.storageVersion === undefined || parsed.storageVersion === 1) {
      storageVersion = 1;
    } else if (parsed.storageVersion === 2) {
      storageVersion = 2;
    } else {
      // Reject unknown storageVersion instead of silently coercing.
      return null;
    }

    const base: ModalRuntimeState = {
      storageVersion,
      sandboxId: typeof parsed.sandboxId === "string" ? parsed.sandboxId : null,
      connectUrl: typeof parsed.connectUrl === "string" ? parsed.connectUrl : null,
      connectToken: typeof parsed.connectToken === "string" ? parsed.connectToken : null,
      snapshotImageId: typeof parsed.snapshotImageId === "string" ? parsed.snapshotImageId : null,
      sealedMasterKey: parsed.sealedMasterKey,
    };

    if (storageVersion === 2 || parsed.volumeName !== undefined || parsed.generationId !== undefined) {
      base.volumeName = typeof parsed.volumeName === "string" ? parsed.volumeName : null;
      base.generationId = typeof parsed.generationId === "string" ? parsed.generationId : null;
      base.sha256 = typeof parsed.sha256 === "string" ? parsed.sha256 : null;
      base.buildId = typeof parsed.buildId === "string" ? parsed.buildId : null;
    }
    return base;
  } catch {
    return null;
  }
}

export class ModalWorkspaceRuntime implements WorkspaceRuntime {
  private readonly controlUrl: string;
  private readonly controlSecret: string;
  private readonly wrapSecret: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ModalRuntimeOptions) {
    this.controlUrl = opts.controlUrl.replace(/\/+$/, "");
    this.controlSecret = opts.controlSecret;
    this.wrapSecret = opts.wrapSecret;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private async postControl(
    path: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(`${this.controlUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.controlSecret}`,
      },
      body: JSON.stringify(payload),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      // Redact control-plane detail / startup logs / URLs from thrown errors.
      throw new Error(`Modal control ${path} failed (HTTP ${res.status})`);
    }
    if (!isRecord(body)) {
      throw new Error(`Modal control ${path} returned non-object JSON`);
    }
    return body;
  }

  async create(workspaceId: string): Promise<RuntimeHandle> {
    const masterKey = randomHex(32);
    const sealedMasterKey = await sealSecret(masterKey, this.wrapSecret);

    const data = await this.postControl("/create", {
      workspaceId,
      masterKey,
    });

    const sandboxId = typeof data.sandboxId === "string" ? data.sandboxId : null;
    const connectUrl = typeof data.connectUrl === "string" ? data.connectUrl : null;
    const connectToken = typeof data.connectToken === "string" ? data.connectToken : null;
    const hostToken = typeof data.hostToken === "string" ? data.hostToken : null;

    if (!sandboxId || !connectUrl || !connectToken || !hostToken) {
      throw new Error("Modal /create response missing required sandbox fields");
    }

    const buildId = typeof data.buildId === "string" ? data.buildId : null;
    const volumeName = typeof data.volumeName === "string" ? data.volumeName : null;
    const state: ModalRuntimeState = {
      storageVersion: volumeName ? 2 : 1,
      sandboxId,
      connectUrl,
      connectToken,
      snapshotImageId: null,
      sealedMasterKey,
      ...(volumeName ? { volumeName, generationId: null, sha256: null } : {}),
      ...(buildId ? { buildId } : {}),
    };

    return {
      runtimeState: JSON.stringify(state),
      hostToken,
      buildId,
      upstream: {
        baseUrl: connectUrl,
        hostToken,
        queryParams: { _modal_connect_token: connectToken },
      },
    };
  }

  async pause(workspaceId: string, runtimeState: string): Promise<{ runtimeState: string }> {
    const parsed = parseModalRuntimeState(runtimeState);
    if (!parsed) {
      throw new Error(`Invalid Modal runtime state for workspace ${workspaceId}`);
    }
    if (!parsed.sandboxId) {
      return { runtimeState };
    }

    const masterKey = await unsealSecret(parsed.sealedMasterKey, this.wrapSecret).catch(() => null);
    const data = await this.postControl("/pause", {
      sandboxId: parsed.sandboxId,
      workspaceId,
      ...(masterKey ? { masterKey } : {}),
    });

    const newSnapshotImageId =
      typeof data.snapshotImageId === "string" && data.snapshotImageId.trim()
        ? data.snapshotImageId.trim()
        : null;
    const newGenerationId =
      typeof data.generationId === "string" && data.generationId.trim()
        ? data.generationId.trim()
        : null;

    if (!newSnapshotImageId && !newGenerationId) {
      throw new Error("Modal /pause response missing checkpoint identifier");
    }

    const next: ModalRuntimeState = newGenerationId
      ? {
          storageVersion: 2,
          sandboxId: null,
          connectUrl: null,
          connectToken: null,
          snapshotImageId: newSnapshotImageId ?? parsed.snapshotImageId,
          sealedMasterKey: parsed.sealedMasterKey,
          volumeName: typeof data.volumeName === "string" ? data.volumeName : (parsed.volumeName ?? null),
          generationId: newGenerationId,
          sha256: typeof data.sha256 === "string" ? data.sha256 : (parsed.sha256 ?? null),
          buildId: typeof data.buildId === "string" ? data.buildId : (parsed.buildId ?? null),
        }
      : {
          storageVersion: parsed.storageVersion,
          sandboxId: null,
          connectUrl: null,
          connectToken: null,
          snapshotImageId: newSnapshotImageId,
          sealedMasterKey: parsed.sealedMasterKey,
          ...(parsed.storageVersion === 2
            ? {
                volumeName: parsed.volumeName ?? null,
                generationId: parsed.generationId ?? null,
                sha256: parsed.sha256 ?? null,
                buildId: parsed.buildId ?? null,
              }
            : {}),
        };
    return { runtimeState: JSON.stringify(next) };
  }

  async resume(workspaceId: string, runtimeState: string): Promise<RuntimeHandle> {
    const parsed = parseModalRuntimeState(runtimeState);
    if (!parsed) {
      throw new Error(`Invalid Modal runtime state for workspace ${workspaceId}`);
    }

    const masterKey = await unsealSecret(parsed.sealedMasterKey, this.wrapSecret);
    const data = await this.postControl("/resume", {
      workspaceId,
      snapshotImageId: parsed.snapshotImageId,
      volumeName: parsed.volumeName ?? null,
      generationId: parsed.generationId ?? null,
      sha256: parsed.sha256 ?? null,
      masterKey,
    });

    const sandboxId = typeof data.sandboxId === "string" ? data.sandboxId : null;
    const connectUrl = typeof data.connectUrl === "string" ? data.connectUrl : null;
    const connectToken = typeof data.connectToken === "string" ? data.connectToken : null;
    const hostToken = typeof data.hostToken === "string" ? data.hostToken : null;
    const buildId = typeof data.buildId === "string" ? data.buildId : (parsed.buildId ?? null);

    if (!sandboxId || !connectUrl || !connectToken || !hostToken) {
      throw new Error("Modal /resume response missing required sandbox fields");
    }

    const nextStorageVersion: 1 | 2 =
      data.storageVersion === 2 || parsed.storageVersion === 2 ? 2 : 1;
    const next: ModalRuntimeState = {
      storageVersion: nextStorageVersion,
      sandboxId,
      connectUrl,
      connectToken,
      snapshotImageId:
        typeof data.snapshotImageId === "string" ? data.snapshotImageId : parsed.snapshotImageId,
      sealedMasterKey: parsed.sealedMasterKey,
      ...(nextStorageVersion === 2
        ? {
            volumeName:
              typeof data.volumeName === "string" ? data.volumeName : (parsed.volumeName ?? null),
            generationId:
              typeof data.generationId === "string"
                ? data.generationId
                : (parsed.generationId ?? null),
            sha256: typeof data.sha256 === "string" ? data.sha256 : (parsed.sha256 ?? null),
            buildId,
          }
        : buildId
          ? { buildId }
          : {}),
    };

    return {
      runtimeState: JSON.stringify(next),
      hostToken,
      buildId,
      upstream: {
        baseUrl: connectUrl,
        hostToken,
        queryParams: { _modal_connect_token: connectToken },
      },
    };
  }

  async inspect(workspaceId: string, runtimeState: string): Promise<{ alive: boolean }> {
    const parsed = parseModalRuntimeState(runtimeState);
    if (!parsed) {
      throw new Error(`Invalid Modal runtime state for workspace ${workspaceId}`);
    }
    if (!parsed.sandboxId) {
      return { alive: false };
    }
    const data = await this.postControl("/inspect", {
      sandboxId: parsed.sandboxId,
    });
    return { alive: data.alive === true };
  }

  resolveUpstream(runtimeState: string, hostToken: string): UpstreamTarget | null {
    const parsed = parseModalRuntimeState(runtimeState);
    if (!parsed || !parsed.connectUrl || !parsed.connectToken) return null;
    return {
      baseUrl: parsed.connectUrl,
      hostToken,
      queryParams: { _modal_connect_token: parsed.connectToken },
    };
  }

  async destroy(workspaceId: string, runtimeState: string): Promise<void> {
    const parsed = parseModalRuntimeState(runtimeState);
    if (!parsed?.sandboxId) return;
    await this.postControl("/terminate", {
      sandboxId: parsed.sandboxId,
    });
  }

  async purge(workspaceId: string, runtimeState: string): Promise<void> {
    const parsed = parseModalRuntimeState(runtimeState);
    await this.postControl("/purge", {
      workspaceId,
      sandboxId: parsed?.sandboxId ?? null,
      volumeName: parsed?.volumeName ?? `agentix-ws-${workspaceId}`,
    });
  }
}
