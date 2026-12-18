import type { ConversationScope } from "../durable/types";

export interface ThreadToolSchema {
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  pure?: boolean;
  description?: string;
}

export interface ThreadManifest {
  name: string;
  version: string;
  display_name?: string;
  description?: string;
  categories?: string[];
  offline?: boolean;
  permissions?: string[];
  capabilities?: Record<string, unknown>;
  tools?: Record<string, ThreadToolSchema>;
  listens?: Array<{ room: string; last?: number }>;
}

export interface WorkspaceOrbView {
  id: string;
  thread: string;
  label?: string;
  connected: boolean;
  simulated?: boolean;
  modes?: string[];
  intervals?: string[];
}

export interface WorkspaceDeploymentView {
  id: string;
  name: string;
  status: string;
  orbId?: string;
  activeMissions?: number;
}

export interface WorkspaceThreadView {
  name: string;
  version: string;
  displayName?: string;
  trusted: boolean;
  installed: boolean;
}

export interface WorkspaceSnapshot {
  sectorId: number;
  sectorName?: string;
  mode?: string;
  orbs: WorkspaceOrbView[];
  deployments: WorkspaceDeploymentView[];
  threads: WorkspaceThreadView[];
  summary?: string;
}

export interface ResolvedMarket {
  ok: boolean;
  symbol?: string;
  display?: string;
  pair?: [string, string];
  assetId?: string;
  orb?: string;
  dex?: string;
  poolAddress?: string;
  source?: string;
  priceUsd?: number;
  reserveUsd?: number;
  volume24hUsd?: number;
  asOf?: number;
  warnings?: string[];
  error?: string;
}

export interface DraftValidationDiagnostic {
  code?: string;
  message: string;
  blockId?: string;
  pointer?: string;
  severity?: "error" | "warning";
}

export interface DraftValidationResult {
  ok: boolean;
  errors: DraftValidationDiagnostic[];
  warnings: DraftValidationDiagnostic[];
  protection?: string;
  summary?: string;
}

export interface DraftState {
  revisionId: string | null;
  strategy: Record<string, unknown> | null;
  strategyJson: string | null;
  validation?: DraftValidationResult | null;
  updatedAt?: number;
}

export interface CommitDraftInput {
  scope: ConversationScope;
  conversationId: string;
  strategy: Record<string, unknown>;
  strategyJson: string;
  expectedHead: string | null;
  operationId: string;
  sourceGroup: string;
  summary?: string;
  validation?: DraftValidationResult;
}

export type CommitDraftResult =
  | {
      ok: true;
      revisionId: string;
      parentId: string | null;
      createdAt: number;
    }
  | {
      ok: false;
      conflict: true;
      currentHead: string | null;
      message: string;
    }
  | {
      ok: false;
      conflict?: false;
      message: string;
    };

export interface BacktestRequest {
  days?: number;
  interval?: string;
  delayBars?: number;
  volumeShareBps?: number;
  initialCapitalUsd?: number;
  revisionId?: string;
}

export interface BacktestResult {
  ok: boolean;
  reportId?: string;
  status?: "complete" | "failed" | "unsupported";
  returnPct?: number;
  maxDrawdownPct?: number;
  trades?: number;
  winRatePct?: number;
  profitFactor?: number;
  benchmarkReturnPct?: number;
  fidelityGaps?: string[];
  warnings?: string[];
  residualHoldings?: Record<string, number>;
  stillOpen?: number;
  error?: string;
  summary?: string;
}

export interface SweepRequest {
  inputName: string;
  values: number[];
  days?: number;
  interval?: string;
  revisionId?: string;
}

export interface SweepCandidateResult {
  requested: number;
  effective?: number;
  status: "ok" | "rejected" | "duplicate" | "unsupported" | "error";
  returnPct?: number;
  maxDrawdownPct?: number;
  trades?: number;
  error?: string;
}

export interface SweepResult {
  ok: boolean;
  inputName: string;
  reportId?: string;
  candidates: SweepCandidateResult[];
  error?: string;
}

export interface JournalEntryView {
  seq: number;
  type: string;
  at: number;
  missionId?: string;
  summary: string;
  data?: Record<string, unknown>;
}

export interface JournalQueryRequest {
  missionId?: string;
  types?: string[];
  afterSeq?: number;
  limit?: number;
}

export interface JournalQueryResult {
  entries: JournalEntryView[];
  nextCursor?: number;
  truncated?: boolean;
  missionClosed?: boolean;
}

export interface MissionDetailView {
  id: string;
  status: string;
  closed: boolean;
  strategyName?: string;
  orbId?: string;
  openedAt?: number;
  closedAt?: number;
  pnlUsd?: number;
  entryCount?: number;
  summary?: string;
  recentEvents?: JournalEntryView[];
}

export interface UserPreferences {
  autoBacktestOnEdit: boolean;
  notes: string[];
  updatedAt?: number;
  version?: number;
}

export interface UserPreferencesPatch {
  autoBacktestOnEdit?: boolean;
  addNote?: string;
  clearNotes?: boolean;
}

/**
 * Pure dependency-inverted domain ports injected by the host (Phase 4B)
 * or mocked in tests. Zero SQLite, zero host imports, zero filesystem/shell access.
 */
export interface AgentixDomainPorts {
  inspectWorkspace(scope: ConversationScope): Promise<WorkspaceSnapshot> | WorkspaceSnapshot;
  listThreadManifests(scope: ConversationScope): Promise<ThreadManifest[]> | ThreadManifest[];
  getIndicatorManifest?(): Promise<ThreadManifest | null> | ThreadManifest | null;
  resolveMarket(
    scope: ConversationScope,
    args: { query: string; orb?: string; days?: number },
  ): Promise<ResolvedMarket> | ResolvedMarket;
  /** Read current draft for the conversation (or by `scope.targetId` when called from prompt rendering without a conversationId). */
  readDraft(scope: ConversationScope, conversationId?: string): Promise<DraftState> | DraftState;
  validateDraft(
    scope: ConversationScope,
    strategy: Record<string, unknown>,
  ): Promise<DraftValidationResult> | DraftValidationResult;
  commitDraft(input: CommitDraftInput): Promise<CommitDraftResult> | CommitDraftResult;
  runBacktest(
    scope: ConversationScope,
    conversationId: string,
    req: BacktestRequest,
  ): Promise<BacktestResult> | BacktestResult;
  runSweep(
    scope: ConversationScope,
    conversationId: string,
    req: SweepRequest,
  ): Promise<SweepResult> | SweepResult;
  queryJournal(
    scope: ConversationScope,
    req: JournalQueryRequest,
  ): Promise<JournalQueryResult> | JournalQueryResult;
  readMission(
    scope: ConversationScope,
    missionId?: string,
  ): Promise<MissionDetailView | null> | MissionDetailView | null;
  getPreferences(scope: ConversationScope): Promise<UserPreferences> | UserPreferences;
  updatePreferences(
    scope: ConversationScope,
    patch: UserPreferencesPatch,
  ): Promise<UserPreferences> | UserPreferences;
}
