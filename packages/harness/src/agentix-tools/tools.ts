import { z } from "zod";
import type { ToolDef, ToolExecuteContext, ToolResult } from "../durable/types";
import { getComposerReference, type ComposerRefTopic } from "./composer-ref";
import { createIndicatorIndex, type IndicatorIndex } from "./indicators";
import type { AgentixDomainPorts, DraftValidationResult, ThreadManifest } from "./ports";
import {
  assertSafeRegistryToolName,
  filterAllowedThreadTools,
  inspectStrategyForDeniedTools,
} from "./security";

export interface AgentixToolsOptions {
  /** Optional preloaded indicators manifest to index once immediately. */
  indicatorManifest?: ThreadManifest;
}

function formatValidationSummary(validation: DraftValidationResult): string {
  const lines: string[] = [
    `Validation: ${validation.ok ? "PASSED" : "FAILED"} (${validation.errors.length} error(s), ${validation.warnings.length} warning(s))`,
  ];
  if (validation.protection) {
    lines.push(`Protection: ${validation.protection}`);
  }
  for (const err of validation.errors.slice(0, 15)) {
    const loc = err.blockId ? `[${err.blockId}]` : err.pointer ? `[${err.pointer}]` : "";
    const code = err.code ? ` (${err.code})` : "";
    lines.push(`- ERROR${loc}${code}: ${err.message}`);
  }
  for (const warn of validation.warnings.slice(0, 10)) {
    const loc = warn.blockId ? `[${warn.blockId}]` : warn.pointer ? `[${warn.pointer}]` : "";
    lines.push(`- WARN${loc}: ${warn.message}`);
  }
  return lines.join("\n");
}

function validateInputValueAgainstSchema(
  key: string,
  value: unknown,
  schema: Record<string, unknown> | undefined,
): string | null {
  if (!schema) return null;
  const type = typeof schema.type === "string" ? schema.type : undefined;

  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `Input "${key}" must be a finite ${type} (got ${typeof value}).`;
    }
    if (type === "integer" && !Number.isInteger(value)) {
      return `Input "${key}" must be an integer (got ${value}).`;
    }
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return `Input "${key}" = ${value} is below minimum ${schema.minimum}.`;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return `Input "${key}" = ${value} exceeds maximum ${schema.maximum}.`;
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      return `Input "${key}" = ${value} must be strictly greater than ${schema.exclusiveMinimum}.`;
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      return `Input "${key}" = ${value} must be strictly less than ${schema.exclusiveMaximum}.`;
    }
  } else if (type === "boolean") {
    if (typeof value !== "boolean") {
      return `Input "${key}" must be a boolean.`;
    }
  } else if (type === "string") {
    if (typeof value !== "string") {
      return `Input "${key}" must be a string.`;
    }
  } else if (type === "assets") {
    if (!Array.isArray(value) || value.length < 2 || !value.every((v) => typeof v === "string")) {
      return `Input "${key}" must be an array of at least 2 asset strings.`;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `Input "${key}" = ${JSON.stringify(value)} is not in allowed enum ${JSON.stringify(schema.enum)}.`;
  }

  return null;
}

/**
 * Create the complete, pure, role-scoped Agentix domain toolset.
 * Never registers deploy, policy, kill_switch, secrets, bash, or filesystem tools.
 */
export function createAgentixTools(
  ports: AgentixDomainPorts,
  options?: AgentixToolsOptions,
): ToolDef<any, any, any>[] {
  // Cached indicator index built at most once per registry instance.
  let cachedIndex: IndicatorIndex | null = options?.indicatorManifest
    ? createIndicatorIndex(options.indicatorManifest)
    : null;

  async function resolveIndicatorIndex(ctx: ToolExecuteContext): Promise<IndicatorIndex | null> {
    if (cachedIndex) return cachedIndex;
    let manifest: ThreadManifest | null = null;
    if (ports.getIndicatorManifest) {
      manifest = await ports.getIndicatorManifest();
    }
    if (!manifest) {
      const manifests = await ports.listThreadManifests(ctx.scope);
      manifest = manifests.find((m) => m.name.toLowerCase() === "indicators") ?? null;
    }
    if (!manifest) return null;
    cachedIndex = createIndicatorIndex(manifest);
    return cachedIndex;
  }

  const inspectWorkspaceTool: ToolDef<Record<string, never>, unknown, unknown> = {
    name: "inspect_workspace",
    version: 1,
    description:
      "Inspect the current sector's connected orbs, active deployments, and installed trusted threads.",
    inputSchema: z.object({}),
    replay: "safe",
    roles: ["studio", "mission", "sector"],
    async execute(_args, ctx) {
      const snap = await ports.inspectWorkspace(ctx.scope);
      const orbLines =
        snap.orbs.length > 0
          ? snap.orbs.map(
              (o) =>
                `- ${o.id} (${o.thread}${o.simulated ? ", simulated" : ""}): ${o.connected ? "connected" : "disconnected"}${o.modes?.length ? ` modes=[${o.modes.join(",")}]` : ""}`,
            )
          : ["- (none)"];
      const depLines =
        snap.deployments.length > 0
          ? snap.deployments.map(
              (d) =>
                `- ${d.name} (${d.id}): ${d.status}${d.orbId ? ` on ${d.orbId}` : ""}${d.activeMissions !== undefined ? `, activeMissions=${d.activeMissions}` : ""}`,
            )
          : ["- (none)"];
      const threadLines =
        snap.threads.length > 0
          ? snap.threads.map(
              (t) => `- ${t.name}@${t.version} (${t.trusted ? "trusted" : "untrusted"})`,
            )
          : ["- (none)"];

      const output = [
        `Sector ${snap.sectorId}${snap.sectorName ? ` (${snap.sectorName})` : ""}`,
        `Orbs:\n${orbLines.join("\n")}`,
        `Deployments:\n${depLines.join("\n")}`,
        `Threads:\n${threadLines.join("\n")}`,
      ].join("\n");

      return {
        output,
        structuredOutput: snap,
        details: {
          sectorId: snap.sectorId,
          orbCount: snap.orbs.length,
          deploymentCount: snap.deployments.length,
          threadCount: snap.threads.length,
        },
      };
    },
  };

  const listThreadCapabilitiesTool: ToolDef<{ threadName?: string }, unknown, unknown> = {
    name: "list_thread_capabilities",
    version: 1,
    description:
      "List installed thread capabilities, supported intervals, order modes, and allowed non-panel tools (stateful panel tools are hidden).",
    inputSchema: z.object({
      threadName: z.string().min(1).optional(),
    }),
    replay: "safe",
    roles: ["studio", "sector"],
    async execute(args, ctx) {
      const manifests = await ports.listThreadManifests(ctx.scope);
      const target = args.threadName?.trim().toLowerCase();
      const selected = target
        ? manifests.filter((m) => m.name.toLowerCase() === target)
        : manifests;

      if (target && selected.length === 0) {
        return {
          output: `Thread "${args.threadName}" is not installed in this sector. Installed: ${manifests.map((m) => m.name).join(", ") || "none"}.`,
          structuredOutput: { threads: [] },
          details: { found: false, threadName: args.threadName },
          isError: true,
        };
      }

      const summaries = selected.map((m) => {
        const { allowed, denied } = filterAllowedThreadTools(m.name, m);
        const allowedToolNames = Object.keys(allowed);
        const isIndicators = m.name.toLowerCase() === "indicators";
        return {
          name: m.name,
          version: m.version,
          displayName: m.display_name ?? m.name,
          description: m.description ?? "",
          categories: m.categories ?? [],
          offline: Boolean(m.offline),
          capabilities: m.capabilities ?? {},
          allowedToolCount: allowedToolNames.length,
          allowedTools: isIndicators ? [] : allowedToolNames,
          hiddenPanelToolCount: denied.length,
          ...(isIndicators
            ? { note: "Use search_indicators and describe_indicator to inspect the 237 indicators." }
            : {}),
        };
      });

      const lines = summaries.map((s) => {
        const parts = [
          `## ${s.name}@${s.version} (${s.displayName})`,
          s.description ? s.description : undefined,
          `Capabilities: ${JSON.stringify(s.capabilities)}`,
          s.note
            ? `Tools: ${s.allowedToolCount} pure indicators (${s.note})`
            : `Allowed tools (${s.allowedToolCount}): ${s.allowedTools.join(", ") || "none"}`,
          s.hiddenPanelToolCount > 0
            ? `Security: ${s.hiddenPanelToolCount} stateful panel tool(s) are denied and hidden from strategy/model access.`
            : undefined,
        ].filter(Boolean);
        return parts.join("\n");
      });

      return {
        output: lines.join("\n\n") || "No threads installed.",
        structuredOutput: { threads: summaries },
        details: { count: summaries.length },
      };
    },
  };

  const searchIndicatorsTool: ToolDef<{ query: string; limit?: number }, unknown, unknown> = {
    name: "search_indicators",
    version: 1,
    description:
      "Search the 237 TA-Lib indicators by keyword, name, or parameter (returns compact bounded matches).",
    inputSchema: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args, ctx) {
      const index = await resolveIndicatorIndex(ctx);
      if (!index) {
        return {
          output: "Indicators thread manifest is not available in this workspace.",
          isError: true,
        };
      }
      const res = index.search(args.query, args.limit ?? 10);
      const lines = [
        `Indicators matching "${res.query}" (${res.returned} of ${res.totalIndexed} indexed):`,
        ...res.hits.map(
          (h) => `- ${h.name} [required: ${h.requiredParams.join(", ") || "none"}]: ${h.description}`,
        ),
      ];
      if (res.hits.length === 0) {
        lines.push("No matches found. Try broader terms like 'rsi', 'ema', 'bollinger', 'atr', 'macd'.");
      }
      return {
        output: lines.join("\n"),
        structuredOutput: res,
        details: { query: res.query, returned: res.returned, totalIndexed: res.totalIndexed },
      };
    },
  };

  const describeIndicatorTool: ToolDef<{ names: string[] }, unknown, unknown> = {
    name: "describe_indicator",
    version: 1,
    description:
      "Get exact input parameter schemas, defaults, min/max bounds, output shape, and lookback notes for 1 to 5 indicators.",
    inputSchema: z.object({
      names: z.array(z.string().min(1)).min(1).max(5),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args, ctx) {
      const index = await resolveIndicatorIndex(ctx);
      if (!index) {
        return {
          output: "Indicators thread manifest is not available in this workspace.",
          isError: true,
        };
      }
      const res = index.describe(args.names);
      const blocks: string[] = [];
      for (const item of res.found) {
        const paramLines = item.params.map((p) => {
          const meta: string[] = [p.type, p.required ? "required" : "optional"];
          if (p.default !== undefined) meta.push(`default=${JSON.stringify(p.default)}`);
          if (p.minimum !== undefined) meta.push(`min=${p.minimum}`);
          if (p.maximum !== undefined) meta.push(`max=${p.maximum}`);
          if (p.exclusiveMinimum !== undefined) meta.push(`gt=${p.exclusiveMinimum}`);
          if (p.exclusiveMaximum !== undefined) meta.push(`lt=${p.exclusiveMaximum}`);
          if (p.enum) meta.push(`enum=${JSON.stringify(p.enum)}`);
          return `  - ${p.name} (${meta.join(", ")})${p.description ? `: ${p.description}` : ""}`;
        });
        blocks.push(
          [
            `### ${item.name} (pure=${item.pure})`,
            item.description,
            `Output: ${item.outputSummary}`,
            `Params:\n${paramLines.join("\n") || "  - (none)"}`,
          ].join("\n"),
        );
      }
      if (res.notFound.length > 0) {
        blocks.push(
          "Not found:\n" +
            res.notFound
              .map(
                (nf) =>
                  `- "${nf.name}" (closest: ${nf.suggestions.join(", ") || "none"})`,
              )
              .join("\n"),
        );
      }
      return {
        output: blocks.join("\n\n"),
        structuredOutput: res,
        details: {
          found: res.found.map((f) => f.name),
          notFound: res.notFound.map((n) => n.name),
        },
      };
    },
  };

  const resolveMarketTool: ToolDef<{ query: string; orb?: string; days?: number }, unknown, unknown> = {
    name: "resolve_market",
    version: 1,
    description:
      "Resolve a token/market symbol or address into canonical pair assets, pool address, DEX, and latest observed price/liquidity.",
    inputSchema: z.object({
      query: z.string().min(1),
      orb: z.string().min(1).optional(),
      days: z.number().int().min(1).max(365).optional(),
    }),
    replay: "safe",
    roles: ["studio", "sector"],
    async execute(args, ctx) {
      const market = await ports.resolveMarket(ctx.scope, args);
      if (!market.ok) {
        return {
          output: `Could not resolve market "${args.query}": ${market.error ?? "not found"}`,
          structuredOutput: market,
          details: { ok: false, query: args.query },
          isError: true,
        };
      }
      const lines = [
        `Market: ${market.display ?? market.symbol ?? args.query}`,
        market.pair ? `Pair assets: ${JSON.stringify(market.pair)}` : undefined,
        market.orb ? `Orb: ${market.orb}` : undefined,
        market.dex ? `DEX: ${market.dex}${market.poolAddress ? ` (pool ${market.poolAddress})` : ""}` : undefined,
        market.priceUsd !== undefined ? `Price USD: ${market.priceUsd}` : undefined,
        market.reserveUsd !== undefined ? `Liquidity USD: ${market.reserveUsd}` : undefined,
        market.volume24hUsd !== undefined ? `24h Volume USD: ${market.volume24hUsd}` : undefined,
        market.source ? `Source: ${market.source}` : undefined,
        market.warnings?.length ? `Warnings: ${market.warnings.join("; ")}` : undefined,
      ].filter(Boolean);
      return {
        output: lines.join("\n"),
        structuredOutput: market,
        details: { ok: true, pair: market.pair, orb: market.orb, priceUsd: market.priceUsd },
      };
    },
  };

  const getComposerReferenceTool: ToolDef<{ topic?: ComposerRefTopic }, unknown, unknown> = {
    name: "get_composer_reference",
    version: 1,
    description:
      "Get the verified agentix: 2 Composer specification (structure, 9 node kinds, CEL syntax, rooms, inputs, protection pattern, examples).",
    inputSchema: z.object({
      topic: z
        .enum(["all", "structure", "nodes", "cel", "rooms", "inputs", "protection", "examples"])
        .optional(),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args) {
      const topic: ComposerRefTopic = args.topic ?? "all";
      const text = getComposerReference(topic);
      return {
        output: text,
        structuredOutput: { topic },
        details: { topic },
      };
    },
  };

  const readDraftTool: ToolDef<Record<string, never>, unknown, unknown> = {
    name: "read_draft",
    version: 1,
    description:
      "Read the current studio strategy draft revision ID, full agentix: 2 JSON, and latest validation status.",
    inputSchema: z.object({}),
    replay: "safe",
    roles: ["studio"],
    async execute(_args, ctx) {
      const draft = await ports.readDraft(ctx.scope, ctx.conversationId);
      if (!draft.strategy) {
        return {
          output: `No strategy draft exists yet (revisionId=${String(draft.revisionId)}).`,
          structuredOutput: draft,
          details: { revisionId: draft.revisionId, hasStrategy: false },
        };
      }
      const json = draft.strategyJson ?? JSON.stringify(draft.strategy, null, 2);
      const parts = [
        `Revision: ${draft.revisionId ?? "(uncommitted)"}`,
        draft.validation ? formatValidationSummary(draft.validation) : undefined,
        `Strategy JSON:\n${json}`,
      ].filter(Boolean);
      return {
        output: parts.join("\n\n"),
        structuredOutput: draft,
        details: { revisionId: draft.revisionId, hasStrategy: true },
      };
    },
  };

  const queryJournalTool: ToolDef<
    { missionId?: string; types?: string[]; afterSeq?: number; limit?: number },
    unknown,
    unknown
  > = {
    name: "query_journal",
    version: 1,
    description:
      "Query scoped journal history (fills, actions, refusals, triggers) by missionId, entry types, and cursor.",
    inputSchema: z.object({
      missionId: z.string().min(1).optional(),
      types: z.array(z.string().min(1)).max(20).optional(),
      afterSeq: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    replay: "safe",
    roles: ["studio", "mission", "sector"],
    async execute(args, ctx) {
      const res = await ports.queryJournal(ctx.scope, {
        missionId: args.missionId ?? (ctx.scope.role === "mission" ? ctx.scope.targetId : undefined),
        types: args.types,
        afterSeq: args.afterSeq,
        limit: args.limit ?? 30,
      });
      const lines = [
        `Journal entries (${res.entries.length}${res.truncated ? ", truncated" : ""}${res.missionClosed ? ", mission closed" : ""}):`,
        ...res.entries.map((e) => `- #${e.seq} [${e.type}] (${e.at}): ${e.summary}`),
      ];
      if (res.nextCursor !== undefined) {
        lines.push(`Next cursor: ${res.nextCursor}`);
      }
      return {
        output: lines.join("\n"),
        structuredOutput: res,
        details: {
          count: res.entries.length,
          nextCursor: res.nextCursor,
          missionClosed: res.missionClosed,
        },
      };
    },
  };

  const readMissionTool: ToolDef<{ missionId?: string }, unknown, unknown> = {
    name: "read_mission",
    version: 1,
    description:
      "Read a mission's status, strategy name, open/closed state, PnL, and summary.",
    inputSchema: z.object({
      missionId: z.string().min(1).optional(),
    }),
    replay: "safe",
    roles: ["studio", "mission", "sector"],
    async execute(args, ctx) {
      const id = args.missionId ?? (ctx.scope.role === "mission" ? ctx.scope.targetId : undefined);
      const mission = await ports.readMission(ctx.scope, id);
      if (!mission) {
        return {
          output: `Mission "${id ?? "(current)"}" not found in sector ${ctx.scope.sectorId}.`,
          structuredOutput: null,
          details: { found: false, missionId: id },
          isError: true,
        };
      }
      const lines = [
        `Mission ${mission.id}: status=${mission.status} (closed=${mission.closed})`,
        mission.strategyName ? `Strategy: ${mission.strategyName}` : undefined,
        mission.orbId ? `Orb: ${mission.orbId}` : undefined,
        mission.pnlUsd !== undefined ? `PnL USD: ${mission.pnlUsd}` : undefined,
        mission.entryCount !== undefined ? `Journal entries: ${mission.entryCount}` : undefined,
        mission.summary ? `Summary: ${mission.summary}` : undefined,
      ].filter(Boolean);
      return {
        output: lines.join("\n"),
        structuredOutput: mission,
        details: { id: mission.id, status: mission.status, closed: mission.closed },
      };
    },
  };

  const validateDraftTool: ToolDef<{ strategy?: Record<string, unknown> }, unknown, unknown> = {
    name: "validate_draft",
    version: 1,
    description:
      "Validate a candidate agentix: 2 strategy (or the current draft if omitted) against both the security allowlist and Composer checker without committing.",
    inputSchema: z.object({
      strategy: z.record(z.string(), z.unknown()).optional(),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args, ctx) {
      let targetStrategy = args.strategy;
      if (!targetStrategy) {
        const current = await ports.readDraft(ctx.scope, ctx.conversationId);
        if (!current.strategy) {
          return {
            output: "No strategy provided and no current draft exists to validate.",
            isError: true,
          };
        }
        targetStrategy = current.strategy;
      }

      const manifests = await ports.listThreadManifests(ctx.scope);
      const secCheck = inspectStrategyForDeniedTools(targetStrategy, manifests);
      if (!secCheck.ok) {
        const msg = [
          "Security validation FAILED — strategy references denied stateful panel tool(s):",
          ...secCheck.violations.map((v) => `- ${v.location}: ${v.reason}`),
        ].join("\n");
        return {
          output: msg,
          structuredOutput: { ok: false, securityViolations: secCheck.violations },
          details: { ok: false, securityBlocked: true, violationCount: secCheck.violations.length },
          isError: true,
        };
      }

      const validation = await ports.validateDraft(ctx.scope, targetStrategy);
      return {
        output: formatValidationSummary(validation),
        structuredOutput: validation,
        details: {
          ok: validation.ok,
          errorCount: validation.errors.length,
          warningCount: validation.warnings.length,
        },
        isError: !validation.ok,
      };
    },
  };

  const runBacktestTool: ToolDef<
    {
      days?: number;
      interval?: string;
      delayBars?: number;
      volumeShareBps?: number;
      initialCapitalUsd?: number;
      revisionId?: string;
    },
    unknown,
    unknown
  > = {
    name: "run_backtest",
    version: 1,
    description:
      "Run an explicit historical backtest on the current strategy draft. Only call when the user asks OR user_preferences.autoBacktestOnEdit is true.",
    inputSchema: z.object({
      days: z.number().int().min(1).max(365).optional(),
      interval: z.string().min(1).optional(),
      delayBars: z.number().int().min(0).max(10).optional(),
      volumeShareBps: z.number().int().min(1).max(10000).optional(),
      initialCapitalUsd: z.number().positive().optional(),
      revisionId: z.string().min(1).optional(),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args, ctx) {
      const res = await ports.runBacktest(ctx.scope, ctx.conversationId, args);
      if (!res.ok) {
        return {
          output: `Backtest failed: ${res.error ?? "unknown error"}`,
          structuredOutput: res,
          details: { ok: false, reportId: res.reportId },
          isError: true,
        };
      }
      const lines = [
        `Backtest complete${res.reportId ? ` (report ${res.reportId})` : ""}:`,
        res.returnPct !== undefined ? `- Return: ${res.returnPct}%` : undefined,
        res.maxDrawdownPct !== undefined ? `- Max drawdown: ${res.maxDrawdownPct}%` : undefined,
        res.trades !== undefined ? `- Trades: ${res.trades}` : undefined,
        res.winRatePct !== undefined ? `- Win rate: ${res.winRatePct}%` : undefined,
        res.benchmarkReturnPct !== undefined ? `- Benchmark return: ${res.benchmarkReturnPct}%` : undefined,
        res.stillOpen !== undefined && res.stillOpen > 0 ? `- Still open: ${res.stillOpen}` : undefined,
        res.fidelityGaps?.length ? `- Fidelity gaps: ${res.fidelityGaps.join("; ")}` : undefined,
        res.warnings?.length ? `- Warnings: ${res.warnings.join("; ")}` : undefined,
        res.summary ? `Summary: ${res.summary}` : undefined,
      ].filter(Boolean);
      return {
        output: lines.join("\n"),
        structuredOutput: res,
        details: {
          ok: true,
          reportId: res.reportId,
          returnPct: res.returnPct,
          trades: res.trades,
        },
      };
    },
  };

  const runSweepTool: ToolDef<
    {
      inputName: string;
      values: number[];
      days?: number;
      interval?: string;
      revisionId?: string;
    },
    unknown,
    unknown
  > = {
    name: "run_sweep",
    version: 1,
    description:
      "Run an explicit numeric parameter sweep over a declared strategy input with bounded candidate values.",
    inputSchema: z.object({
      inputName: z.string().min(1),
      values: z.array(z.number().finite()).min(2).max(12),
      days: z.number().int().min(1).max(365).optional(),
      interval: z.string().min(1).optional(),
      revisionId: z.string().min(1).optional(),
    }),
    replay: "safe",
    roles: ["studio"],
    async execute(args, ctx) {
      const res = await ports.runSweep(ctx.scope, ctx.conversationId, args);
      if (!res.ok) {
        return {
          output: `Sweep failed for "${args.inputName}": ${res.error ?? "unknown error"}`,
          structuredOutput: res,
          details: { ok: false, inputName: args.inputName },
          isError: true,
        };
      }
      const lines = [
        `Sweep for "${res.inputName}"${res.reportId ? ` (report ${res.reportId})` : ""}:`,
        ...res.candidates.map((c) => {
          if (c.status !== "ok") {
            return `- ${c.requested}: ${c.status}${c.error ? ` (${c.error})` : ""}`;
          }
          return `- ${c.requested}: return=${c.returnPct ?? "n/a"}%, trades=${c.trades ?? "n/a"}${c.maxDrawdownPct !== undefined ? `, maxDD=${c.maxDrawdownPct}%` : ""}`;
        }),
      ];
      return {
        output: lines.join("\n"),
        structuredOutput: res,
        details: {
          ok: true,
          inputName: res.inputName,
          reportId: res.reportId,
          candidateCount: res.candidates.length,
        },
      };
    },
  };

  const rememberPreferenceTool: ToolDef<
    { autoBacktestOnEdit?: boolean; addNote?: string; clearNotes?: boolean },
    unknown,
    unknown
  > = {
    name: "remember_preference",
    version: 1,
    description:
      "Persist explicit user-requested preferences (such as autoBacktestOnEdit or user notes) for future turns.",
    inputSchema: z.object({
      autoBacktestOnEdit: z.boolean().optional(),
      addNote: z.string().min(1).max(280).optional(),
      clearNotes: z.boolean().optional(),
    }),
    replay: "safe",
    roles: ["studio", "mission", "sector"],
    async execute(args, ctx) {
      if (
        args.autoBacktestOnEdit === undefined &&
        args.addNote === undefined &&
        args.clearNotes === undefined
      ) {
        return {
          output: "No preference fields provided to update.",
          isError: true,
        };
      }
      const updated = await ports.updatePreferences(ctx.scope, args);
      const output = [
        "Preferences updated:",
        `- autoBacktestOnEdit: ${updated.autoBacktestOnEdit}`,
        `- notes (${updated.notes.length}): ${updated.notes.join(" | ") || "(none)"}`,
      ].join("\n");
      return {
        output,
        structuredOutput: updated,
        details: {
          autoBacktestOnEdit: updated.autoBacktestOnEdit,
          noteCount: updated.notes.length,
          version: updated.version,
        },
      };
    },
  };

  const setDraftTool: ToolDef<
    {
      strategy: Record<string, unknown>;
      expectedHead?: string | null;
      summary?: string;
      allowIncomplete?: boolean;
    },
    unknown,
    unknown
  > = {
    name: "set_draft",
    version: 1,
    description:
      "Atomically commit a full agentix: 2 strategy draft with security inspection, validation, compare-and-swap (expectedHead), and operation receipt. Never auto-runs backtests.",
    inputSchema: z.object({
      strategy: z.record(z.string(), z.unknown()),
      expectedHead: z.string().nullable().optional(),
      summary: z.string().max(240).optional(),
      allowIncomplete: z.boolean().optional(),
    }),
    replay: "unsafe",
    roles: ["studio"],
    async execute(args, ctx) {
      // 1. Security inspection FIRST (before validation or commit)
      const manifests = await ports.listThreadManifests(ctx.scope);
      const secCheck = inspectStrategyForDeniedTools(args.strategy, manifests);
      if (!secCheck.ok) {
        const msg = [
          "Draft rejected — strategy references denied stateful panel tool(s):",
          ...secCheck.violations.map((v) => `- ${v.location}: ${v.reason}`),
        ].join("\n");
        return {
          output: msg,
          structuredOutput: { ok: false, securityViolations: secCheck.violations },
          details: { ok: false, securityBlocked: true, violationCount: secCheck.violations.length },
          isError: true,
        };
      }

      // 2. Validate via Composer port
      const validation = await ports.validateDraft(ctx.scope, args.strategy);
      if (!validation.ok && !args.allowIncomplete) {
        return {
          output: `Draft not committed because validation failed:\n${formatValidationSummary(validation)}`,
          structuredOutput: { ok: false, validation },
          details: { ok: false, errorCount: validation.errors.length },
          isError: true,
        };
      }

      // 3. Resolve expectedHead (CAS)
      const expectedHead =
        args.expectedHead !== undefined
          ? args.expectedHead
          : (await ports.readDraft(ctx.scope, ctx.conversationId)).revisionId;

      const strategyJson = JSON.stringify(args.strategy, null, 2);
      const commit = await ports.commitDraft({
        scope: ctx.scope,
        conversationId: ctx.conversationId,
        strategy: args.strategy,
        strategyJson,
        expectedHead,
        operationId: ctx.operationId,
        sourceGroup: ctx.runId,
        summary: args.summary,
        validation,
      });

      if (!commit.ok) {
        if (commit.conflict) {
          return {
            output: `CAS conflict: ${commit.message}. Call read_draft to inspect the latest revision (${String(commit.currentHead)}) before retrying.`,
            structuredOutput: commit,
            details: { ok: false, conflict: true, currentHead: commit.currentHead },
            isError: true,
          };
        }
        return {
          output: `Failed to commit draft: ${commit.message}`,
          structuredOutput: commit,
          details: { ok: false, conflict: false },
          isError: true,
        };
      }

      const result: ToolResult = {
        output: [
          `Committed draft revision ${commit.revisionId}${commit.parentId ? ` (parent ${commit.parentId})` : ""}.`,
          args.summary ? `Summary: ${args.summary}` : undefined,
          formatValidationSummary(validation),
        ]
          .filter(Boolean)
          .join("\n"),
        structuredOutput: {
          ok: true,
          revisionId: commit.revisionId,
          parentId: commit.parentId,
          createdAt: commit.createdAt,
          validation,
        },
        details: {
          ok: true,
          revisionId: commit.revisionId,
          parentId: commit.parentId,
          summary: args.summary,
        },
      };

      ctx.commitReceipt?.(result);
      return result;
    },
  };

  const patchDraftInputTool: ToolDef<
    {
      updates: Record<string, unknown>;
      expectedHead?: string | null;
      summary?: string;
    },
    unknown,
    unknown
  > = {
    name: "patch_draft_input",
    version: 1,
    description:
      "Surgically update one or more declared inputs.<key>.default values on the current strategy draft without altering the tree. Enforces schema bounds without clamping.",
    inputSchema: z.object({
      updates: z.record(z.string(), z.unknown()),
      expectedHead: z.string().nullable().optional(),
      summary: z.string().max(240).optional(),
    }),
    replay: "unsafe",
    roles: ["studio"],
    async execute(args, ctx) {
      const updateEntries = Object.entries(args.updates);
      if (updateEntries.length === 0) {
        return {
          output: "No input updates provided.",
          isError: true,
        };
      }

      const current = await ports.readDraft(ctx.scope, ctx.conversationId);
      if (!current.strategy) {
        return {
          output: "Cannot patch inputs: no current strategy draft exists. Use set_draft first.",
          isError: true,
        };
      }

      const nextStrategy = structuredClone(current.strategy);
      const inputsRaw = nextStrategy.inputs;
      if (!inputsRaw || typeof inputsRaw !== "object" || Array.isArray(inputsRaw)) {
        return {
          output: "Cannot patch inputs: current strategy declares no `inputs` map.",
          isError: true,
        };
      }

      const inputs = inputsRaw as Record<string, Record<string, unknown>>;
      const boundErrors: string[] = [];
      const appliedChanges: Array<{ key: string; from: unknown; to: unknown }> = [];

      for (const [key, newVal] of updateEntries) {
        const spec = inputs[key];
        if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
          boundErrors.push(
            `Unknown input "${key}". Declared inputs: ${Object.keys(inputs).join(", ") || "none"}.`,
          );
          continue;
        }
        const schema =
          spec.schema && typeof spec.schema === "object" && !Array.isArray(spec.schema)
            ? (spec.schema as Record<string, unknown>)
            : undefined;
        const err = validateInputValueAgainstSchema(key, newVal, schema);
        if (err) {
          boundErrors.push(err);
          continue;
        }
        appliedChanges.push({ key, from: spec.default, to: newVal });
        spec.default = newVal;
      }

      if (boundErrors.length > 0) {
        return {
          output: `Input patch rejected (no changes committed):\n${boundErrors.map((e) => `- ${e}`).join("\n")}`,
          structuredOutput: { ok: false, errors: boundErrors },
          details: { ok: false, errorCount: boundErrors.length },
          isError: true,
        };
      }

      // Defense-in-depth security check + Composer validation
      const manifests = await ports.listThreadManifests(ctx.scope);
      const secCheck = inspectStrategyForDeniedTools(nextStrategy, manifests);
      if (!secCheck.ok) {
        return {
          output: `Patched draft rejected by security allowlist:\n${secCheck.violations.map((v) => `- ${v.reason}`).join("\n")}`,
          structuredOutput: { ok: false, securityViolations: secCheck.violations },
          details: { ok: false, securityBlocked: true },
          isError: true,
        };
      }

      const validation = await ports.validateDraft(ctx.scope, nextStrategy);
      if (!validation.ok) {
        return {
          output: `Patched draft failed validation (no changes committed):\n${formatValidationSummary(validation)}`,
          structuredOutput: { ok: false, validation },
          details: { ok: false, errorCount: validation.errors.length },
          isError: true,
        };
      }

      const expectedHead =
        args.expectedHead !== undefined ? args.expectedHead : current.revisionId;

      const commit = await ports.commitDraft({
        scope: ctx.scope,
        conversationId: ctx.conversationId,
        strategy: nextStrategy,
        strategyJson: JSON.stringify(nextStrategy, null, 2),
        expectedHead,
        operationId: ctx.operationId,
        sourceGroup: ctx.runId,
        summary: args.summary ?? `Patched inputs: ${appliedChanges.map((c) => c.key).join(", ")}`,
        validation,
      });

      if (!commit.ok) {
        if (commit.conflict) {
          return {
            output: `CAS conflict: ${commit.message}. Call read_draft to inspect the latest revision (${String(commit.currentHead)}) before retrying.`,
            structuredOutput: commit,
            details: { ok: false, conflict: true, currentHead: commit.currentHead },
            isError: true,
          };
        }
        return {
          output: `Failed to commit input patch: ${commit.message}`,
          structuredOutput: commit,
          details: { ok: false, conflict: false },
          isError: true,
        };
      }

      const changeLines = appliedChanges.map(
        (c) => `- ${c.key}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`,
      );
      const result: ToolResult = {
        output: [
          `Patched draft inputs and committed revision ${commit.revisionId} (tree preserved unchanged):`,
          ...changeLines,
        ].join("\n"),
        structuredOutput: {
          ok: true,
          revisionId: commit.revisionId,
          parentId: commit.parentId,
          changes: appliedChanges,
          validation,
        },
        details: {
          ok: true,
          revisionId: commit.revisionId,
          changes: appliedChanges,
        },
      };

      ctx.commitReceipt?.(result);
      return result;
    },
  };

  const tools: ToolDef<any, any, any>[] = [
    inspectWorkspaceTool,
    listThreadCapabilitiesTool,
    searchIndicatorsTool,
    describeIndicatorTool,
    resolveMarketTool,
    getComposerReferenceTool,
    readDraftTool,
    queryJournalTool,
    readMissionTool,
    validateDraftTool,
    runBacktestTool,
    runSweepTool,
    rememberPreferenceTool,
    setDraftTool,
    patchDraftInputTool,
  ];

  // Positive safety invariant: assert none of the registered names match forbidden patterns.
  for (const t of tools) {
    assertSafeRegistryToolName(t.name);
  }

  return tools;
}
