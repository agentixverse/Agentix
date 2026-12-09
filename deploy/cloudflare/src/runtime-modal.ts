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
  sandboxId: string | null;
  connectUrl: string | null;
  connectToken: string | null;
  snapshotImageId: string | null;
  sealedMasterKey: string;
}

export interface ModalRuntimeOptions {
  controlUrl: string;
  controlSecret: string;
  wrapSecret: string;
  fetchImpl?: typeof fetch;
}

function parseModalRuntimeState(raw: string): ModalRuntimeState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.sealedMasterKey !== "string" || !parsed.sealedMasterKey) return null;
    return {
      sandboxId: typeof parsed.sandboxId === "string" ? parsed.sandboxId : null,
      connectUrl: typeof parsed.connectUrl === "string" ? parsed.connectUrl : null,
      connectToken: typeof parsed.connectToken === "string" ? parsed.connectToken : null,
      snapshotImageId: typeof parsed.snapshotImageId === "string" ? parsed.snapshotImageId : null,
      sealedMasterKey: parsed.sealedMasterKey,
    };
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
      const msg =
        isRecord(body) && typeof body.detail === "string"
          ? body.detail
          : isRecord(body) && typeof body.error === "string"
            ? body.error
            : `HTTP ${res.status}`;
      throw new Error(`Modal control ${path} failed: ${msg}`);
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

    const state: ModalRuntimeState = {
      sandboxId,
      connectUrl,
      connectToken,
      snapshotImageId: null,
      sealedMasterKey,
    };

    return {
      runtimeState: JSON.stringify(state),
      hostToken,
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

    const data = await this.postControl("/pause", {
      sandboxId: parsed.sandboxId,
    });

    const snapshotImageId =
      typeof data.snapshotImageId === "string" ? data.snapshotImageId : parsed.snapshotImageId;

    const next: ModalRuntimeState = {
      sandboxId: null,
      connectUrl: null,
      connectToken: null,
      snapshotImageId,
      sealedMasterKey: parsed.sealedMasterKey,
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
      masterKey,
    });

    const sandboxId = typeof data.sandboxId === "string" ? data.sandboxId : null;
    const connectUrl = typeof data.connectUrl === "string" ? data.connectUrl : null;
    const connectToken = typeof data.connectToken === "string" ? data.connectToken : null;
    const hostToken = typeof data.hostToken === "string" ? data.hostToken : null;

    if (!sandboxId || !connectUrl || !connectToken || !hostToken) {
      throw new Error("Modal /resume response missing required sandbox fields");
    }

    const next: ModalRuntimeState = {
      sandboxId,
      connectUrl,
      connectToken,
      snapshotImageId: parsed.snapshotImageId,
      sealedMasterKey: parsed.sealedMasterKey,
    };

    return {
      runtimeState: JSON.stringify(next),
      hostToken,
      upstream: {
        baseUrl: connectUrl,
        hostToken,
        queryParams: { _modal_connect_token: connectToken },
      },
    };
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
}
