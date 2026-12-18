import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  Amounts,
  canonicalHash,
  createRooms,
  decimalText,
  hostMachine,
  intervalMs,
  Money,
  move,
  Refusal,
  Refused,
  scaled,
  startClockRooms,
  type HostState,
  type MoneyWire,
  type Rooms,
} from "@agentix/kernel";
import {
  buildAgentixStrategy,
  inspectStrategyForDeniedTools,
  parsePromptToSpec,
  patchStrategyFromNodeEdit,
  strategyToVisualGraph,
  type AgentixStrategyFile,
  type AgentRole,
  type ConversationScope,
  type DraftRevision,
  type HarnessEvent,
  type ModelConfig as HarnessModelConfig,
  type RunKind,
  type SubmissionMode,
  type TradeExplainContext,
  type TradeFill,
  type VisualGraph,
} from "@agentix/harness";
import { assetsSubject } from "@agentix/modes";
import {
  autoInstallBundledThreads,
  createBus,
  createGates,
  createSandboxes,
  createTools,
  declaredRooms,
  declaredTool,
  impliedTools,
  deliverTool,
  installedRelease as sandboxInstalledRelease,
  installedReleases as sandboxInstalledReleases,
  releasedRooms,
  loadRelease,
  trustRelease,
  isOffline,
  isSimulated,
  killComposerProcs,
  spawnComposer as rawSpawnComposer,
  supportsFork,
  sweepComposerProcs,
  type CallTarget,
  type ComposerHandle as SandboxComposerHandle,
  type Sandboxes,
  type Scope,
  type Tools,
} from "@agentix/sandbox";
import { OrbPolicy, SectorPolicy, type Instrument, type Statement } from "@agentix/spec";
import {
  actionsOf,
  activeStop,
  addTemplateVersion,
  append,
  approveDeployment,
  balancesOf,
  buildArbitrarySweepCandidates,
  buildReplayReportKey,
  composerCheck,
  connectOrb,
  createComposerManager,
  createDeployment,
  createOrb,
  createTemplateFile,
  createTrading,
  createValuation,
  deleteTemplate,
  ensureDefaultOrb,
  ensureDefaultPaperSector,
  createSector,
  listSectors,
  ensureOpeningPosted,
  evaluateThreshold,
  fillsOf,
  followJournal,
  getMission,
  getOrb,
  hashReplayBars,
  installedSurface,
  installSectorThread,
  isEntry,
  journalRooms,
  liftKill,
  listDeployments,
  listOrbs,
  listReleases,
  listTemplates,
  listTemplateVersions,
  missionsOfSector,
  missionFigures,
  missionHeartbeat,
  preflightStrategyReplay,
  queryJournal,
  onAppended,
  pauseDeployment,
  positionOf,
  postedSeq,
  raiseKill,
  readDeployment,
  readJournal,
  readJournalDesc,
  relayJournal,
  renameTemplate,
  replayBatch,
  resetOrb,
  resumeDeployment,
  setOrbPolicy,
  setSectorPolicy,
  standingKills,
  stopTriggerOf,
  tradeOf,
  tradesOf,
  undeployDeployment,
  unsuppliedConnectionsFromRooms,
  updateOrb,
  type Bar,
  type Batch,
  type ComposerAnswer,
  type ComposerHandle,
  type Costs,
  type Orb,
  type ReplayReport,
  type SandboxPort,
  type SandboxScope,
  type SweepOverride,
  type ToolsPort,
  type Trading,
} from "@agentix/tradespace";
import {
  assertAgentRole,
  createAgentHarnessService,
  type AgentHarnessService,
  type ModelOverride,
} from "./agent-harness-service";
import { SqliteHarnessStore } from "./agent-harness-store";
import type { Config } from "./infrastructure/config";
import { assertChecksMatch, migrate, openDatabase } from "./infrastructure/database/connection";
import { acquireLock } from "./infrastructure/lock";
import { loadToken } from "./infrastructure/token";
import { serveReleasePanel } from "./threads-ui";

export type SseEvent = {
  type: "journal" | "orb" | "deployment" | "kill" | "ping" | "sector" | "draft.updated" | "agent.event" | "preferences.updated";
  sectorId?: string;
  event?: HarnessEvent;
  data: unknown;
};

type PoolResolution = {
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
};

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const defaultLog = (event: string, detail: Record<string, unknown> = {}) => {
  if (process.env.AGENTIX_QUIET_LOG === "1") return;
  console.log(JSON.stringify({ at: Date.now(), event, ...detail }));
};

function wrapComposerHandle(raw: SandboxComposerHandle): ComposerHandle {
  let queuedAnswer: ComposerAnswer | null = null;
  const normalize = (ans: unknown): ComposerAnswer => {
    const a = ans as Record<string, unknown>;
    if (a.answer === "idle") return { answer: "idle" };
    if (a.answer === "refused") {
      return {
        answer: "refused",
        error: String(a.error ?? "refused"),
        reason: String(a.reason ?? "refused"),
        bytes: Number(a.bytes ?? 0),
        limit: Number(a.limit ?? 0),
      };
    }
    if (a.answer === "gather") {
      return {
        answer: "gather",
        plan: a.plan,
        calls: Array.isArray(a.calls)
          ? (a.calls as { id?: string; connection: string; tool: string; input: unknown; deadline_ms: number }[]).map(
              (c, idx) => ({ ...c, id: c.id ?? `c${idx}` }),
            )
          : [],
      };
    }
    const rawTrace = a.trace as { lines?: unknown[] } | unknown[] | undefined;
    const trace = Array.isArray(rawTrace) ? rawTrace : Array.isArray(rawTrace?.lines) ? rawTrace.lines : [];
    const save = typeof a.save === "string" ? a.save : JSON.stringify(a.save ?? {});
    return {
      answer: "commit",
      save,
      outbox: Array.isArray(a.outbox) ? a.outbox : [],
      trace,
    };
  };

  return {
    sockets: raw.sockets,
    async load(file, saved, surface, context) {
      const r = await raw.load(file, saved, surface, context);
      if (r.refused?.length) {
        throw new Error(`composer load refused: ${r.refused.join("; ")}`);
      }
      return {
        rooms: r.rooms.map((rm) => ({
          room: rm.room,
          last: rm.last,
          ...(rm.from ? { from: rm.from } : {}),
        })),
      };
    },
    async take(event) {
      await raw.take(event);
    },
    async next() {
      if (queuedAnswer) {
        const out = queuedAnswer;
        queuedAnswer = null;
        return out;
      }
      return normalize(await raw.next());
    },
    async answer(answers) {
      queuedAnswer = normalize(await raw.answer(answers));
    },
    stop: () => raw.stop(),
  };
}

function moneyToNumber(m: { amount: string; decimals: number } | undefined | null): number {
  if (!m) return 0;
  const n = Number(m.amount);
  if (!Number.isFinite(n)) return 0;
  return n / 10 ** m.decimals;
}

function assetSymbol(asset: string): string {
  const parts = asset.split(":");
  return (parts[parts.length - 1] ?? asset).toUpperCase();
}

function parseStrategyPairAndInterval(strategy: AgentixStrategyFile): {
  pair: [string, string];
  interval: string;
  orbThread: string;
  baseSymbol: string;
  quoteSymbol: string;
} {
  const defaultPair = strategy.inputs?.pair?.default;
  const pair: [string, string] =
    Array.isArray(defaultPair) && defaultPair.length === 2 && typeof defaultPair[0] === "string" && typeof defaultPair[1] === "string"
      ? [defaultPair[0], defaultPair[1]]
      : ["spl:bonk", "spl:usdc"];

  let interval = "1h";
  const rooms = strategy.rooms ?? {};
  for (const r of Object.values(rooms)) {
    const m = /\.bar\.([1-9][0-9]*[smhdw])$/.exec(r.room);
    if (m) {
      interval = m[1]!;
      break;
    }
  }

  let orbThread = "coingecko";
  for (const u of Object.values(strategy.uses ?? {})) {
    if ("orb" in u && typeof u.orb === "string") {
      orbThread = u.orb;
      break;
    }
  }

  return {
    pair,
    interval,
    orbThread,
    baseSymbol: assetSymbol(pair[0]),
    quoteSymbol: assetSymbol(pair[1]),
  };
}

export function createHost(
  config: Config,
  deps: {
    log?: (event: string, detail?: Record<string, unknown>) => void;
    modelOverride?: ModelOverride;
  } = {},
) {
  const log = deps.log ?? defaultLog;
  let state: HostState = "down";
  let db: Database | null = null;
  let harnessStore: SqliteHarnessStore | null = null;
  let agentHarness: AgentHarnessService | null = null;
  let unlock: (() => void) | null = null;
  let bootId: number | null = null;
  let sectorId = 1;
  let defaultOrbId = 1;
  let token = "";

  let rooms: Rooms | null = null;
  let sandboxes: Sandboxes | null = null;
  let tools: Tools | null = null;
  let trading: Trading | null = null;
  let composer: ReturnType<typeof createComposerManager> | null = null;
  let valuationRef: ReturnType<typeof createValuation> | null = null;
  let composerTimer: ReturnType<typeof setInterval> | null = null;
  let composerTicking: Promise<void> | null = null;
  let composerTickAgain = false;
  let stopClock: (() => void) | null = null;
  let unsubJournalRelay: (() => void) | null = null;
  let unsubJournalAppended: (() => void) | null = null;
  let unsubOrdersWatch: (() => void) | null = null;
  let unsubStatementWatch: (() => void) | null = null;

  type OrbReconciliation = {
    status: "matched" | "mismatch" | "unavailable";
    at?: number;
    differences: string[];
  };

  let sandboxPort: SandboxPort | null = null;
  const orbStatements = new Map<number, Statement>();
  const orbReconciliations = new Map<number, OrbReconciliation>();
  const lastMismatchSig = new Map<number, string>();
  const sseListeners = new Set<(event: SseEvent) => void>();

  function runComposerTick(): Promise<void> {
    const cm = composer;
    if (!cm) return Promise.resolve();
    if (composerTicking) {
      composerTickAgain = true;
      return composerTicking;
    }
    composerTicking = (async () => {
      try {
        do {
          composerTickAgain = false;
          await cm.tick();
        } while (composerTickAgain && composer === cm && state !== "down");
      } catch (err) {
        log("composer.tick_failed", { reason: err instanceof Error ? err.message : String(err) });
      } finally {
        composerTicking = null;
      }
    })();
    return composerTicking;
  }
  const harnessModelConfig: HarnessModelConfig | null =
    config.model && (config.model.apiKey || config.model.url)
      ? {
          providerName: config.model.id.split("/")[0] || "openai",
          modelId: config.model.id.split("/").slice(1).join("/") || config.model.id,
          baseURL: config.model.url || "https://api.openai.com/v1",
          apiKey: config.model.apiKey ?? "",
          ...(config.model.reasoningEffort ? { reasoningEffort: config.model.reasoningEffort } : {}),
        }
      : null;

  function toSandboxScope(s: Scope): SandboxScope {
    if (s.kind === "public") {
      return { kind: "public", release_hash: s.release_hash, thread: s.thread };
    }
    return {
      kind: "instance",
      instance_id: s.instance_id,
      release_hash: s.release_hash,
      thread: s.thread,
      orb_id: s.orb_id,
      sector_id: s.sector_id,
    };
  }

  function emitSse(event: SseEvent) {
    for (const fn of sseListeners) {
      try {
        fn(event);
      } catch {
        // ignore listener failure
      }
    }
  }

  function emitOrbSse(d: Database, orb: Orb) {
    if (orb.sector_id !== sectorId) return;
    emitSse({ type: "orb", sectorId: String(orb.sector_id), data: formatOrb(d, orb) });
  }

  function emitDeploymentSse(d: Database, depId: number, preformatted?: ReturnType<typeof formatDeployment>) {
    const row = d.query<{ sector_id: number }, [number]>("SELECT sector_id FROM deployments WHERE id = ?").get(depId);
    if (!row || row.sector_id !== sectorId) return;
    emitSse({ type: "deployment", sectorId: String(row.sector_id), data: preformatted ?? formatDeployment(d, depId) });
  }

  function requireDb(): Database {
    if (!db) throw new Refusal(503, "Agentix host database is not ready");
    return db;
  }

  function requireHarnessStore(): SqliteHarnessStore {
    if (!harnessStore) throw new Refusal(503, "Agentix harness store is not ready");
    return harnessStore;
  }

  function requireAgentHarness(): AgentHarnessService {
    if (!agentHarness) throw new Refusal(503, "Agentix durable agent harness is not ready");
    return agentHarness;
  }

  function requireSandboxes(): Sandboxes {
    if (!sandboxes) throw new Refusal(503, "Agentix workerd sandbox runtime is not ready");
    return sandboxes;
  }

  function requireTrading(): Trading {
    if (!trading) throw new Refusal(503, "Agentix Door / trading runtime is not ready");
    return trading;
  }

  function buildSandboxPort(sb: Sandboxes, _d: Database): SandboxPort {
    return {
      call: (scope, tool, input, timeoutMs) => sb.call(scope, tool, input, timeoutMs),
      ask: (scope, tool, input, opts) => sb.ask(scope, tool, input, opts),
      instrument: (scope, assets, opts) => sb.instrument(scope, assets, opts),
      statementOf: (orbId, cursor, opts) => sb.statementOf(orbId, cursor, opts),
      balancesOf: async (orbId) => {
        const stmt = await sb.statementOf(orbId, null);
        return stmt.balances.map((b) => ({
          asset: b.asset,
          amount: b.amount,
          decimals: b.decimals,
        }));
      },
      gateOf: (target) => sb.gateOf({ thread: target.thread, orb_id: target.orb_id }),
      stopFor: (orbId) => sb.stopFor(orbId),
      stopRelease: (hash) => sb.stopRelease(hash),
      spawnComposer: async (opts) => {
        const handle = await rawSpawnComposer({
          owner: opts.owner,
          deploymentId: opts.deploymentId,
          dataDir: opts.dataDir,
          handlers: {
            bus: async () => null,
            trade: async () => null,
            storage: async () => null,
            agent: async () => null,
          },
        });
        return wrapComposerHandle(handle);
      },
      sweepComposerProcs: (owner) => sweepComposerProcs(owner),
    };
  }

  function buildToolsPort(t: Tools, d: Database): ToolsPort {
    return {
      call: (tool, input, ctx, opts) => {
        let target: CallTarget;
        if (ctx.target) {
          target = {
            kind: "instance",
            instanceId: ctx.target.instanceId,
            sectorId: ctx.target.sectorId,
            thread: ctx.target.thread,
            releaseHash: ctx.target.releaseHash,
            orbId: ctx.target.orbId,
          };
        } else {
          const threadName = tool.split(".")[0] ?? "";
          const rel = sandboxInstalledRelease(d, threadName);
          if (!rel) throw new Refusal(400, `thread ${threadName} is not installed`);
          target = { kind: "public", thread: rel.name, releaseHash: rel.hash };
        }
        const caller = ctx.host ? ({ host: true as const, target }) : ({ agent: true as const, target });
        return t.call(tool, input, caller, opts);
      },
    };
  }

  function reconcileOrbStatement(d: Database, orbId: number, stmt: Statement): OrbReconciliation {
    const orb = getOrb(d, orbId);
    const inFlight = d
      .query<{ id: string }, [number]>(
        "SELECT id FROM actions WHERE orb_id = ? AND state IN ('requested', 'sent', 'unknown') LIMIT 1",
      )
      .get(orbId);
    if (inFlight) {
      return orbReconciliations.get(orbId) ?? { status: "matched", at: stmt.as_of, differences: [] };
    }

    const differences: string[] = [];
    const diffRecords: { asset: string; expected: string; reported: string }[] = [];
    try {
      const books = balancesOf(d, orbId);
      const venue = new Amounts().addAll(stmt.balances.map((b) => Money.from(b)));
      const diffs = books.differences(venue);
      for (const diff of diffs) {
        const expected = String(diff.want);
        const reported = String(diff.got);
        differences.push(`${diff.asset}: books ${expected} vs venue ${reported}`);
        diffRecords.push({
          asset: diff.asset,
          expected,
          reported,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      differences.push(`reconciliation check failed: ${msg}`);
    }

    const result: OrbReconciliation = {
      status: differences.length === 0 ? "matched" : "mismatch",
      at: stmt.as_of,
      differences,
    };
    orbReconciliations.set(orbId, result);

    const HOST = { kind: "host" as const };
    const killId = `unexplained_money:orb-${orbId}`;
    if (differences.length > 0) {
      const sig = differences.join("|");
      if (lastMismatchSig.get(orbId) !== sig) {
        lastMismatchSig.set(orbId, sig);
        d.transaction(() => {
          for (const rec of diffRecords) {
            append(d, {
              sector_id: orb.sector_id,
              mission_id: null,
              type: "reconcile.unexplained",
              by: HOST,
              content: {
                orb_id: orbId,
                asset: rec.asset,
                expected: rec.expected,
                reported: rec.reported,
                as_of: stmt.as_of,
              },
            });
          }
          raiseKill(
            d,
            orb.sector_id,
            {
              reason: "unexplained_money",
              scope: { kind: "orb", id: orbId },
              why: differences.join("; "),
            },
            HOST,
          );
        }).immediate();
      }
    } else if (lastMismatchSig.has(orbId) || standingKills(d, orb.sector_id).some((k) => k.id === killId)) {
      lastMismatchSig.delete(orbId);
      d.transaction(() => {
        liftKill(d, orb.sector_id, killId, "venue statement matches books", HOST, "conditionMet");
      }).immediate();
    }
    return result;
  }

  const ORB_MARK_MAX_AGE_MS = 60_000;
  const ORB_MARK_SKEW_MS = 5_000;

  function isUsdQuoteAsset(asset: string): boolean {
    const lower = asset.trim().toLowerCase();
    return lower === "fiat:usd" || /:usdc?$/i.test(lower);
  }

  function validQuoteMid(
    q: { bid?: string | null; ask?: string | null; as_of?: number; closed?: boolean } | null | undefined,
    now: number,
    maxAgeMs = ORB_MARK_MAX_AGE_MS,
  ): number | undefined {
    if (!q || typeof q.bid !== "string" || typeof q.ask !== "string") return undefined;
    const bid = Number(q.bid);
    const ask = Number(q.ask);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || bid > ask) return undefined;
    if (typeof q.as_of !== "number" || !Number.isFinite(q.as_of)) return undefined;
    if (q.as_of > now + ORB_MARK_SKEW_MS) return undefined;
    if (q.closed !== true && now - q.as_of > maxAgeMs) return undefined;
    return (bid + ask) / 2;
  }

  function orbFreshMark(orbId: number, baseAsset: string, quoteAsset: string | undefined, now: number): number | undefined {
    if (!baseAsset) return undefined;
    if (quoteAsset && baseAsset === quoteAsset) return 1;
    if ((!quoteAsset || quoteAsset === "fiat:usd") && isUsdQuoteAsset(baseAsset)) return 1;
    const cached = valuationRef?.lastKnownPriceOf(baseAsset, {
      orbId,
      ...(quoteAsset ? { quoteAsset } : {}),
      maxAgeMs: ORB_MARK_MAX_AGE_MS,
      now,
    });
    return validQuoteMid(cached?.quote, now, ORB_MARK_MAX_AGE_MS);
  }

  function formatOrb(d: Database, orb: Orb) {
    const stmt = orbStatements.get(orb.id);
    const now = typeof valuationRef?.now === "function" ? valuationRef.now() : Date.now();
    const orbMeta = d
      .query<{ paper: string | null; created_at: number }, [number]>("SELECT paper, created_at FROM orbs WHERE id = ?")
      .get(orb.id);
    const paperRaw = orbMeta?.paper;
    let startingUsdc = Number(config.defaultStartingUsdc);
    if (paperRaw) {
      try {
        const parsed = JSON.parse(paperRaw) as { starting?: MoneyWire[] };
        const usdc = parsed.starting?.find((s) => s.asset.toLowerCase().includes("usd"));
        if (usdc) startingUsdc = moneyToNumber(usdc);
      } catch {}
    }

    const positionEntries = (stmt?.positions ?? []).map((p, idx) => {
      const assets = p.assets as [string, string];
      const baseAsset = String(assets[0] ?? "");
      const quoteAsset = typeof assets[1] === "string" && assets[1] ? assets[1] : undefined;
      const qty = moneyToNumber(p.qty);
      const entryPrice = p.entry_price ? Number(p.entry_price) : undefined;
      const markPrice = orbFreshMark(orb.id, baseAsset, quoteAsset, now);
      const quoteUsd = !quoteAsset || isUsdQuoteAsset(quoteAsset) ? 1 : orbFreshMark(orb.id, quoteAsset, "fiat:usd", now);
      const isPerp = p.margin !== undefined || p.leverage !== undefined;
      const sign = p.side === "short" ? -1 : 1;
      const unrealizedPnlUsd =
        p.unrealized_pnl
          ? quoteUsd !== undefined
            ? moneyToNumber(p.unrealized_pnl) * quoteUsd
            : undefined
          : markPrice !== undefined && entryPrice !== undefined && quoteUsd !== undefined
            ? (markPrice - entryPrice) * qty * sign * quoteUsd
            : undefined;
      const unrealizedPnlPct =
        markPrice !== undefined && entryPrice !== undefined && entryPrice > 0
          ? (((markPrice - entryPrice) * sign) / entryPrice) * 100
          : undefined;
      return {
        isPerp,
        unitUsd: markPrice !== undefined && quoteUsd !== undefined ? markPrice * quoteUsd : undefined,
        position: {
          id: p.position_id ?? `pos-${orb.id}-${idx}`,
          assets,
          symbol: assetSymbol(baseAsset),
          side: p.side,
          qty,
          entryPrice,
          markPrice,
          unrealizedPnlUsd,
          unrealizedPnlPct,
        },
      };
    });
    const positions = positionEntries.map((entry) => entry.position);

    const priceByAsset = new Map<string, number>();
    for (const entry of positionEntries) {
      if (entry.unitUsd !== undefined && Number.isFinite(entry.unitUsd)) {
        priceByAsset.set(entry.position.assets[0], entry.unitUsd);
      }
    }

    const balances = stmt
      ? stmt.balances.map((b) => {
          const total = moneyToNumber({ amount: b.amount, decimals: b.decimals });
          const sym = assetSymbol(b.asset);
          const isUsd = isUsdQuoteAsset(b.asset) || sym === "USDC" || sym === "USD";
          const unitPrice = isUsd ? 1 : (priceByAsset.get(b.asset) ?? orbFreshMark(orb.id, b.asset, undefined, now));
          return {
            asset: b.asset,
            symbol: sym,
            free: total,
            locked: 0,
            total,
            usdValue: isUsd ? total : total === 0 ? 0 : unitPrice !== undefined ? total * unitPrice : undefined,
          };
        })
      : [
          {
            asset: orb.network === "paper-net" ? "paper:usdc" : "spl:usdc",
            symbol: "USDC",
            free: startingUsdc,
            locked: 0,
            total: startingUsdc,
            usdValue: startingUsdc,
          },
        ];

    const cashUsdc = balances
      .filter((b) => isUsdQuoteAsset(b.asset) || b.symbol === "USDC" || b.symbol === "USD")
      .reduce((acc, b) => acc + b.total, 0);

    const openOrders = (stmt?.open_orders ?? []).map((o) => {
      const assets = Array.isArray(o.assets) ? (o.assets as [string, string]) : (["", ""] as [string, string]);
      const qtyObj = o.qty && typeof o.qty === "object" ? (o.qty as { amount: string; decimals: number }) : null;
      return {
        id: o.client_id,
        assets,
        symbol: assetSymbol(String(assets[0] ?? "")),
        triggerPrice: typeof o.trigger_price === "string" || typeof o.trigger_price === "number" ? Number(o.trigger_price) : undefined,
        price: typeof o.price === "string" || typeof o.price === "number" ? Number(o.price) : undefined,
        qty: qtyObj ? moneyToNumber(qtyObj) : 0,
        state: typeof o.status === "string" ? o.status : "resting",
        type: typeof o.order_type === "string" ? o.order_type : typeof o.type === "string" ? o.type : "order",
      };
    });

    const stops = openOrders.filter(
      (o) => o.type === "stop_loss" || o.type === "stop" || o.type === "stop_loss_limit" || o.triggerPrice !== undefined,
    );

    let equityUsd: number | undefined;
    if (!stmt) {
      equityUsd = startingUsdc;
    } else {
      let sum = 0;
      let missingPrice = false;
      const balanceAssets = new Set<string>();
      for (const b of balances) {
        balanceAssets.add(b.asset);
        if (b.total === 0) continue;
        if (b.usdValue === undefined || !Number.isFinite(b.usdValue)) {
          missingPrice = true;
          break;
        }
        sum += b.usdValue;
      }
      if (!missingPrice) {
        for (const entry of positionEntries) {
          if (entry.isPerp) {
            if (entry.position.unrealizedPnlUsd === undefined || !Number.isFinite(entry.position.unrealizedPnlUsd)) {
              missingPrice = true;
              break;
            }
            sum += entry.position.unrealizedPnlUsd;
          } else if (entry.position.qty !== 0 && !balanceAssets.has(entry.position.assets[0])) {
            if (entry.unitUsd === undefined || !Number.isFinite(entry.unitUsd)) {
              missingPrice = true;
              break;
            }
            sum += entry.position.qty * entry.unitUsd;
          }
        }
      }
      equityUsd = missingPrice ? undefined : sum;
    }

    // Open manual missions held on this orb (for exact orb+mission sell selection in UI)
    const manualPositions: { missionId: number; assets: string[]; qty: number; entryPrice?: number }[] = [];
    const liveManual = d
      .query<{ id: number }, [number]>(
        "SELECT id FROM missions WHERE sector_id = ? AND deployment_id IS NULL AND state IN ('live', 'closing') ORDER BY id DESC",
      )
      .all(orb.sector_id);
    for (const m of liveManual) {
      const entry = tradesOf(d, m.id).find((a) => a.orb_id === orb.id && isEntry(a));
      if (!entry) continue;
      const ticket = tradeOf(entry);
      const baseAsset = String(ticket.ticket.assets[0] ?? "");
      const posUnits = positionOf(d, m.id, baseAsset, orb.id);
      if (posUnits <= 0n) continue;
      const entryFill = fillsOf(d, entry.id).at(-1);
      const baseDec = entryFill?.qty?.decimals ?? 9;
      manualPositions.push({
        missionId: m.id,
        assets: ticket.ticket.assets.map(String),
        qty: moneyToNumber({ amount: String(posUnits), decimals: baseDec }),
        ...(entryFill?.price ? { entryPrice: Number(entryFill.price) } : {}),
      });
    }

    return {
      id: String(orb.id),
      name: orb.name,
      thread: orb.threads[0]?.name ?? orb.network,
      status: orb.state,
      startingUsdc,
      createdAt: orbMeta?.created_at,
      policy: (orb.policy && typeof orb.policy === "object" ? orb.policy : {}) as Record<string, unknown>,
      reconciliation: orbReconciliations.get(orb.id) ?? { status: "unavailable" as const, differences: [] },
      manualPositions,
      statement: {
        asOf: stmt?.as_of,
        equityUsd,
        cashUsdc,
        balances,
        positions,
        openOrders,
        stops,
      },
    };
  }

  async function refreshOrbStatement(orbId: number): Promise<Statement | null> {
    const sb = sandboxes;
    const d = db;
    if (!sb || !d) return null;
    try {
      const stmt = await sb.statementOf(orbId, null);
      orbStatements.set(orbId, stmt);
      const orb = getOrb(d, orbId);
      // Opportunistically refresh mark prices for open positions and non-zero non-USD balances
      if (orb.instance_id) {
        const pairsToQuote = new Map<string, [string, string]>();
        const defaultQuote =
          stmt.balances.find((b) => isUsdQuoteAsset(b.asset))?.asset ??
          (orb.network === "paper-net" ? "paper:usdc" : "spl:usdc");
        for (const p of stmt.positions ?? []) {
          const base = typeof p.assets?.[0] === "string" ? p.assets[0] : "";
          const quote = typeof p.assets?.[1] === "string" ? p.assets[1] : defaultQuote;
          if (base && quote && !isUsdQuoteAsset(base)) {
            pairsToQuote.set(`${base}\0${quote}`, [base, quote]);
          }
          if (quote && !isUsdQuoteAsset(quote)) {
            pairsToQuote.set(`${quote}\0fiat:usd`, [quote, "fiat:usd"]);
          }
        }
        for (const b of stmt.balances ?? []) {
          if (BigInt(b.amount) === 0n || isUsdQuoteAsset(b.asset)) continue;
          const alreadyCovered = [...pairsToQuote.values()].some(([base]) => base === b.asset);
          if (!alreadyCovered) pairsToQuote.set(`${b.asset}\0${defaultQuote}`, [b.asset, defaultQuote]);
        }
        if (pairsToQuote.size > 0) {
          const instRow = d
            .query<{ id: number; release_hash: string; thread: string }, [number]>(
              "SELECT id, release_hash, thread FROM instances WHERE id = ?",
            )
            .get(orb.instance_id);
          if (instRow) {
            const scope = {
              kind: "instance" as const,
              instance_id: instRow.id,
              release_hash: instRow.release_hash,
              thread: instRow.thread,
              orb_id: orb.id,
              sector_id: orb.sector_id,
            };
            await Promise.allSettled(
              [...pairsToQuote.values()].map(async ([baseAsset, quoteAsset]) => {
                try {
                  const q = (await sb.ask(scope, "quote", { assets: [baseAsset, quoteAsset] }, { timeoutMs: 8_000 })) as {
                    bid?: string | null;
                    ask?: string | null;
                    as_of?: number;
                    closed?: boolean;
                  };
                  const now = typeof valuationRef?.now === "function" ? valuationRef.now() : Date.now();
                  if (validQuoteMid(q, now, ORB_MARK_MAX_AGE_MS) !== undefined && typeof q.bid === "string" && typeof q.ask === "string" && typeof q.as_of === "number") {
                    valuationRef?.recordLastPrice(
                      baseAsset,
                      { bid: q.bid, ask: q.ask, as_of: q.as_of, ...(q.closed === true ? { closed: true } : {}) },
                      instRow.thread,
                      { orbId, quoteAsset, seenAt: now },
                    );
                  }
                } catch {}
              }),
            );
          }
        }
      }
      reconcileOrbStatement(d, orbId, stmt);
      emitOrbSse(d, orb);
      return stmt;
    } catch (err) {
      orbReconciliations.set(orbId, {
        status: "unavailable",
        at: Date.now(),
        differences: [err instanceof Error ? err.message : String(err)],
      });
      try {
        emitOrbSse(d, getOrb(d, orbId));
      } catch {}
      return null;
    }
  }

  function templateOfVersion(d: Database, versionId: number): number | null {
    return d.query<{ template_id: number }, [number]>("SELECT template_id FROM template_versions WHERE id = ?").get(versionId)?.template_id ?? null;
  }

  function formatDeployment(d: Database, depId: number) {
    const dep = readDeployment(d, depId);
    const rawFile = dep.file ? (JSON.parse(dep.file) as AgentixStrategyFile) : undefined;
    const binding = d
      .query<{ orb_id: number | null }, [number]>(
        `SELECT o.id AS orb_id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = ? LIMIT 1`,
      )
      .get(depId);
    const fillsCount =
      (
        d
          .query<{ n: number }, [number]>(
            `SELECT COUNT(*) AS n FROM journal WHERE deployment_id = ? AND type = 'fill'`,
          )
          .get(depId) ?? { n: 0 }
      ).n;
    const rt = composer?.statusOf(dep.id) ?? { runtime: "stopped" as const };
    const status =
      dep.state === "deployed"
        ? rt.runtime === "running"
          ? "live"
          : rt.runtime === "failed"
            ? "failed"
            : "starting"
        : dep.state;
    return {
      id: String(dep.id),
      name: rawFile?.name ?? `deployment-${dep.id}`,
      orbId: binding?.orb_id ? String(binding.orb_id) : String(defaultOrbId),
      strategyName: rawFile?.name ?? `deployment-${dep.id}`,
      status,
      runtime: rt.runtime,
      ...(rt.error ? { error: rt.error } : {}),
      valuesHash: dep.values_hash,
      createdAt: dep.created_at,
      strategy: rawFile,
      visualGraph: rawFile ? strategyToVisualGraph(rawFile) : null,
      versionId: dep.version_id,
      strategyId: templateOfVersion(d, dep.version_id) ?? undefined,
      fillsCount,
      lastEvalAt: dep.last_bar ?? undefined,
    };
  }

  function formatKills(d: Database) {
    const killTimes = new Map<string, number>();
    const rows = d
      .query<{ at: number; content: string }, [number]>(
        "SELECT at, content FROM journal WHERE sector_id = ? AND type = 'kill' ORDER BY id ASC",
      )
      .all(sectorId);
    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.content) as { id?: string };
        if (parsed.id) killTimes.set(parsed.id, r.at);
      } catch {}
    }
    return standingKills(d, sectorId).map((k) => ({
      id: k.id,
      level: k.level,
      reason: k.why || k.reason,
      scope: k.scope.kind === "orb" ? ("orb" as const) : ("sector" as const),
      ...(k.scope.kind === "orb" ? { orbId: String(k.scope.id) } : {}),
      active: true,
      createdAt: killTimes.get(k.id) ?? Date.now(),
    }));
  }

  function formatJournalEntry(e: ReturnType<typeof readJournal>[number]) {
    const content = (e.content && typeof e.content === "object" ? e.content : {}) as Record<string, unknown>;
    let summary = e.type;
    if (e.type === "fill") {
      const tradeObj = content.trade as Record<string, { side?: string }> | undefined;
      const nestedSide = tradeObj?.spot?.side ?? Object.values(tradeObj ?? {})[0]?.side;
      const side = String(nestedSide ?? content.side ?? "").toUpperCase();
      const price = content.price ? `@ $${content.price}` : "";
      summary = `${side || "ORDER"} filled ${price}`.trim();
    } else if (e.type === "order.refused" || e.type === "blocked") {
      summary = `Order blocked: ${String(content.reason ?? content.step ?? "policy")}`;
    } else if (e.type === "kill") {
      summary = `Kill switch (${String(content.level ?? "reduce")}): ${String(content.why ?? content.reason ?? "")}`;
    } else if (e.type === "kill.lifted") {
      summary = `Kill switch lifted`;
    } else if (e.type === "policy.changed") {
      summary = `Trading limits updated`;
    } else if (e.type === "reconcile.baseline") {
      summary = `Opening balance recorded for Orb #${String(content.orb_id ?? "?")}`;
    } else if (e.type === "reconcile.unexplained") {
      summary = `Balance mismatch on ${String(content.asset ?? "asset")} (Orb #${String(content.orb_id ?? "?")})`;
    } else if (e.type === "mission.started") {
      summary = `Mission #${e.mission_id ?? "?"} started`;
    } else if (e.type === "mission.live") {
      summary = `Mission #${e.mission_id ?? "?"} entered a position`;
    } else if (e.type === "mission.closing") {
      summary = `Mission #${e.mission_id ?? "?"} closing position`;
    } else if (e.type === "mission.closed") {
      const by = String(content.by ?? "");
      summary =
        by === "host"
          ? `Mission #${e.mission_id ?? "?"} closed on host restart`
          : by === "user" || by === "kill"
            ? `Mission #${e.mission_id ?? "?"} stopped`
            : `Mission #${e.mission_id ?? "?"} closed`;
    } else if (e.type === "chat") {
      const text = typeof content.text === "string" ? content.text.trim() : "";
      summary = text ? (text.length > 140 ? `${text.slice(0, 139)}…` : text) : "Strategy directions";
    } else if (e.type === "tool.answered") {
      const tool = String(content.tool ?? "tool");
      summary = `Tool ${tool} answered`;
    } else if (e.type === "block.moved") {
      const block = String(content.id ?? content.block ?? "step").replace(/[_-]+/g, " ");
      const to = String(content.to ?? "");
      if (to === "listening") summary = `Watching ${block}`;
      else if (to === "done") summary = `Finished ${block}`;
      else if (to === "failed") summary = `Step ${block} failed`;
      else if (to === "waiting") summary = `Waiting on ${block}`;
      else summary = `Step ${block}: ${String(content.from ?? "")} → ${to}`;
    }
    return {
      seq: e.seq,
      id: `j-${e.seq}`,
      type: e.type,
      by_kind: e.by.kind,
      by: e.by.id ?? e.by.kind,
      at: e.at,
      ...(e.mission_id !== null ? { missionId: String(e.mission_id) } : {}),
      deploymentId: e.deployment_id ?? undefined,
      isDirections: e.cause?.endsWith(":directions") || undefined,
      summary,
      detail: content,
    };
  }

  function formatJournalEntries(d: Database, limit = 60, beforeSeq?: number) {
    return readJournalDesc(d, sectorId, { beforeSeq, limit, excludeAgentRead: true }).map(formatJournalEntry);
  }

  function publicScopeFor(d: Database, threadName: string) {
    const rel = sandboxInstalledRelease(d, threadName);
    if (!rel) throw new Refusal(400, `thread ${threadName} is not installed`);
    return { kind: "public" as const, release_hash: rel.hash, thread: rel.name };
  }

  function installedManifestsForSecurity(d: Database) {
    return sandboxInstalledReleases(d).map((r) => r.manifest);
  }

  function assertStrategySecurityAllowed(d: Database, strategy: AgentixStrategyFile): void {
    const security = inspectStrategyForDeniedTools(strategy, installedManifestsForSecurity(d));
    if (!security.ok) {
      throw new Refusal(400, security.violations[0]?.reason ?? "Strategy references a denied tool.");
    }
  }

  function checkStrategyFile(d: Database, strategy: AgentixStrategyFile) {
    const { surface } = installedSurface(d);
    const raw = composerCheck(JSON.stringify(strategy), surface) as {
      passed?: boolean;
      refusals?: { block?: string | null; pointer?: string; code?: string; reason?: string }[];
      warnings?: { block?: string | null; pointer?: string; code?: string; severity?: string; reason?: string }[];
      protection?: unknown[];
    };
    const security = inspectStrategyForDeniedTools(strategy, installedManifestsForSecurity(d));
    const refusals = (raw.refusals ?? []).map((r) => ({
      block: r.block ?? null,
      pointer: r.pointer ?? "",
      code: r.code ?? "refused",
      reason: r.reason ?? "strategy check refused",
    }));
    if (!security.ok) {
      for (const v of security.violations) {
        refusals.push({
          block: null,
          pointer: v.location,
          code: "denied_tool",
          reason: v.reason,
        });
      }
    }
    return {
      passed: raw.passed === true && security.ok,
      refusals,
      warnings: (raw.warnings ?? []).map((w) => ({
        block: w.block ?? null,
        pointer: w.pointer,
        code: w.code ?? "warning",
        severity: w.severity,
        reason: w.reason ?? "",
      })),
      protection: raw.protection ?? [],
    };
  }

  /**
   * One replay batch on its own worker (host/src/replay-worker.ts), so the host keeps answering while it runs.
   * At most REPLAY_WORKERS run at once; the rest wait their turn. Unbounded, a page that asked for a few replays
   * started ~7 workers that fought over the cores: one 30-day replay took 94 s instead of ~12 s.
   */
  const REPLAY_WORKERS = 2;
  let replayRunning = 0;
  const replayWaiting: (() => void)[] = [];
  async function replayOffThread(batch: Parameters<typeof replayBatch>[0]): ReturnType<typeof replayBatch> {
    if (replayRunning >= REPLAY_WORKERS) await new Promise<void>((go) => replayWaiting.push(go));
    replayRunning += 1;
    try {
      return await replayOnWorker(batch);
    } finally {
      replayRunning -= 1;
      replayWaiting.shift()?.();
    }
  }

  function replayOnWorker(batch: Parameters<typeof replayBatch>[0]): ReturnType<typeof replayBatch> {
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL("./replay-worker.ts", import.meta.url));
      const done = (fn: () => void) => {
        w.terminate();
        fn();
      };
      w.onmessage = (e: MessageEvent<{ reports?: Awaited<ReturnType<typeof replayBatch>>; error?: string }>) =>
        done(() => (e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.reports ?? [])));
      w.onerror = (e) => done(() => reject(new Error(`the replay worker failed: ${e.message ?? "unknown"}`)));
      w.postMessage({ batch });
    });
  }

  async function resolvePoolViaWorkerd(query: string, days: 7 | 30 | 90 = 30): Promise<PoolResolution> {
    const d = requireDb();
    const sb = requireSandboxes();
    const scope = publicScopeFor(d, "coingecko");
    const res = (await sb.call(scope, "resolve_pool", { query, days }, 25_000)) as PoolResolution;
    return res;
  }

  async function fetchBarsViaWorkerd(
    threadName: string,
    assets: [string, string],
    interval: string,
    days: number,
  ): Promise<{ bars: Bar[]; instrument: Instrument }> {
    const d = requireDb();
    const sb = requireSandboxes();
    const scope = publicScopeFor(d, threadName);
    const ivMs = intervalMs(interval);
    const to = Math.floor(Date.now() / ivMs) * ivMs;
    const from = to - days * DAY_MS;

    const [barsRaw, instRaw] = await Promise.all([
      sb.call(scope, "bars", { assets, interval, from, to }, 30_000) as Promise<{
        items?: { time: number; body: { open: number; high: number; low: number; close: number; volume: number | null } }[];
      }>,
      sb.instrument(scope, assets, { timeoutMs: 15_000 }) as Promise<Instrument>,
    ]);

    const items = Array.isArray(barsRaw?.items) ? barsRaw.items : [];
    const bars: Bar[] = items
      .map((it): Bar => [
        it.time,
        it.body.open,
        it.body.high,
        it.body.low,
        it.body.close,
        it.body.volume ?? null,
      ])
      .filter((bar) => Number.isFinite(bar[0]) && bar[0] >= from && bar[0] < to && bar.slice(1, 5).every(price => price !== null && Number.isFinite(price) && price > 0))
      .sort((a, b) => a[0] - b[0]);

    return { bars, instrument: instRaw };
  }

  async function fetchBenchmarkViaWorkerd(days: 7 | 30 | 90): Promise<{ time: number; price: number }[]> {
    const d = requireDb();
    const sb = requireSandboxes();
    try {
      const scope = publicScopeFor(d, "coingecko");
      const res = (await sb.call(scope, "benchmark", { days }, 20_000)) as {
        points?: { time: number; price: number }[];
      };
      return Array.isArray(res?.points) ? res.points : [];
    } catch {
      return [];
    }
  }

  function makeReplayBatch(opts: {
    d: Database;
    strategy: AgentixStrategyFile;
    threadName: string;
    assets: [string, string];
    interval: string;
    bars: Bar[];
    instrument: Instrument;
    capitalUsdc: number;
    costs: Costs[];
  }): Batch {
    const { d, strategy, threadName, assets, interval, bars, instrument, capitalUsdc, costs } = opts;
    const ivMs = intervalMs(interval);
    const from = bars.length > 0 ? bars[0]![0] : Date.now() - 30 * DAY_MS;
    const to = bars.length > 0 ? bars[bars.length - 1]![0] + ivMs : Date.now();
    const { surface } = installedSurface(d);
    const startUnits = scaled(decimalText(capitalUsdc), instrument.quote_decimals);
    const fileText = JSON.stringify(strategy);
    const suppliedBarRoom = `market.${threadName}.${assetsSubject(assets)}.bar.${interval}`;
    const unsupplied = unsuppliedConnectionsFromRooms(fileText, new Set([suppliedBarRoom]), assets);

    return {
      assets,
      thread: threadName,
      trade: {
        spot: {
          assets,
          side: "buy",
          type: "market",
          qty: { asset: instrument.qty_asset, amount: String(scaled(instrument.min_qty, instrument.qty_decimals)), decimals: instrument.qty_decimals },
        },
      },
      bars,
      ms: ivMs,
      first: from,
      others: {},
      data: {},
      fingerprint: canonicalHash({ thread: threadName, assets, interval, bars }),
      rules: { orb: {}, sector: {} },
      allowed: {
        modes: ["spot"],
        stop: true,
        oco: false,
        orderTypes: { spot: ["market", "limit", "stop_loss"] },
        kinds: ["spot"],
      },
      instrument,
      starting: [{ asset: instrument.quote, amount: String(startUnits), decimals: instrument.quote_decimals }],
      thresholds: [],
      usd: null,
      hasUsdLimit: false,
      recorded: [],
      disarmed: [],
      gaps: [],
      costs,
      feeIn: "quote",
      values: {},
      sweep: [],
      cost_sources: {
        fee_bps: "studio",
        slippage_bps: "studio",
        delay_ms: "studio",
        volume_share_bps: "studio",
      },
      file: fileText,
      surface,
      interval,
      from,
      to,
      unsupplied,
      missions: [],
      toolAnswered: {},
      scoutAnswered: {},
      scout_pass: true,
    };
  }

  function summarizeReplayReport(
    report: ReplayReport,
    capitalUsdc: number,
    instrument: Instrument,
    bars: Bar[],
  ) {
    const eq = report.equityCurve ?? [];
    const endingEquityUsd = eq.length > 0 ? eq[eq.length - 1]!.equity : capitalUsdc;
    const totalReturnPct = capitalUsdc > 0 ? ((endingEquityUsd - capitalUsdc) / capitalUsdc) * 100 : 0;
    const maxDrawdownPct = eq.reduce((max, pt) => Math.max(max, pt.drawdownPct ?? 0), 0);

    let feesUsd = 0;
    const closePnls: number[] = [];
    for (const f of report.fills) {
      if (f.fee.asset === instrument.quote) {
        feesUsd += moneyToNumber(f.fee);
      } else {
        feesUsd += moneyToNumber(f.fee) * Number(f.price);
      }
      if (f.side === "sell" && f.pnl) {
        closePnls.push(moneyToNumber(f.pnl));
      }
    }
    const wins = closePnls.filter((p) => p > 0).length;
    const winRatePct = closePnls.length > 0 ? (wins / closePnls.length) * 100 : 0;
    const trades = report.fills.filter((f) => f.side === "buy").length;

    const grossProfit = closePnls.filter((p) => p > 0).reduce((a, b) => a + b, 0);
    const grossLoss = Math.abs(closePnls.filter((p) => p < 0).reduce((a, b) => a + b, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99 : undefined;

    return {
      totalReturnPct,
      maxDrawdownPct,
      winRatePct,
      trades,
      roundTrips: closePnls.length,
      feesUsd,
      endingEquityUsd,
      startingCapitalUsd: capitalUsdc,
      profitFactor,
      barsCount: bars.length,
    };
  }

  async function start() {
    mkdirSync(config.dataDir, { recursive: true });
    unlock = acquireLock(join(config.dataDir, "host.lock"));
    token = loadToken(join(config.dataDir, "api.token"));

    const d = openDatabase(join(config.dataDir, "agentix.db"));
    db = d;
    const ran = migrate(d);
    assertChecksMatch(d);
    harnessStore = new SqliteHarnessStore(d);
    agentHarness = createAgentHarnessService({
      db: d,
      store: harnessStore,
      modelConfig: harnessModelConfig,
      ...(deps.modelOverride !== undefined ? { modelOverride: deps.modelOverride } : {}),
      emitSse: (ev) => emitSse(ev),
      resolvePoolViaWorkerd,
      checkStrategyFile,
      getStudioDraftState,
      commitStudioDraft,
      runStudioBacktest,
      runStudioSweep,
      formatJournalEntry,
    });
    log("schema", { ran });

    // Close unfinished previous boots cleanly
    const openBoots = d.query<{ id: number; state: HostState }, []>("SELECT id, state FROM boots WHERE state != 'down'").all();
    for (const b of openBoots) {
      move(d, hostMachine, "boots", b.id, b.state, "down", {
        down_at: Date.now(),
        ended: "crash",
        reason: `the process died while ${b.state}`,
      });
    }
    const bootRow = d
      .query<{ id: number }, [number, number]>("INSERT INTO boots (state, pid, started_at) VALUES ('recovering', ?, ?) RETURNING id")
      .get(process.pid, Date.now())!;
    bootId = bootRow.id;
    state = "recovering";

    // 1. Single built-in Paper sector
    const ensuredSector = ensureDefaultPaperSector(d);
    sectorId = ensuredSector.sectorId;
    // The sector last chosen in the app, if it still exists
    try {
      const chosen = Number(readFileSync(join(config.dataDir, "sector"), "utf8").trim());
      if (listSectors(d).some((x) => x.id === chosen && x.state !== "archived")) sectorId = chosen;
    } catch {}

    // 2. Discover, trust, and install the 3 fixed bundled threads (coingecko, indicators, paper-net)
    autoInstallBundledThreads(d, sectorId, config.threadsDir, config.dataDir, log);

    // 3. Wire bus, gates, rooms, sandboxes, tools, trading, composer
    createBus({ log });
    const gates = createGates({ log, onPaper: () => true });
    const rm = createRooms({
      declared: () => [...declaredRooms(d), ...journalRooms()],
      log,
      onWanted: (instanceId, wanted) => {
        if (instanceId !== null) sandboxes?.roomsChanged(instanceId, wanted);
      },
    });
    rooms = rm;

    const sb = createSandboxes({
      devMode: config.devMode,
      dataDir: config.dataDir,
      db: () => db,
      log,
      gates,
      kit: {
        rooms: rm,
        tools: () => tools,
        declared: () => declaredRooms(d),
      },
      onHealth: (s, bad) => trading?.healthChanged(toSandboxScope(s), bad),
      onThreadSaid: (s, kind, standing) => trading?.threadSaid(toSandboxScope(s), kind, standing),
    });
    sandboxes = sb;
    await sb.reapOrphans();

    const tl = createTools({
      tool: (name, target) => declaredTool(d, name, target),
      deliver: (t, target, input, deadline) => deliverTool(d, sb, t, target, input, deadline),
      gates,
      log,
    });
    tools = tl;

    const sbPort = buildSandboxPort(sb, d);
    sandboxPort = sbPort;
    const toolsPort = buildToolsPort(tl, d);
    const valuation = createValuation({ db: () => db, sandboxes: sbPort });
    valuationRef = valuation;

    const tr = createTrading({
      db: () => db,
      sandboxes: sbPort,
      log,
      drainMs: config.drainMs,
      valuation,
      evaluate: evaluateThreshold,
    });
    trading = tr;

    const cm = createComposerManager({
      db: () => db,
      trading: () => trading,
      rooms: () => rooms,
      sandboxes: sbPort,
      tools: () => toolsPort,
      dataDir: config.dataDir,
      log,
      onStatusChange: (depId) => {
        try {
          if (db) emitDeploymentSse(db, depId);
        } catch {}
      },
    });
    composer = cm;

    // Relay journal entries into rooms + SSE stream (including normalized kill SSE)
    unsubJournalRelay = relayJournal(d, rm, log);
    const tail = followJournal(d);
    unsubJournalAppended = onAppended(d, () => {
      for (let entry = tail.next(sectorId); entry !== null; entry = tail.next(sectorId)) {
        if (entry.type === "agent.read") continue;
        emitSse({
          type: "journal",
          sectorId: String(sectorId),
          data: formatJournalEntry(entry),
        });
        if (entry.type === "kill" || entry.type === "kill.lifted") {
          const content = (entry.content && typeof entry.content === "object" ? entry.content : {}) as { id?: string };
          const currentKills = formatKills(d);
          const id = String(content.id ?? "");
          if (entry.type === "kill") {
            const kill = currentKills.find((k) => k.id === id);
            emitSse({
              type: "kill",
              sectorId: String(sectorId),
              data: { action: "raised", id, ...(kill ? { kill } : {}), kills: currentKills },
            });
          } else {
            emitSse({
              type: "kill",
              sectorId: String(sectorId),
              data: { action: "lifted", id, kills: currentKills },
            });
          }
        }
      }
    });

    // Listen to paper venue reports & statements published on the bus
    unsubOrdersWatch = rm.watch("orders.{thread}.report", { name: "host:orders" }, async (msg, instanceId) => {
      if (!("body" in msg) || instanceId === null) return;
      const orbRow = d.query<{ id: number }, [number]>("SELECT id FROM orbs WHERE instance_id = ?").get(instanceId);
      if (!orbRow) return;
      for (const item of msg.body) {
        try {
          tr.reported(orbRow.id, item);
        } catch (err) {
          log("order-report-error", { orbId: orbRow.id, reason: err instanceof Error ? err.message : String(err) });
        }
      }
      await refreshOrbStatement(orbRow.id);
    });

    unsubStatementWatch = rm.watch("statement.{thread}", { name: "host:statement" }, (msg, instanceId) => {
      if (!("body" in msg) || instanceId === null || !msg.body.length) return;
      const orbRow = d.query<{ id: number }, [number]>("SELECT id FROM orbs WHERE instance_id = ?").get(instanceId);
      if (!orbRow) return;
      const stmt = msg.body[0] as Statement;
      if (stmt && Array.isArray(stmt.balances)) {
        orbStatements.set(orbRow.id, stmt);
        reconcileOrbStatement(d, orbRow.id, stmt);
        emitOrbSse(d, getOrb(d, orbRow.id));
      }
    });

    // 4-5. Install threads into the sector, make sure it has a paper orb, and connect its orbs
    await enterSector(sectorId, sbPort);

    // Keep connected orbs in other sectors with active deployments running across restarts
    const otherActiveOrbs = d
      .query<{ id: number }, [number]>(
        `SELECT DISTINCT o.id
           FROM orbs o
           JOIN deployment_bindings b ON b.instance_id = o.instance_id
           JOIN deployments dep ON dep.id = b.deployment_id
          WHERE o.sector_id != ?
            AND o.state = 'connected'
            AND dep.state IN ('fitting', 'deployed', 'paused', 'winding_down')`,
      )
      .all(sectorId);
    for (const row of otherActiveOrbs) {
      await refreshOrbStatement(row.id);
    }

    await tr.recover();
    await agentHarness.bootRecover();
    tr.startSweep(5_000);
    const clock = startClockRooms({ rooms: rm, tickMs: 1_000 });
    stopClock = clock.stop;
    await runComposerTick();
    composerTimer = setInterval(() => {
      void runComposerTick();
    }, 1_000);

    move(d, hostMachine, "boots", bootId, "recovering", "open", { opened_at: Date.now() });
    state = "open";
    log("host", { state, sectorId, defaultOrbId });
  }

  async function stop(reason = "shutdown") {
    if (state === "down") return;
    const d = db;
    if (d && bootId !== null && state === "open") {
      try {
        move(d, hostMachine, "boots", bootId, "open", "draining", { reason });
        state = "draining";
      } catch {}
    }
    if (composerTimer) {
      clearInterval(composerTimer);
      composerTimer = null;
    }
    stopClock?.();
    stopClock = null;
    unsubJournalRelay?.();
    unsubJournalAppended?.();
    unsubOrdersWatch?.();
    unsubStatementWatch?.();

    trading?.closeDoor();
    await agentHarness?.stop().catch(() => {});
    await composerTicking?.catch(() => {});
    await composer?.stopAll().catch(() => {});
    await trading?.stop().catch(() => {});
    await sandboxes?.stopAll().catch(() => {});
    killComposerProcs();

    if (d && bootId !== null) {
      try {
        move(d, hostMachine, "boots", bootId, state, "down", { down_at: Date.now(), ended: "clean", reason });
      } catch {}
    }
    state = "down";
    agentHarness = null;
    harnessStore = null;
    try {
      db?.close();
    } catch {}
    db = null;
    unlock?.();
    unlock = null;
  }

  /**
   * Make `id` the sector the host serves: its threads installed, a default paper orb, its orbs connected.
   * Deployments in every sector keep running; the composer ticks them all.
   */
  async function enterSector(id: number, sbPort: SandboxPort) {
    const d = requireDb();
    sectorId = id;
    for (const rel of sandboxInstalledReleases(d)) {
      try {
        installSectorThread(d, sectorId, rel.name);
      } catch (err) {
        log("sector-thread-install-skip", { thread: rel.name, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    // Ensure a default Paper Orb (coingecko, $10,000 paper USDC) and connect its workerd paper venue
    const secRow = d.query<{ name: string }, [number]>("SELECT name FROM sectors WHERE id = ?").get(sectorId);
    const defaultOrbName = sectorId === 1 ? "Solana Paper Orb" : `${secRow?.name?.trim() || `Sector ${sectorId}`} Paper Orb`;
    const defaultThread = sandboxInstalledRelease(d, "coingecko") ? "coingecko" : "paper-net";
    const usdcAsset = defaultThread === "coingecko" ? "spl:usdc" : "paper:usdc";
    const startingAmount = String(scaled(config.defaultStartingUsdc, 6));
    const { orb: defOrb } = ensureDefaultOrb(d, sectorId, {
      name: defaultOrbName,
      thread: defaultThread,
      startingUsdc: Number(config.defaultStartingUsdc),
      starting: [{ asset: usdcAsset, amount: startingAmount, decimals: 6 }],
    });
    defaultOrbId = defOrb.id;

    // Connect any unconnected paper orbs right at boot (and backfill opening capital for legacy connected orbs)
    for (const orb of listOrbs(d, sectorId)) {
      if (orb.state === "created") {
        await connectOrb(d, orb.id, sbPort);
        await refreshOrbStatement(orb.id);
      } else if (orb.state === "connected") {
        if (postedSeq(d, `opening:${orb.id}`, orb.id) === null) {
          const paperRow = d.query<{ paper: string | null }, [number]>("SELECT paper FROM orbs WHERE id = ?").get(orb.id);
          try {
            const parsed = paperRow?.paper ? (JSON.parse(paperRow.paper) as { starting?: MoneyWire[] }) : null;
            if (parsed?.starting?.length) {
              d.transaction(() => {
                ensureOpeningPosted(d, { id: orb.id, sector_id: orb.sector_id }, parsed.starting!, Date.now());
              }).immediate();
            }
          } catch {}
        }
        await refreshOrbStatement(orb.id);
      }
    }

  }

  function listHostSectors() {
    const d = requireDb();
    return listSectors(d)
      .filter((x) => x.state !== "archived")
      .map((x) => ({ id: String(x.id), name: x.name, mode: x.mode, current: x.id === sectorId }));
  }

  /** A new paper sector: its own orbs, kills, policy and journal. Live sectors are not offered. */
  function createPaperSector(input: { name?: string }) {
    const d = requireDb();
    const name = (input.name?.trim() || `Sector ${listSectors(d).length + 1}`).slice(0, 48);
    const { sector } = createSector(d, { command_id: `sector:${randomUUID()}`, name, mode: "paper" });
    return { sector: { id: String(sector.id), name: sector.name, mode: sector.mode, current: false } };
  }

  async function selectSector(id: number) {
    const d = requireDb();
    const target = listSectors(d).find((x) => x.id === id);
    if (!target || target.state === "archived") throw new Refusal(404, `no sector ${id}`);
    if (!sandboxPort) throw new Refusal(503, "Agentix sandbox port is not ready");
    await enterSector(id, sandboxPort);
    try {
      writeFileSync(join(config.dataDir, "sector"), String(id));
    } catch {}
    emitSse({ type: "sector", data: { id: String(id) } });
    return bootstrap();
  }

  function listSavedStrategies() {
    const d = requireDb();
    return listTemplates(d).flatMap((t) => {
      if (!t.file || t.version_id === null || t.hash === null) return [];
      try {
        const strategy = JSON.parse(t.file) as AgentixStrategyFile;
        const graph = strategyToVisualGraph(strategy);
        const pairLabel =
          graph?.nodes[0]?.data && "pairLabel" in graph.nodes[0].data
            ? (graph.nodes[0].data as { pairLabel?: string }).pairLabel
            : undefined;
        return [
          {
            id: t.id,
            versionId: t.version_id,
            versionCount: t.version_count,
            name: t.name,
            hash: t.hash,
            createdAt: t.created_at,
            updatedAt: t.updated_at,
            pairLabel,
            strategy,
            visualGraph: graph,
          },
        ];
      } catch {
        return [];
      }
    });
  }

  function getSavedStrategy(id: number) {
    const d = requireDb();
    const list = listSavedStrategies();
    const entry = list.find((s) => s.id === id);
    if (!entry) throw new Refusal(404, `no strategy ${id}`);
    const rawVersions = listTemplateVersions(d, id);
    const total = rawVersions.length;
    const versions = rawVersions.flatMap((v, idx) => {
      if (!v.file) return [];
      try {
        const strategy = JSON.parse(v.file) as AgentixStrategyFile;
        return [
          {
            versionId: v.id,
            versionNumber: total - idx,
            hash: v.hash,
            createdAt: v.created_at,
            strategy,
            visualGraph: strategyToVisualGraph(strategy),
          },
        ];
      } catch {
        return [];
      }
    });
    return { strategy: entry, versions };
  }

  function saveStrategyRevision(input: {
    id?: string | number;
    name?: string;
    strategy: AgentixStrategyFile;
    commandId?: string;
    draftId?: string;
  }) {
    const d = requireDb();
    if (!input.strategy || typeof input.strategy !== "object" || !input.strategy.tree) {
      throw new Refusal(400, "strategy object with a valid tree is required");
    }
    assertStrategySecurityAllowed(d, input.strategy);
    const file = JSON.stringify(input.strategy);
    const check = checkStrategyFile(d, input.strategy);
    let templateId: number;
    let created = false;
    if (input.id !== undefined && input.id !== null && String(input.id).trim() !== "") {
      templateId = Number(input.id);
      if (!Number.isInteger(templateId) || templateId <= 0) throw new Refusal(400, "invalid strategy id");
      addTemplateVersion(d, templateId, file);
      if (input.name?.trim()) renameTemplate(d, templateId, input.name.trim().slice(0, 64));
    } else {
      const cmdId = input.commandId?.trim() ? `strategy:${input.commandId.trim()}` : `strategy:${randomUUID()}`;
      const name = (input.name?.trim() || input.strategy.name || "Untitled Strategy").slice(0, 64);
      const res = createTemplateFile(d, { command_id: cmdId, name, file });
      templateId = res.template.id;
      created = res.created;
    }
    const draftId = adoptStudioDraftConversation(input.draftId, templateId);
    const saved = listSavedStrategies().find((s) => s.id === templateId)!;
    return { strategy: saved, check, created, draftId };
  }

  function deleteSavedStrategy(id: number) {
    const d = requireDb();
    deleteTemplate(d, id);
    return { deleted: true, id: String(id) };
  }

  function listStarterTemplates() {
    if (!existsSync(config.templatesDir)) return [];
    const files = readdirSync(config.templatesDir).filter((f) => f.endsWith(".json")).sort();
    return files.flatMap((file) => {
      try {
        const raw = JSON.parse(readFileSync(join(config.templatesDir, file), "utf8")) as AgentixStrategyFile;
        const graph = strategyToVisualGraph(raw);
        return [
          {
            name: raw.name,
            displayName: graph?.nodes[0]?.data && "pairLabel" in graph.nodes[0].data ? `${raw.name} (${graph.nodes[0].data.pairLabel})` : raw.name,
            description: raw.directions ?? "",
            strategy: raw,
            visualGraph: graph,
          },
        ];
      } catch {
        return [];
      }
    });
  }

  const starter = buildAgentixStrategy(parsePromptToSpec("Buy SOL when RSI falls below 35 and sell above 65 with 8% stop loss"));
  const starterGraph = strategyToVisualGraph(starter);

  function bootstrap() {
    const d = requireDb();
    const sector = d.query<{ id: number; name: string; mode: string; policy: string }, [number]>("SELECT id, name, mode, policy FROM sectors WHERE id = ?").get(sectorId)!;
    const orbs = listOrbs(d, sectorId)
      .filter((o) => o.state !== "archived")
      .map((o) => formatOrb(d, o));
    const releases = sandboxInstalledReleases(d);
    const threads = releases.map((r) => ({
      id: r.hash.slice(0, 12),
      name: r.name,
      version: r.manifest.version,
      kind: r.manifest.network ? "network" : r.manifest.tools ? "tool" : "data",
      runtime: "workerd",
      network: r.manifest.network?.id,
      status: "installed",
      description: r.manifest.description,
      offline: isOffline(r.manifest),
      fork: supportsFork(r.manifest),
      simulated: isSimulated(r.manifest),
      hosts: r.manifest.hosts ?? [],
      // what a strategy can call through it: the tools its capabilities imply (trade, bars…) and its own
      tools: [...new Set([...impliedTools(r.manifest), ...Object.keys(r.manifest.tools ?? {})])],
      ui: Object.keys((r.manifest as { ui?: Record<string, unknown> }).ui ?? {}),
      update: waitingUpdate(d, r),
      rooms: relativeRooms(r.manifest),
    }));
    const deployments = listDeployments(d, { sectorId })
      .sort((a, b) => b.id - a.id)
      .slice(0, 100)
      .map((dep) => formatDeployment(d, dep.id));
    let sectorPolicy: Record<string, unknown> = {};
    try {
      sectorPolicy = sector.policy ? (JSON.parse(sector.policy) as Record<string, unknown>) : {};
    } catch {}

    return {
      status: { ok: state === "open", version: "2.0.0", mode: "paper" },
      assistant: {
        configured: harnessModelConfig !== null,
        provider: harnessModelConfig?.providerName,
        model: harnessModelConfig?.modelId,
      },
      sector: {
        id: String(sector.id),
        name: sector.name,
        mode: sector.mode,
        policy: sectorPolicy,
      },
      sectors: listHostSectors(),
      orbs,
      starter: { strategy: starter, visualGraph: starterGraph },
      defaultOrbId: String(defaultOrbId),
      threads,
      templates: listStarterTemplates(),
      strategies: listSavedStrategies(),
      deployments,
      kills: formatKills(d),
    };
  }

  function isIncompleteDraftStrategy(strategy: AgentixStrategyFile | null | undefined): boolean {
    if (!strategy || typeof strategy !== "object" || !strategy.tree) return true;
    if (
      strategy.tree.kind === "line" &&
      (!Array.isArray(strategy.tree.children) || strategy.tree.children.length === 0)
    ) {
      return true;
    }
    return typeof strategy.directions !== "string" || strategy.directions.trim().length === 0;
  }

  function studioDraftScope(draftId: string, sectorOverride?: number): ConversationScope {
    return {
      workspaceId: "default",
      principalId: "owner",
      sectorId: sectorOverride ?? sectorId,
      role: "studio",
      targetId: draftId,
    };
  }

  function adoptStudioDraftConversation(sourceDraftId: string | undefined, templateId: number): string {
    const targetDraftId = `saved-${templateId}`;
    const cleanSource = sourceDraftId?.trim();
    if (!cleanSource || cleanSource === targetDraftId || cleanSource.startsWith("saved-")) {
      return targetDraftId;
    }
    const store = requireHarnessStore();
    const scope = studioDraftScope(cleanSource, sectorId);
    const res = store.adoptStudioConversation({
      workspaceId: scope.workspaceId,
      principalId: scope.principalId,
      sectorId: scope.sectorId,
      sourceKey: `studio:${scope.sectorId}:${cleanSource}`,
      sourceTargetId: cleanSource,
      targetKey: `studio:${scope.sectorId}:${targetDraftId}`,
      targetTargetId: targetDraftId,
    });
    if (res.activeRun) {
      return cleanSource;
    }
    return targetDraftId;
  }

  function agentPreferencesScope(): ConversationScope {
    return {
      workspaceId: "default",
      principalId: "owner",
      sectorId,
      role: "sector",
      targetId: "preferences",
    };
  }

  function computeCanUndo(revisions: DraftRevision[], headId: string | null): boolean {
    if (!headId) return false;
    const byId = new Map(revisions.map((r) => [r.id, r]));
    const headRev = byId.get(headId);
    if (!headRev) return false;
    let cursor: DraftRevision | undefined = headRev;
    if (headRev.sourceGroup !== null) {
      while (cursor && cursor.sourceGroup === headRev.sourceGroup) {
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
    } else {
      cursor = headRev.parentId ? byId.get(headRev.parentId) : undefined;
    }
    return cursor !== undefined;
  }

  function ensureStudioDraftConversation(store: SqliteHarnessStore, draftId: string, sectorOverride?: number) {
    const cleanId = draftId.trim();
    if (!cleanId) throw new Refusal(400, "draftId is required");
    const targetSector = sectorOverride ?? sectorId;
    const scope = studioDraftScope(cleanId, targetSector);
    const convKey = `studio:${targetSector}:${cleanId}`;
    return store.transaction((tx) => {
      const existing = tx.getConversationByKey(convKey);
      if (existing) return existing;
      const now = Date.now();
      const record = {
        id: `conv-${randomUUID()}`,
        key: convKey,
        scope,
        role: "studio" as const,
        activeRunId: null,
        contextHeadEntryId: null,
        streamVersion: 0,
        liveState: {},
        createdAt: now,
        updatedAt: now,
      };
      tx.saveConversation(record);
      return record;
    });
  }

  function decodeRevisionView(d: Database, revision: DraftRevision | null) {
    if (!revision) {
      return {
        strategy: null as AgentixStrategyFile | null,
        check: null as (ReturnType<typeof checkStrategyFile> & { incomplete: boolean }) | null,
        incomplete: true,
        visualGraph: null as VisualGraph | null,
      };
    }
    const strategy = JSON.parse(revision.strategyJson) as AgentixStrategyFile;
    const incomplete = isIncompleteDraftStrategy(strategy);
    const rawCheck = revision.checkJson
      ? (JSON.parse(revision.checkJson) as ReturnType<typeof checkStrategyFile> & { incomplete?: boolean })
      : checkStrategyFile(d, strategy);
    const check = { ...rawCheck, incomplete };
    const visualGraph = strategyToVisualGraph(strategy);
    return { strategy, check, incomplete, visualGraph };
  }

  function getStudioDraftState(draftId: string, sectorOverride?: number) {
    const d = requireDb();
    const store = requireHarnessStore();
    const conv = ensureStudioDraftConversation(store, draftId, sectorOverride);
    const { headId, revisions } = store.transaction((tx) => ({
      headId: tx.getDraftHead(conv.id),
      revisions: tx.listDraftRevisions(conv.id),
    }));
    const headRev = headId ? (revisions.find((r) => r.id === headId) ?? null) : null;
    const view = decodeRevisionView(d, headRev);
    return {
      draftId: conv.scope.targetId,
      conversationId: conv.id,
      revisionId: headId,
      strategy: view.strategy,
      check: view.check,
      incomplete: view.incomplete,
      visualGraph: view.visualGraph,
      canUndo: computeCanUndo(revisions, headId),
      revisionsCount: revisions.length,
    };
  }

  function commitStudioDraft(
    draftId: string,
    input: {
      expectedHead: string | null;
      operationId: string;
      sourceGroup?: string | null;
      strategy: AgentixStrategyFile;
    },
    sectorOverride?: number,
  ) {
    const d = requireDb();
    const store = requireHarnessStore();
    if (!input.operationId || typeof input.operationId !== "string" || !input.operationId.trim()) {
      throw new Refusal(400, "operationId is required");
    }
    if (!input.strategy || typeof input.strategy !== "object" || !input.strategy.tree) {
      throw new Refusal(400, "strategy object with a tree is required");
    }
    assertStrategySecurityAllowed(d, input.strategy);
    const expectedHead =
      input.expectedHead === null || input.expectedHead === undefined
        ? null
        : String(input.expectedHead);
    const targetSector = sectorOverride ?? sectorId;
    const conv = ensureStudioDraftConversation(store, draftId, targetSector);
    const scope = studioDraftScope(conv.scope.targetId, targetSector);
    const now = Date.now();
    const incomplete = isIncompleteDraftStrategy(input.strategy);
    const check = { ...checkStrategyFile(d, input.strategy), incomplete };
    const revision: DraftRevision = {
      id: `rev-${randomUUID()}`,
      conversationId: conv.id,
      parentId: expectedHead,
      operationId: input.operationId.trim(),
      sourceGroup: input.sourceGroup ?? null,
      strategyJson: JSON.stringify(input.strategy),
      checkJson: JSON.stringify(check),
      createdAt: now,
    };

    const result = store.commitDraftRevisionWithReceipt({
      conversationId: conv.id,
      scope,
      expectedHead,
      revision,
      receipt: {
        operationId: revision.operationId,
        result: {
          output: `Committed draft revision ${revision.id}`,
          structuredOutput: { revisionId: revision.id, incomplete },
        },
        createdAt: now,
      },
    });

    if (!result.ok) {
      if (result.reason === "conflict") {
        const revisions = store.transaction((tx) => tx.listDraftRevisions(conv.id));
        const headRev = result.currentHead
          ? (revisions.find((r) => r.id === result.currentHead) ?? null)
          : null;
        const currentView = decodeRevisionView(d, headRev);
        return {
          status: 409 as const,
          body: {
            error: "Draft head mismatch; reload latest revision before committing.",
            currentHead: result.currentHead,
            strategy: currentView.strategy,
            check: currentView.check,
            incomplete: currentView.incomplete,
            visualGraph: currentView.visualGraph,
          },
        };
      }
      return {
        status: 404 as const,
        body: { error: `Draft ${draftId} not found.` },
      };
    }

    const revisions = store.transaction((tx) => tx.listDraftRevisions(conv.id));
    const headId = store.transaction((tx) => tx.getDraftHead(conv.id));
    const view = decodeRevisionView(d, result.revision);
    if (!result.deduplicated) {
      emitSse({
        type: "draft.updated",
        sectorId: String(targetSector),
        data: {
          draftId: conv.scope.targetId,
          revisionId: result.revision.id,
          sourceGroup: result.revision.sourceGroup,
        },
      });
    }
    return {
      status: 200 as const,
      body: {
        deduplicated: result.deduplicated,
        revisionId: result.revision.id,
        strategy: view.strategy,
        check: view.check,
        incomplete: view.incomplete,
        visualGraph: view.visualGraph,
        canUndo: computeCanUndo(revisions, headId),
      },
    };
  }

  function undoStudioDraft(
    draftId: string,
    input: { expectedHead: string; operationId: string },
    sectorOverride?: number,
  ) {
    const d = requireDb();
    const store = requireHarnessStore();
    if (!input.expectedHead || typeof input.expectedHead !== "string" || !input.expectedHead.trim()) {
      throw new Refusal(400, "expectedHead is required for undo");
    }
    if (!input.operationId || typeof input.operationId !== "string" || !input.operationId.trim()) {
      throw new Refusal(400, "operationId is required for undo");
    }
    const targetSector = sectorOverride ?? sectorId;
    const conv = ensureStudioDraftConversation(store, draftId, targetSector);
    const scope = studioDraftScope(conv.scope.targetId, targetSector);
    const result = store.undoDraftGroup({
      conversationId: conv.id,
      scope,
      expectedHead: input.expectedHead.trim(),
      operationId: input.operationId.trim(),
      now: Date.now(),
    });

    if (!result.ok) {
      if (result.reason === "conflict") {
        const revisions = store.transaction((tx) => tx.listDraftRevisions(conv.id));
        const headRev = result.currentHead
          ? (revisions.find((r) => r.id === result.currentHead) ?? null)
          : null;
        const currentView = decodeRevisionView(d, headRev);
        return {
          status: 409 as const,
          body: {
            error: "Draft head changed before undo; reload latest revision.",
            currentHead: result.currentHead,
            strategy: currentView.strategy,
            check: currentView.check,
            incomplete: currentView.incomplete,
            visualGraph: currentView.visualGraph,
          },
        };
      }
      if (result.reason === "nothing_to_undo") {
        return {
          status: 400 as const,
          body: { error: "Nothing to undo." },
        };
      }
      return {
        status: 404 as const,
        body: { error: `Draft ${draftId} not found.` },
      };
    }

    const revisions = store.transaction((tx) => tx.listDraftRevisions(conv.id));
    const headId = store.transaction((tx) => tx.getDraftHead(conv.id));
    const view = decodeRevisionView(d, result.revision);
    if (!result.deduplicated) {
      emitSse({
        type: "draft.updated",
        sectorId: String(targetSector),
        data: {
          draftId: conv.scope.targetId,
          revisionId: result.revision.id,
          sourceGroup: result.revision.sourceGroup,
        },
      });
    }
    return {
      status: 200 as const,
      body: {
        deduplicated: result.deduplicated,
        revisionId: result.revision.id,
        strategy: view.strategy,
        check: view.check,
        incomplete: view.incomplete,
        visualGraph: view.visualGraph,
        canUndo: computeCanUndo(revisions, headId),
      },
    };
  }

  function normalizePrefNotes(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
    }
    if (typeof raw === "string" && raw.trim().length > 0) {
      return [raw.trim()];
    }
    return [];
  }

  function getAgentPreferences() {
    const store = requireHarnessStore();
    const scope = agentPreferencesScope();
    const key = `prefs:sector:${sectorId}`;
    const doc = store.readUserPreference(key, scope);
    return {
      autoBacktestOnEdit: Boolean(doc?.data.autoBacktestOnEdit ?? false),
      notes: normalizePrefNotes(doc?.data.notes),
      version: doc?.version ?? 0,
      updatedAt: doc?.updatedAt ?? null,
    };
  }

  function putAgentPreferences(input: { autoBacktestOnEdit?: unknown; notes?: unknown }) {
    const store = requireHarnessStore();
    const scope = agentPreferencesScope();
    const key = `prefs:sector:${sectorId}`;
    const existing = store.readUserPreference(key, scope);

    if (input.autoBacktestOnEdit !== undefined && typeof input.autoBacktestOnEdit !== "boolean") {
      throw new Refusal(400, "autoBacktestOnEdit must be a boolean");
    }
    if (
      input.notes !== undefined &&
      typeof input.notes !== "string" &&
      !(Array.isArray(input.notes) && input.notes.every((x) => typeof x === "string"))
    ) {
      throw new Refusal(400, "notes must be a string or string[]");
    }

    const autoBacktestOnEdit =
      input.autoBacktestOnEdit !== undefined
        ? input.autoBacktestOnEdit
        : Boolean(existing?.data.autoBacktestOnEdit ?? false);
    const notes =
      input.notes !== undefined
        ? normalizePrefNotes(input.notes)
        : normalizePrefNotes(existing?.data.notes);

    const saved = store.writeUserPreference({
      key,
      scope,
      version: 1,
      updatedBy: "user",
      provenance: "api",
      data: {
        autoBacktestOnEdit,
        notes,
      },
      updatedAt: Date.now(),
    });

    const prefs = {
      autoBacktestOnEdit,
      notes,
      version: saved.version,
      updatedAt: saved.updatedAt,
    };
    emitSse({
      type: "preferences.updated",
      sectorId: String(sectorId),
      data: { preferences: prefs },
    });
    return prefs;
  }

  /** Checks any strategy file as written (the composer's own check) and draws its summary graph, for live editing. */
  function checkStudioStrategy(input: { strategy: AgentixStrategyFile }) {
    const d = requireDb();
    const incomplete = isIncompleteDraftStrategy(input.strategy);
    const check = { ...checkStrategyFile(d, input.strategy), incomplete };
    const visualGraph = strategyToVisualGraph(input.strategy);
    return { check, incomplete, visualGraph };
  }

  function patchStudioStrategy(input: {
    strategy: AgentixStrategyFile;
    inputKey: string;
    value: number | string;
    meta?: { latestPrice?: number; priceChangePct?: number };
  }) {
    const d = requireDb();
    const { strategy, visualGraph } = patchStrategyFromNodeEdit(
      input.strategy,
      { inputKey: input.inputKey, value: input.value },
      input.meta,
    );
    const check = checkStrategyFile(d, strategy);
    return { strategy, visualGraph, check };
  }

  type StudioReplayInput = {
    strategy: AgentixStrategyFile;
    sectorId?: number;
    days?: number;
    capitalUsdc?: number;
    feeBps?: number;
    slippageBps?: number;
    delayMs?: number;
    volumeShareBps?: number;
    poolAddress?: string;
    sweep?: boolean;
    sweepOverride?: SweepOverride | null;
  };

  /** Which saved replay an ask matches: canonical hash pinning every input that affects replay output. */
  function replayKey(input: StudioReplayInput, datasetHash = "latest"): string {
    const targetSector = input.sectorId ?? sectorId;
    return buildReplayReportKey({
      sectorId: targetSector,
      strategy: input.strategy,
      days: [7, 30, 90].includes(Number(input.days)) ? Number(input.days) : 30,
      capitalUsdc: Math.max(100, Number(input.capitalUsdc ?? 10_000)),
      feeBps: Math.max(0, Math.min(500, Math.round(Number(input.feeBps ?? 30)))),
      slippageBps: Math.max(0, Math.min(500, Math.round(Number(input.slippageBps ?? 10)))),
      delayMs: Math.max(0, Math.round(Number(input.delayMs ?? 0))),
      volumeShareBps: Math.max(10, Math.min(10_000, Math.round(Number(input.volumeShareBps ?? 100)))),
      poolAddress: input.poolAddress?.trim() || null,
      datasetHash,
      sweepSpec: input.sweepOverride ?? null,
    });
  }

  /** A replay, and it is kept as the latest for these rules and window (see migrations/0005-replays.ts). */
  async function runStudioBacktest(input: StudioReplayInput) {
    const targetSector = input.sectorId ?? sectorId;
    const r = await studioReplay(input, false);
    if (!("summary" in r) || !r.summary || !r.reportKey) {
      throw new Error("the replay came back without a summary");
    }
    const d = requireDb();
    const at = Date.now();
    const serialized = JSON.stringify(r);
    const upsert = d.query(
      "INSERT INTO replays (key, sector_id, report, at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET report = excluded.report, at = excluded.at",
    );
    upsert.run(r.reportKey, targetSector, serialized, at);
    upsert.run(replayKey(input, "latest"), targetSector, serialized, at);
    return { ...r, summary: r.summary, replayedAt: at };
  }

  /** The latest replay kept for exactly these rules and window, or nothing: the app shows it instead of replaying. */
  function savedStudioReplay(input: StudioReplayInput) {
    const row = requireDb()
      .query<{ report: string; at: number }, [string]>("SELECT report, at FROM replays WHERE key = ?")
      .get(replayKey(input, "latest"));
    if (!row) return { report: null };
    return { report: { ...(JSON.parse(row.report) as object), replayedAt: row.at } };
  }

  /**
   * Only the parameter sweep: the app asks for it after the replay has answered, so the summary and trades show as
   * soon as the main replay is done (~12 s) instead of after the sweep too (~25 s).
   */
  async function runStudioSweep(input: StudioReplayInput) {
    const r = await studioReplay({ ...input, sweep: true }, true);
    // Backfill sweep onto BOTH the latest and datasetHash-pinned cache rows (using base key without sweepOverride)
    const d = requireDb();
    const baseInput = input.sweepOverride ? { ...input, sweepOverride: null } : input;
    const keysToBackfill = new Set<string>([replayKey(baseInput, "latest")]);
    if ("reportKey" in r && typeof r.reportKey === "string") {
      keysToBackfill.add(r.reportKey);
    }
    for (const key of keysToBackfill) {
      const row = d.query<{ report: string }, [string]>("SELECT report FROM replays WHERE key = ?").get(key);
      if (row) {
        d.query("UPDATE replays SET report = ? WHERE key = ?").run(
          JSON.stringify({ ...(JSON.parse(row.report) as object), sweep: r.sweep }),
          key,
        );
      }
    }
    return { sweep: r.sweep };
  }

  function supportedIntervalsForThread(d: Database, threadName: string): string[] | undefined {
    const rel = sandboxInstalledRelease(d, threadName);
    if (!rel) return undefined;
    const manifest = rel.manifest as unknown as {
      rooms?: Record<string, { intervals?: string[] }>;
      intervals?: string[];
    };
    if (Array.isArray(manifest.intervals) && manifest.intervals.length > 0) {
      return manifest.intervals;
    }
    const fromRooms = Object.values(manifest.rooms ?? {}).flatMap((r) =>
      Array.isArray(r?.intervals) ? r.intervals : [],
    );
    return fromRooms.length > 0 ? Array.from(new Set(fromRooms)) : undefined;
  }

  async function studioReplay(input: StudioReplayInput, sweepOnly: boolean) {
    const d = requireDb();
    const days = ([7, 30, 90].includes(Number(input.days)) ? Number(input.days) : 30) as 7 | 30 | 90;
    const capitalUsdc = Math.max(100, Number(input.capitalUsdc ?? 10_000));
    const feeBps = Math.max(0, Math.min(500, Math.round(Number(input.feeBps ?? 30))));
    const slippageBps = Math.max(0, Math.min(500, Math.round(Number(input.slippageBps ?? 10))));
    const delayMs = Math.max(0, Math.round(Number(input.delayMs ?? 0)));
    const volumeShareBps = Math.max(10, Math.min(10_000, Math.round(Number(input.volumeShareBps ?? 100))));

    // Structural check + preflight BEFORE hitting external network endpoints!
    assertStrategySecurityAllowed(d, input.strategy);
    const check = checkStrategyFile(d, input.strategy);
    if (!check.passed) {
      throw new Refusal(422, check.refusals?.[0]?.reason ?? "Strategy failed validation check.");
    }

    const { pair, interval, orbThread, baseSymbol } = parseStrategyPairAndInterval(input.strategy);
    const strategyForReplay = input.strategy;
    const suppliedBarRoom = `market.${orbThread}.${assetsSubject(pair)}.bar.${interval}`;
    const supportedIntervals = supportedIntervalsForThread(d, orbThread);
    const structuralPreflight = preflightStrategyReplay({
      strategy: strategyForReplay,
      interval,
      suppliedRooms: [suppliedBarRoom],
      assets: pair,
      ...(supportedIntervals ? { supportedIntervals } : {}),
    });
    if (!structuralPreflight.ok) {
      throw new Refusal(422, structuralPreflight.errors.map((e) => e.message).join(" "));
    }

    const warnings: string[] = [];
    // where a replay's time goes (pool lookup, bars, the replay, the sweep), one line in the host log per replay
    const t0 = Date.now();
    const took: Record<string, number> = {};
    let poolInfo: PoolResolution | null = null;

    if (orbThread === "coingecko") {
      try {
        poolInfo = await resolvePoolViaWorkerd(input.poolAddress?.trim() || baseSymbol, days);
        if (poolInfo.warnings.length) warnings.push(...poolInfo.warnings);
      } catch (err) {
        warnings.push(`Pool lookup warning: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    took.pool_ms = Date.now() - t0;
    if (poolInfo && poolInfo.assets.some((asset, index) => asset !== pair[index])) {
      throw new Refusal(409, "The pool and strategy assets differ. Rebuild this idea before replaying it.");
    }
    const { bars, instrument } = await fetchBarsViaWorkerd(orbThread, pair, interval, days);
    took.bars_ms = Date.now() - t0 - took.pool_ms;
    if (!instrument || !bars.length) throw new Refusal(422, `No closed ${interval} bars for ${baseSymbol}. Try another window.`);

    const preflight = preflightStrategyReplay({
      strategy: strategyForReplay,
      interval,
      bars,
      suppliedRooms: [suppliedBarRoom],
      assets: pair,
      ...(supportedIntervals ? { supportedIntervals } : {}),
    });
    if (!preflight.ok) {
      throw new Refusal(422, preflight.errors.map((e) => e.message).join(" "));
    }
    for (const w of preflight.warnings) {
      warnings.push(w.message);
    }

    const datasetHash = hashReplayBars(bars);
    const reportKey = replayKey(input, datasetHash);

    if (bars.length * intervalMs(interval) < days * DAY_MS * 0.98) warnings.push(`Partial history: ${bars.length} closed ${interval} bars in the ${days}-day window.`);
    if (orbThread === "paper-net") warnings.push("Synthetic prices from paper-net. Not historical market data.");

    const baseCosts: Costs = {
      fee_bps: feeBps,
      slippage_bps: slippageBps,
      delay_ms: delayMs,
      volume_share_bps: volumeShareBps,
    };
    const doubleSlipCosts: Costs = { ...baseCosts, slippage_bps: Math.min(1000, Math.max(20, slippageBps * 2)) };
    const highCostStress: Costs = { ...baseCosts, fee_bps: feeBps + 30, slippage_bps: Math.min(1000, Math.max(40, slippageBps * 3)) };

    const batch = makeReplayBatch({
      d,
      strategy: strategyForReplay,
      threadName: orbThread,
      assets: pair,
      interval,
      bars,
      instrument,
      capitalUsdc,
      costs: [baseCosts, doubleSlipCosts, highCostStress],
    });


    // the sweep runs after the main replay, so the main result never waits behind it in the worker queue
    const runSweep = async () => {
      if (!(input.sweep !== false && bars.length >= 20)) return [];
      const candidatePlan = buildArbitrarySweepCandidates(strategyForReplay, input.sweepOverride ?? null);
      if (!candidatePlan || candidatePlan.values.length === 0) return [];
      const { paramKey, values, currentValue } = candidatePlan;
      const sweepResults = await Promise.all(
        values.map(async (val) => {
          // Clone strategyForReplay and mutate inputs[paramKey].default directly (never call patchStrategyFromNodeEdit!)
          const patched = structuredClone(strategyForReplay);
          if (patched.inputs?.[paramKey]) {
            patched.inputs[paramKey]!.default = val;
          }
          const b = makeReplayBatch({
            d,
            strategy: patched,
            threadName: orbThread,
            assets: pair,
            interval,
            bars,
            instrument,
            capitalUsdc,
            costs: [baseCosts],
          });
          const [rep] = await replayOffThread(b);
          const st = summarizeReplayReport(rep!, capitalUsdc, instrument, bars);
          return {
            label: `${paramKey} = ${val}`,
            paramKey,
            paramValue: val,
            totalReturnPct: st.totalReturnPct,
            maxDrawdownPct: st.maxDrawdownPct,
            winRatePct: st.winRatePct,
            trades: st.trades,
            isCurrent: currentValue !== null && val === currentValue,
          };
        }),
      );
      return sweepResults;
    };

    if (sweepOnly) {
      const sweep = await runSweep();
      log("replay.timing", { thread: orbThread, days, bars: bars.length, sweep_rows: sweep.length, sweep_only_ms: Date.now() - t0 });
      return { sweep, reportKey: replayKey(input.sweepOverride ? { ...input, sweepOverride: null } : input, datasetHash) };
    }

    const [reports, benchmarkPts] = await Promise.all([
      replayOffThread(batch),
      baseSymbol === "SOL" ? bars.map(bar => ({ time: bar[0] + intervalMs(interval), price: bar[4] })) : fetchBenchmarkViaWorkerd(days),
    ]);

    took.replay_ms = Date.now() - t0 - took.pool_ms - took.bars_ms;
    const mainReport = reports[0]!;
    const mainStats = summarizeReplayReport(mainReport, capitalUsdc, instrument, bars);

    // Align SOL/USD benchmark to equity curve timestamps
    const startTime = bars[0]?.[0] ?? 0;
    const alignedBench = benchmarkPts.filter(point => point.time >= startTime && point.time <= bars.at(-1)![0] + intervalMs(interval));
    const firstBench = alignedBench[0]?.price ?? null;
    const lastBench = alignedBench[alignedBench.length - 1]?.price ?? null;
    const benchmarkReturnPct =
      firstBench && lastBench && firstBench > 0 ? ((lastBench - firstBench) / firstBench) * 100 : undefined;

    let bIdx = 0;
    const equityCurve = mainReport.equityCurve.map((pt) => {
      while (bIdx + 1 < alignedBench.length && alignedBench[bIdx + 1]!.time <= pt.time) bIdx++;
      const bPrice = (alignedBench[bIdx]?.time ?? Infinity) <= pt.time ? alignedBench[bIdx]?.price : undefined;
      const bRet = firstBench && bPrice ? ((bPrice - firstBench) / firstBench) * 100 : undefined;
      const bEq = bRet !== undefined ? capitalUsdc * (1 + bRet / 100) : undefined;
      return {
        at: pt.time,
        equityUsd: pt.equity,
        returnPct: capitalUsdc > 0 ? ((pt.equity - capitalUsdc) / capitalUsdc) * 100 : 0,
        ...(bRet !== undefined ? { benchmarkReturnPct: bRet, benchmarkEquityUsd: bEq } : {}),
        drawdownPct: pt.drawdownPct,
        price: pt.price,
      };
    });

    const graph: VisualGraph | null = strategyToVisualGraph(input.strategy);

    let lastEntryPrice: number | undefined;
    let lastEntryAt: number | undefined;
    const fills = mainReport.fills.map((f, idx) => {
      const price = Number(f.price);
      const qty = moneyToNumber(f.qty);
      const quoteUsd = qty * price;
      const feeUsd = f.fee.asset === instrument.quote ? moneyToNumber(f.fee) : moneyToNumber(f.fee) * price;
      const pnlUsd = f.pnl ? moneyToNumber(f.pnl) : undefined;
      let pnlPct: number | undefined;
      let holdMs: number | undefined;
      if (f.side === "buy") {
        lastEntryPrice = price;
        lastEntryAt = f.at;
      } else if (lastEntryPrice && lastEntryPrice > 0) {
        pnlPct = ((price - lastEntryPrice) / lastEntryPrice) * 100;
        if (lastEntryAt) holdMs = Math.max(0, f.at - lastEntryAt);
      }

      const linkedSet = new Set<string>();
      if (f.block_id && graph?.blockToNodeId[f.block_id]) linkedSet.add(graph.blockToNodeId[f.block_id]!);

      return {
        id: `fill-${idx + 1}`,
        side: (f.side === "sell" ? "sell" : "buy") as "buy" | "sell",
        price,
        qty,
        quoteUsd,
        at: f.at,
        blockId: f.block_id ?? undefined,
        linkedNodeIds: [...linkedSet],
        reason: f.reason || f.block_title || f.basis,
        exitCause: f.side === "sell" ? f.reason || f.block_title || f.basis : undefined,
        feeUsd,
        slippageBps,
        ...(pnlUsd !== undefined ? { pnlUsd } : {}),
        ...(pnlPct !== undefined ? { pnlPct } : {}),
        ...(f.side === "sell" && lastEntryPrice !== undefined ? { entryPrice: lastEntryPrice } : {}),
        ...(holdMs !== undefined ? { holdMs } : {}),
      };
    });

    // Cost stress rows
    const stressLabels = [
      { label: `Base (${feeBps}bps fee · ${slippageBps}bps slip)`, costs: baseCosts, report: reports[0]! },
      { label: `2× Slippage (${feeBps}bps fee · ${doubleSlipCosts.slippage_bps}bps slip)`, costs: doubleSlipCosts, report: reports[1]! },
      { label: `High Stress (${highCostStress.fee_bps}bps fee · ${highCostStress.slippage_bps}bps slip)`, costs: highCostStress, report: reports[2]! },
    ];
    const stress = stressLabels.map((s) => {
      const st = summarizeReplayReport(s.report, capitalUsdc, instrument, bars);
      return {
        label: s.label,
        slippageBps: s.costs.slippage_bps,
        feeBps: s.costs.fee_bps,
        totalReturnPct: st.totalReturnPct,
        maxDrawdownPct: st.maxDrawdownPct,
        feesUsd: st.feesUsd,
        deltaReturnPct: st.totalReturnPct - mainStats.totalReturnPct,
      };
    });

    const sweepRows: {
      label: string;
      paramKey: string;
      paramValue: number;
      totalReturnPct: number;
      maxDrawdownPct: number;
      winRatePct: number;
      trades: number;
      isCurrent: boolean;
    }[] = [];
    sweepRows.push(...(await runSweep()));
    took.sweep_ms = Date.now() - t0 - took.pool_ms - took.bars_ms - took.replay_ms;
    log("replay.timing", { thread: orbThread, days, bars: bars.length, sweep_rows: sweepRows.length, ...took });

    const firstPrice = bars[0]?.[4];
    const lastPrice = bars[bars.length - 1]?.[4];
    const priceChangePct = firstPrice && lastPrice && firstPrice > 0 ? ((lastPrice - firstPrice) / firstPrice) * 100 : undefined;

    return {
      hash: mainReport.hash,
      pool: {
        address: poolInfo?.pool_address,
        poolAddress: poolInfo?.pool_address,
        name: poolInfo?.display ?? instrument.display,
        baseSymbol,
        quoteSymbol: String(poolInfo?.display ?? instrument.display ?? "").split("/")[1]?.trim() || undefined,
        dex: poolInfo?.dex ?? orbThread,
        // coingecko resolves Solana pools only; anything else says nothing rather than guess
        network: orbThread === "paper-net" ? "paper" : poolInfo ? "solana" : undefined,
        priceUsd: lastPrice ?? poolInfo?.price_usd,
        latestPrice: lastPrice ?? poolInfo?.price_usd,
        priceChangePct,
        liquidityUsd: poolInfo?.reserve_usd,
        volume24hUsd: poolInfo?.volume_24h_usd,
        source: poolInfo?.source ?? orbThread,
      },
      bars: bars.map((b) => ({
        at: b[0],
        open: b[1],
        high: b[2],
        low: b[3],
        close: b[4],
        volume: b[5] ?? 0,
      })),
      benchmark: {
        symbol: "SOL",
        totalReturnPct: benchmarkReturnPct,
        bars: alignedBench.map((p) => ({ at: p.time, open: p.price, high: p.price, low: p.price, close: p.price })),
      },
      summary: {
        totalReturnPct: mainStats.totalReturnPct,
        benchmarkReturnPct,
        alphaPct: benchmarkReturnPct !== undefined ? mainStats.totalReturnPct - benchmarkReturnPct : undefined,
        maxDrawdownPct: mainStats.maxDrawdownPct,
        winRatePct: mainStats.winRatePct,
        trades: mainStats.trades,
        roundTrips: mainStats.roundTrips,
        feesUsd: mainStats.feesUsd,
        endingEquityUsd: mainStats.endingEquityUsd,
        startingCapitalUsd: capitalUsdc,
        profitFactor: mainStats.profitFactor,
      },
      equityCurve,
      fills,
      refusals: mainReport.refused.map((r) => ({ code: r.step, reason: r.reason })),
      sweep: sweepRows,
      stress,
      fidelityGaps: mainReport.fidelity_gaps,
      warnings,
      datasetHash,
      reportKey,
    };
  }

  async function explainStudioTrade(input: {
    strategy: AgentixStrategyFile;
    fill: TradeFill;
    context?: TradeExplainContext;
  }) {
    return requireAgentHarness().explainStudioTrade(sectorId, input);
  }

  async function deployStrategyToPaperOrb(input: {
    strategy: AgentixStrategyFile;
    /** The saved strategy this run belongs to. Its file becomes a new version unless it matches the latest. */
    strategyId?: string | number;
    orbId?: string;
    name?: string;
    review?: boolean;
    draftId?: string;
  }) {
    const d = requireDb();
    const orbThreadReq = Object.values(input.strategy.uses ?? {}).find(
      (u): u is { orb: string } => Boolean(u && typeof u === "object" && "orb" in u && typeof (u as { orb?: unknown }).orb === "string"),
    )?.orb;
    let targetOrbId = input.orbId ? Number(input.orbId) : defaultOrbId;
    if (!input.orbId && orbThreadReq) {
      const connected = listOrbs(d, sectorId).filter((o) => o.state === "connected");
      const currentDefault = connected.find((o) => o.id === defaultOrbId && o.threads[0]?.name === orbThreadReq);
      const matching = currentDefault ?? connected.find((o) => o.threads[0]?.name === orbThreadReq);
      if (matching) targetOrbId = matching.id;
    }
    const orb = getOrb(d, targetOrbId);
    if (orb.sector_id !== sectorId) throw new Refusal(404, `no orb ${orb.id} in this sector`);
    if (orb.state !== "connected") throw new Refusal(409, `orb ${orb.id} is ${orb.state}`);

    assertStrategySecurityAllowed(d, input.strategy);
    const check = checkStrategyFile(d, input.strategy);
    if (!check.passed) {
      throw new Refusal(400, check.refusals?.[0]?.reason ?? "strategy failed composer_check");
    }

    const fileText = JSON.stringify(input.strategy);
    const tplName = (input.name?.trim() || input.strategy.name || "strategy").slice(0, 64);
    let templateId: number;
    let versionId: number;
    if (input.strategyId !== undefined && input.strategyId !== null && String(input.strategyId).trim() !== "") {
      templateId = Number(input.strategyId);
      if (!Number.isInteger(templateId) || templateId <= 0) throw new Refusal(400, "invalid strategy id");
      // A strategy runs once at a time; different strategies run side by side.
      const running = listDeployments(d, { sectorId }).find(
        (dep) => ["fitting", "deployed", "paused"].includes(dep.state) && templateOfVersion(d, dep.version_id) === templateId,
      );
      if (running) throw new Refusal(409, `this strategy is already running (deployment ${running.id}); stop that run first`);
      const latest = listTemplateVersions(d, templateId)[0];
      versionId =
        latest?.file && canonicalHash(JSON.parse(latest.file)) === canonicalHash(input.strategy)
          ? latest.id
          : addTemplateVersion(d, templateId, fileText).version_id;
    } else {
      const createdTpl = createTemplateFile(d, {
        command_id: `tpl:${randomUUID()}`,
        name: tplName,
        file: fileText,
      });
      templateId = createdTpl.template.id;
      versionId = createdTpl.template.version_id;
    }
    const draftId = adoptStudioDraftConversation(input.draftId, templateId);
    const { interval } = parseStrategyPairAndInterval(input.strategy);

    const { deployment: awaiting } = createDeployment(d, {
      command_id: `dep:${randomUUID()}`,
      version_id: versionId,
      sector_id: sectorId,
      orb_id: orb.id,
      interval,
      file: fileText,
      ...(input.strategy.explore ? { explore: input.strategy.explore } : {}),
    });

    if (input.review === true) {
      const stagedDep = formatDeployment(d, awaiting.id);
      const formattedOrb = formatOrb(d, getOrb(d, orb.id));
      emitDeploymentSse(d, awaiting.id, stagedDep);
      return { deployment: stagedDep, orb: formattedOrb, draftId };
    }

    const approved = approveDeployment(d, awaiting.id, awaiting.values_hash);
    await runComposerTick();

    const rt = composer?.statusOf(approved.id);
    if (rt?.runtime === "failed") {
      try {
        pauseDeployment(d, approved.id);
      } catch {}
      const failedDep = formatDeployment(d, approved.id);
      emitDeploymentSse(d, approved.id, failedDep);
      throw new Refusal(503, `Composer worker failed to start: ${rt.error ?? "unknown error"}`);
    }

    const formattedDep = formatDeployment(d, approved.id);
    const formattedOrb = formatOrb(d, getOrb(d, orb.id));
    emitDeploymentSse(d, approved.id, formattedDep);
    return { deployment: formattedDep, orb: formattedOrb, draftId };
  }

  async function approvePaperDeployment(id: number, valuesHash: string) {
    const d = requireDb();
    if (!valuesHash || typeof valuesHash !== "string") {
      throw new Refusal(400, "valuesHash is required to approve a deployment");
    }
    approveDeployment(d, id, valuesHash);
    await runComposerTick();
    const rt = composer?.statusOf(id);
    if (rt?.runtime === "failed") {
      try {
        pauseDeployment(d, id);
      } catch {}
      const failedDep = formatDeployment(d, id);
      emitDeploymentSse(d, id, failedDep);
      throw new Refusal(503, `Composer worker failed to start: ${rt.error ?? "unknown error"}`);
    }
    const dep = formatDeployment(d, id);
    emitDeploymentSse(d, id, dep);
    return { deployment: dep };
  }

  async function pausePaperDeployment(id: number) {
    const d = requireDb();
    pauseDeployment(d, id);
    await runComposerTick();
    const dep = formatDeployment(d, id);
    emitDeploymentSse(d, id, dep);
    return { deployment: dep };
  }

  async function resumePaperDeployment(id: number) {
    const d = requireDb();
    resumeDeployment(d, id);
    await runComposerTick();
    const rt = composer?.statusOf(id);
    if (rt?.runtime === "failed") {
      try {
        pauseDeployment(d, id);
      } catch {}
      const failedDep = formatDeployment(d, id);
      emitDeploymentSse(d, id, failedDep);
      throw new Refusal(503, `Composer worker failed to resume: ${rt.error ?? "unknown error"}`);
    }
    const dep = formatDeployment(d, id);
    emitDeploymentSse(d, id, dep);
    return { deployment: dep };
  }

  async function undeployPaperDeployment(id: number, close = false) {
    const d = requireDb();
    undeployDeployment(d, id, close);
    await runComposerTick();
    const dep = formatDeployment(d, id);
    emitDeploymentSse(d, id, dep);
    return { deployment: dep };
  }

  async function createFreshPaperOrb(input: { name?: string; thread?: string; startingUsdc?: number; fresh?: boolean }) {
    const d = requireDb();
    const sb = requireSandboxes();
    if (!sandboxPort) throw new Refusal(503, "Agentix sandbox port is not ready");
    const startingNum = Math.max(100, Number(input.startingUsdc ?? config.defaultStartingUsdc));
    const desiredThread = input.thread?.trim() || "coingecko";
    const usdcAsset = desiredThread === "paper-net" ? "paper:usdc" : "spl:usdc";
    const starting: MoneyWire[] = [{ asset: usdcAsset, amount: String(scaled(decimalText(startingNum), 6)), decimals: 6 }];

    let newOrb: Orb;
    const current = listOrbs(d, sectorId).find((o) => o.id === defaultOrbId && o.state !== "archived");
    if (!input.fresh && current && current.threads[0]?.name === desiredThread) {
      try {
        const res = resetOrb(d, current.id, {
          name: input.name?.trim() || current.name,
          starting,
        });
        await sb.stopFor(current.id).catch(() => {});
        newOrb = res.fresh;
      } catch {
        const { orb } = createOrb(d, {
          command_id: `orb:${randomUUID()}`,
          sector_id: sectorId,
          name: input.name?.trim() || `Paper Orb #${listOrbs(d, sectorId).length + 1}`,
          network: desiredThread,
          starting,
        });
        newOrb = orb;
      }
    } else {
      const { orb } = createOrb(d, {
        command_id: `orb:${randomUUID()}`,
        sector_id: sectorId,
        name: input.name?.trim() || `Paper Orb #${listOrbs(d, sectorId).length + 1}`,
        network: desiredThread,
        starting,
      });
      newOrb = orb;
    }

    await connectOrb(d, newOrb.id, sandboxPort);
    await refreshOrbStatement(newOrb.id);
    if (!input.fresh || !current) {
      defaultOrbId = newOrb.id;
    }
    const formatted = formatOrb(d, getOrb(d, newOrb.id));
    emitOrbSse(d, getOrb(d, newOrb.id));
    return { orb: formatted };
  }

  function latestMissionJournalEntry(d: Database, missionId: number) {
    const raw = d
      .query<
        {
          id: number;
          sector_id: number;
          mission_id: number | null;
          deployment_id: number | null;
          seq: number;
          type: string;
          at: number;
          visible_at: number;
          by_kind: string;
          by_id: string | null;
          cause: string | null;
          content: string;
        },
        [number, number]
      >(
        "SELECT * FROM journal WHERE sector_id = ? AND mission_id = ? AND type != 'agent.read' ORDER BY seq DESC LIMIT 1",
      )
      .get(sectorId, missionId);
    if (!raw) return undefined;
    return formatJournalEntry({
      id: raw.id,
      sector_id: raw.sector_id,
      mission_id: raw.mission_id,
      deployment_id: raw.deployment_id,
      seq: raw.seq,
      type: raw.type,
      at: raw.at,
      visible_at: raw.visible_at,
      by: { kind: raw.by_kind as "user", ...(raw.by_id ? { id: raw.by_id } : {}) },
      cause: raw.cause,
      content: JSON.parse(raw.content),
    });
  }

  async function executePaperOrder(
    orbId: number,
    input: {
      assets: [string, string];
      side: "buy" | "sell";
      quoteUsd?: number;
      qty?: number;
      stopLossPct?: number;
      missionId?: number;
      commandId?: string;
    },
  ) {
    const d = requireDb();
    const sb = requireSandboxes();
    const tr = requireTrading();
    if (input.side !== "buy" && input.side !== "sell") {
      throw new Refusal(400, "side must be 'buy' or 'sell'");
    }
    if (!Array.isArray(input.assets) || input.assets.length !== 2 || !input.assets[0] || !input.assets[1]) {
      throw new Refusal(400, "assets must be a [base, quote] pair");
    }
    if (input.stopLossPct !== undefined) {
      if (!Number.isFinite(input.stopLossPct) || input.stopLossPct <= 0 || input.stopLossPct >= 95) {
        throw new Refusal(400, "stopLossPct must be between 0 and 95");
      }
    }
    if (input.missionId !== undefined && (!Number.isInteger(input.missionId) || input.missionId <= 0)) {
      throw new Refusal(400, "missionId must be a positive integer");
    }

    const orb = getOrb(d, orbId);
    if (orb.sector_id !== sectorId) throw new Refusal(404, `no orb ${orb.id} in this sector`);
    if (orb.state !== "connected") throw new Refusal(409, `orb ${orb.id} is ${orb.state}`);
    const threadName = orb.threads[0]?.name ?? orb.network;

    const instRow = d.query<{ id: number; release_hash: string }, [number]>("SELECT id, release_hash FROM instances WHERE id = ?").get(orb.instance_id!);
    if (!instRow) throw new Refusal(400, `orb ${orb.id} has no attached thread instance`);
    const scope = {
      kind: "instance" as const,
      instance_id: instRow.id,
      release_hash: instRow.release_hash,
      thread: threadName,
      orb_id: orb.id,
      sector_id: sectorId,
    };

    let inst = (await sb.instrument(scope, input.assets, { timeoutMs: 15_000 })) as Instrument | null;
    if (!inst && threadName === "coingecko") {
      try {
        await resolvePoolViaWorkerd(assetSymbol(input.assets[0]), 30);
        inst = (await sb.instrument(scope, input.assets, { timeoutMs: 15_000 })) as Instrument | null;
      } catch {}
    }
    if (!inst) throw new Refusal(400, `instrument ${input.assets.join("/")} is not available on ${threadName}`);

    if (input.side === "buy") {
      const spendUsd = Math.max(5, Number(input.quoteUsd ?? 250));
      const cmdId = input.commandId?.trim() ? `manual:${input.commandId.trim()}` : `manual:${randomUUID()}`;
      const trade = {
        spot: {
          assets: input.assets,
          side: "buy" as const,
          type: "market" as const,
          quote_qty: {
            asset: inst.quote,
            amount: String(scaled(decimalText(spendUsd), inst.quote_decimals)),
            decimals: inst.quote_decimals,
          },
        },
      };
      const started = await tr.startMission({
        command_id: cmdId,
        orb_id: orb.id,
        trade,
        started_by: "user",
      });

      const entryAction = actionsOf(d, started.mission.id).find((a) => isEntry(a));
      const fill = entryAction ? fillsOf(d, entryAction.id).at(-1) : undefined;
      if (entryAction?.state === "failed" && !fill) {
        throw new Refusal(409, entryAction.reason ?? "order rejected by paper venue");
      }

      let protection: string | undefined;
      let stopTriggerPrice: string | undefined;
      if (input.stopLossPct !== undefined && started.mission.state === "live" && fill?.price) {
        const existingStop = activeStop(d, started.mission, inst.qty_asset, orb.id);
        if (!existingStop) {
          const triggerNum = Number(fill.price) * (1 - input.stopLossPct / 100);
          const triggerPrice = decimalText(Number(triggerNum.toPrecision(10)));
          try {
            await tr.armStop(started.mission.id, triggerPrice, { kind: "user" }, {
              coin: input.assets,
              orbId: orb.id,
              instrument: inst,
              qty: "held",
              ...(input.commandId?.trim() ? { ask: { id: `manual-stop:${input.commandId.trim()}`, to: "manual" } } : {}),
            });
          } catch (err) {
            log("manual-stop-arm-failed", {
              missionId: started.mission.id,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
        const stop = activeStop(d, getMission(d, started.mission.id)!, inst.qty_asset, orb.id);
        if (stop) {
          stopTriggerPrice = stopTriggerOf(tradeOf(stop).ticket);
          protection = stopTriggerPrice ? `Venue stop @ $${stopTriggerPrice}` : "venue_stop";
        } else {
          protection = "unprotected";
        }
      }

      await refreshOrbStatement(orb.id);
      const updatedMission = getMission(d, started.mission.id)!;
      return {
        action: {
          id: entryAction?.id,
          missionId: started.mission.id,
          state: updatedMission.state,
          side: "buy",
          quoteUsd: spendUsd,
          ...(protection ? { protection } : {}),
          ...(stopTriggerPrice ? { stopTriggerPrice } : {}),
        },
        ...(fill ? { fill: { price: fill.price, qty: fill.qty, fee: fill.fee } } : {}),
        orb: formatOrb(d, getOrb(d, orb.id)),
        journalEntry: latestMissionJournalEntry(d, started.mission.id),
      };
    }

    // Manual sell: strictly match orbId + assets (and optional explicit missionId) with open position
    const samePair = (a: readonly unknown[], b: readonly unknown[]) =>
      a.length === b.length && a.every((v, i) => String(v).toLowerCase() === String(b[i]).toLowerCase());

    const candidates: number[] = [];
    if (input.missionId !== undefined) {
      const m = getMission(d, input.missionId);
      if (!m || m.sector_id !== sectorId || m.state !== "live") {
        throw new Refusal(409, `Mission #${input.missionId} is not an active live mission on this sector`);
      }
      candidates.push(m.id);
    } else {
      const openMissions = d
        .query<{ id: number }, [number]>("SELECT id FROM missions WHERE sector_id = ? AND state = 'live' ORDER BY id DESC")
        .all(sectorId);
      for (const m of openMissions) candidates.push(m.id);
    }

    const targetMissionId = candidates.find(
      (mId) =>
        tradesOf(d, mId).some((a) => a.orb_id === orb.id && samePair(tradeOf(a).ticket.assets, input.assets)) &&
        positionOf(d, mId, inst.qty_asset, orb.id) > 0n,
    );
    if (targetMissionId === undefined) {
      throw new Refusal(409, `No open ${assetSymbol(input.assets[0])} position to sell on orb ${orb.id}`);
    }

    const qtyUnits =
      input.qty !== undefined && Number.isFinite(input.qty) && input.qty > 0
        ? String(scaled(decimalText(input.qty), inst.qty_decimals))
        : undefined;
    const closed = await tr.close(targetMissionId, qtyUnits, { kind: "user" }, {
      exit: { type: "market" },
      coin: input.assets,
      orbId: orb.id,
      instrument: inst,
      ...(input.commandId?.trim() ? { ask: { id: `manual-sell:${input.commandId.trim()}`, to: "manual" } } : {}),
    });

    const closeAction = [...actionsOf(d, targetMissionId)].reverse().find((a) => !isEntry(a) && a.kind === "trade");
    const closeFill = closeAction ? fillsOf(d, closeAction.id).at(-1) : undefined;
    await refreshOrbStatement(orb.id);
    return {
      action: {
        id: closeAction?.id,
        missionId: targetMissionId,
        state: closed.state,
        side: "sell",
      },
      ...(closeFill ? { fill: { price: closeFill.price, qty: closeFill.qty, fee: closeFill.fee, pnl: closeFill.pnl } } : {}),
      orb: formatOrb(d, getOrb(d, orb.id)),
      journalEntry: latestMissionJournalEntry(d, targetMissionId),
    };
  }

  async function raiseKillSwitch(input: { level: "reduce" | "flatten"; reason: string; scope?: "sector" | "orb"; orbId?: string }) {
    const d = requireDb();
    const tr = requireTrading();
    if (input.level !== "reduce" && input.level !== "flatten") {
      throw new Refusal(400, "level must be 'reduce' or 'flatten'");
    }
    let scope: { kind: "orb"; id: number } | { kind: "sector"; id: number };
    if (input.scope === "orb") {
      const oid = Number(input.orbId);
      if (!Number.isInteger(oid) || oid <= 0) {
        throw new Refusal(400, "orbId is required for an orb-scoped kill switch");
      }
      scope = { kind: "orb", id: oid };
    } else {
      scope = { kind: "sector", id: sectorId };
    }

    const k = await tr.kill(sectorId, scope, input.level, input.reason || `User raised ${input.level} kill switch`);
    if (input.level === "flatten") {
      const targetOrbs =
        scope.kind === "orb"
          ? [scope.id]
          : listOrbs(d, sectorId)
              .filter((o) => o.state === "connected")
              .map((o) => o.id);
      await Promise.allSettled(targetOrbs.map((id) => refreshOrbStatement(id)));
    }
    const formatted = {
      id: k.id,
      level: k.level,
      reason: k.why || k.reason,
      scope: k.scope.kind === "orb" ? ("orb" as const) : ("sector" as const),
      ...(k.scope.kind === "orb" ? { orbId: String(k.scope.id) } : {}),
      active: true,
      createdAt: Date.now(),
    };
    return { kill: formatted };
  }

  /**
   * A newer release of an installed thread that asks for more than the installed one (more sites, rooms,
   * permissions…) waits for a person. What it newly asks for, in the manifest's own words.
   */
  function waitingUpdate(d: Database, r: { name: string; version: string; manifest: unknown }) {
    const next = listReleases(d)
      .filter((x) => x.name === r.name && x.state === "scanned" && Bun.semver.order(x.version, r.version) > 0)
      .sort((a, b) => Bun.semver.order(b.version, a.version))[0];
    if (!next) return undefined;
    type M = { hosts?: string[]; permissions?: string[]; listens?: { room: string }[]; ui?: Record<string, unknown> };
    const [a, b] = [next.manifest as M, r.manifest as M];
    const more = (x: string[] = [], y: string[] = []) => x.filter((v) => !y.includes(v));
    return {
      hash: next.hash,
      version: next.version,
      hosts: more(a.hosts, b.hosts),
      permissions: more(a.permissions, b.permissions),
      rooms: more(a.listens?.map((l) => l.room), b.listens?.map((l) => l.room)),
      panels: more(Object.keys(a.ui ?? {}), Object.keys(b.ui ?? {})),
    };
  }

  /** You install a waiting release; orbs on that thread move to it. */
  function trustThreadRelease(hash: string) {
    const r = trustRelease(requireDb(), hash);
    return { name: r.name, version: r.version };
  }

  /**
   * The rooms a thread publishes, as a strategy names them: relative to its handle (no thread name), with
   * `{interval}` spelled out for each interval the thread's market data offers (uses-inputs-rooms.mdx).
   */
  function relativeRooms(m: { name: string; capabilities?: { market_data?: { intervals?: string[] } } }): string[] {
    const intervals = m.capabilities?.market_data?.intervals ?? [];
    const out: string[] = [];
    for (const [pattern] of releasedRooms(m as never)) {
      const parts = pattern.split(".");
      const rel = parts[1] === m.name ? [parts[0], ...parts.slice(2)].join(".") : pattern;
      if (rel.includes("{interval}")) for (const i of intervals) out.push(rel.replace("{interval}", i));
      else out.push(rel);
    }
    return out;
  }

  /**
   * One of a thread's own tools, called for its panel (docs/reference/threads/panels.mdx "Asks", rule 11): only a
   * name in `manifest.tools` (404 otherwise, so `trade`, `transfer`, `cancel` can't be reached this way). With an orb,
   * it runs on that orb's instance of the thread; without one, on the thread's public instance. The answer is
   * `{ output }`; a thread's error comes back as a refusal carrying it.
   */
  async function threadTool(name: string, tool: string, input: unknown, orbId?: number) {
    const d = requireDb();
    const sb = requireSandboxes();
    const r = sandboxInstalledRelease(d, name);
    if (!r) throw new Refusal(404, `no installed thread named ${name}`);
    if (!Object.keys(r.manifest.tools ?? {}).includes(tool)) throw new Refusal(404, `${name} has no tool named ${tool}`);
    let scope: Scope = publicScopeFor(d, name);
    if (orbId !== undefined) {
      const orb = getOrb(d, orbId);
      if (orb.state !== "connected" || !orb.instance_id) throw new Refusal(409, `orb ${orb.id} is ${orb.state}`);
      const inst = d.query<{ id: number; release_hash: string; thread: string }, [number]>("SELECT id, release_hash, thread FROM instances WHERE id = ?").get(orb.instance_id);
      if (!inst || inst.thread !== name) throw new Refusal(409, `orb ${orb.id} doesn't run ${name}`);
      scope = { kind: "instance", instance_id: inst.id, release_hash: inst.release_hash, thread: inst.thread, orb_id: orb.id, sector_id: sectorId };
    }
    try {
      return { output: await sb.call(scope, tool, input ?? {}, 30_000) };
    } catch (err) {
      throw new Refusal(502, `${name}.${tool} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A thread's own panel for one slot (main, orb, card, connect): checked HTML as a sandboxed srcdoc. */
  function threadPanel(name: string, slot: string) {
    const d = requireDb();
    const r = sandboxInstalledRelease(d, name);
    if (!r) throw new Refusal(404, `no installed thread named ${name}`);
    const { manifest, files } = loadRelease(config.dataDir, r.hash);
    return serveReleasePanel(manifest as never, files, r.hash, slot);
  }

  /** The sector's missions with what each made or lost in USD (the engine values every closed result). */
  async function valuedMissions() {
    return missionsOfSector(requireDb(), sectorId, valuationRef);
  }

  /** One orb's missions, newest first, each with what it made or lost (the orb page's performance). */
  async function boardResults() {
    const d = requireDb();
    const scope = String(sectorId);
    const byMission = new Map(d.query<{ id: number; deployment_id: number }, [number]>(
      "SELECT id, deployment_id FROM missions WHERE sector_id = ? AND deployment_id IS NOT NULL"
    ).all(sectorId).map(m => [m.id, m.deployment_id]));
    const rows = await valuedMissions();
    assertSector(scope);
    return { sectorId: scope, missions: rows.filter(m => byMission.has(m.id)).map(m => ({
      id: String(m.id), deploymentId: String(byMission.get(m.id)), state: m.state,
      realizedUsd: m.realized_usd ? moneyToNumber(m.realized_usd) : undefined,
      unrealizedUsd: m.unrealized_usd ? moneyToNumber(m.unrealized_usd) : undefined,
      hasFills: m.has_fills,
    })) };
  }

  async function orbMissions(orbId: number) {
    const orb = getOrb(requireDb(), orbId);
    if (orb.sector_id !== sectorId) throw new Refusal(404, `no orb ${orbId} in this sector`);
    return { missions: (await valuedMissions()).filter((m) => m.orb_ids.includes(orbId)) };
  }

  /**
   * Every run of one saved strategy (each deployment of any of its versions), newest first, with its missions and
   * what each made or lost; for the composer's Runs tab.
   */
  async function strategyRuns(strategyId: number) {
    const d = requireDb();
    const deps = listDeployments(d, { sectorId })
      .filter((dep) => templateOfVersion(d, dep.version_id) === strategyId)
      .sort((a, b) => b.id - a.id);
    if (!deps.length) return { runs: [] };
    const versionRows = d
      .query<{ id: number }, [number]>("SELECT id FROM template_versions WHERE template_id = ? ORDER BY id ASC")
      .all(strategyId);
    const versionNoOf = new Map(versionRows.map((r, i) => [r.id, i + 1] as const));
    const latestVersionNumber = versionRows.length || undefined;
    const ofDep = new Map(
      d
        .query<{ id: number; deployment_id: number | null }, [number]>("SELECT id, deployment_id FROM missions WHERE sector_id = ?")
        .all(sectorId)
        .map((r) => [r.id, r.deployment_id] as const),
    );
    const missions = await valuedMissions();
    return {
      runs: deps.map((dep) => {
        const f = formatDeployment(d, dep.id);
        const versionNumber = dep.version_id !== null ? versionNoOf.get(dep.version_id) : undefined;
        return {
          deployment: {
            id: f.id,
            status: f.status,
            createdAt: f.createdAt,
            versionId: f.versionId,
            ...(versionNumber !== undefined ? { versionNumber } : {}),
            ...(latestVersionNumber !== undefined ? { latestVersionNumber } : {}),
            ...(f.lastEvalAt !== undefined ? { lastEvalAt: f.lastEvalAt } : {}),
            fillsCount: f.fillsCount,
            orbId: f.orbId,
          },
          missions: missions
            .filter((m) => ofDep.get(m.id) === dep.id)
            .map((m) => ({ id: m.id, state: m.state, created_at: m.created_at, hasFills: m.has_fills, realized_usd: m.realized_usd, unrealized_usd: m.unrealized_usd, by: m.by })),
        };
      }),
    };
  }

  /** Replaces the sector's policy; the door reads it on the next order (docs/reference/laws/policy.mdx). */
  function setSectorLimits(policy: unknown) {
    const parsed = SectorPolicy.safeParse(policy);
    if (!parsed.success) throw new Refusal(400, `those limits can't be read: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
    setSectorPolicy(requireDb(), sectorId, parsed.data);
    return { policy: parsed.data };
  }

  /** Replaces one orb's policy, on top of the sector's. */
  function setOrbLimits(orbId: number, policy: unknown) {
    const d = requireDb();
    const orb = getOrb(d, orbId);
    if (orb.sector_id !== sectorId) throw new Refusal(404, `no orb ${orbId} in this sector`);
    const parsed = OrbPolicy.safeParse(policy);
    if (!parsed.success) throw new Refusal(400, `those limits can't be read: ${parsed.error.issues[0]?.message ?? "bad shape"}`);
    setOrbPolicy(d, orb, parsed.data);
    return { orb: formatOrb(d, getOrb(d, orbId)) };
  }

  /** Renames one orb in the active sector. */
  function renameOrb(orbId: number, name: unknown) {
    const d = requireDb();
    const orb = getOrb(d, orbId);
    if (orb.sector_id !== sectorId) throw new Refusal(404, `no orb ${orbId} in this sector`);
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || trimmed.length > 64) throw new Refusal(400, "Enter an orb name of 1 to 64 characters.");
    const updated = updateOrb(d, orbId, { name: trimmed });
    return { orb: formatOrb(d, updated) };
  }

  function liftKillSwitch(id: string) {
    const tr = requireTrading();
    tr.lift(sectorId, id);
    return { lifted: true };
  }

  function assertSector(expected: string) {
    if (String(sectorId) !== expected) throw new Refusal(409, "The sector changed. Reopen the page and try again.");
  }

  async function missionDetail(missionId: number) {
    const d = requireDb();
    const m = getMission(d, missionId);
    if (!m || m.sector_id !== sectorId) throw new Refusal(404, "Mission not found in this sector.");
    const scope = String(m.sector_id);
    const row = d.query<{ created_at: number }, [number]>("SELECT created_at FROM missions WHERE id = ?").get(m.id)!;
    const dep = m.deployment_id === null ? undefined : formatDeployment(d, m.deployment_id);
    const entry = tradesOf(d, m.id)[0];
    const assets = entry ? tradeOf(entry).ticket.assets.map(String) : undefined;
    const heartbeat = missionHeartbeat(d, { ...m, assets });
    const orbId = entry?.orb_id ?? (dep ? Number(dep.orbId) : undefined);
    const orb = orbId ? getOrb(d, orbId) : undefined;
    if (orb && orb.sector_id !== m.sector_id) throw new Refusal(404, "Mission account not found.");
    const base = assets?.[0];
    const fill = entry && fillsOf(d, entry.id)[0];
    const stop = m.state !== "closed" && base ? activeStop(d, m, base, orbId) : undefined;
    const stopTrigger = stop && stopTriggerOf(tradeOf(stop).ticket);
    const figures = await missionFigures(d, m, valuationRef);
    assertSector(scope);
    const entries = queryJournal(d, { sector_id: m.sector_id, mission_id: m.id, limit: 200 }).entries.reverse();
    const closed = m.state === "closed" ? d.query<{ at: number; by: string }, [number]>(
      "SELECT at, json_extract(content, '$.by') AS 'by' FROM journal WHERE mission_id = ? AND type = 'mission.closed' LIMIT 1"
    ).get(m.id) : undefined;
    const mark = orb && base && !closed ? formatOrb(d, orb).statement.positions.find(p => p.assets[0] === base)?.markPrice : undefined;
    const lastExit = closed ? entries.findLast(e => e.type === "fill")?.content as { price?: string } | undefined : undefined;
    const entryFills = entry ? fillsOf(d, entry.id) : [];
    const qty = fill && base ? (closed
      ? entryFills.reduce((sum, f) => sum + moneyToNumber(f.qty), 0)
      : moneyToNumber({amount: String(positionOf(d, m.id, base, orbId)), decimals: fill.qty.decimals})) : undefined;
    return {
      id: m.id, state: m.state, sectorId: scope, createdAt: row.created_at,
      deploymentId: m.deployment_id ?? undefined, strategyId: dep?.strategyId, deploymentStatus: dep?.status,
      strategyName: dep?.strategy?.tree.title ?? heartbeat.strategy_name ?? dep?.strategyName,
      orbName: orb?.name, pair: heartbeat.pair ?? undefined, interval: heartbeat.interval ?? undefined,
      closedAt: closed?.at, closedBy: closed?.by,
      lastCheckedAt: closed ? undefined : heartbeat.last_checked_at ?? undefined,
      nextCheckAt: dep?.status === "live" ? heartbeat.next_check_at ?? undefined : undefined,
      waitingOn: heartbeat.waiting_on ?? undefined, steps: heartbeat.steps, hasFills: Boolean(fill),
      realizedUsd: figures.realized_usd ? moneyToNumber(figures.realized_usd) : undefined,
      unrealizedUsd: figures.unrealized_usd ? moneyToNumber(figures.unrealized_usd) : undefined,
      feesUsd: figures.fees_usd ? moneyToNumber(figures.fees_usd) : undefined,
      entryPrice: figures.avg_entry ? Number(figures.avg_entry) : undefined,
      markPrice: lastExit?.price ? Number(lastExit.price) : mark, qty, stopPrice: stopTrigger ? Number(stopTrigger) : undefined,
      entries: entries.map(formatJournalEntry), assistantConfigured: Boolean(harnessModelConfig),
    };
  }

  async function chatMission(missionId: number, text: string, requestId?: string) {
    return requireAgentHarness().chatMission(missionId, sectorId, text, requestId);
  }

  function getAgentConversation(roleRaw: string, targetId: string) {
    const role: AgentRole = assertAgentRole(roleRaw);
    return requireAgentHarness().getConversation(role, targetId, sectorId);
  }

  function submitAgentConversation(
    roleRaw: string,
    targetId: string,
    input: {
      requestId?: string;
      mode?: SubmissionMode;
      text?: string;
      metadata?: Record<string, unknown>;
      onAbort?: "withdraw" | "keep";
      runKind?: RunKind;
    },
  ) {
    const role: AgentRole = assertAgentRole(roleRaw);
    return requireAgentHarness().submit(role, targetId, sectorId, input);
  }

  async function abortAgentConversation(roleRaw: string, targetId: string, runId?: string) {
    const role: AgentRole = assertAgentRole(roleRaw);
    return requireAgentHarness().abort(role, targetId, sectorId, runId);
  }

  async function waitForAgentIdle(conversationId: string) {
    return requireAgentHarness().waitForIdle(conversationId);
  }

  function readRecentJournal(limit = 60, beforeSeq?: number) {
    const d = requireDb();
    const page = Math.max(1, Math.min(200, Math.floor(limit)));
    const raw = readJournalDesc(d, sectorId, { beforeSeq, limit: page + 1, excludeAgentRead: true });
    const hasMore = raw.length > page;
    const entries = (hasMore ? raw.slice(0, page) : raw).map(formatJournalEntry);
    const nextBefore = hasMore ? entries[entries.length - 1]?.seq : undefined;
    const missions = d
      .query<{ id: number; state: string; deployment_id: number | null; created_at: number }, [number]>(
        "SELECT id, state, deployment_id, created_at FROM missions WHERE sector_id = ? ORDER BY id DESC LIMIT 30",
      )
      .all(sectorId);
    return { sectorId: String(sectorId), entries, missions, hasMore, ...(nextBefore !== undefined ? { nextBefore } : {}) };
  }

  function resolveBuildId(): string {
    const envBuildId = process.env.AGENTIX_BUILD_ID?.trim();
    if (envBuildId) return envBuildId;
    const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), "../..", "build-info.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { buildId?: unknown };
        if (typeof parsed.buildId === "string" && parsed.buildId.trim()) {
          return parsed.buildId.trim();
        }
      } catch {
        // Ignore malformed build-info.json and fall back to "dev".
      }
    }
    return "dev";
  }

  const buildId = resolveBuildId();

  function lifecycleReadiness() {
    const d = db;
    const inFlightReplays = replayRunning + replayWaiting.length;
    if (!d || state !== "open") {
      return {
        version: 1 as const,
        state,
        buildId,
        safeToPause: false,
        activeDeployments: 0,
        openMissions: 0,
        unresolvedActions: 0,
        activeJobs: inFlightReplays,
        activeAgentRuns: 0,
      };
    }

    const activeDeployments =
      (
        d
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM deployments WHERE state IN ('fitting', 'deployed', 'paused', 'winding_down')`,
          )
          .get() ?? { n: 0 }
      ).n;

    const openMissions =
      (
        d
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM missions WHERE state IN ('exploring', 'live', 'closing')`,
          )
          .get() ?? { n: 0 }
      ).n;

    const unresolvedActions =
      (
        d
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM actions WHERE state IN ('requested', 'sent', 'unknown', 'resting')`,
          )
          .get() ?? { n: 0 }
      ).n;

    const activeTests =
      (
        d
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM tests WHERE state IN ('queued', 'running')`,
          )
          .get() ?? { n: 0 }
      ).n;

    const activeAgentRuns = agentHarness ? agentHarness.activeAgentRunCount() : 0;
    const activeJobs = activeTests + inFlightReplays;
    const safeToPause =
      activeDeployments === 0 &&
      openMissions === 0 &&
      unresolvedActions === 0 &&
      activeJobs === 0 &&
      activeAgentRuns === 0;

    return {
      version: 1 as const,
      state,
      buildId,
      safeToPause,
      activeDeployments,
      openMissions,
      unresolvedActions,
      activeJobs,
      activeAgentRuns,
    };
  }

  return {
    start,
    stop,
    token: () => token,
    status: () => ({ state, sectorId, defaultOrbId, buildId }),
    lifecycleReadiness,
    bootstrap,
    listHostSectors,
    createPaperSector,
    selectSector,
    listStarterTemplates,
    listSavedStrategies,
    getSavedStrategy,
    saveStrategyRevision,
    deleteSavedStrategy,
    patchStudioStrategy,
    checkStudioStrategy,
    getStudioDraftState,
    commitStudioDraft,
    undoStudioDraft,
    getAgentPreferences,
    putAgentPreferences,
    getAgentConversation,
    submitAgentConversation,
    abortAgentConversation,
    waitForAgentIdle,
    runStudioBacktest,
    runStudioSweep,
    savedStudioReplay,
    explainStudioTrade,
    deployStrategyToPaperOrb,
    approvePaperDeployment,
    pausePaperDeployment,
    resumePaperDeployment,
    undeployPaperDeployment,
    createFreshPaperOrb,
    executePaperOrder,
    raiseKillSwitch,
    liftKillSwitch,
    setSectorLimits,
    setOrbLimits,
    renameOrb,
    orbMissions,
    strategyRuns,
    chatMission,
    boardResults,
    missionDetail,
    threadPanel,
    threadTool,
    trustThreadRelease,
    readRecentJournal,
    refreshOrbStatement,
    runComposerTick,
    subscribeSse(fn: (e: SseEvent) => void) {
      sseListeners.add(fn);
      return () => {
        sseListeners.delete(fn);
      };
    },
  };
}

export type AgentixHost = ReturnType<typeof createHost>;
