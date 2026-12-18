import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import { intervalMs, Refusal } from "@agentix/kernel";
import {
  createAgentixHarnessRegistry,
  createLanguageModel,
  DurableHarnessRunner,
  type AgentixDomainPorts,
  type AgentixStrategyFile,
  type AgentRole,
  type BacktestRequest,
  type BacktestResult,
  type CheckStrategyResult,
  type CommitDraftInput,
  type CommitDraftResult,
  type ConversationRecord,
  type ConversationScope,
  type DraftState,
  type DraftValidationResult,
  type EntryRecord,
  type HarnessEvent,
  type HarnessLanguageModel,
  type JournalQueryRequest,
  type JournalQueryResult,
  type MissionDetailView,
  type ModelConfig as HarnessModelConfig,
  type ResolvedMarket,
  type RunFailure,
  type RunKind,
  type SubmissionMode,
  type SubmissionRecord,
  type SweepRequest,
  type SweepResult,
  type ThreadManifest,
  type TradeExplainContext,
  type TradeExplanation,
  type TradeFill,
  type UserPreferences,
  type UserPreferencesPatch,
  type WorkspaceSnapshot,
} from "@agentix/harness";
import { listDeployments, listOrbs, queryJournal, readJournal, type Entry, type SweepOverride } from "@agentix/tradespace";
import { createSqliteJournalBridge, ScopeMismatchError, SqliteHarnessStore } from "./agent-harness-store";

export type ModelOverride =
  | HarnessLanguageModel
  | ((scope: ConversationScope) => HarnessLanguageModel | null)
  | null;

export interface HostPoolResolution {
  asset_id: string;
  assets: [string, string];
  display: string;
  symbol: string;
  pool_address: string;
  dex: string;
  source: string;
  price_usd?: number;
  reserve_usd?: number;
  volume_24h_usd?: number;
  warnings: string[];
}

export interface HostStudioDraftStateView {
  draftId: string;
  conversationId: string;
  revisionId: string | null;
  strategy: AgentixStrategyFile | null;
  check: (CheckStrategyResult & { incomplete?: boolean }) | null;
  incomplete: boolean;
  canUndo: boolean;
  revisionsCount: number;
}

export interface HostStudioDraftCommitResponse {
  status: 200 | 409 | 404;
  body: {
    error?: string;
    deduplicated?: boolean;
    revisionId?: string;
    currentHead?: string | null;
  };
}

export interface HostBacktestRunResult {
  hash?: string;
  summary: {
    totalReturnPct: number;
    maxDrawdownPct: number;
    winRatePct: number;
    trades: number;
    profitFactor?: number;
    benchmarkReturnPct?: number;
  };
  fidelityGaps?: string[];
  warnings?: string[];
}

export interface HostSweepRunResult {
  sweep: Array<{
    label: string;
    paramKey: string;
    paramValue: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    winRatePct: number;
    trades: number;
    isCurrent?: boolean;
  }>;
}

export interface AgentHarnessServiceDeps {
  db: Database;
  store: SqliteHarnessStore;
  modelConfig: HarnessModelConfig | null;
  modelOverride?: ModelOverride;
  emitSse: (
    event:
      | {
          type: "agent.event";
          sectorId?: string;
          event: HarnessEvent;
          data: HarnessEvent;
        }
      | {
          type: "preferences.updated";
          sectorId?: string;
          data: { preferences: UserPreferences };
        },
  ) => void;
  resolvePoolViaWorkerd: (query: string, days: 7 | 30 | 90) => Promise<HostPoolResolution>;
  checkStrategyFile: (d: Database, strategy: AgentixStrategyFile) => CheckStrategyResult;
  getStudioDraftState: (draftId: string, sectorOverride?: number) => HostStudioDraftStateView;
  commitStudioDraft: (
    draftId: string,
    input: {
      expectedHead: string | null;
      operationId: string;
      sourceGroup?: string | null;
      strategy: AgentixStrategyFile;
    },
    sectorOverride?: number,
  ) => HostStudioDraftCommitResponse;
  runStudioBacktest: (input: {
    strategy: AgentixStrategyFile;
    sectorId?: number;
    days?: number;
    capitalUsdc?: number;
    delayMs?: number;
    volumeShareBps?: number;
    sweep?: boolean;
  }) => Promise<HostBacktestRunResult>;
  runStudioSweep: (input: {
    strategy: AgentixStrategyFile;
    sectorId?: number;
    days?: number;
    sweepOverride?: SweepOverride | null;
  }) => Promise<HostSweepRunResult>;
  formatJournalEntry: (entry: Entry) => {
    seq: number;
    at: number;
    type: string;
    missionId?: string;
    by_kind: string;
    summary: string;
    detail: Record<string, unknown>;
  };
}

const VALID_ROLES = new Set<AgentRole>(["studio", "mission", "sector"]);
const VALID_MODES = new Set<SubmissionMode>(["input", "steer", "followUp", "continue"]);

export function assertAgentRole(raw: string): AgentRole {
  if (!VALID_ROLES.has(raw as AgentRole)) {
    throw new Refusal(400, `Invalid agent role "${raw}". Expected studio, mission, or sector.`);
  }
  return raw as AgentRole;
}

export function conversationKeyFor(role: AgentRole, sectorId: number, targetId: string): string {
  return `${role}:${sectorId}:${targetId}`;
}

function mapCheckToValidation(check: CheckStrategyResult | null | undefined): DraftValidationResult | null {
  if (!check) return null;
  const errors = (check.refusals ?? []).map((r) => ({
    code: r.code,
    message: r.reason,
    ...(r.block ? { blockId: r.block } : {}),
    ...(r.pointer ? { pointer: r.pointer } : {}),
    severity: "error" as const,
  }));
  const warnings = (check.warnings ?? []).map((w) => ({
    code: w.code,
    message: w.reason,
    ...(w.block ? { blockId: w.block } : {}),
    ...(w.pointer ? { pointer: w.pointer } : {}),
    severity: "warning" as const,
  }));
  const protectionList = Array.isArray(check.protection) ? check.protection : [];
  const firstProt = protectionList[0] as { posture?: string } | undefined;
  return {
    ok: check.passed === true && errors.length === 0,
    errors,
    warnings,
    ...(firstProt?.posture ? { protection: firstProt.posture } : {}),
  };
}

function normalizeDays(days?: number): 7 | 30 | 90 {
  if (days === 7 || days === 30 || days === 90) return days;
  if (days !== undefined && Number.isFinite(days)) {
    if (days <= 10) return 7;
    if (days <= 45) return 30;
    return 90;
  }
  return 30;
}

function normalizeNotes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return [raw.trim()];
  }
  return [];
}

function extractIntervalFromStrategy(strategy: AgentixStrategyFile): string {
  for (const room of Object.values(strategy.rooms ?? {})) {
    if (room && typeof room.room === "string") {
      const m = /\.bar\.([a-z0-9]+)$/i.exec(room.room);
      if (m?.[1]) return m[1];
    }
  }
  return "1h";
}

function extractTextFromEntry(entry: EntryRecord | undefined): string {
  if (!entry) return "";
  try {
    const parsed = JSON.parse(entry.contentJson) as { text?: unknown };
    return typeof parsed.text === "string" ? parsed.text : "";
  } catch {
    return "";
  }
}

export function createAgentHarnessService(deps: AgentHarnessServiceDeps) {
  const { db, store } = deps;

  // Cache parsed ThreadManifest objects by release hash so large manifests
  // (such as threads/indicators/agx.json at 277 KB) are parsed at most ONCE per hash.
  const manifestCache = new Map<string, ThreadManifest>();

  function loadCachedManifest(hash: string, rawManifest?: string): ThreadManifest | null {
    const hit = manifestCache.get(hash);
    if (hit) return hit;
    const jsonText =
      rawManifest ??
      db
        .query<{ manifest: string }, [string]>("SELECT manifest FROM thread_registry WHERE hash = ?")
        .get(hash)?.manifest;
    if (!jsonText) return null;
    const parsed = JSON.parse(jsonText) as ThreadManifest;
    manifestCache.set(hash, parsed);
    return parsed;
  }

  function listInstalledManifestsCached(): Array<{ hash: string; trusted: boolean; manifest: ThreadManifest }> {
    const rows = db
      .query<{ hash: string; name: string; trusted_by: string | null }, []>(
        "SELECT hash, name, trusted_by FROM thread_registry WHERE state = 'installed' ORDER BY name ASC",
      )
      .all();
    const out: Array<{ hash: string; trusted: boolean; manifest: ThreadManifest }> = [];
    for (const row of rows) {
      const manifest = loadCachedManifest(row.hash);
      if (manifest) {
        out.push({ hash: row.hash, trusted: row.trusted_by !== null, manifest });
      }
    }
    return out;
  }

  function resolveModel(scope: ConversationScope): HarnessLanguageModel | null {
    if (deps.modelOverride !== undefined) {
      if (typeof deps.modelOverride === "function") {
        return deps.modelOverride(scope);
      }
      return deps.modelOverride;
    }
    if (!deps.modelConfig) return null;
    return createLanguageModel(deps.modelConfig);
  }

  function isModelConfigured(scope?: ConversationScope): boolean {
    if (deps.modelOverride !== undefined) {
      if (typeof deps.modelOverride === "function") {
        const probeScope: ConversationScope = scope ?? {
          workspaceId: "default",
          principalId: "owner",
          sectorId: 1,
          role: "sector",
          targetId: "probe",
        };
        return deps.modelOverride(probeScope) !== null;
      }
      return deps.modelOverride !== null;
    }
    return deps.modelConfig !== null;
  }

  function prefsKey(sectorId: number): string {
    return `prefs:sector:${sectorId}`;
  }

  function prefsScope(sectorId: number): ConversationScope {
    return {
      workspaceId: "default",
      principalId: "owner",
      sectorId,
      role: "sector",
      targetId: "preferences",
    };
  }

  const ports: AgentixDomainPorts = {
    inspectWorkspace(scope: ConversationScope): WorkspaceSnapshot {
      const sector = db
        .query<{ id: number; name: string; mode: string }, [number]>(
          "SELECT id, name, mode FROM sectors WHERE id = ?",
        )
        .get(scope.sectorId);

      const orbs = listOrbs(db, scope.sectorId)
        .filter((o) => o.state !== "archived")
        .map((o) => ({
          id: String(o.id),
          thread: o.threads[0]?.name ?? "unknown",
          label: o.name,
          connected: o.state === "connected",
          simulated: o.threads[0]?.name === "paper-net",
        }));

      const deployments = listDeployments(db, { sectorId: scope.sectorId })
        .slice(0, 50)
        .map((dep) => {
          const activeMissions =
            db
              .query<{ n: number }, [number]>(
                "SELECT COUNT(*) AS n FROM missions WHERE deployment_id = ? AND state IN ('exploring', 'live', 'closing')",
              )
              .get(dep.id)?.n ?? 0;
          const tpl = dep.template_id
            ? db.query<{ name: string }, [number]>("SELECT name FROM templates WHERE id = ?").get(dep.template_id)
            : null;
          return {
            id: String(dep.id),
            name: tpl?.name ?? `deployment-${dep.id}`,
            status: dep.state,
            orbId: String(dep.orb_id),
            activeMissions,
          };
        });

      const threads = listInstalledManifestsCached().map(({ trusted, manifest }) => ({
        name: manifest.name,
        version: manifest.version,
        displayName: manifest.display_name ?? manifest.name,
        trusted,
        installed: true,
      }));

      return {
        sectorId: scope.sectorId,
        ...(sector ? { sectorName: sector.name, mode: sector.mode } : {}),
        orbs,
        deployments,
        threads,
      };
    },

    listThreadManifests(): ThreadManifest[] {
      return listInstalledManifestsCached().map((item) => item.manifest);
    },

    getIndicatorManifest(): ThreadManifest | null {
      const row = db
        .query<{ hash: string }, []>(
          "SELECT hash FROM thread_registry WHERE state = 'installed' AND name = 'indicators' LIMIT 1",
        )
        .get();
      if (!row) return null;
      return loadCachedManifest(row.hash);
    },

    async resolveMarket(_scope, args): Promise<ResolvedMarket> {
      try {
        const days = normalizeDays(args.days);
        const pool = await deps.resolvePoolViaWorkerd(args.query, days);
        return {
          ok: true,
          symbol: pool.symbol,
          display: pool.display,
          pair: pool.assets,
          assetId: pool.asset_id,
          orb: args.orb ?? "coingecko",
          dex: pool.dex,
          poolAddress: pool.pool_address,
          source: pool.source,
          ...(pool.price_usd !== undefined ? { priceUsd: pool.price_usd } : {}),
          ...(pool.reserve_usd !== undefined ? { reserveUsd: pool.reserve_usd } : {}),
          ...(pool.volume_24h_usd !== undefined ? { volume24hUsd: pool.volume_24h_usd } : {}),
          asOf: Date.now(),
          ...(pool.warnings.length > 0 ? { warnings: pool.warnings } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    readDraft(scope: ConversationScope): DraftState {
      const state = deps.getStudioDraftState(scope.targetId, scope.sectorId);
      const strategy = state.strategy as Record<string, unknown> | null;
      return {
        revisionId: state.revisionId,
        strategy,
        strategyJson: strategy ? JSON.stringify(strategy, null, 2) : null,
        validation: mapCheckToValidation(state.check),
      };
    },

    validateDraft(_scope: ConversationScope, strategy: Record<string, unknown>): DraftValidationResult {
      const check = deps.checkStrategyFile(db, strategy as unknown as AgentixStrategyFile);
      return mapCheckToValidation(check) ?? { ok: false, errors: [{ message: "Validation failed" }], warnings: [] };
    },

    commitDraft(input: CommitDraftInput): CommitDraftResult {
      const res = deps.commitStudioDraft(
        input.scope.targetId,
        {
          expectedHead: input.expectedHead,
          operationId: input.operationId,
          sourceGroup: input.sourceGroup,
          strategy: input.strategy as unknown as AgentixStrategyFile,
        },
        input.scope.sectorId,
      );
      if (res.status === 200 && res.body.revisionId) {
        return {
          ok: true,
          revisionId: res.body.revisionId,
          parentId: input.expectedHead,
          createdAt: Date.now(),
        };
      }
      if (res.status === 409) {
        return {
          ok: false,
          conflict: true,
          currentHead: res.body.currentHead ?? null,
          message: res.body.error ?? "Draft head mismatch",
        };
      }
      return {
        ok: false,
        message: res.body.error ?? `Commit failed with status ${res.status}`,
      };
    },

    async runBacktest(scope: ConversationScope, _conversationId: string, req: BacktestRequest): Promise<BacktestResult> {
      const draft = deps.getStudioDraftState(scope.targetId, scope.sectorId);
      if (!draft.strategy) {
        return { ok: false, status: "failed", error: "No strategy draft exists to backtest." };
      }
      try {
        const iv = req.interval ?? extractIntervalFromStrategy(draft.strategy);
        const delayMs =
          req.delayBars !== undefined && req.delayBars > 0 ? req.delayBars * intervalMs(iv) : undefined;
        const result = await deps.runStudioBacktest({
          strategy: draft.strategy,
          sectorId: scope.sectorId,
          days: normalizeDays(req.days),
          capitalUsdc: req.initialCapitalUsd,
          delayMs,
          volumeShareBps: req.volumeShareBps,
          sweep: false,
        });
        return {
          ok: true,
          reportId: result.hash,
          status: "complete",
          returnPct: result.summary.totalReturnPct,
          maxDrawdownPct: result.summary.maxDrawdownPct,
          trades: result.summary.trades,
          winRatePct: result.summary.winRatePct,
          ...(result.summary.profitFactor !== undefined ? { profitFactor: result.summary.profitFactor } : {}),
          ...(result.summary.benchmarkReturnPct !== undefined
            ? { benchmarkReturnPct: result.summary.benchmarkReturnPct }
            : {}),
          ...(result.fidelityGaps?.length ? { fidelityGaps: result.fidelityGaps } : {}),
          ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async runSweep(scope: ConversationScope, _conversationId: string, req: SweepRequest): Promise<SweepResult> {
      const draft = deps.getStudioDraftState(scope.targetId, scope.sectorId);
      if (!draft.strategy) {
        return { ok: false, inputName: req.inputName, candidates: [], error: "No strategy draft exists to sweep." };
      }
      try {
        const res = await deps.runStudioSweep({
          strategy: draft.strategy,
          sectorId: scope.sectorId,
          days: normalizeDays(req.days),
          sweepOverride: {
            paramKey: req.inputName,
            values: req.values,
          },
        });
        return {
          ok: true,
          inputName: req.inputName,
          candidates: res.sweep.map((row) => ({
            requested: row.paramValue,
            effective: row.paramValue,
            status: "ok" as const,
            returnPct: row.totalReturnPct,
            maxDrawdownPct: row.maxDrawdownPct,
            trades: row.trades,
          })),
        };
      } catch (err) {
        return {
          ok: false,
          inputName: req.inputName,
          candidates: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    queryJournal(scope: ConversationScope, req: JournalQueryRequest): JournalQueryResult {
      let missionIdNum: number | undefined;
      let missionClosed = false;

      if (req.missionId !== undefined) {
        const parsed = Number(req.missionId);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Refusal(400, `Invalid missionId "${req.missionId}"`);
        }
        const mRow = db
          .query<{ sector_id: number; state: string }, [number]>(
            "SELECT sector_id, state FROM missions WHERE id = ?",
          )
          .get(parsed);
        if (!mRow || mRow.sector_id !== scope.sectorId) {
          throw new ScopeMismatchError(`mission ${parsed} does not belong to sector ${scope.sectorId}`);
        }
        missionIdNum = parsed;
        missionClosed = mRow.state === "closed";
      }

      const limit = Math.max(1, Math.min(100, req.limit ?? 30));
      const allRows = readJournal(db, scope.sectorId, req.afterSeq ?? 0, 500).filter((row) => {
        if (row.type === "agent.read") return false;
        if (missionIdNum !== undefined && row.mission_id !== missionIdNum) return false;
        if (req.types?.length && !req.types.includes(row.type)) return false;
        return true;
      });

      const truncated = allRows.length > limit;
      const sliced = truncated ? allRows.slice(0, limit) : allRows;
      const entries = sliced.map((row) => {
        const formatted = deps.formatJournalEntry(row);
        return {
          seq: formatted.seq,
          type: formatted.type,
          at: formatted.at,
          ...(formatted.missionId !== undefined ? { missionId: formatted.missionId } : {}),
          summary: formatted.summary,
          data: formatted.detail,
        };
      });

      const nextCursor = truncated ? entries[entries.length - 1]?.seq : undefined;
      return {
        entries,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
        truncated,
        ...(missionIdNum !== undefined ? { missionClosed } : {}),
      };
    },

    readMission(scope: ConversationScope, missionId?: string): MissionDetailView | null {
      const rawId = missionId ?? (scope.role === "mission" ? scope.targetId : undefined);
      const parsed = rawId ? Number(rawId) : NaN;
      if (!Number.isInteger(parsed) || parsed <= 0) return null;

      const row = db
        .query<
          {
            id: number;
            sector_id: number;
            state: string;
            deployment_id: number | null;
            created_at: number;
          },
          [number]
        >("SELECT id, sector_id, state, deployment_id, created_at FROM missions WHERE id = ?")
        .get(parsed);
      if (!row || row.sector_id !== scope.sectorId) return null;

      let strategyName: string | undefined;
      if (row.deployment_id !== null) {
        const dep = db
          .query<{ template_name: string | null; file: string | null }, [number]>(
            `SELECT t.name AS template_name, d.file AS file
             FROM deployments d
             LEFT JOIN template_versions tv ON tv.id = d.version_id
             LEFT JOIN templates t ON t.id = tv.template_id
             WHERE d.id = ?`,
          )
          .get(row.deployment_id);
        if (dep?.template_name) {
          strategyName = dep.template_name;
        } else if (dep?.file) {
          try {
            const parsedFile = JSON.parse(dep.file) as { name?: unknown };
            if (typeof parsedFile.name === "string" && parsedFile.name.trim()) {
              strategyName = parsedFile.name.trim();
            }
          } catch {
            // ignore malformed JSON
          }
        }
      }

      const closedRow =
        row.state === "closed"
          ? db
              .query<{ at: number }, [number, number]>(
                "SELECT at FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1",
              )
              .get(scope.sectorId, row.id)
          : null;

      const countRow = db
        .query<{ n: number }, [number, number]>(
          "SELECT COUNT(*) AS n FROM journal WHERE sector_id = ? AND mission_id = ? AND type != 'agent.read'",
        )
        .get(scope.sectorId, row.id);

      const recentRaw = queryJournal(db, {
        sector_id: scope.sectorId,
        mission_id: row.id,
        limit: 12,
      }).entries.filter((e) => e.type !== "agent.read");
      const recentEvents = recentRaw.map((entry) => {
        const formatted = deps.formatJournalEntry(entry);
        return {
          seq: formatted.seq,
          type: formatted.type,
          at: formatted.at,
          missionId: String(row.id),
          summary: formatted.summary,
          data: formatted.detail,
        };
      });

      return {
        id: String(row.id),
        status: row.state,
        closed: row.state === "closed",
        ...(strategyName ? { strategyName } : {}),
        openedAt: row.created_at,
        ...(closedRow ? { closedAt: closedRow.at } : {}),
        entryCount: countRow?.n ?? 0,
        recentEvents,
      };
    },

    getPreferences(scope: ConversationScope): UserPreferences {
      const doc = store.readUserPreference(prefsKey(scope.sectorId), prefsScope(scope.sectorId));
      return {
        autoBacktestOnEdit: Boolean(doc?.data.autoBacktestOnEdit ?? false),
        notes: normalizeNotes(doc?.data.notes),
        ...(doc ? { updatedAt: doc.updatedAt, version: doc.version } : {}),
      };
    },

    updatePreferences(scope: ConversationScope, patch: UserPreferencesPatch): UserPreferences {
      const key = prefsKey(scope.sectorId);
      const pScope = prefsScope(scope.sectorId);
      const existing = store.readUserPreference(key, pScope);

      const autoBacktestOnEdit =
        patch.autoBacktestOnEdit !== undefined
          ? patch.autoBacktestOnEdit
          : Boolean(existing?.data.autoBacktestOnEdit ?? false);

      let notes = patch.clearNotes ? [] : normalizeNotes(existing?.data.notes);
      if (patch.addNote && patch.addNote.trim()) {
        notes = [...notes, patch.addNote.trim()].slice(-20);
      }

      const saved = store.writeUserPreference({
        key,
        scope: pScope,
        version: 1,
        updatedBy: "agent",
        provenance: "tool:remember_preference",
        data: {
          autoBacktestOnEdit,
          notes,
        },
        updatedAt: Date.now(),
      });

      const updated: UserPreferences = {
        autoBacktestOnEdit,
        notes,
        updatedAt: saved.updatedAt,
        version: saved.version,
      };
      deps.emitSse({
        type: "preferences.updated",
        sectorId: String(scope.sectorId),
        data: { preferences: updated },
      });
      return updated;
    },
  };

  const registry = createAgentixHarnessRegistry(ports);
  const journalBridge = createSqliteJournalBridge(db);

  const runner = new DurableHarnessRunner({
    storage: store,
    registry,
    modelProvider: (scope) => resolveModel(scope),
    journal: journalBridge,
    onPromptError: (err, sectionKey) => {
      console.error(`[agent-harness] prompt section "${sectionKey}" failed:`, err);
    },
    events: {
      emit(event: HarnessEvent) {
        const conv = store.transaction((tx) => tx.getConversation(event.conversationId));
        deps.emitSse({
          type: "agent.event",
          ...(conv ? { sectorId: String(conv.scope.sectorId) } : {}),
          event,
          data: event,
        });
      },
    },
  });

  function makeScope(role: AgentRole, targetId: string, sectorId: number): ConversationScope {
    const cleanTarget = targetId.trim();
    if (!cleanTarget) throw new Refusal(400, "targetId is required");
    return {
      workspaceId: "default",
      principalId: "owner",
      sectorId,
      role,
      targetId: cleanTarget,
    };
  }

  function ensureScopedConversation(role: AgentRole, targetId: string, sectorId: number): ConversationRecord {
    const scope = makeScope(role, targetId, sectorId);
    const key = conversationKeyFor(role, sectorId, scope.targetId);
    return runner.ensureConversation(key, scope);
  }

  function getConversation(role: AgentRole, targetId: string, sectorId: number) {
    const conv = ensureScopedConversation(role, targetId, sectorId);
    const { entries, submissions, draftHeadId } = store.transaction((tx) => ({
      entries: tx.listEntries(conv.id),
      submissions: tx.listSubmissions(conv.id),
      draftHeadId: tx.getDraftHead(conv.id),
    }));
    return {
      conversation: conv,
      entries,
      submissions,
      draftHeadId,
      configured: isModelConfigured(conv.scope),
    };
  }

  function submit(
    role: AgentRole,
    targetId: string,
    sectorId: number,
    input: {
      requestId?: string;
      mode?: SubmissionMode;
      text?: string;
      metadata?: Record<string, unknown>;
      onAbort?: "withdraw" | "keep";
      runKind?: RunKind;
    },
  ) {
    const mode: SubmissionMode = input.mode ?? "input";
    if (!VALID_MODES.has(mode)) {
      throw new Refusal(400, `Invalid submission mode "${String(mode)}"`);
    }
    const text = typeof input.text === "string" ? input.text.trim() : undefined;
    if (mode !== "continue" && (!text || text.length === 0)) {
      throw new Refusal(400, "Submission text is required.");
    }
    if (text && text.length > 16_000) {
      throw new Refusal(400, "Submission text must be 16,000 characters or fewer.");
    }
    const requestId =
      typeof input.requestId === "string" && input.requestId.trim().length > 0
        ? input.requestId.trim()
        : `req-${randomUUID()}`;

    const conv = ensureScopedConversation(role, targetId, sectorId);
    const res = runner.submit({
      conversationId: conv.id,
      requestId,
      mode,
      payload: {
        ...(text !== undefined ? { text } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      ...(input.onAbort ? { onAbort: input.onAbort } : {}),
      ...(input.runKind ? { runKind: input.runKind } : {}),
    });

    return {
      conversationId: conv.id,
      submission: res.submission,
      deduplicated: res.deduplicated,
      runId: res.runId,
    };
  }

  async function abort(role: AgentRole, targetId: string, sectorId: number, runId?: string) {
    const conv = ensureScopedConversation(role, targetId, sectorId);
    const targetRunId = runId?.trim() || conv.activeRunId;
    if (!targetRunId) {
      return { ok: true, aborted: false, conversationId: conv.id, runId: null };
    }
    const aborted = await runner.abort(conv.id, targetRunId);
    return { ok: true, aborted, conversationId: conv.id, runId: targetRunId };
  }

  async function chatMission(missionId: number, sectorId: number, text: string, requestId?: string) {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean || clean.length > 16_000) {
      throw new Refusal(400, "Enter a question of up to 16,000 characters.");
    }
    const mRow = db
      .query<{ id: number; sector_id: number }, [number]>("SELECT id, sector_id FROM missions WHERE id = ?")
      .get(missionId);
    if (!mRow || mRow.sector_id !== sectorId) {
      throw new Refusal(404, `mission ${missionId} not found in this sector`);
    }

    const submitted = submit("mission", String(missionId), sectorId, {
      requestId: requestId ?? `mission-chat-${randomUUID()}`,
      mode: "input",
      text: clean,
      runKind: "chat",
    });

    await runner.waitForIdle(submitted.conversationId);

    const state = getConversation("mission", String(missionId), sectorId);
    const finalSub = state.submissions.find((s) => s.id === submitted.submission.id);
    const userEntry = finalSub?.entryId
      ? state.entries.find((e) => e.id === finalSub.entryId)
      : undefined;
    const answerEntry = finalSub?.answerEntryId
      ? state.entries.find((e) => e.id === finalSub.answerEntryId)
      : undefined;

    const readJournalBySeq = (seq: number | undefined) => {
      if (seq === undefined) return undefined;
      const rows = readJournal(db, sectorId, Math.max(0, seq - 1), 5);
      const match = rows.find((r) => r.seq === seq);
      return match ? deps.formatJournalEntry(match) : undefined;
    };

    const entry = readJournalBySeq(userEntry?.journalSeq);
    const reply = readJournalBySeq(answerEntry?.journalSeq);
    const runFailure: RunFailure | undefined = state.conversation.liveState.runFailure;

    return {
      ok: !runFailure,
      conversationId: submitted.conversationId,
      runId: submitted.runId,
      ...(entry ? { entry } : {}),
      ...(reply ? { reply } : {}),
      ...(runFailure ? { runFailure } : {}),
      assistant: !runFailure && Boolean(reply),
    };
  }

  async function explainStudioTrade(
    sectorId: number,
    input: {
      strategy: AgentixStrategyFile;
      fill: TradeFill;
      context?: TradeExplainContext;
    },
  ): Promise<TradeExplanation> {
    const scope = makeScope("sector", `explain:${randomUUID()}`, sectorId);
    if (!isModelConfigured(scope)) {
      throw new Refusal(
        503,
        "No language model configured. Set AGENTIX_MODEL and OPENAI_API_KEY (or AGENTIX_MODEL_URL and AGENTIX_MODEL_KEY) to explain trades.",
      );
    }

    const promptLines = [
      "Explain the following executed trade clearly and concisely based ONLY on the provided strategy and fill data.",
      "Do not call any tools. Respond with a short headline on the first line, followed by a concise explanation paragraph and 2-4 bullet points starting with '- '.",
      `Strategy name: ${input.strategy.name ?? "unnamed"}`,
      `Strategy directions: ${input.strategy.directions ?? "n/a"}`,
      `Fill: ${JSON.stringify(input.fill)}`,
      ...(input.context ? [`Context: ${JSON.stringify(input.context)}`] : []),
    ];

    const submitted = submit("sector", scope.targetId, sectorId, {
      requestId: `explain-${randomUUID()}`,
      mode: "input",
      text: promptLines.join("\n"),
      runKind: "strategy_ask",
    });

    await runner.waitForIdle(submitted.conversationId);

    const state = getConversation("sector", scope.targetId, sectorId);
    const runFailure = state.conversation.liveState.runFailure;
    if (runFailure) {
      throw new Refusal(
        runFailure.reason === "no_model" ? 503 : 502,
        runFailure.detail ?? `Trade explanation failed (${runFailure.reason}).`,
      );
    }

    const finalSub = state.submissions.find((s) => s.id === submitted.submission.id);
    const answerEntry = finalSub?.answerEntryId
      ? state.entries.find((e) => e.id === finalSub.answerEntryId)
      : [...state.entries].reverse().find((e) => e.kind === "assistant");
    const rawText = extractTextFromEntry(answerEntry).trim();
    if (!rawText) {
      throw new Refusal(502, "Language model returned an empty trade explanation.");
    }

    const lines = rawText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const headline = lines[0]?.replace(/^#+\s*/, "") ?? `${input.fill.side.toUpperCase()} fill explanation`;
    const bullets = lines
      .slice(1)
      .filter((l) => l.startsWith("- ") || l.startsWith("* "))
      .map((l) => l.slice(2).trim());
    const proseLines = lines
      .slice(1)
      .filter((l) => !l.startsWith("- ") && !l.startsWith("* "));
    const summary = proseLines.join(" ") || bullets.join(" ") || headline;
    const blockIds = input.fill.blockId ? [input.fill.blockId] : [];

    return {
      headline,
      summary,
      bullets,
      blockIds,
      assistant: true,
    };
  }

  function activeAgentRunCount(): number {
    const row = db
      .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM agent_tasks WHERE status != 'terminal'")
      .get();
    return row?.n ?? 0;
  }

  async function bootRecover(): Promise<void> {
    await runner.bootRecover();
  }

  async function waitForIdle(conversationId: string): Promise<void> {
    await runner.waitForIdle(conversationId);
  }

  async function stop(): Promise<void> {
    await runner.shutdown();
  }

  return {
    runner,
    ports,
    bootRecover,
    stop,
    getConversation,
    submit,
    abort,
    chatMission,
    explainStudioTrade,
    activeAgentRunCount,
    waitForIdle,
    isModelConfigured,
  };
}

export type AgentHarnessService = ReturnType<typeof createAgentHarnessService>;
