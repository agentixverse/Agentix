import type {
  AgentAbortResponse,
  AgentConversationResponse,
  AgentixStrategyFile,
  AgentPreferences,
  AgentRole,
  AgentSubmitResponse,
  MissionChatResponse,
  MissionDetailData,
  MissionResult,
  BacktestFill,
  BacktestResponse,
  BootstrapResponse,
  CheckStrategyResult,
  Deployment,
  DraftCommitResponse,
  DraftConflictPayload,
  DraftStateResponse,
  JournalEntry,
  KillSwitch,
  PaperOrb,
  PatchResponse,
  SavedStrategyRecord,
  SectorSummary,
  StrategyTemplate,
  SubmissionMode,
  TradeExplanation,
  VisualGraph,
} from "./types";

export class DraftConflictError extends Error {
  readonly status = 409;
  readonly conflict: DraftConflictPayload;

  constructor(conflict: DraftConflictPayload) {
    super(conflict.error || "Draft was updated elsewhere.");
    this.name = "DraftConflictError";
    this.conflict = conflict;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string; message?: string; reason?: string };
      message = errBody.error ?? errBody.message ?? errBody.reason ?? message;
    } catch {
      const text = await res.text().catch(() => "");
      if (text) message = text.slice(0, 200);
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export const api = {
  bootstrap(): Promise<BootstrapResponse> {
    return request<BootstrapResponse>("/api/bootstrap");
  },

  createSector(name: string): Promise<{ sector: SectorSummary }> {
    return request<{ sector: SectorSummary }>("/api/sectors", { method: "POST", body: JSON.stringify({ name }) });
  },

  selectSector(id: string): Promise<BootstrapResponse> {
    return request<BootstrapResponse>(`/api/sectors/${encodeURIComponent(id)}/select`, { method: "POST", body: "{}" });
  },

  templates(): Promise<{ templates: StrategyTemplate[] }> {
    return request<{ templates: StrategyTemplate[] }>("/api/templates");
  },

  strategies(): Promise<{ strategies: SavedStrategyRecord[] }> {
    return request<{ strategies: SavedStrategyRecord[] }>("/api/strategies");
  },

  saveStrategy(body: {
    id?: string | number;
    name?: string;
    strategy: AgentixStrategyFile;
    commandId?: string;
    draftId?: string;
  }): Promise<{ strategy: SavedStrategyRecord; created: boolean; draftId?: string }> {
    return request<{ strategy: SavedStrategyRecord; created: boolean; draftId?: string }>("/api/strategies", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  deleteStrategy(id: string | number): Promise<{ deleted: boolean; id: string }> {
    return request<{ deleted: boolean; id: string }>(`/api/strategies/${encodeURIComponent(String(id))}`, {
      method: "DELETE",
    });
  },

  reconcileOrb(orbId: string): Promise<{ ok: boolean; orb?: PaperOrb }> {
    return request<{ ok: boolean; orb?: PaperOrb }>(`/api/orbs/${encodeURIComponent(orbId)}/reconcile`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  /** The host's own check of a strategy file as written, plus its summary graph (null when outside lossless subset). */
  checkStrategy(strategy: AgentixStrategyFile): Promise<{ check: CheckStrategyResult; incomplete?: boolean; visualGraph: VisualGraph | null }> {
    return request("/api/studio/check", { method: "POST", body: JSON.stringify({ strategy }) });
  },

  getAgentConversation(role: AgentRole, targetId: string): Promise<AgentConversationResponse> {
    return request<AgentConversationResponse>(
      `/api/agent/conversations/${encodeURIComponent(role)}/${encodeURIComponent(targetId)}`,
    );
  },

  submitAgentConversation(
    role: AgentRole,
    targetId: string,
    body: {
      requestId: string;
      mode?: SubmissionMode;
      text?: string;
      metadata?: Record<string, unknown>;
      onAbort?: "withdraw" | "keep";
      runKind?: "chat" | "draft" | "strategy_ask";
    },
  ): Promise<AgentSubmitResponse> {
    return request<AgentSubmitResponse>(
      `/api/agent/conversations/${encodeURIComponent(role)}/${encodeURIComponent(targetId)}/submit`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  abortAgentConversation(
    role: AgentRole,
    targetId: string,
    runId?: string,
  ): Promise<AgentAbortResponse> {
    return request<AgentAbortResponse>(
      `/api/agent/conversations/${encodeURIComponent(role)}/${encodeURIComponent(targetId)}/abort`,
      {
        method: "POST",
        body: JSON.stringify(runId ? { runId } : {}),
      },
    );
  },

  getDraftState(draftId: string): Promise<DraftStateResponse> {
    return request<DraftStateResponse>(`/api/studio/drafts/${encodeURIComponent(draftId)}/state`);
  },

  async commitDraft(
    draftId: string,
    body: {
      expectedHead: string | null;
      operationId: string;
      sourceGroup?: string | null;
      strategy: AgentixStrategyFile;
    },
  ): Promise<DraftCommitResponse> {
    const res = await fetch(`/api/studio/drafts/${encodeURIComponent(draftId)}/commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      const payload = (await res.json()) as DraftConflictPayload;
      throw new DraftConflictError(payload);
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new Error(errBody.error ?? errBody.message ?? `Draft commit failed (${res.status})`);
    }
    return (await res.json()) as DraftCommitResponse;
  },

  async undoDraft(
    draftId: string,
    body: { expectedHead: string; operationId: string },
  ): Promise<DraftCommitResponse> {
    const res = await fetch(`/api/studio/drafts/${encodeURIComponent(draftId)}/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      const payload = (await res.json()) as DraftConflictPayload;
      throw new DraftConflictError(payload);
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new Error(errBody.error ?? errBody.message ?? `Draft undo failed (${res.status})`);
    }
    return (await res.json()) as DraftCommitResponse;
  },

  getAgentPreferences(): Promise<AgentPreferences> {
    return request<AgentPreferences>("/api/agent/preferences");
  },

  putAgentPreferences(body: { autoBacktestOnEdit?: boolean; notes?: string | string[] }): Promise<AgentPreferences> {
    return request<AgentPreferences>("/api/agent/preferences", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  patch(body: {
    strategy: AgentixStrategyFile;
    inputKey: string;
    value: number | string;
    meta?: { latestPrice?: number; priceChangePct?: number };
  }): Promise<PatchResponse> {
    return request<PatchResponse>("/api/studio/patch", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  backtest(body: {
    strategy: AgentixStrategyFile;
    days?: number;
    capitalUsdc?: number;
    feeBps?: number;
    slippageBps?: number;
    delayMs?: number;
    volumeShareBps?: number;
    poolAddress?: string;
    sweep?: boolean;
  }): Promise<BacktestResponse> {
    return request<BacktestResponse>("/api/studio/backtest", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  /** The replay the host kept for exactly these rules and settings, if any (shown instead of replaying again). */
  savedReplay(body: { strategy: AgentixStrategyFile; days?: number; capitalUsdc?: number; feeBps?: number; slippageBps?: number; poolAddress?: string }): Promise<{ report: BacktestResponse | null }> {
    return request("/api/studio/replay/saved", { method: "POST", body: JSON.stringify(body) });
  },

  /** Only the parameter sweep, asked for after the replay has answered (see host runStudioSweep). */
  sweep(body: { strategy: AgentixStrategyFile; days?: number; capitalUsdc?: number; feeBps?: number; slippageBps?: number; poolAddress?: string }): Promise<{ sweep: NonNullable<BacktestResponse["sweep"]> }> {
    return request("/api/studio/sweep", { method: "POST", body: JSON.stringify(body) });
  },

  explain(body: {
    strategy: AgentixStrategyFile;
    fill: BacktestFill;
    context?: Record<string, unknown>;
  }): Promise<TradeExplanation> {
    return request<TradeExplanation>("/api/studio/explain", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  deploy(body: {
    strategy: AgentixStrategyFile;
    strategyId?: number;
    orbId?: string;
    name?: string;
    review?: boolean;
    draftId?: string;
  }): Promise<{ deployment: Deployment; orb: PaperOrb; draftId?: string }> {
    return request<{ deployment: Deployment; orb: PaperOrb; draftId?: string }>("/api/deployments/deploy", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  approve(id: string, valuesHash: string) {
    return request<{ deployment: Deployment }>(`/api/deployments/${encodeURIComponent(id)}/approve`, {
      method: "POST", body: JSON.stringify({ valuesHash }),
    });
  },

  pauseDeployment(id: string): Promise<{ deployment: Deployment }> {
    return request<{ deployment: Deployment }>(`/api/deployments/${encodeURIComponent(id)}/pause`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  resumeDeployment(id: string): Promise<{ deployment: Deployment }> {
    return request<{ deployment: Deployment }>(`/api/deployments/${encodeURIComponent(id)}/resume`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  undeploy(id: string, close = false): Promise<{ deployment: Deployment }> {
    return request<{ deployment: Deployment }>(`/api/deployments/${encodeURIComponent(id)}/undeploy`, {
      method: "POST",
      body: JSON.stringify({ close }),
    });
  },

  createOrb(body?: {
    name?: string;
    thread?: string;
    startingUsdc?: number;
    fresh?: boolean;
  }): Promise<{ orb: PaperOrb }> {
    return request<{ orb: PaperOrb }>("/api/orbs", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    });
  },

  tradeOrb(
    orbId: string,
    body: {
      assets: [string, string];
      side: "buy" | "sell";
      quoteUsd?: number;
      missionId?: number;
      commandId?: string;
      stopLossPct?: number;
    },
  ) {
    return request<{ action: { missionId: number; state?: string; protection?: string }; fill?: { price: string }; orb: PaperOrb; journalEntry?: JournalEntry }>(
      `/api/orbs/${encodeURIComponent(orbId)}/trade`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  createKill(body: {
    level: "reduce" | "flatten";
    reason: string;
    scope?: "sector" | "orb";
    orbId?: string;
  }): Promise<{ kill: KillSwitch }> {
    return request<{ kill: KillSwitch }>("/api/kills", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  threadPanel(thread: string, slot: string): Promise<{ title: string; slot: string; srcdoc: string; hash: string; help_url?: string; init?: string }> {
    return request(`/api/threads/${encodeURIComponent(thread)}/ui/${encodeURIComponent(slot)}`);
  },

  /** One of a thread's own tools, for its panel; on an orb's instance when `orbId` is given. */
  threadTool(thread: string, tool: string, input: unknown = {}, orbId?: string | number): Promise<{ output: unknown }> {
    return request(`/api/threads/${encodeURIComponent(thread)}/tools/${encodeURIComponent(tool)}`, {
      method: "POST",
      body: JSON.stringify({ input, ...(orbId !== undefined ? { orbId: Number(orbId) } : {}) }),
    });
  },

  trustThread(hash: string): Promise<{ name: string; version: string }> {
    return request(`/api/threads/${encodeURIComponent(hash)}/trust`, { method: "POST" });
  },

  strategyRuns(strategyId: number): Promise<{ runs: unknown[] }> {
    return request(`/api/strategies/${strategyId}/runs`);
  },

  strategyVersions(strategyId: number): Promise<{
    strategy: SavedStrategyRecord;
    versions: { versionId: number; versionNumber: number; hash: string; createdAt: number; strategy: AgentixStrategyFile; visualGraph: VisualGraph | null }[];
  }> {
    return request(`/api/strategies/${strategyId}`);
  },

  boardResults(): Promise<{ sectorId: string; missions: MissionResult[] }> {
    return request("/api/missions/results");
  },

  mission(id: string): Promise<MissionDetailData> {
    return request(`/api/missions/${encodeURIComponent(id)}`);
  },

  chatMission(missionId: string | number, text: string, requestId?: string): Promise<MissionChatResponse> {
    return request<MissionChatResponse>(`/api/missions/${encodeURIComponent(String(missionId))}/chat`, {
      method: "POST",
      body: JSON.stringify(requestId ? { text, requestId } : { text }),
    });
  },

  orbMissions(orbId: string): Promise<{ missions: { id: number; state: string; created_at: number; closed_at?: number; realized_usd: { amount: string } | null; pair?: string | null; strategy_name?: string | null }[] }> {
    return request(`/api/orbs/${encodeURIComponent(orbId)}/missions`);
  },

  setSectorPolicy(policy: Record<string, unknown>): Promise<{ policy: Record<string, unknown> }> {
    return request<{ policy: Record<string, unknown> }>("/api/sector/policy", { method: "PUT", body: JSON.stringify(policy) });
  },

  setOrbPolicy(orbId: string, policy: Record<string, unknown>): Promise<{ orb: PaperOrb }> {
    return request<{ orb: PaperOrb }>(`/api/orbs/${encodeURIComponent(orbId)}/policy`, { method: "PUT", body: JSON.stringify(policy) });
  },

  renameOrb(orbId: string, name: string): Promise<{ orb: PaperOrb }> {
    return request<{ orb: PaperOrb }>(`/api/orbs/${encodeURIComponent(orbId)}`, { method: "PATCH", body: JSON.stringify({ name }) });
  },

  liftKill(id: string): Promise<{ lifted: boolean }> {
    return request<{ lifted: boolean }>(`/api/kills/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  journal(limit = 100, before?: number) {
    return request<{ sectorId: string; entries: JournalEntry[]; missions?: { id: number; state: string; deployment_id: number; created_at: number }[]; hasMore?: boolean; nextBefore?: number }>(
      `/api/journal?limit=${limit}${before ? `&before=${before}` : ""}`,
    );
  },
};
