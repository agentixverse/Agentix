import { Output, generateText } from "ai";
import {
  type AgentixStrategyFile,
  type ResolvedPoolHint,
  type StrategySpec,
  StrategySpecSchema,
  buildAgentixStrategy,
  extractSpecFromStrategy,
  parsePromptToSpec,
} from "./builder";
import { type VisualGraph, strategyToVisualGraph } from "./graph";
import {
  type ModelConfig,
  createLanguageModel,
  loadModelConfig,
} from "./model";

export interface CheckRefusal {
  block?: string | null;
  pointer: string;
  code: string;
  reason: string;
}

export interface CheckWarning {
  block?: string | null;
  pointer?: string;
  code: string;
  severity?: string;
  reason: string;
}

export interface CheckStrategyResult {
  passed: boolean;
  refusals?: CheckRefusal[];
  warnings?: CheckWarning[];
  protection?: unknown[];
}

export interface AuthorStrategyOptions {
  prompt: string;
  previousSpec?: StrategySpec;
  previousStrategy?: AgentixStrategyFile;
  resolvedPool?: ResolvedPoolHint;
  env?: Record<string, string | undefined>;
  modelConfig?: ModelConfig | null;
  checkStrategy?: (
    file: AgentixStrategyFile,
  ) => Promise<CheckStrategyResult> | CheckStrategyResult;
}

export interface AuthorStrategyResult {
  strategy: AgentixStrategyFile;
  spec: StrategySpec;
  visualGraph: VisualGraph;
  summary: string;
  steps: string[];
  assistant: boolean;
  check?: CheckStrategyResult;
}

const AUTHOR_SYSTEM_PROMPT = [
  "You are Agentix's strategy compiler assistant.",
  "Convert the user's trading idea (or incremental edit) into a single valid StrategySpec JSON object.",
  "Choose the best archetype from: rsi, ema_pullback, cross, dip.",
  "Keep `name` lowercase alphanumeric with hyphens only (^[a-z0-9-]+$).",
  "If a previous spec is provided, preserve unchanged fields and apply only the requested edits.",
  "Do not invent extra fields; return clean realistic parameters.",
].join(" ");

function buildSummaryAndSteps(
  spec: StrategySpec,
  wasEdit: boolean,
): { summary: string; steps: string[] } {
  const pair = `${spec.baseSymbol}/${spec.quoteSymbol}`;
  const entryStep = (() => {
    switch (spec.archetype) {
      case "rsi":
        return `Wait for ${spec.interval} RSI(${spec.rsiPeriod}) < ${spec.rsiEntry} on ${pair}`;
      case "ema_pullback":
        return `Wait for ${spec.interval} ${pair} close > EMA(${spec.emaPeriod}) with RSI(${spec.rsiPeriod}) < ${spec.rsiEntry}`;
      case "cross":
        return `Wait for ${spec.interval} ${spec.maType.toUpperCase()}(${spec.fastMaPeriod}) to cross above ${spec.maType.toUpperCase()}(${spec.slowMaPeriod}) on ${pair}`;
      case "dip":
        return `Wait for ${spec.interval} ${pair} price to drop >= ${spec.dipPct}% below its ${spec.dipLookback}-bar high`;
    }
  })();

  const exitStep = (() => {
    switch (spec.archetype) {
      case "rsi":
        return `Exit on +${spec.takeProfitPct}% take profit, RSI > ${spec.rsiExit}, or ${spec.maxHoldHours}h timeout`;
      case "cross":
        return `Exit on +${spec.takeProfitPct}% take profit, ${spec.maType.toUpperCase()} death cross, or ${spec.maxHoldHours}h timeout`;
      default:
        return `Exit on +${spec.takeProfitPct}% take profit or ${spec.maxHoldHours}h timeout`;
    }
  })();

  const steps = [
    entryStep,
    `Market buy $${spec.orderUsd} of ${spec.baseSymbol} via ${spec.orb}`,
    `Place venue-resting stop loss at -${spec.stopLossPct}%`,
    exitStep,
  ];

  const verb = wasEdit ? "Updated" : "Compiled";
  const summary = `${verb} ${spec.title} (${spec.interval}, $${spec.orderUsd} size, -${spec.stopLossPct}% SL / +${spec.takeProfitPct}% TP).`;
  return { summary, steps };
}

/**
 * Orchestrate ONE bounded single-turn strategy authoring step.
 *
 * - If a model is configured, asks the LLM for a structured `StrategySpec`
 *   matching `StrategySpecSchema` in one turn, compiles it into `agentix: 2`
 *   JSON, and validates via `checkStrategy`.
 * - If unconfigured, if the LLM call fails, or if `checkStrategy` refuses the
 *   LLM output, falls back cleanly to the deterministic local planner and
 *   reports `assistant: false`.
 */
export async function authorStrategy(
  opts: AuthorStrategyOptions,
): Promise<AuthorStrategyResult> {
  const prevSpec =
    opts.previousSpec ??
    (opts.previousStrategy
      ? extractSpecFromStrategy(opts.previousStrategy)
      : undefined);

  const deterministicSpec = parsePromptToSpec(
    opts.prompt,
    prevSpec,
    opts.resolvedPool,
  );

  const config =
    opts.modelConfig !== undefined
      ? opts.modelConfig
      : loadModelConfig(opts.env);

  let chosenSpec: StrategySpec = deterministicSpec;
  let chosenStrategy: AgentixStrategyFile =
    buildAgentixStrategy(deterministicSpec);
  let assistant = false;
  let checkResult: CheckStrategyResult | undefined;

  if (config) {
    try {
      const model = createLanguageModel(config);
      const userPrompt = [
        `User request: ${opts.prompt}`,
        prevSpec ? `Previous spec JSON: ${JSON.stringify(prevSpec)}` : null,
        opts.resolvedPool
          ? `Resolved market hint: ${JSON.stringify(opts.resolvedPool)}`
          : null,
        `Baseline deterministic spec: ${JSON.stringify(deterministicSpec)}`,
      ]
        .filter(Boolean)
        .join("\n");

      const response = await generateText({
        model,
        system: AUTHOR_SYSTEM_PROMPT,
        prompt: userPrompt,
        output: Output.object({ schema: StrategySpecSchema }),
      });

      const candidateSpec = StrategySpecSchema.parse(response.output);
      const candidateStrategy = buildAgentixStrategy(candidateSpec);

      if (opts.checkStrategy) {
        const candidateCheck = await opts.checkStrategy(candidateStrategy);
        if (candidateCheck.passed) {
          chosenSpec = candidateSpec;
          chosenStrategy = candidateStrategy;
          checkResult = candidateCheck;
          assistant = true;
        }
      } else {
        chosenSpec = candidateSpec;
        chosenStrategy = candidateStrategy;
        assistant = true;
      }
    } catch {
      // Fall back cleanly to deterministic planner
      assistant = false;
    }
  }

  if (!assistant && opts.checkStrategy) {
    checkResult = await opts.checkStrategy(chosenStrategy);
  }

  const visualGraph = strategyToVisualGraph(chosenStrategy, {
    latestPrice: opts.resolvedPool?.latestPrice,
  });
  const { summary, steps } = buildSummaryAndSteps(chosenSpec, Boolean(prevSpec));

  return {
    strategy: chosenStrategy,
    spec: chosenSpec,
    visualGraph,
    summary,
    steps,
    assistant,
    check: checkResult,
  };
}
